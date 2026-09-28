import { spawnSync } from "node:child_process";
import { devNull } from "node:os";

export interface GitResult {
  exitStatus: number | null;
  stdout: string;
  stderr: string;
}

// Evidence bytes must not depend on who runs the kernel. Inherited GIT_*
// selectors could retarget every read at another repository, and user or
// system configuration could recolor, reprefix, or externally render the
// diff. The prepare script applies the same rule to its own Git calls; it is
// shipped as a standalone skill file, so the rule is restated here rather
// than imported across that packaging boundary.
function sanitizedGitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = devNull;
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

// Repository-local configuration still applies, so diff output is pinned by
// explicit options: no color, no external renderer or textconv, fixed a/ b/
// prefixes, fixed context and markers, whole-repository paths.
export const EVIDENCE_DIFF_OPTIONS: readonly string[] = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--unified=3",
  "--output-indicator-new=+",
  "--output-indicator-old=-",
  "--output-indicator-context= ",
  `-O${devNull}`
];

// Command-line configuration outranks every configuration file, so these pin
// the diff-shaping keys that have no dedicated command-line option.
const PINNED_CONFIG: readonly string[] = [
  "diff.noprefix=false",
  "diff.mnemonicPrefix=false",
  "diff.renames=true",
  "diff.algorithm=myers",
  "diff.indentHeuristic=true",
  "diff.suppressBlankEmpty=false",
  "core.quotePath=true"
].flatMap((entry) => ["-c", entry]);

export function runGit(args: string[], cwd: string): GitResult {
  const result = spawnSync("git", [...PINNED_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: sanitizedGitEnv()
  });
  return {
    exitStatus: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : ""
  };
}
