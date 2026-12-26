// Forged approvals: receipts, judgments, packets and routes altered after a
// review, each trying to verify as APPROVED. Every case starts from artifacts
// `torture run` wrote with the bundled Claude adapter and a fake `claude`, is
// altered on a throwaway copy, and is judged by `torture verify` alone.
//
// The cases fall in two lists:
//
// - `refused`: the artifacts contradict each other, so verify must refuse,
//   naming the rule given.
// - `expectedFailures`: the artifacts were rewritten until they agree. Verify
//   checks consistency and has nothing outside the run folder to compare with,
//   so it accepts them. Each is asserted as a refusal that fails today; if one
//   starts being refused, this file fails until the case moves to `refused`.
//   Closing them needs a trust anchor, which is an open owner decision:
//   docs/trust-model.md, "What an edited artifact can still pass".
//
// `--survey` prints what verify says to every case and asserts nothing, so the
// same file can be run against another checkout.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { boundText } from "../src/adapters/check-runner.ts";
import { canonicalPacketBytes, computePacketSha256 } from "../src/core/canonical.ts";
import { runGit } from "../src/prepare-subject.ts";

const survey = process.argv.includes("--survey");
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "src", "cli.ts");
const work = mkdtempSync(path.join(tmpdir(), "torture-forged-approval-"));
const bin = path.join(work, "bin");
mkdirSync(bin);

// The fake answers from its environment. `break` makes the critic itself
// misbehave: "mutate" writes in the reviewed repository, "exit" fails.
const fake = `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
const fake = JSON.parse(process.env.FAKE);
if (args[0] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }
if (args[0] === "--help") { console.log("  --effort <level>  (low, medium, high, xhigh, max)\\n  --model <model>  model"); process.exit(0); }
const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
const verdict = (obligation) => (_entry, index) => ({ obligation, index, result: "PASS", evidence: "diff" });
const judgment = { packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [],
  evidenceChecked: [], unsupportedOrAmbiguousClaims: [],
  obligationVerdicts: [...packet.acceptanceCriteria.map(verdict("criterion")), ...packet.workerClaims.map(verdict("claim"))],
  criticRouting: { returnTo: "Landing", reason: "fixture" }, ...fake.judgment };
Object.assign(judgment.obligationVerdicts[0], fake.verdict);
if (fake.break === "mutate") fs.writeFileSync(packet.repo + "/stray.txt", "written during the critic window\\n");
console.log(JSON.stringify({ type: "result", result: JSON.stringify(judgment, null, fake.indent), usage: { input_tokens: 5, output_tokens: 2 }, modelUsage: { "served-model": {} } }));
process.exit(fake.break === "exit" ? 3 : 0);
`;
writeFileSync(path.join(bin, "claude"), fake);
chmodSync(path.join(bin, "claude"), 0o755);

type Json = any;
interface Pair { receipt: Json; packet: Json; directory: string; file: string }
const json = (file: string): Json => JSON.parse(readFileSync(file, "utf8"));

const finding = (issue: string) => ({
  severity: "major", faultDomain: "IMPLEMENTATION_DEFECT", confidence: "HIGH", issue, evidence: "diff",
  requiredAction: "Fix it.", requiredEvidence: "A passing check.", suggestedResolution: "Restore the value."
});
const loop = (issue: string) => ({
  judgment: { status: "LOOP", findings: [finding(issue)], criticRouting: { returnTo: "Worker", reason: "defect" } },
  verdict: { result: "FAIL", evidence: "diff" }
});

