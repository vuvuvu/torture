import { existsSync, readFileSync } from "node:fs";
import { tryParseJson, isJudgmentShaped } from "./shared.ts";
import { unknownSetting } from "../../core/critic-configuration.ts";
import { isPlainObject } from "../../core/helpers.ts";
import type { CriticConfiguration, CriticSetting, IsolationEvidence, ReportedConfiguration, RuntimeProbe, RuntimeUsageSummary } from "../../core/types.ts";
import type { ConfigurationSupport, CriticRequest, ExtractedJudgment, ReviewerRuntimePort, RuntimeInvocation, RuntimeInvocationResult } from "../../ports/reviewer-runtime.ts";
import { type ExecutablePin, boundedOutput, CHANGED_DURING_PROBE, findBinary, firstLine, invokePinned, readOutputFile, pinExecutable, pinHolds, runProbeCommand, optionValues, unsupportedEffort } from "./shared.ts";

export interface CodexRuntimeOptions {
  pathEnv?: string;
}

export function summarizeCodexUsage(stdout: string): RuntimeUsageSummary {
  const lines = String(stdout ?? "")
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0);
  const usageEvents: Record<string, unknown>[] = [];
  let parsedEventCount = 0;
  let invalidJsonLineCount = 0;

  for (const line of lines) {
    const parsed = tryParseJson(line);
    if (!parsed.ok) {
      invalidJsonLineCount += 1;
      continue;
    }
    parsedEventCount += 1;
    const event = parsed.value;
    if (isPlainObject(event) && event.type === "turn.completed" && isPlainObject(event.usage)) {
      usageEvents.push(event.usage);
    }
  }

  const base = {
    source: "codex-jsonl",
    eventType: "turn.completed",
    aggregation: "last-matching-event",
    jsonLineCount: lines.length,
    parsedEventCount,
    invalidJsonLineCount,
    usageEventCount: usageEvents.length
  };

  const lastUsage = usageEvents.at(-1);
  if (lastUsage === undefined) {
    return {
      ...base,
      status: "unavailable" as const,
      reason: lines.length === 0 ? "reviewer stdout was empty" : "no turn.completed usage event was present"
    };
  }
  const inputTokens = optionalTokenCount(lastUsage.input_tokens);
  const outputTokens = optionalTokenCount(lastUsage.output_tokens);
  if (inputTokens === null || outputTokens === null) {
    return {
      ...base,
      status: "invalid" as const,
      reason: "the last turn.completed usage event did not contain valid input_tokens and output_tokens"
    };
  }
  return {
    ...base,
    status: "captured" as const,
    inputTokens,
    cachedInputTokens: optionalTokenCount(lastUsage.cached_input_tokens),
    cacheWriteInputTokens: optionalTokenCount(lastUsage.cache_write_input_tokens),
    outputTokens,
    reasoningOutputTokens: optionalTokenCount(lastUsage.reasoning_output_tokens),
    totalTokens: optionalTokenCount(lastUsage.total_tokens) ?? inputTokens + outputTokens
  };
}

function optionalTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const CODEX_ISOLATION: IsolationEvidence = {
  contractVersion: "reviewer-isolation-evidence-v1",
  trustLevel: "adapter-flag-contract",
  strongIsolationEquivalent: false,
  backend: "direct-cli",
  basis: "configured-flags-unmeasured",
  contextBoundary: {
    mode: "scratch-working-directory-unconfined-reads",
    expectation: "the critic starts in a scratch directory holding only the packet and output contract, but the read-only sandbox limits writes, not reads; files outside the scratch directory, including the review repository named in the packet, are not shown to be unreachable"
  },
  freshContext: { mode: "native-flag", flag: "--ephemeral" },
  readOnly: { mode: "native-flag", flag: "--sandbox read-only" },
  ignoreUserConfig: { mode: "native-flag", flag: "--ignore-user-config" },
  credentialIsolation: {
    mode: "not-probed",
    expectation: "ambient credential access is not measured by the direct adapter"
  },
  networkPolicy: {
    mode: "not-controlled-by-harness",
    expectation: "network access is not constrained by the harness for the direct adapter"
  },
  gaps: [
    "direct codex adapter evidence is a CLI flag contract, not an OS-level sandbox probe",
    "the packet-only information boundary is not enforced or measured for codex: its read-only sandbox does not confine reads to the scratch directory",
    "ambient credential isolation is not probed by the direct adapter",
    "network policy is not controlled by the harness for the direct adapter"
  ]
};

// The events of codex exec --json (measured on 0.180.0) name neither the model
// nor the effort, whether or not one was requested.
const CODEX_REPORTED: ReportedConfiguration = {
  model: unknownSetting("codex exec events do not report the model used"),
  effort: unknownSetting("codex exec events do not report the effort used")
};

// Reads the selection back from flags this adapter recorded, for verification.
// Receipts outlive releases: keep reading every form a 1.6 receipt can hold.
export function codexRecordedSelection(flags: readonly string[]): Record<CriticSetting, string[]> {
  const configured = (key: string) => optionValues(flags, "--config", "-c")
    .filter((entry) => entry.startsWith(`${key}=`))
    .map((entry) => entry.slice(key.length + 1).replace(/^"(.*)"$/, "$1"));
  return {
    model: [...optionValues(flags, "--model", "-m"), ...configured("model")],
    effort: [...optionValues(flags, "--effort"), ...configured("model_reasoning_effort")]
  };
}

