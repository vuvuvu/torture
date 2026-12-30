import { canonicalize, sha256Hex } from "../../core/canonical.ts";
import { assessmentHash, assessmentProblem, judgmentPhaseProblem, phaseResult } from "../../core/assessment.ts";
import { observedSetting, unknownSetting } from "../../core/critic-configuration.ts";
import { isPlainObject } from "../../core/helpers.ts";
import type { CriticConfiguration, CriticJudgment, CriticSetting, IsolationEvidence, ReviewPacket, ReportedConfiguration, RuntimeProbe, RuntimeUsageSummary } from "../../core/types.ts";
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

    checkStagedSupport(): ConfigurationSupport {
      const conflicting = ["CLAUDE_CODE_SKIP_PROMPT_HISTORY", "CLAUDE_CODE_DISABLE_NESTED_SESSION_ID", "CLAUDE_CODE_RESUME_INTERRUPTED_TURN", "CLAUDE_CODE_PROJECT_DIR_NAME", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_BRIDGE_SESSION_ID", "CLAUDECODE"].filter(k => process.env[k] !== undefined && process.env[k] !== "");
      if (conflicting.length) return { supported: false, detail: `staged review refuses inherited session controls: ${conflicting.join(", ")}` };
      const binary = findBinary(pathEnv, "claude");
      const help = binary === null ? null : runProbeCommand(binary, ["--help"]);
      const required = ["--resume", "--session-id", "--restricted", "--json-schema", "--max-budget-usd"];
      if (help?.status !== 0 || required.some(flag => !help.stdout.includes(flag))) return { supported: false, detail: "installed claude lacks supported staged continuation flags" };
      const purge = binary === null ? null : runProbeCommand(binary, ["purge", "--help"]);
      return purge?.status === 0 && purge.stdout.includes("--yes") ? { supported: true } : { supported: false, detail: "installed claude lacks supported project-session cleanup" };
    },

    cleanupSession(scratchDir: string): string | null {
      const result = invokePinned(admitted, { command: "claude", args: ["purge", scratchDir, "--yes"], cwd: scratchDir, promptArgIndex: -1, effectiveSchema: "" }, 15000);
      return result.status === "completed" ? null : "Claude project-session cleanup failed; no actionable judgment";
    },

    isolationEvidence(request?: CriticRequest): IsolationEvidence {
      if (request?.phase !== undefined) return { ...CLAUDE_ISOLATION,
        freshContext: { mode: "explicit-fresh-session-then-resume", flag: "--session-id / --resume", expectation: "one fresh UUID for assessment, explicitly resumed only for judgment; native project session data is purged after this cycle" },
        gaps: [...CLAUDE_ISOLATION.gaps, "staged session retention and project purge are configured through the documented native CLI interface; same-session continuation and cleanup were observed in two live reviews (Claude Code 2.1.358) and are not re-measured on each run", "native purge removes project session data but does not remove the CLI temporary scratchpad or global backups; tools offered here cannot write a scratchpad"]
      };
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
        ...(request.phase === undefined ? ["--no-session-persistence"] : [
          request.phase.name === "assessment" ? "--session-id" : "--resume", request.phase.sessionId,
          "--max-budget-usd", String(request.phase.maxBudgetUsd)
        ]),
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
        request.phase === undefined ? promptWithPacket(request) : request.promptText
      ];
      return { command: "claude", args, cwd: request.scratchDir, promptArgIndex: args.length - 1, effectiveSchema };
    },

    invoke(request: CriticRequest, invocation: RuntimeInvocation): RuntimeInvocationResult {
      return invokePinned(admitted, invocation, request.timeoutMs);
    },

    extractJudgment(result: RuntimeInvocationResult, request: CriticRequest): ExtractedJudgment {
      if (request.phase !== undefined) {
        const { value } = phaseResult(result.stdout);
        const judgment = request.phase.name === "judgment" && isPlainObject(value) && isJudgmentShaped(value.judgment) ? value.judgment : null;
        return { judgment, outputBounded: boundedOutput(judgment === null ? JSON.stringify(value) : JSON.stringify(judgment)), usage: summarizeClaudeUsage(result.stdout), reported: claudeReportedConfiguration(result.stdout, effortOverride) };
      }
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

const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return isPlainObject(value) && Object.keys(value).length === expected.length && expected.every(k => Object.hasOwn(value, k));
}

