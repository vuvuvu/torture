import type { CriticConfiguration, CriticSetting, RuntimeProbe } from "../../core/types.ts";
import type { ConfigurationSupport, ReviewerRuntimePort } from "../../ports/reviewer-runtime.ts";
import { claudeRecordedSelection, createClaudeRuntime } from "./claude.ts";
import { codexRecordedSelection, createCodexRuntime } from "./codex.ts";

export type RuntimeResolution =
  | { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] }
  | { ok: false; problem: "no-admitted-reviewer"; probes: RuntimeProbe[] };

// The bundled reviewer runtimes, by name. Adding an agent is an adapter plus
// one entry here, never a core change.
const BUNDLED_RUNTIMES: Readonly<Record<string, (options: { pathEnv?: string }) => ReviewerRuntimePort>> = {
  claude: createClaudeRuntime,
  codex: createCodexRuntime
};

// The names a caller may select, sorted by name. This is a set, not a
// preference order: nothing iterates it to choose a runtime. Readiness
// inspection lists every entry for the caller's own discovery.
export const BUNDLED_REVIEWER_RUNTIMES: readonly string[] = Object.freeze(Object.keys(BUNDLED_RUNTIMES).sort());

export function createRuntimeFactory(pathEnv?: string): (name: string) => ReviewerRuntimePort {
  return (name: string) => {
    const create = Object.hasOwn(BUNDLED_RUNTIMES, name) ? BUNDLED_RUNTIMES[name] : undefined;
    if (create === undefined) throw new Error(`unknown reviewer runtime: ${name}; the bundled runtimes are ${BUNDLED_REVIEWER_RUNTIMES.join(", ")}`);
    return create({ pathEnv });
  };
}

// Whether a runtime supports the caller's model and effort selection. It never
// answers with an alternative: an unsupported selection is refused.
export function configurationSupport(runtime: ReviewerRuntimePort, configuration: CriticConfiguration): ConfigurationSupport {
  try {
    return runtime.checkConfiguration?.(configuration) ??
      { supported: false, detail: `the ${runtime.name} adapter supports no model or effort selection` };
  } catch (error) {
    return { supported: false, detail: `the configuration check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** The same question for a bundled runtime by name. */
export function checkReviewerConfiguration(name: string, configuration: CriticConfiguration): ConfigurationSupport {
  return configurationSupport(createRuntimeFactory()(name), configuration);
}

/** The model and effort a bundled runtime's recorded flags passed, or null for any other runtime. */
export function recordedSelection(name: unknown, flags: readonly string[]): Record<CriticSetting, string[]> | null {
  if (name === "claude") return claudeRecordedSelection(flags);
  if (name === "codex") return codexRecordedSelection(flags);
  return null;
}

// The caller selects the reviewer runtime; TORTURE never chooses one. Only
// the named runtime is constructed and probed, and an unadmitted selection
// is refused, never replaced by another runtime.
export function resolveReviewer({
  name,
  pathEnv = process.env.PATH ?? "",
  runtimeFactory
}: {
  name: string;
  pathEnv?: string;
  runtimeFactory?: (name: string) => ReviewerRuntimePort;
}): RuntimeResolution {
  const factory = runtimeFactory ?? createRuntimeFactory(pathEnv);
  let runtime: ReviewerRuntimePort;
  try {
    runtime = factory(name);
  } catch (error) {
    return {
      ok: false,
      problem: "no-admitted-reviewer",
      probes: [{
        runtime: name,
        binaryPath: null,
        version: null,
        authenticated: "unknown",
        admitted: false,
        warnings: [],
        errors: [String((error as Error).message)]
      }]
    };
  }
  let probe: RuntimeProbe;
  try {
    probe = runtime.probe();
  } catch (error) {
    probe = {
      runtime: name,
      binaryPath: null,
      version: null,
      authenticated: "unknown",
      admitted: false,
      warnings: [],
      errors: [`reviewer probe failed: ${error instanceof Error ? error.message : String(error)}`]
    };
  }
  return probe.admitted ? { ok: true, runtime, probes: [probe] } : { ok: false, problem: "no-admitted-reviewer", probes: [probe] };
}