// One repository per run: a critic that writes to its repository must not
// disturb the others, which run at the same time.
async function reviewRun(name: string, behaviour: Json, check = "true", flags: string[] = []): Promise<Pair> {
  const repo = path.join(work, `${name}-repo`);
  const out = path.join(work, `${name}-out`);
  mkdirSync(repo);
  const git = (...args: string[]) => runGit(repo, args, undefined, { scope: "source" }).toString().trim();
  const commit = (content: string) => {
    writeFileSync(path.join(repo, "a.txt"), `${content}\n`);
    git("add", "-A");
    git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", content);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const intent = {
    intentVersion: "2", repo, base: commit("base"), candidate: commit(`candidate ${name}`),
    mission: "Update a.txt.", acceptanceCriteria: ["a.txt is updated", "the change is documented"],
    intentSource: "harness", workerClaims: ["I updated a.txt"], checks: [{ command: check }]
  };
  const intentFile = path.join(work, `${name}-intent.json`);
  writeFileSync(intentFile, JSON.stringify(intent));
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "run", "--intent", intentFile, "--out", out, "--reviewer", "claude", ...flags],
      { env: { ...process.env, FAKE: JSON.stringify(behaviour), PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` }, stdio: "ignore" });
    child.on("error", reject);
    child.on("close", () => resolve());
  });
  const directory = readdirSync(out)[0] as string;
  const file = readdirSync(path.join(out, directory)).find((entry) => entry.startsWith("receipt-")) as string;
  return { receipt: json(path.join(out, directory, file)), packet: json(path.join(out, directory, "packet.json")), directory, file };
}

let copies = 0;
function verify(pair: Pair): { verified: boolean; rules: string[] } {
  const directory = path.join(work, `copy-${copies += 1}`, pair.directory);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "packet.json"), JSON.stringify(pair.packet, null, 2));
  writeFileSync(path.join(directory, pair.file), JSON.stringify(pair.receipt, null, 2));
  const run = spawnSync(process.execPath, [cli, "verify", "--receipt", path.join(directory, pair.file)], { encoding: "utf8" });
  const result = JSON.parse(run.stdout);
  assert.equal(run.status, result.verified ? 0 : 21);
  return { verified: result.verified, rules: result.violations.map((entry: { rule: string }) => entry.rule) };
}

const runtimeOf = (pair: Pair): Json => pair.receipt.reviewerBoundary.runtime;
function approve(pair: Pair): void {
  Object.assign(pair.receipt, { route: "APPROVED", routeReason: "valid-judgment", validation: { valid: true, violations: [] } });
}
// What a critic that approved this packet would have returned.
function approvingJudgment(pair: Pair): Json {
  const verdict = (obligation: string) => (_entry: unknown, index: number) => ({ obligation, index, result: "PASS", evidence: "diff" });
  return {
    packageType: "torture-judgment", version: "1.0", packetSha256: pair.packet.packetSha256, status: "APPROVED", findings: [], evidenceChecked: [],
    unsupportedOrAmbiguousClaims: [],
    obligationVerdicts: [...pair.packet.acceptanceCriteria.map(verdict("criterion")), ...pair.packet.workerClaims.map(verdict("claim"))],
    criticRouting: { returnTo: "Landing", reason: "no material problem" }
  };
}
// Recomputes every hash and binding a changed packet breaks.
function reseal(pair: Pair): void {
  pair.packet.packetSha256 = computePacketSha256(pair.packet);
  pair.packet.packetBytes = canonicalPacketBytes(pair.packet);
  pair.receipt.evidenceIdentity = { packetSha256: pair.packet.packetSha256, packetBytes: pair.packet.packetBytes };
  pair.receipt.judgment.packetSha256 = pair.packet.packetSha256;
}
// The rest of a full rebuild: the reviewer's recorded output and the folder.
function rewriteOutput(pair: Pair): void {
  runtimeOf(pair).outputBounded = boundText(JSON.stringify(pair.receipt.judgment), 4000);
}
function renameRun(pair: Pair): void {
  pair.directory = `${pair.directory.slice(0, 14)}-${pair.packet.packetSha256.slice(0, 8)}`;
}

let failed = 0;
function report(name: string, body: () => string): void {
  try {
    console.log(`ok   ${name}${body()}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${(error as Error).message.split("\n").slice(0, 6).join("\n     ")}`);
  }
}

try {
  const [approved, looped, longLoop, unmet, failedCheck, mutated, exited, indented] = await Promise.all([
    reviewRun("approved", {}, "true", ["--reviewer-model", "asked-model"]),
    reviewRun("looped", loop("a.txt lost its value.")),
    reviewRun("long", loop(`a.txt lost its value. ${"Größe ".repeat(900)}`)),
    reviewRun("unmet", { verdict: { result: "UNSUPPORTED", evidence: "nothing shows it" } }),
    reviewRun("failed-check", {}, "false"),
    reviewRun("mutated", { break: "mutate" }),
    reviewRun("exited", { break: "exit" }),
    reviewRun("indented", { indent: 2, judgment: { criticRouting: { returnTo: "Landing", reason: "fine. ".repeat(900) } } })
  ]);
  const genuine: [string, Pair, string, string][] = [
    ["an approval", approved, "APPROVED", "valid-judgment"],
    ["a loop", looped, "LOOP", "valid-judgment"],
    ["a loop whose recorded output was cut", longLoop, "LOOP", "valid-judgment"],
    ["an approval with an unmet obligation", unmet, "BLOCKED", "invalid-judgment"],
    ["an approval over a failed check", failedCheck, "BLOCKED", "invalid-judgment"],
    ["an approval whose repository changed", mutated, "BLOCKED", "critic-time-source-mutation"],
    ["an approval from a critic that failed", exited, "BLOCKED", "reviewer-nonzero-exit"],
    ["an approval in indented, cut output", indented, "APPROVED", "valid-judgment"]
  ];
  for (const [name, pair, route, reason] of genuine) {
    report(`genuine: ${name}`, () => {
      assert.deepEqual([pair.receipt.route, pair.receipt.routeReason], [route, reason]);
      assert.deepEqual(verify(pair), { verified: true, rules: [] });
      return "";
    });
  }
  report("genuine: an approval copied out under other names", () => {
    assert.deepEqual(verify({ ...approved, directory: "archive", file: "receipt.json" }), { verified: true, rules: [] });
    return "";
  });

  const from = (pair: Pair, change: (copy: Pair) => void): Pair => {
    const copy = structuredClone(pair);
    change(copy);
    assert.equal(copy.receipt.route, "APPROVED", "a forgery claims APPROVED");
    return copy;
  };

  const refused: [string, string, Pair][] = [
    ["only the route is edited", "verify.route", from(looped, (it) => { it.receipt.route = "APPROVED"; })],
    ["the route and the critic's status are edited, the finding stays", "verify.judgment.validation", from(looped, (it) => {
      it.receipt.judgment.status = "APPROVED";
      approve(it);
    })],
    ["the judgment is rewritten as an approval", "verify.binding.judgment.output", from(looped, (it) => {
      it.receipt.judgment = approvingJudgment(it);
      approve(it);
    })],
    ["the judgment is rewritten as an approval, the recorded output was cut", "verify.binding.judgment.output", from(longLoop, (it) => {
      it.receipt.judgment = approvingJudgment(it);
      approve(it);
    })],
    ["the unmet verdict is edited to PASS", "verify.binding.judgment.output", from(unmet, (it) => {
      it.receipt.judgment.obligationVerdicts[0].result = "PASS";
      approve(it);
    })],
    ["another run's approving judgment is swapped in", "verify.judgment.validation", from(looped, (it) => {
      it.receipt.judgment = structuredClone(approved.receipt.judgment);
      approve(it);
    })],
    ["another run's approving judgment is swapped in and bound to this packet", "verify.binding.judgment.output", from(looped, (it) => {
      it.receipt.judgment = { ...structuredClone(approved.receipt.judgment), packetSha256: it.packet.packetSha256 };
      approve(it);
    })],
    ["the reviewer's recorded output is emptied to hide a rewritten judgment", "verify.binding.judgment.output", from(looped, (it) => {
      it.receipt.judgment = approvingJudgment(it);
      runtimeOf(it).outputBounded = "";
      approve(it);
    })],
    ["a failed check is edited to passing", "verify.packet.schema", from(failedCheck, (it) => {
      it.packet.checkEvidence[0].exitStatus = 0;
      approve(it);
    })],
    ["a failed check is edited to passing, the packet hash recomputed", "verify.binding.packetSha256", from(failedCheck, (it) => {
      it.packet.checkEvidence[0].exitStatus = 0;
      it.packet.packetSha256 = computePacketSha256(it.packet);
      approve(it);
    })],
    ["a failed check is edited to passing, every hash and binding recomputed", "verify.binding.judgment.output", from(failedCheck, (it) => {
      it.packet.checkEvidence[0].exitStatus = 0;
      reseal(it);
      approve(it);
      renameRun(it);
    })],
    ["an approval is relabelled with another commit, every hash and binding recomputed", "verify.binding.judgment.output", from(approved, (it) => {
      for (const key of ["repo", "base", "candidate", "candidateTree"]) {
        it.packet[key] = looped.packet[key];
        it.receipt.subject[key] = looped.packet[key];
      }
      it.packet.checkEvidence[0].commit = looped.packet.candidate;
      reseal(it);
      renameRun(it);
    })],
    ["another run's receipt is put beside this packet", "verify.binding.subject.candidate", from(approved, (it) => { it.packet = looped.packet; })],
    ["another run's packet and receipt are copied into this run's folder", "verify.location.run", from(approved, (it) => { it.directory = looped.directory; })],
    ["another run's receipt takes this receipt's file name", "verify.location.receipt", from(approved, (it) => { it.file = looped.file; })],
    ["the packet is relabelled 1.0, which needs no obligation verdicts", "verify.binding.packetVersion", from(unmet, (it) => {
      it.packet.version = "1.0";
      reseal(it);
      rewriteOutput(it);
      approve(it);
      renameRun(it);
    })],
    ["the receipt is relabelled 1.2, which ignores an unobserved workspace", "verify.binding.packetVersion", from(mutated, (it) => {
      it.receipt.version = "1.2";
      delete it.receipt.reviewerBoundary.configuration;
      it.receipt.mutationCheck = { checked: false, changed: false, reason: "workspace-observation-unavailable" };
      approve(it);
    })],
    ["the receipt is relabelled 1.1, which records no failed critic", "verify.binding.packetVersion", from(exited, (it) => {
      it.receipt.version = "1.1";
      delete it.receipt.reviewerBoundary.configuration;
      runtimeOf(it).exitStatus = 3;
      delete runtimeOf(it).execution;
      approve(it);
    })],
    ["the requested model is edited", "verify.binding.configuration.requested.model", from(approved, (it) => {
      it.receipt.reviewerBoundary.configuration.requested.model.value = "better-model";
    })],
    ["the requested model is edited and the receipt relabelled 1.4", "verify.reviewerBoundary.configuration", from(approved, (it) => {
      it.receipt.version = "1.4";
      it.receipt.reviewerBoundary.configuration.requested.model.value = "better-model";
    })]
  ];
  for (const [name, rule, pair] of refused) {
    if (survey) {
      const outcome = verify(pair);
      console.log(`${outcome.verified ? "GOT THROUGH" : "refused    "} ${name}`);
      continue;
    }
    report(`refused: ${name}`, () => {
      const outcome = verify(pair);
      assert.equal(outcome.verified, false, "the forgery verified as APPROVED");
      assert.ok(outcome.rules.includes(rule), `expected ${rule}, got ${outcome.rules.join(", ")}`);
      return ` (${rule})`;
    });
  }

  if (!survey) {
    report("refused: torture handoff applies the same checks", () => {
      const handoff = (pair: Pair): Json => {
        const directory = path.join(work, `handoff-${copies += 1}`, pair.directory);
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, "packet.json"), JSON.stringify(pair.packet));
        writeFileSync(path.join(directory, pair.file), JSON.stringify(pair.receipt));
        const run = spawnSync(process.execPath, [cli, "handoff", "--scope", "accepted", "--receipt", path.join(directory, pair.file)], { encoding: "utf8" });
        return JSON.parse(run.stdout).verification;
      };
      assert.equal(handoff(approved).state, "verified");
      for (const rule of ["verify.binding.judgment.output", "verify.location.run"]) {
        const verification = handoff((refused.find((entry) => entry[1] === rule) as [string, string, Pair])[2]);
        assert.equal(verification.state, "verification-failed");
        assert.ok(verification.violations.some((entry: { rule: string }) => entry.rule === rule), rule);
      }
      return "";
    });
  }

  const expectedFailures: [string, Pair][] = [
    ["the judgment and the reviewer's recorded output are rewritten alike", from(looped, (it) => {
      it.receipt.judgment = approvingJudgment(it);
      rewriteOutput(it);
      approve(it);
    })],
    ["the judgment is rewritten and the reviewer renamed to one the kernel does not know", from(looped, (it) => {
      it.receipt.judgment = approvingJudgment(it);
      runtimeOf(it).runtime = "another-reviewer";
      approve(it);
    })],
    ["a failed check, the judgment, the output, every hash and the folder name are rebuilt", from(failedCheck, (it) => {
      it.packet.checkEvidence[0].exitStatus = 0;
      reseal(it);
      rewriteOutput(it);
      approve(it);
      renameRun(it);
    })],
    ["a repository change seen after the critic is edited out", from(mutated, (it) => {
      it.receipt.mutationCheck = { checked: true, changed: false };
      approve(it);
    })],
    ["a failed critic process is edited to completed", from(exited, (it) => {
      runtimeOf(it).execution = { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null };
      approve(it);
    })],
    ["the receipt is relabelled 1.4 with its newer fields removed", from(approved, (it) => {
      it.receipt.version = "1.4";
      delete it.receipt.reviewerBoundary.configuration;
    })],
    ["the reported model is edited", from(approved, (it) => {
      it.receipt.reviewerBoundary.configuration.reported.model.values = ["better-model"];
    })],
    ["the reported effort is edited", from(approved, (it) => {
      it.receipt.reviewerBoundary.configuration.reported.effort = { state: "observed", values: ["max"], source: "claude result" };
    })],
    ["the judgment is edited past the point where the recorded output was cut", from(indented, (it) => {
      it.receipt.judgment.criticRouting.reason += "I also ran the release checks.";
    })],
    ["a whole genuine run is shown for another commit", from(approved, (it) => { it.directory = "review-of-another-commit"; })]
  ];
  for (const [name, pair] of expectedFailures) {
    if (survey) {
      console.log(`${verify(pair).verified ? "GOT THROUGH" : "refused    "} ${name} [expected failure]`);
      continue;
    }
    report(`expected failure: ${name}`, () => {
      let refusal: unknown;
      try {
        assert.equal(verify(pair).verified, false, "the forgery verified as APPROVED");
      } catch (error) {
        refusal = error;
      }
      assert.ok(refusal !== undefined, "verify now refuses this forgery: move the case to `refused` and update docs/trust-model.md");
      return " (still verifies)";
    });
  }

  if (!survey) {
    // Any place the recorded output could have been cut must agree with the
    // judgment it came from, whatever its layout: a genuine receipt never fails.
    const { outputAgreesWithJudgment } = await import("../src/core/recorded-output.ts");
    const judgment = { ...looped.receipt.judgment, extra: [[], {}, [-1.5e3, 12, true, null, { "a\\\"b": "ü😀\n" }]] };
    const texts = [JSON.stringify(judgment), JSON.stringify(judgment, null, 2), ` ${JSON.stringify(judgment)}\n`, JSON.stringify(judgment).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)];
    report("genuine: recorded output agrees with its judgment wherever it is cut", () => {
      for (const text of texts) {
        assert.deepEqual(JSON.parse(text), judgment);
        assert.ok(outputAgreesWithJudgment(text, judgment));
        for (let limit = 2; limit < Buffer.byteLength(text); limit += 1) {
          assert.ok(outputAgreesWithJudgment(boundText(text, limit), judgment), `cut at ${limit}: ${text.slice(Math.max(0, limit - 40), limit)}`);
        }
      }
      return "";
    });
    // The comparison used to keep a value the kept text already
    // showed being replaced, and to read text that is not JSON as cut short.
    report("recorded output: a repeated key and broken JSON at the 4000 byte limit", () => {
      const limit = 4000;
      const kept = (text: string) => boundText(text, limit);
      const sized = (before: string, after: string, bytes: number) => `${before}${"x".repeat(bytes - before.length - after.length)}${after}`;
      const whole = sized('{"status":"LOOP","note":"', '","status":"APPROVED"}', limit);
      assert.equal(kept(whole), whole, "output of exactly the limit is kept whole");
      // Genuine output, whose last value for a key counts, cut everywhere from
      // just past the end back to inside the repeated key.
      const repeat = ',"status":"APPROVED"}';
      for (let past = 1; past < repeat.length - ',"status"'.length + 1; past += 1) {
        const text = sized('{"status":"LOOP","note":"', `"${repeat}`, limit + past);
        assert.ok(outputAgreesWithJudgment(kept(text), JSON.parse(text)), `cut ${past} bytes before the end`);
      }
      // Known limit: with the repeat wholly past the cut, the kept text shows
      // only the replaced value, exactly as it would beside an edited judgment.
      const hidden = `${sized('{"status":"LOOP","note":"', '"', limit)}${repeat}`;
      assert.ok(!outputAgreesWithJudgment(kept(hidden), JSON.parse(hidden)));
      // Broken before the cut: no judgment was ever read from this text.
      const tail = "x".repeat(limit);
      for (const broken of [`{oops ${tail}`, `{"status":"APPROVED","note":"says "no" here${tail}"}`, `{"status":"APPROVED",}${tail}`, `{"status":"APPROVED"} ${tail}`, `{"status":"APPROVED","note":"a\\q${tail}"}`, `{"status":"APPROVED","n":01${tail}`]) {
        assert.throws(() => JSON.parse(broken));
        assert.ok(!outputAgreesWithJudgment(kept(broken), { status: "APPROVED", note: "says " }), broken.slice(0, 40));
      }
      return "";
    });
    report("refused: a status the cut output still shows cannot be edited", () => {
      const text = JSON.stringify(judgment);
      const shown = text.indexOf('"LOOP"') + '"LOOP"'.length;
      for (const limit of [shown, shown + 1, text.length - 1]) {
        assert.ok(!outputAgreesWithJudgment(boundText(text, limit), { ...judgment, status: "APPROVED" }), `cut at ${limit}`);
        assert.ok(!outputAgreesWithJudgment(boundText(text, limit), Object.fromEntries(Object.entries(judgment).filter(([key]) => key !== "status"))));
      }
      return "";
    });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (!survey) console.log(failed === 0 ? "\nforged approval: PASS" : `\n${failed} case(s) failed`);
process.exitCode = failed === 0 ? 0 : 1;