/** Receipt consistency only: phase provenance does not authenticate execution. */
export function phaseProvenanceProblem(phases: unknown, packet: ReviewPacket, judgment: unknown, finalFlags: unknown, finalPolicy: unknown): string | null {
  if (!keys(phases, ["version", "mode", "sessionId", "sessionWorkspace", "assessmentReference", "packetSha256", "timeoutMs", "maxBudgetUsd", "records", "assessment", "assessmentSha256", "continuation", "cleanup"]) || phases.version !== "1" || !nonempty(phases.sessionWorkspace) || phases.assessmentReference !== "assessment.json" || phases.mode !== "assessment-then-judgment" || !nonempty(phases.sessionId) || !/^[0-9a-f-]{36}$/.test(phases.sessionId) || phases.packetSha256 !== packet.packetSha256 || !Number.isSafeInteger(phases.timeoutMs) || Number(phases.timeoutMs) <= 0 || typeof phases.maxBudgetUsd !== "number" || !Number.isFinite(phases.maxBudgetUsd) || phases.maxBudgetUsd <= 0 || !Array.isArray(phases.records) || phases.records.length > 2 || !nonempty(phases.cleanup)) return "phase provenance shape or identity is invalid";
  const flags = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
  let earlierCost = 0;
  for (const [index, entry] of phases.records.entries()) {
    const name = index === 0 ? "assessment" : "judgment";
    if (!isPlainObject(entry) || !isPlainObject(entry.execution) || !["completed", "failed"].includes(String(entry.execution.status)) || entry.phase !== name || entry.cwd !== phases.sessionWorkspace || entry.sessionId !== phases.sessionId || entry.packetSha256 !== packet.packetSha256 || !flags(entry.invocationFlags) || !isPlainObject(entry.policyIdentity) || !/^[a-f0-9]{64}$/.test(String(entry.rawOutputSha256)) || !Number.isSafeInteger(entry.timeoutMs) || Number(entry.timeoutMs) <= 0 || Number(entry.timeoutMs) > Number(phases.timeoutMs) || typeof entry.maxBudgetUsd !== "number" || entry.maxBudgetUsd <= 0 || entry.maxBudgetUsd > phases.maxBudgetUsd - earlierCost) return "phase record identity or total budget differs";
    if (judgment !== null && (entry.execution.status !== "completed" || typeof entry.reportedTotalCostUsd !== "number")) return "judgment requires completed cost-accounted phases";
    const args = entry.invocationFlags;
    const selected = claudeRecordedSelection(args);
    if (selected.model.length !== 1 || selected.effort.length !== 1 || args.filter(f => f === "--json-schema").length !== 1 || args.filter(f => f === "--max-budget-usd").length !== 1) return "phase configuration or schema options are missing or duplicated";
    const option = index === 0 ? "--session-id" : "--resume";
    if (args.filter(v => v === option).length !== 1 || args[args.indexOf(option) + 1] !== phases.sessionId || args.includes(index === 0 ? "--resume" : "--session-id") || args.includes("--no-session-persistence") || args[args.indexOf("--max-budget-usd") + 1] !== String(entry.maxBudgetUsd)) return "phase continuation flags differ";
    if (!["--restricted", "--disable-slash-commands", "--strict-mcp-config"].every(f => args.includes(f)) || args[args.indexOf("--tools") + 1] !== "Read,Glob,Grep" || args[args.indexOf("--permission-mode") + 1] !== "plan" || args[args.indexOf("--disallowedTools") + 1] !== "WebSearch") return "phase isolation flags differ";
    for (const key of ["effectiveCriticPromptSha256", "effectiveJudgmentSchemaSha256"]) if (!/^[a-f0-9]{64}$/.test(String(entry.policyIdentity[key]))) return "phase policy identity invalid";
    if (sha256Hex(args[args.indexOf("--json-schema") + 1] ?? "") !== entry.policyIdentity.effectiveJudgmentSchemaSha256) return "phase schema policy differs";
    if (index === 1) {
      const first = phases.records[0] as Record<string, unknown>;
      const firstFlags = first.invocationFlags as string[];
      if (canonicalize(selected) !== canonicalize(claudeRecordedSelection(firstFlags))) return "phase model or effort differs";
    }
    if (entry.reportedTotalCostUsd !== null) {
      if (typeof entry.reportedTotalCostUsd !== "number" || !Number.isFinite(entry.reportedTotalCostUsd) || entry.reportedTotalCostUsd < earlierCost) return "phase reported cost invalid";
      earlierCost = entry.reportedTotalCostUsd;
    }
  }
  if (phases.assessment !== null && (assessmentProblem(phases.assessment, packet, phases.sessionId) !== null || assessmentHash(phases.assessment) !== phases.assessmentSha256)) return "accepted assessment or hash differs";
  if (phases.assessment === null && phases.assessmentSha256 !== null) return "assessment hash without artifact";
  if (judgment !== null) {
    if (phases.records.length !== 2 || phases.assessment === null || phases.cleanup !== "completed" || judgmentPhaseProblem(phases.continuation, phases.sessionId, packet.packetSha256, String(phases.assessmentSha256)) !== null || !isPlainObject(phases.continuation) || canonicalize(phases.continuation.judgment) !== canonicalize(judgment) || earlierCost > phases.maxBudgetUsd) return "judgment lacks complete consistent two-phase provenance";
    const last = phases.records[1] as Record<string, unknown>;
    if (canonicalize(last.invocationFlags) !== canonicalize(finalFlags) || canonicalize(last.policyIdentity) !== canonicalize(finalPolicy)) return "final provenance differs from judgment phase";
  }
  return null;
}
