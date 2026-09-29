import { existsSync, readFileSync } from "node:fs";
import { tryParseJson, isJudgmentShaped } from "./shared.ts";
import { isPlainObject } from "../../core/helpers.ts";
import type { IsolationEvidence, RuntimeProbe, RuntimeUsageSummary } from "../../core/types.ts";
import type { CriticRequest, ExtractedJudgment, ReviewerRuntimePort, RuntimeInvocation, RuntimeInvocationResult } from "../../ports/reviewer-runtime.ts";
import { boundedOutput, findBinary, firstLine, readOutputFile, runProbeCommand, spawnDetached } from "./shared.ts";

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

export function createCodexRuntime(options: CodexRuntimeOptions = {}): ReviewerRuntimePort {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  return {
    name: "codex",

    probe(): RuntimeProbe {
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
      warnings.push("admission is based on binary presence and probe commands, not an OS-level isolation probe");
      return {
        runtime: "codex",
        binaryPath,
        version: versionString,
        authenticated,
        admitted: versionString !== null && authenticated !== false,
        warnings,
        errors
      };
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

    invoke(request: CriticRequest): RuntimeInvocationResult {
      const invocation = this.buildInvocation(request);
      const binaryPath = findBinary(pathEnv, "codex") ?? invocation.command;
      return spawnDetached({ command: binaryPath, args: invocation.args, cwd: invocation.cwd, timeoutMs: request.timeoutMs });
    },

    extractJudgment(result: RuntimeInvocationResult, request: CriticRequest): ExtractedJudgment {
      const raw = readOutputFile(request.outputPath);
      const parsed = tryParseJson(raw);
      const judgment = parsed.ok && isJudgmentShaped(parsed.value) ? parsed.value : null;
      return {
        judgment,
        outputBounded: boundedOutput(raw),
        usage: summarizeCodexUsage(result.stdout)
      };
    }
  };
}

export function readCodexOutputFile(outputPath: string): string {
  return existsSync(outputPath) ? readFileSync(outputPath, "utf8") : "";
}
