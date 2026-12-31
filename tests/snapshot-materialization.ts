// A pinned snapshot can resolve in its source yet be absent from a clone of
// it: Git clones a shallow source through its references, and a fetched commit
// that no reference reaches is left behind. Local synthetic repositories only:
// no network, no critic, no declared check is run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareSubject, runGit } from "../src/prepare-subject.ts";
import type { GitRunner, PrepareSubjectOutcome, PrepareSubjectRequest } from "../src/prepare-subject.ts";
import { review } from "../src/review.ts";
import type { ReviewDependencies, ReviewRequest } from "../src/review-types.ts";

const work = realpathSync(mkdtempSync(path.join(tmpdir(), "torture-materialization-test-")));
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  // Fixed dates give fixed commit ids, so two commits never share a storage directory by chance.
  GIT_AUTHOR_DATE: "2027-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2027-01-01T00:00:00Z" };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(cwd: string, text: string): string {
  writeFileSync(path.join(cwd, "a.txt"), text);
  git(cwd, "add", "a.txt");
  git(cwd, "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", text.trim());
  return git(cwd, "rev-parse", "HEAD");
}
let count = 0;
function directory(name: string): string {
  const dir = path.join(work, `${name}-${++count}`);
  mkdirSync(dir);
  return dir;
}
function repository(): string {
  const dir = directory("source");
  git(dir, "init", "-q", "-b", "main");
  return dir;
}
/** Every path, mode and byte below dir, .git included. */
function fingerprint(dir: string): string {
  const hash = createHash("sha256");
  const walk = (relative: string): void => {
    for (const name of readdirSync(path.join(dir, relative)).sort()) {
      const next = path.join(relative, name);
      const stat = lstatSync(path.join(dir, next));
      hash.update(`${next}\0${stat.mode}\0`);
      if (stat.isDirectory()) walk(next);
      else hash.update(stat.isSymbolicLink() ? readlinkSync(path.join(dir, next)) : readFileSync(path.join(dir, next)));
    }
  };
  walk("");
  return hash.digest("hex");
}
/** Which ids exist in repo, by Git's own answer for each. */
function presence(repo: string, ids: string[]): string[] {
  const r = spawnSync("git", ["cat-file", "--batch-check=%(objectname)"], { cwd: repo, env, input: `${ids.join("\n")}\n`, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trimEnd().split("\n").map((line, index) => {
    if (line === ids[index]) return "present";
    assert.equal(line, `${ids[index]} missing`);
    return "missing";
  });
}

const origin = repository();
const originBase = commit(origin, "earlier\n");
const target = commit(origin, "target\n");
commit(origin, "later\n");
const targetTree = git(origin, "rev-parse", `${target}^{tree}`);

/** A source holding only an unrelated commit at HEAD, or an unborn HEAD, plus the fetched target. */
function fetched(options: { shallow: boolean; unborn?: boolean }): string {
  const dir = repository();
  if (!options.unborn) commit(dir, "unrelated\n");
  git(dir, "fetch", "-q", ...(options.shallow ? ["--depth=1"] : []), `file://${origin}`, target);
  return dir;
}

function prepare(source: string, runner?: GitRunner, request: Partial<PrepareSubjectRequest> = { snapshot: true, candidate: target }): PrepareSubjectOutcome {
  const parent = directory("parent");
  const before = fingerprint(source);
  const outcome = prepareSubject({ source, tempParent: parent, ...request }, runner ? { runGit: runner } : {});
  assert.equal(fingerprint(source), before, "the source is unchanged");
  if (outcome.result.prepared !== true) assert.deepEqual(readdirSync(parent), [], "no partial subject is kept");
  return outcome;
}
function assertExact(outcome: PrepareSubjectOutcome): void {
  assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.candidate, target);
  assert.equal(outcome.result.candidateTree, targetTree);
  assert.equal(git(String(outcome.result.repo), "rev-parse", "HEAD"), target);
  assert.equal(readFileSync(path.join(String(outcome.result.repo), "a.txt"), "utf8"), "target\n");
}
function assertInternal(outcome: PrepareSubjectOutcome, detail: RegExp): void {
  assert.deepEqual([outcome.exitCode, outcome.result.problem], [1, "internal-error"], JSON.stringify(outcome.result));
  assert.match(String(outcome.result.detail), detail);
}
const isDiagnostic = (args: string[]): boolean => args[0] === "cat-file";
const failed: string[] = [];
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL ${name}\n${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Run act in the disposable clone as soon as it exists, before preparation removes it. */
function afterClone(act: (repo: string) => void, checkout?: () => never): GitRunner {
  return (cwd, args, input, context) => {
    if (args[0] === "checkout" && checkout) checkout();
    const output = runGit(cwd, args, input, context);
    if (args[0] === "clone") act(String(args.at(-1)));
    return output;
  };
}
/** Unpack every object, so one commit's storage can be altered alone. */
function loosen(repo: string): void {
  const packs = path.join(repo, ".git/objects/pack");
  const aside = path.join(repo, ".git/aside");
  if (!existsSync(packs) || !readdirSync(packs).length) return;
  renameSync(packs, aside);
  mkdirSync(packs);
  for (const name of readdirSync(aside).filter((entry) => entry.endsWith(".pack"))) {
    const r = spawnSync("git", ["unpack-objects", "-q"], { cwd: repo, env, input: readFileSync(path.join(aside, name)) });
    assert.equal(r.status, 0, String(r.stderr));
  }
  rmSync(aside, { recursive: true, force: true });
}
const fanout = (repo: string, id: string): string => path.join(repo, ".git/objects", id.slice(0, 2));
/** A lookup failure that is not absence, for every user including root: the commit's directory is a symlink loop. */
function blockByLoop(repo: string, id: string): void {
  loosen(repo);
  renameSync(fanout(repo, id), `${fanout(repo, id)}-kept`);
  symlinkSync(id.slice(0, 2), fanout(repo, id));
}
/** The same by permission: the commit's directory sits behind one this user cannot enter. */
function blockByPermission(repo: string, id: string): string {
  loosen(repo);
  const locked = directory("locked");
  renameSync(fanout(repo, id), path.join(locked, "kept"));
  symlinkSync(path.join(locked, "kept"), fanout(repo, id));
  chmodSync(locked, 0o000);
  return locked;
}

try {
  await test("observation: the clone of a shallow source lacks the resolvable commit and tree", () => {
    const source = fetched({ shallow: true });
    const seen: Record<string, string[]> = {};
    prepare(source, afterClone((repo) => {
      seen.source = presence(source, [target, targetTree]);
      seen.clone = presence(repo, [target, targetTree]);
    }));
    assert.deepEqual(seen, { source: ["present", "present"], clone: ["missing", "missing"] });
  });

  await test("an unreachable snapshot in a shallow source is a named, actionable refusal before checkout", () => {
    const { exitCode, result } = prepare(fetched({ shallow: true }), afterClone(() => {}, () => { throw new Error("checkout must not be attempted"); }));
    assert.deepEqual([exitCode, result.exitCode, result.prepared, result.problem], [21, 21, false, "unrepresentable-source-state"], JSON.stringify(result));
    assert.equal(result.originalCandidate, target);
    for (const expected of [target, /shallow/, /source was not changed/i, /new disposable repository/, /without --depth/, /HEAD/]) assert.match(String(result.detail), new RegExp(expected));
    for (const key of ["repo", "temp", "candidate", "candidateTree", "ownership"]) assert.equal(key in result, false, key);
    // State what Git answered, not that the object physically does not exist.
    assert.match(String(result.detail), /Git could not find it/);
  });

  await test("the refusal's own guidance prepares the exact snapshot", () => {
    const source = fetched({ shallow: false, unborn: true });
    git(source, "update-ref", "--no-deref", "HEAD", target);
    assertExact(prepare(source));
  });

  await test("review reports it as exit 24 before any check, critic or receipt", async () => {
    const source = fetched({ shallow: true });
    const outDir = directory("out");
    const checked = path.join(work, "check-ran");
    const never = (name: string) => (): never => { throw new Error(`${name} must not be reached`); };
    const content = "target\n";
    const request: ReviewRequest = {
      source, reviewer: "stub", outDir,
      input: {
        mission: "Check the statement.", acceptanceCriteria: ["a.txt says target"], intentSource: "harness", workerClaims: [],
        checks: [{ command: `node -e "require('fs').writeFileSync(${JSON.stringify(checked).replaceAll('"', "'")}, '')"` }],
        snapshot: {
          repository: "example/synthetic", commit: target, tree: targetTree,
          files: [{ path: "a.txt", commit: target, blob: git(origin, "rev-parse", `${target}:a.txt`), includedContentSha256: createHash("sha256").update(content).digest("hex") }],
          requiredByCriterion: [["a.txt"]],
          claims: [{ speaker: "File", path: "a.txt", line: 1, quote: "target", qualifications: "Text only", criterion: 0 }]
        }
      }
    };
    let doctorCalls = 0;
    const deps: ReviewDependencies = {
      doctor: () => { doctorCalls += 1; return { exitCode: 0, result: { ready: true } }; },
      cycle: never("cycle"), inspectedCycle: never("inspectedCycle"), inspectPacket: never("inspectPacket"),
      acceptScope: never("acceptScope"), handoff: never("handoff")
    };
    // review() prepares under the system temporary directory; give it one that
    // can be inspected afterwards.
    const parent = directory("review-temp");
    const previous = process.env.TMPDIR;
    const before = fingerprint(source);
    process.env.TMPDIR = parent;
    let outcome;
    try {
      outcome = await review(request, deps);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;
    }
    const { result } = outcome;
    assert.deepEqual([outcome.exitCode, result.status, result.problem, result.failedStage], [24, "operational-failure", "unrepresentable-source-state", "preparation"], JSON.stringify(result));
    assert.match(String(result.detail), /new disposable repository/);
    assert.equal(doctorCalls, 1, "the ready doctor stub was reached");
    assert.ok(!result.route && !result.receipt, "no route or receipt");
    const records = readdirSync(outDir, { recursive: true }).map(String);
    assert.ok(records.some((name) => name.endsWith("preparation.json")), "the refusal is recorded");
    assert.deepEqual(records.filter((name) => /receipt|judgment|packet|intent|run/i.test(path.basename(name))), []);
    assert.equal(existsSync(checked), false, "no declared check ran");
    assert.deepEqual(readdirSync(parent), [], "no partial subject is kept");
    assert.equal(fingerprint(source), before, "the source is unchanged");
  });

  await test("a shallow source that reaches the candidate, and a full one with an unrelated HEAD, still prepare exactly", () => {
    for (const reference of ["branch", "tag"]) {
      const reaching = fetched({ shallow: true });
      git(reaching, reference, "reaches", target);
      assertExact(prepare(reaching));
    }
    const atCandidate = fetched({ shallow: true, unborn: true });
    git(atCandidate, "update-ref", "--no-deref", "HEAD", target);
    assertExact(prepare(atCandidate));
    assertExact(prepare(fetched({ shallow: false })));
  });

  await test("source HEAD and candidate problems keep their own names", () => {
    const absent = "1".repeat(40);
    const malformed = fetched({ shallow: true });
    writeFileSync(path.join(malformed, ".git/HEAD"), "garbage\n");
    const detached = fetched({ shallow: true });
    writeFileSync(path.join(detached, ".git/HEAD"), `${absent}\n`);
    const branch = fetched({ shallow: true });
    writeFileSync(path.join(branch, ".git/refs/heads/main"), `${absent}\n`);
    const withoutCandidate = repository();
    commit(withoutCandidate, "unrelated\n");
    for (const [name, source, problem] of [
      ["full, unborn HEAD", fetched({ shallow: false, unborn: true }), "source-head-unavailable"],
      ["shallow, unborn HEAD", fetched({ shallow: true, unborn: true }), "source-head-unavailable"],
      ["malformed HEAD", malformed, "source-not-repository"],
      ["detached HEAD at a missing object", detached, "source-head-unavailable"],
      ["branch HEAD at a missing object", branch, "source-head-unavailable"],
      ["candidate missing from the source", withoutCandidate, "invalid-candidate"]
    ] as const) {
      const outcome = prepare(source);
      assert.deepEqual([outcome.exitCode, outcome.result.problem], [21, problem], name);
    }
  });

  await test("a failed checkout with every object available stays internal-error", () => {
    const shallow = fetched({ shallow: true });
    git(shallow, "branch", "reaches", target);
    for (const source of [fetched({ shallow: false }), shallow]) {
      const seen: string[] = [];
      assertInternal(prepare(source, afterClone((repo) => { seen.push(...presence(repo, [target, targetTree])); }, () => { throw new Error("checkout exploded"); })), /^checkout exploded$/);
      assert.deepEqual(seen, ["present", "present"]);
    }
  });

  // Sources whose clone holds the candidate, so any failure to look it up in
  // the clone is something other than absence. HEAD stays readable.
  function holding(): [string, string][] {
    const full = fetched({ shallow: false });
    const shallow = fetched({ shallow: true });
    git(shallow, "branch", "reaches", target);
    return [["full", full], ["shallow", shallow]].map(([name, source]) => {
      const head = git(source, "rev-parse", "HEAD");
      assert.notEqual(head.slice(0, 2), target.slice(0, 2), "the two commits need separate storage directories");
      return [name, source];
    });
  }

  await test("a corrupt commit in the clone keeps the checkout error", () => {
    for (const [name, source] of holding()) {
      assertInternal(prepare(source, afterClone((repo) => {
        loosen(repo);
        const object = path.join(fanout(repo, target), target.slice(2));
        rmSync(object);
        writeFileSync(object, "not an object");
      })), /^git checkout --quiet --detach/);
      assert.ok(name);
    }
  });

  await test("inaccessible candidate storage beside a readable HEAD keeps the checkout error", () => {
    const problems: string[] = [];
    for (const [name, source] of holding()) {
      const head = git(source, "rev-parse", "HEAD");
      for (const means of ["loop", "permission"]) {
        let locked: string | undefined;
        let seen: string[] = [];
        const outcome = prepare(source, afterClone((repo) => {
          if (means === "loop") blockByLoop(repo, target);
          else locked = blockByPermission(repo, target);
          seen = presence(repo, [head, target]);
        }));
        if (locked !== undefined) chmodSync(locked, 0o700);
        if (means === "permission" && seen[1] === "present") {
          // Root ignores the mode. Say so rather than pass on nothing; the
          // loop case above covers this for every user.
          console.log(`SKIP ${name}: permissions do not restrict this user; the symlink loop case ran`);
          continue;
        }
        assert.deepEqual(seen, ["present", "missing"], "Git reports inaccessible storage as missing");
        if (outcome.result.problem !== "internal-error" || !/^git checkout --quiet --detach/.test(String(outcome.result.detail))) problems.push(`${name}, ${means}: ${outcome.result.problem}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  await test("an unrelated checkout failure is never replaced because the candidate is also unavailable", () => {
    const problems: string[] = [];
    for (const [name, source] of holding()) {
      const outcome = prepare(source, afterClone((repo) => blockByLoop(repo, target), () => { throw new Error("unrelated failure"); }));
      if (outcome.exitCode !== 1 || outcome.result.detail !== "unrelated failure") problems.push(`${name}: ${outcome.result.problem}`);
    }
    assert.deepEqual(problems, []);
  });

  await test("an inconclusive diagnostic keeps the original checkout error", () => {
    const source = fetched({ shallow: true });
    const head = git(source, "rev-parse", "HEAD");
    const answers: [string, () => Buffer][] = [
      ["diagnostic failure", () => { throw new Error("diagnostic exploded"); }],
      ["no answer", () => Buffer.from("")],
      ["truncated answer", () => Buffer.from(`${head}\n`)],
      ["readable control also missing", () => Buffer.from(`${head} missing\n${target} missing\n`)],
      ["another object missing", () => Buffer.from(`${head}\n${"1".repeat(40)} missing\n`)],
      ["ambiguous answer", () => Buffer.from(`${head}\n${target} ambiguous\n`)]
    ];
    for (const [name, answer] of answers) {
      let asked = 0;
      const outcome = prepare(source, (cwd, args, input, context) => {
        if (!isDiagnostic(args)) return runGit(cwd, args, input, context);
        asked += 1;
        return answer();
      });
      assertInternal(outcome, /^git checkout --quiet --detach/);
      assert.equal(asked, 1, name);
    }
  });

  await test("an inconclusive answer about the source keeps the original checkout error", () => {
    const source = fetched({ shallow: true });
    for (const [query, answer] of [["--is-shallow-repository", "false\n"], ["--is-shallow-repository", null], ["rev-list", ""], ["rev-list", `${"1".repeat(40)}\n`], ["rev-list", null]] as const) {
      let asked = 0;
      const outcome = prepare(source, (cwd, args, input, context) => {
        if (!args.includes(query)) return runGit(cwd, args, input, context);
        asked += 1;
        if (answer === null) throw new Error("query exploded");
        return Buffer.from(answer);
      });
      assertInternal(outcome, /^git checkout --quiet --detach/);
      assert.equal(asked, 1, `${query} ${answer}`);
    }
  });

  await test("clone, filesystem and later runner failures stay internal-error without a diagnostic", () => {
    const source = fetched({ shallow: false });
    const exploding = (matches: (args: string[]) => boolean): GitRunner => (cwd, args, input, context) => {
      assert.equal(isDiagnostic(args), false, "a full source is never asked about");
      if (matches(args)) throw new Error("runner exploded");
      return runGit(cwd, args, input, context);
    };
    assertInternal(prepare(source, exploding((args) => args[0] === "clone")), /^runner exploded$/);
    assertInternal(prepare(source, exploding((args) => args.includes("info/exclude"))), /^runner exploded$/);
    assertInternal(prepare(source, exploding((args) => args[0] === "status")), /^runner exploded$/);
    // A regular file where the exclude file's directory belongs.
    assertInternal(prepare(source, (cwd, args, input, context) => {
      const output = runGit(cwd, args, input, context);
      return args.includes("info/exclude") ? Buffer.from("a.txt/exclude\n") : output;
    }), /EEXIST|ENOTDIR/);
  });

  await test("committed and current preparation are unchanged", () => {
    const committed = prepare(origin, undefined, { base: originBase, candidate: target });
    assertExact(committed);
    // The same absence outside snapshot mode is not reclassified.
    assertInternal(prepare(fetched({ shallow: true }), undefined, { base: target, candidate: target }), /^git checkout --quiet --detach/);
    const dirty = repository();
    const head = commit(dirty, "committed\n");
    writeFileSync(path.join(dirty, "a.txt"), "working\n");
    const current = prepare(dirty, undefined, { base: head, current: true });
    assert.equal(current.exitCode, 0, JSON.stringify(current.result));
    assert.equal(readFileSync(path.join(String(current.result.repo), "a.txt"), "utf8"), "working\n");
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (failed.length) {
  console.error(`snapshot materialization: ${failed.length} failed`);
  process.exitCode = 1;
} else {
  console.log("snapshot materialization: PASS");
}
