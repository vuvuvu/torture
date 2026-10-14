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
// diff. prepare-subject builds the review subject under this same rule, so
// the subject it reports clean is the one the kernel observes clean.
export function sanitizedGitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = devNull;
  // Git otherwise reads $XDG_CONFIG_HOME/git/attributes even with global
  // config disabled and attributes sourced from the empty tree. Pin this
  // for both subject construction and kernel reads, not source inspection.
  env.GIT_CONFIG_COUNT = "1";
  env.GIT_CONFIG_KEY_0 = "core.attributesFile";
  env.GIT_CONFIG_VALUE_0 = devNull;
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

// Repository-local configuration still applies, so diff output is pinned by
// explicit options: no color, no external renderer or textconv, fixed a/ b/
// prefixes, fixed markers, whole-repository paths. The context width is pinned
// where the patch is read, because --unified implies --patch and would append
// the whole patch to --stat output.
export const EVIDENCE_DIFF_OPTIONS: readonly string[] = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--src-prefix=a/",
  "--dst-prefix=b/",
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
  "core.quotePath=true",
  "core.autocrlf=false"
].flatMap((entry) => ["-c", entry]);

// The candidate is under review, so its own .gitattributes must not shape the
// evidence: `-diff` would hide code as "Binary files differ" and eol or ident
// attributes would rewrite checked-out bytes. Attributes are read from the
// empty tree instead of the worktree or candidate. Git without --attr-source
// (before 2.42) rejects the option, which fails the cycle closed.
export const EMPTY_TREE = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"
} as const;
const objectFormats = new Map<string, keyof typeof EMPTY_TREE>();

function attrSourceOption(cwd: string): string[] {
  let format = objectFormats.get(cwd);
  if (format === undefined) {
    const probe = spawnSync("git", ["rev-parse", "--show-object-format"], { cwd, encoding: "utf8", env: sanitizedGitEnv() });
    format = probe.status === 0 && probe.stdout.trim() === "sha256" ? "sha256" : "sha1";
    if (probe.status === 0) objectFormats.set(cwd, format);
  }
  return [`--attr-source=${EMPTY_TREE[format]}`];
}

export function runGit(args: string[], cwd: string, extraEnv: Record<string, string> = {}): GitResult {
  const result = spawnSync("git", [...attrSourceOption(cwd), ...PINNED_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...sanitizedGitEnv(), ...extraEnv }
  });
  return {
    exitStatus: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : ""
  };
}
