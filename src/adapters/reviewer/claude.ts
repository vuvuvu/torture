import { observedSetting, unknownSetting } from "../../core/critic-configuration.ts";
import { isPlainObject } from "../../core/helpers.ts";
import type { CriticConfiguration, CriticJudgment, CriticSetting, IsolationEvidence, ReportedConfiguration, RuntimeProbe, RuntimeUsageSummary } from "../../core/types.ts";
import type { ConfigurationSupport, CriticRequest, ExtractedJudgment, ReviewerRuntimePort, RuntimeInvocation, RuntimeInvocationResult } from "../../ports/reviewer-runtime.ts";
import { type ExecutablePin, boundedOutput, CHANGED_DURING_PROBE, findBinary, firstLine, invokePinned, isJudgmentShaped, pinExecutable, pinHolds, runProbeCommand, tryParseJson, optionValues, unsupportedEffort } from "./shared.ts";

export interface ClaudeRuntimeOptions {
  pathEnv?: string;
  /** Test seam for CLAUDE_CODE_EFFORT_LEVEL; defaults to the process environment. */
  effortOverride?: string;
}

// Configured by CLI flags, not re-measured per run. The canary probe in
// scripts/isolation-probe.ts measured these flags (Claude Code 2.1.284):
// without --restricted the critic read the review repository, an unrelated
// local file, an inherited environment variable through Bash, and an
// ancestor CLAUDE.md; with --restricted and --strict-mcp-config it saw
// none of them. A CLI without --restricted rejects the flag, so the run
// fails closed as BLOCKED instead of running unconfined. --restricted
// leaves WebSearch available: a canary under these flags (Claude Code
// 2.1.291) recorded two web searches, so --disallowedTools is passed to
// remove it. That removal is configured and has not been measured, and the
// measurements above were not repeated on the installed CLI version; the
// gaps below say both, so the receipt claims no more than was observed.
// --restricted is also not a tool allowlist: inside a Claude cloud session
// (Claude Code 2.1.355) it still offered SendMessage, ListAgents,
// SendUserFile, PushNotification, Skill and other session tools, which a
// packet carrying a prompt injection could have aimed at the caller's
// sessions. --tools therefore names the only built-in tools the critic
// gets, and --disable-slash-commands removes skills.
// Reference: docs/trust-model.md "Reviewer boundary".
export const CLAUDE_CRITIC_TOOLS = "Read,Glob,Grep";

const CLAUDE_ISOLATION: IsolationEvidence = {
  contractVersion: "reviewer-isolation-evidence-v2",
  trustLevel: "permission-policy-contract",
  strongIsolationEquivalent: false,
  backend: "direct-cli",
  basis: "configured-flags-measured-once-by-canary-probe",
  contextBoundary: {
    mode: "restricted-file-tools-scratch-directory",
    flag: "--restricted",
    expectation: "file tools are confined to the scratch directory holding the packet and output contract; code-running tools and WebFetch are removed; user, project and local settings files are ignored"
  },
  toolset: {
    mode: "native-flag",
    flag: `--tools ${CLAUDE_CRITIC_TOOLS} --disable-slash-commands`,
    expectation: "the only built-in tools are read-only file tools and the CLI's structured-output tool; messaging, scheduling, notification, agent, edit and skill tools are not offered"
  },
  mcp: { mode: "native-flag", flag: "--strict-mcp-config", expectation: "no MCP servers are loaded" },
  freshContext: { mode: "native-flag", flag: "--no-session-persistence" },
  readOnly: { mode: "permission-mode", flag: "--permission-mode plan", expectation: "plan mode permits analysis tools but not edits" },
  credentialIsolation: {
    mode: "no-code-execution",
    expectation: "the critic process inherits the kernel's environment, but no tool that could read it is available"
  },
  networkPolicy: {
    mode: "not-controlled-by-harness",
    expectation: "WebFetch is removed by --restricted; --disallowedTools is configured to remove WebSearch, and that removal has not been measured; other network access is not constrained by the harness"
  },
  gaps: [
    "boundary properties are configured by CLI flags and were measured once by a canary probe; they are not re-measured on each run",
    "the canary measurements used Claude Code 2.1.284; they were not repeated on the CLI version this receipt records",
    "the removal of WebSearch by --disallowedTools is configured but has not been measured",
    "claude plan mode and --restricted are permission policies, not an OS-level sandbox",
    "context the Claude CLI injects from its own environment (for example user identity and harness reminders) was observed reaching the critic and is not removed by these flags",
    "network policy is not controlled by the harness for the direct adapter"
  ]
};

