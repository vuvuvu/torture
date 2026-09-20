import type { RuntimeProbe } from "../../core/types.ts";
import type { ReviewerRuntimePort } from "../../ports/reviewer-runtime.ts";
import { createClaudeRuntime } from "./claude.ts";
import { createCodexRuntime } from "./codex.ts";

// Priority order for auto-resolution. Adding an agent is an adapter plus one
// entry here (or an explicit --reviewer override) — never a core change.
export const REVIEWER_PRIORITY: readonly string[] = ["codex", "claude"];

export type RuntimeResolution =
  | { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] }
  | { ok: false; problem: "no-admitted-reviewer"; probes: RuntimeProbe[] };

export function createRuntimeFactory(pathEnv?: string): (name: string) => ReviewerRuntimePort {
  return (name: string) => {
    if (name === "codex") return createCodexRuntime({ pathEnv });
    if (name === "claude") return createClaudeRuntime({ pathEnv });
    throw new Error(`unknown reviewer runtime: ${name}`);
  };
}

export function resolveReviewer({
  preference,
  pathEnv = process.env.PATH ?? "",
  runtimeFactory
}: {
  preference?: string;
  pathEnv?: string;
  runtimeFactory?: (name: string) => ReviewerRuntimePort;
} = {}): RuntimeResolution {
  const factory = runtimeFactory ?? createRuntimeFactory(pathEnv);
  const order = preference !== undefined ? [preference] : REVIEWER_PRIORITY;
  const probes: RuntimeProbe[] = [];
  for (const name of order) {
    let runtime: ReviewerRuntimePort;
    try {
      runtime = factory(name);
    } catch (error) {
      probes.push({
        runtime: name,
        binaryPath: null,
        version: null,
        authenticated: "unknown",
        admitted: false,
        warnings: [],
        errors: [String((error as Error).message)]
      });
      continue;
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
    probes.push(probe);
    if (probe.admitted) {
      return { ok: true, runtime, probes };
    }
  }
  return { ok: false, problem: "no-admitted-reviewer", probes };
}
