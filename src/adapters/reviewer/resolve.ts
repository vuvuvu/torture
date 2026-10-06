import type { RuntimeProbe } from "../../core/types.ts";
import type { ReviewerRuntimePort } from "../../ports/reviewer-runtime.ts";
import { createClaudeRuntime } from "./claude.ts";
import { createCodexRuntime } from "./codex.ts";

export type RuntimeResolution =
  | { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] }
  | { ok: false; problem: "no-admitted-reviewer"; probes: RuntimeProbe[] };

// Adding an agent is an adapter plus one entry here, never a core change.
export function createRuntimeFactory(pathEnv?: string): (name: string) => ReviewerRuntimePort {
  return (name: string) => {
    if (name === "codex") return createCodexRuntime({ pathEnv });
    if (name === "claude") return createClaudeRuntime({ pathEnv });
    throw new Error(`unknown reviewer runtime: ${name}`);
  };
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