function catalogEfforts(catalog: unknown, model: string): string[] | null {
  const models = isPlainObject(catalog) && Array.isArray(catalog.models) ? catalog.models : [];
  const entry: unknown = models.find((candidate) => isPlainObject(candidate) && candidate.slug === model);
  if (!isPlainObject(entry) || !Array.isArray(entry.supported_reasoning_levels)) return null;
  const efforts = entry.supported_reasoning_levels
    .map((level) => (isPlainObject(level) ? level.effort : undefined))
    .filter((effort) => typeof effort === "string");
  return efforts.length === 0 ? null : efforts;
}

export function createCodexRuntime(options: CodexRuntimeOptions = {}): ReviewerRuntimePort {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  let admitted: ExecutablePin | null = null;
  return {
    name: "codex",

    probe(): RuntimeProbe {
      admitted = null;
      const binaryPath = findBinary(pathEnv, "codex");
      if (binaryPath === null) {
        return {
          runtime: "codex",
          binaryPath: null,
          version: null,
          authenticated: "unknown",
          admitted: false,
          warnings: [],
          errors: ["codex binary not found on PATH"]
        };
      }
      const pin = pinExecutable(binaryPath);
      const version = runProbeCommand(binaryPath, ["--version"]);
      const versionString = version.status === 0 ? firstLine(version.stdout) : null;
      const auth = runProbeCommand(binaryPath, ["login", "status"]);
      const authText = `${auth.stdout}\n${auth.stderr}`;
      const authenticated = /not logged in/i.test(authText) ? false : /logged in/i.test(authText) ? true : "unknown";
      const warnings: string[] = [];
      const errors: string[] = [];
      if (versionString === null) {
        errors.push("codex --version did not succeed");
      }
      if (authenticated === false) {
        errors.push("codex reports it is not logged in");
      } else if (authenticated === "unknown") {
        warnings.push("codex authentication state is unknown; invocation may fail");
      }
      const unchanged = pinHolds(pin);
      if (!unchanged) errors.push(CHANGED_DURING_PROBE);
      if (unchanged && versionString !== null && authenticated !== false) admitted = pin;
      warnings.push("admission is based on binary presence and probe commands, not an OS-level isolation probe");
      return {
        runtime: "codex",
        binaryPath,
        version: versionString,
        authenticated,
        admitted: admitted !== null,
        warnings,
        errors
      };
    },

    checkConfiguration(configuration: CriticConfiguration): ConfigurationSupport {
      const { model, effort } = configuration;
      const effortProblem = unsupportedEffort("codex", effort);
      if (effortProblem !== null) return { supported: false, detail: effortProblem };
      if (model === undefined || effort === undefined) return { supported: true };
      // The catalog bundled in the binary, read offline, lists the efforts of
      // each model it knows. A model it does not list, or a catalog that cannot
      // be read, settles nothing: codex sends both values as given, so the
      // provider decides.
      const binaryPath = findBinary(pathEnv, "codex");
      const catalog = binaryPath === null ? null : tryParseJson(runProbeCommand(binaryPath, ["debug", "models", "--bundled"]).stdout);
      const efforts = catalog?.ok ? catalogEfforts(catalog.value, model) : null;
      return efforts === null || efforts.includes(effort)
        ? { supported: true }
        : { supported: false, detail: `the installed codex lists ${efforts.join(", ")} for model ${model}, not effort ${effort}` };
    },

    isolationEvidence(): IsolationEvidence {
      return CODEX_ISOLATION;
    },

    buildInvocation(request: CriticRequest): RuntimeInvocation {
      const args = [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--ignore-user-config",
        "--json",
        "--sandbox",
        "read-only",
        ...(request.configuration?.model === undefined ? [] : ["--model", request.configuration.model]),
        // The configuration key rather than --effort, which codex 0.179.0 lacks.
        // The value is one checked word, so the TOML string needs no escaping.
        ...(request.configuration?.effort === undefined ? [] : ["--config", `model_reasoning_effort="${request.configuration.effort}"`]),
        "--cd",
        request.scratchDir,
        "--output-schema",
        request.schemaPath,
        "--output-last-message",
        request.outputPath,
        request.promptText
      ];
      // Codex reads the schema file the kernel wrote verbatim at schemaPath.
      return { command: "codex", args, cwd: request.scratchDir, promptArgIndex: args.length - 1, effectiveSchema: request.schemaContent };
    },

    invoke(request: CriticRequest, invocation: RuntimeInvocation): RuntimeInvocationResult {
      return invokePinned(admitted, invocation, request.timeoutMs);
    },

    extractJudgment(result: RuntimeInvocationResult, request: CriticRequest): ExtractedJudgment {
      const raw = readOutputFile(request.outputPath);
      const parsed = tryParseJson(raw);
      const judgment = parsed.ok && isJudgmentShaped(parsed.value) ? parsed.value : null;
      return {
        judgment,
        outputBounded: boundedOutput(raw),
        usage: summarizeCodexUsage(result.stdout),
        reported: CODEX_REPORTED
      };
    }
  };
}

export function readCodexOutputFile(outputPath: string): string {
  return existsSync(outputPath) ? readFileSync(outputPath, "utf8") : "";
}