export function summarizeClaudeUsage(stdout: string): RuntimeUsageSummary {
  const parsed = tryParseJson(stdout);
  const base = { source: "claude-result-json" };
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return { ...base, status: "unavailable" as const, reason: "reviewer stdout was not a result JSON object" };
  }
  const result = parsed.value;
  const usage = isPlainObject(result.usage) ? result.usage : undefined;
  const inputTokens = optionalTokenCount(usage?.input_tokens);
  const outputTokens = optionalTokenCount(usage?.output_tokens);
  if (inputTokens === null || outputTokens === null) {
    return { ...base, status: "unavailable" as const, reason: "result JSON did not contain usable usage counts" };
  }
  return {
    ...base,
    status: "captured" as const,
    inputTokens,
    outputTokens,
    totalCostUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : null
  };
}

// Claude Code's result names, in modelUsage, each model the CLI recorded using.
// That is the CLI's own record, not the model name in the provider's response.
// The result has no effort field, and the CLI omits effort without a message
// for a model that does not take one, so effort stays unknown. A level set by
// CLAUDE_CODE_EFFORT_LEVEL is named in the reason only: nobody asked TORTURE
// for it, and the CLI did not say that it used it.
export function claudeReportedConfiguration(stdout: string, effortOverride = ""): ReportedConfiguration {
  const parsed = tryParseJson(stdout);
  const modelUsage = parsed.ok && isPlainObject(parsed.value) ? parsed.value.modelUsage : undefined;
  return {
    model: isPlainObject(modelUsage)
      ? observedSetting(Object.keys(modelUsage), "claude result modelUsage")
      : unknownSetting("the claude result held no modelUsage"),
    effort: unknownSetting(`claude does not report the effort it used${effortOverrideNote(effortOverride)}`)
  };
}

// Only a known level is copied from the environment into a receipt.
function effortOverrideNote(effortOverride: string): string {
  if (effortOverride.length === 0) return "";
  const value = unsupportedEffort("claude", effortOverride) === null ? effortOverride : "a value TORTURE does not recognise";
  return `; CLAUDE_CODE_EFFORT_LEVEL was set to ${value}, which it reads before --effort and its default`;
}

// Reads the selection back from flags this adapter recorded, for verification.
// Receipts outlive releases: keep reading every form a 1.6 receipt can hold.
export function claudeRecordedSelection(flags: readonly string[]): Record<CriticSetting, string[]> {
  return { model: optionValues(flags, "--model"), effort: optionValues(flags, "--effort") };
}

function optionalTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function createClaudeRuntime(options: ClaudeRuntimeOptions = {}): ReviewerRuntimePort {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const effortOverride = options.effortOverride ?? process.env.CLAUDE_CODE_EFFORT_LEVEL ?? "";
  let admitted: ExecutablePin | null = null;
  return {
    name: "claude",

    probe(): RuntimeProbe {
      admitted = null;
      const binaryPath = findBinary(pathEnv, "claude");
      if (binaryPath === null) {
        return {
          runtime: "claude",
          binaryPath: null,
          version: null,
          authenticated: "unknown",
          admitted: false,
          warnings: [],
          errors: ["claude binary not found on PATH"]
        };
      }
      const pin = pinExecutable(binaryPath);
      const version = runProbeCommand(binaryPath, ["--version"]);
      const versionString = version.status === 0 ? firstLine(version.stdout) : null;
      const auth = runProbeCommand(binaryPath, ["auth", "status"]);
      const authText = `${auth.stdout}\n${auth.stderr}`;
      let authenticated: boolean | "unknown" = "unknown";
      const authJson = tryParseJson(auth.stdout);
      if (authJson.ok && isPlainObject(authJson.value) && typeof authJson.value.loggedIn === "boolean") {
        authenticated = authJson.value.loggedIn;
      } else if (/not logged in/i.test(authText)) {
        authenticated = false;
      } else if (/logged in/i.test(authText)) {
        authenticated = true;
      }
      const warnings: string[] = [];
      const errors: string[] = [];
      if (versionString === null) {
        errors.push("claude --version did not succeed");
      }
      if (authenticated === false) {
        errors.push("claude reports it is not logged in");
      } else if (authenticated === "unknown") {
        warnings.push("claude authentication state is unknown; invocation may fail");
      }
      const unchanged = pinHolds(pin);
      if (!unchanged) errors.push(CHANGED_DURING_PROBE);
      if (unchanged && versionString !== null && authenticated !== false) admitted = pin;
      warnings.push("admission is based on binary presence and probe commands, not an OS-level isolation probe");
      return {
        runtime: "claude",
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
      // Claude Code only warns about an effort it does not know and then runs
      // with its default, so the name is checked here.
      const effortProblem = unsupportedEffort("claude", effort);
      if (effortProblem !== null) return { supported: false, detail: effortProblem };
      // This variable outranks --effort without any message.
      if (effort !== undefined && effortOverride.length > 0 && effortOverride !== effort) {
        return { supported: false, detail: `CLAUDE_CODE_EFFORT_LEVEL is set and would replace the selected effort ${effort}; unset it or select the same value` };
      }
      const binaryPath = findBinary(pathEnv, "claude");
      const help = binaryPath === null ? null : runProbeCommand(binaryPath, ["--help"]);
      const missing = [...(model === undefined ? [] : ["--model"]), ...(effort === undefined ? [] : ["--effort"])]
        .filter((flag) => help === null || help.status !== 0 || !help.stdout.includes(`${flag} <`));
      if (missing.length > 0) return { supported: false, detail: `the installed claude does not list ${missing.join(" or ")} in its help` };
      // An older CLI can have --effort without every level and would replace
      // the missing one with its default, so its own list must name the level.
      const listed: string[] = /--effort <[^]*?(?=\n\s*-|$)/.exec(help?.stdout ?? "")?.[0].match(/[a-z]+/g) ?? [];
      return effort === undefined || listed.includes(effort)
        ? { supported: true }
        : { supported: false, detail: `the installed claude does not list effort ${effort} in its help` };
    },

    isolationEvidence(): IsolationEvidence {
      return CLAUDE_ISOLATION;
    },

    buildInvocation(request: CriticRequest): RuntimeInvocation {
      // The critic runs with cwd = scratch directory (claude inherits the
      // launch directory). Plan mode permits analysis tools but not edits;
      // --restricted confines file tools to that directory, removes
      // code-running tools and ignores settings files; --disallowedTools
      // removes WebSearch, which --restricted keeps; --strict-mcp-config
      // loads no MCP servers. --disallowedTools takes a variadic list, so a
      // flag must follow its value: a caller that drops --json-schema and
      // appends a prompt (scripts/isolation-probe.ts) would otherwise have
      // the prompt read as a tool name. --tools is variadic too.
      // --json-schema is emitted unconditionally: an empty or invalid
      // schema makes the CLI reject the run, which surfaces as a BLOCKED
      // receipt - enforcement is never silently dropped.
      const effectiveSchema = claudeSchema(request.schemaContent, request.verdictCount);
      const args = [
        "--print",
        "--output-format",
        "json",
        "--permission-mode",
        "plan",
        "--no-session-persistence",
        "--restricted",
        "--tools",
        CLAUDE_CRITIC_TOOLS,
        "--disable-slash-commands",
        "--disallowedTools",
        "WebSearch",
        "--strict-mcp-config",
        ...(request.configuration?.model === undefined ? [] : ["--model", request.configuration.model]),
        ...(request.configuration?.effort === undefined ? [] : ["--effort", request.configuration.effort]),
        "--json-schema",
        effectiveSchema,
        promptWithPacket(request)
      ];
      return { command: "claude", args, cwd: request.scratchDir, promptArgIndex: args.length - 1, effectiveSchema };
    },

    invoke(request: CriticRequest, invocation: RuntimeInvocation): RuntimeInvocationResult {
      return invokePinned(admitted, invocation, request.timeoutMs);
    },

    extractJudgment(result: RuntimeInvocationResult, _request: CriticRequest): ExtractedJudgment {
      const parsed = tryParseJson(result.stdout);
      let judgment = null as CriticJudgment | null;
      let rawOutput = result.stdout;
      if (parsed.ok && isPlainObject(parsed.value) && typeof parsed.value.result === "string") {
        rawOutput = parsed.value.result;
        const inner = tryParseJson(rawOutput);
        if (inner.ok && isJudgmentShaped(inner.value)) {
          judgment = inner.value;
        }
      } else if (parsed.ok && isJudgmentShaped(parsed.value)) {
        judgment = parsed.value;
      }
      return {
        judgment,
        outputBounded: boundedOutput(rawOutput),
        usage: summarizeClaudeUsage(result.stdout),
        reported: claudeReportedConfiguration(result.stdout, effortOverride)
      };
    }
  };
}

function claudeSchema(schemaContent: string, verdictCount: number | undefined): string {
  // The CLI's bundled validator rejects draft-2020-12 $schema/$id keys; the
  // remaining schema keywords are validator-agnostic. Unparseable content is
  // passed through unchanged so the CLI rejects it and the run fails closed
  // with the CLI's error in the receipt - it never degrades to "no schema".
  try {
    const schema = JSON.parse(schemaContent) as Record<string, unknown>;
    delete schema.$schema;
    delete schema.$id;
    // The CLI holds the critic to this schema before it ends, so a judgment
    // that leaves out verdicts is corrected within the one call instead of
    // being refused after it. The kernel still checks which verdicts they are.
    const verdicts = isPlainObject(schema.properties) ? schema.properties.obligationVerdicts : undefined;
    if (verdictCount !== undefined && isPlainObject(verdicts)) {
      verdicts.minItems = verdictCount;
      verdicts.maxItems = verdictCount;
    }
    return JSON.stringify(schema);
  } catch {
    return schemaContent;
  }
}

function promptWithPacket(request: CriticRequest): string {
  return `${request.promptText}\n\nYour response is validated against judgment.schema.json in your working directory (enforced by --json-schema). The reviewed packet is packet.json in your working directory; echo its packetSha256 exactly. Output the judgment JSON and nothing else.`;
}
