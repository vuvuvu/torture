// Critic model and effort selection, receipt 1.6 provenance and the claims a
// judgment leaves unestablished. The bundled adapters run for real against
// fake `claude` and `codex` executables that log every call; nothing here
// reaches a provider. The fakes imitate behaviour measured on Claude Code
// 2.1.357 and codex 0.179.0/0.180.0 (docs/reviewer-setup.md "Model and
// effort"); they do not show what a real provider serves.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeReportedConfiguration, createClaudeRuntime } from "../src/adapters/reviewer/claude.ts";
import { createCodexRuntime } from "../src/adapters/reviewer/codex.ts";
import { checkReviewerConfiguration, configurationSupport } from "../src/adapters/reviewer/resolve.ts";
import { claimView } from "../src/core/claim-view.ts";
import { compareSetting, configurationViolations, recordConfiguration } from "../src/core/critic-configuration.ts";
import type { CriticConfiguration, ReviewPacket, ReviewReceipt } from "../src/core/types.ts";
import type { CriticRequest, ReviewerRuntimePort } from "../src/ports/reviewer-runtime.ts";
import { runGit } from "../src/prepare-subject.ts";
import { review } from "../src/review.ts";
import { parseReviewArgs, renderHuman } from "../src/review-cli.ts";
import type { PacketInspectionRequest, ReviewDependencies, ReviewRequest } from "../src/review-types.ts";
import { verifyReceipt } from "../src/verify.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "src", "cli.ts");
const work = mkdtempSync(path.join(tmpdir(), "torture-critic-configuration-"));
const source = path.join(work, "source");
const outDir = path.join(work, "artifacts");
const bin = path.join(work, "bin");
const callLog = path.join(work, "calls.jsonl");
const checkMarker = path.join(work, "check-ran");
for (const dir of [source, bin, outDir]) mkdirSync(dir);
const json = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const git = (...args: string[]) => runGit(source, args, undefined, { scope: "source" }).toString().trim();
const commit = (message: string) => {
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", message);
  return git("rev-parse", "HEAD");
};
git("init", "-q");
writeFileSync(path.join(source, "a.txt"), "base\n");
const base = commit("base");
writeFileSync(path.join(source, "a.txt"), "candidate\n");
const candidate = commit("candidate");

const input = {
  mission: "Update a.txt to the candidate content.",
  acceptanceCriteria: ["a.txt contains candidate", "the change is documented"],
  intentSource: "harness", workerClaims: ["I changed a.txt to candidate"],
  checks: [{ command: `touch '${checkMarker}'` }]
};
const intentFile = path.join(work, "intent.json");
writeFileSync(intentFile, JSON.stringify({ ...input, intentVersion: "2", repo: source, base, candidate }));

// One fake for both names. FAKE holds its behaviour as JSON.
const fake = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const name = path.basename(process.argv[1]), args = process.argv.slice(2);
const fake = JSON.parse(process.env.FAKE || "{}");
if (args[0] === "--version") { console.log("9.9.9 (fake)"); process.exit(0); }
if (args[0] === "auth") { console.log('{"loggedIn":true}'); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
if (args[0] === "--help") { console.log(fake.help ?? "  --effort <level>  Effort level\\n                    (low, medium, high, xhigh, max)\\n  --model <model>  model"); process.exit(0); }
if (args[0] === "debug") { if (fake.noCatalog) process.exit(2);
  process.stdout.write(JSON.stringify({ models: [{ slug: "listed-model", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] }], padding: "x".repeat(2 * 1024 * 1024) }), () => process.exit(0)); return; }
fs.appendFileSync(${JSON.stringify(callLog)}, JSON.stringify({ name, args }) + "\\n");
const packet = JSON.parse(fs.readFileSync("packet.json", "utf8"));
const verdict = (obligation) => (_entry, index) => ({ obligation, index, result: "PASS", evidence: "diff" });
const judgment = { packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "APPROVED", findings: [],
  evidenceChecked: packet.checkEvidence.map((entry) => ({ label: entry.command, result: "PASS", notes: "exit 0" })),
  unsupportedOrAmbiguousClaims: [],
  obligationVerdicts: [...packet.acceptanceCriteria.map(verdict("criterion")), ...packet.workerClaims.map(verdict("claim"))],
  criticRouting: { returnTo: "Landing", reason: "fixture" }, ...fake.judgment };
for (const [index, change] of Object.entries(fake.verdicts ?? {})) Object.assign(judgment.obligationVerdicts[index], change);
if (name === "codex") {
  if (!fake.exit) fs.writeFileSync(args[args.indexOf("--output-last-message") + 1], JSON.stringify(judgment));
  console.log('{"type":"thread.started","thread_id":"t"}\\n{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":2}}');
} else {
  console.log(JSON.stringify({ type: "result", is_error: Boolean(fake.exit), result: fake.exit ? "failed" : JSON.stringify(judgment), usage: { input_tokens: 5, output_tokens: 2 },
    ...(fake.models === null ? {} : { modelUsage: Object.fromEntries((fake.models ?? ["runtime-default-model"]).map((model) => [model, { inputTokens: 5 }])) }) }));
}
process.exit(fake.exit ?? 0);
`;
for (const name of ["claude", "codex"]) {
  writeFileSync(path.join(bin, name), fake);
  chmodSync(path.join(bin, name), 0o755);
}
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
delete process.env.CLAUDE_CODE_EFFORT_LEVEL;

const calls = (): { name: string; args: string[] }[] =>
  existsSync(callLog) ? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
function reset(behaviour: Record<string, unknown> = {}): void {
  rmSync(callLog, { force: true });
  rmSync(checkMarker, { force: true });
  process.env.FAKE = JSON.stringify(behaviour);
}
function torture(args: string[], env: Record<string, string> = {}): { status: number | null; result: any; stderr: string } {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  let result: unknown;
  try { result = JSON.parse(run.stdout); } catch { result = undefined; }
  return { status: run.status, result, stderr: run.stderr };
}
const live = (reviewer: string, ...args: string[]) => ["run", "--intent", intentFile, "--out", outDir, "--reviewer", reviewer, ...args];
const configurationOf = (result: any): any => result.receipt.reviewerBoundary.configuration;
const occurrences = (args: string[], value: string) => args.slice(0, -1).filter((entry) => entry === value).length;

const request: ReviewRequest = { source, base, reviewer: "claude", input, outDir };
const accept: ReviewDependencies = { acceptScope: () => true };
const echo = (shown: PacketInspectionRequest) => ({ challenge: shown.challenge, packetSha256: shown.packetSha256 });

let completed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body(); completed += 1; console.log(`ok ${completed} - ${name}`);
}

try {
  await test("without a selection the invocations are exactly the established ones", () => {
    const critic: CriticRequest = { scratchDir: "/s", packetPath: "/s/packet.json", schemaPath: "/s/schema.json", schemaContent: "{}", outputPath: "/s/out.json", promptText: "PROMPT", timeoutMs: 1 };
    const flags = (runtime: ReviewerRuntimePort, configuration?: CriticConfiguration) => {
      const invocation = runtime.buildInvocation(configuration === undefined ? critic : { ...critic, configuration });
      assert.equal(invocation.promptArgIndex, invocation.args.length - 1);
      return invocation.args.slice(0, invocation.promptArgIndex);
    };
    const claudeDefault = ["--print", "--output-format", "json", "--permission-mode", "plan", "--no-session-persistence", "--restricted", "--tools", "Read,Glob,Grep", "--disable-slash-commands", "--disallowedTools", "WebSearch", "--strict-mcp-config", "--json-schema", "{}"];
    const codexDefault = ["exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--json", "--sandbox", "read-only", "--cd", "/s", "--output-schema", "/s/schema.json", "--output-last-message", "/s/out.json"];
    const claude = createClaudeRuntime(), codex = createCodexRuntime();
    assert.deepEqual(flags(claude), claudeDefault);
    assert.deepEqual(flags(codex), codexDefault);
    // A selection only inserts its own arguments; every safeguard stays.
    assert.deepEqual(flags(claude, { model: "m-1", effort: "high" }), [...claudeDefault.slice(0, 13), "--model", "m-1", "--effort", "high", ...claudeDefault.slice(13)]);
    assert.deepEqual(flags(codex, { model: "m-1", effort: "high" }), [...codexDefault.slice(0, 7), "--model", "m-1", "--config", 'model_reasoning_effort="high"', ...codexDefault.slice(7)]);
    assert.deepEqual(flags(claude, { effort: "low" }), [...claudeDefault.slice(0, 13), "--effort", "low", ...claudeDefault.slice(13)]);
    assert.deepEqual(flags(codex, { model: "m-1" }), [...codexDefault.slice(0, 7), "--model", "m-1", ...codexDefault.slice(7)]);
  });

  await test("torture run: the requested model and effort reach one real invocation, for each runtime", () => {
    for (const [reviewer, effortArgument] of [["claude", "high"], ["codex", 'model_reasoning_effort="high"']] as const) {
      reset({ models: ["listed-model"] });
      const { status, result } = torture(live(reviewer, "--reviewer-model", "listed-model", "--reviewer-effort", "high"));
      assert.equal(status, 0, JSON.stringify(result));
      const made = calls();
      assert.deepEqual(made.map((call) => call.name), [reviewer]);
      assert.equal(occurrences(made[0]!.args, "--model"), 1);
      assert.equal(made[0]!.args[made[0]!.args.indexOf("--model") + 1], "listed-model");
      assert.equal(occurrences(made[0]!.args, effortArgument), 1);
      const { receipt } = result;
      assert.equal(receipt.version, "1.6");
      assert.deepEqual(receipt.reviewerBoundary.runtime.invocationFlags, made[0]!.args.slice(0, -1));
      assert.deepEqual(configurationOf(result).requested, { model: { state: "requested", value: "listed-model" }, effort: { state: "requested", value: "high" } });
      // Claude names the model it recorded and never the effort; codex names
      // neither. Neither gap is filled from the request.
      assert.deepEqual(configurationOf(result).reported.model, reviewer === "claude"
        ? { state: "observed", values: ["listed-model"], source: "claude result modelUsage" }
        : { state: "unknown", reason: "codex exec events do not report the model used" });
      assert.equal(configurationOf(result).reported.effort.state, "unknown");
      assert.deepEqual(json(result.receiptPath), receipt);
      assert.equal(torture(["verify", "--receipt", result.receiptPath]).status, 0);
    }
  });

  await test("torture run: an omitted selection is recorded as omitted, beside what the runtime reported", () => {
    for (const reviewer of ["claude", "codex"]) {
      reset();
      const { status, result } = torture(live(reviewer));
      assert.equal(status, 0);
      assert.equal(calls().length, 1);
      assert.doesNotMatch(calls()[0]!.args.slice(0, -1).join(" "), /--model|--effort|reasoning_effort/);
      assert.deepEqual(configurationOf(result).requested, { model: { state: "omitted" }, effort: { state: "omitted" } });
      assert.equal(configurationOf(result).reported.model.state, reviewer === "claude" ? "observed" : "unknown");
    }
  });

  await test("malformed selections are usage errors, with no check and no call", () => {
    for (const bad of [
      ["--reviewer-model", "--dangerously-skip-permissions"], ["--reviewer-model", ""], ["--reviewer-model"], ["--reviewer-model", "a b"], ["--reviewer-model", "a\nb"],
      ["--reviewer-model", 'a"b'], ["--reviewer-model", "x".repeat(257)], ["--reviewer-effort", "High"], ["--reviewer-effort", 'high"\nx="'], ["--reviewer-effort", "-c"],
      ["--reviewer-model", "a", "--reviewer-model", "b"]
    ]) {
      reset();
      assert.equal(torture(live("claude", ...bad)).status, 64, JSON.stringify(bad));
      assert.equal(parseReviewArgs(["--base", "main", "--reviewer", "claude", ...bad]).ok, false, JSON.stringify(bad));
      assert.deepEqual(calls(), []);
      assert.equal(existsSync(checkMarker), false);
    }
    for (const model of ["opus", "family-5.6", "family[1m]", "provider/model:tag", "arn:aws:bedrock:us-east-1:1:inference-profile/x.y-v1:0", "name@20260101"]) {
      assert.deepEqual(configurationViolations({ model }), [], model);
    }
  });

  await test("unsupported selections stop before checks and the critic, and nothing is substituted", () => {
    const cases: [string, string[], RegExp, Record<string, unknown>?, Record<string, string>?][] = [
      // Claude Code warns about this and runs with its default effort.
      ["claude", ["--reviewer-effort", "bogus"], /"bogus" is not one TORTURE forwards to claude/],
      // This variable replaces --effort without a message.
      ["claude", ["--reviewer-effort", "high"], /CLAUDE_CODE_EFFORT_LEVEL is set and would replace/, {}, { CLAUDE_CODE_EFFORT_LEVEL: "low" }],
      ["claude", ["--reviewer-model", "m", "--reviewer-effort", "high"], /does not list --effort in its help/, { help: "  --model <model>" }],
      // An older CLI without this level would run with its default instead.
      ["claude", ["--reviewer-effort", "xhigh"], /does not list effort xhigh in its help/, { help: "  --effort <level>  Effort level (low, medium, high)\n  --other  xhigh" }],
      // Codex sends this one as xhigh, with delegation to further agents.
      ["codex", ["--reviewer-effort", "ultra"], /"ultra" is not one TORTURE forwards to codex/],
      ["codex", ["--reviewer-model", "listed-model", "--reviewer-effort", "max"], /lists low, high for model listed-model, not effort max/]
    ];
    for (const [reviewer, args, detail, behaviour, env] of cases) {
      reset(behaviour);
      const { status, result } = torture(live(reviewer, ...args), env);
      assert.equal(status, 21, args.join(" "));
      assert.equal(result.problem, "reviewer-configuration-unsupported");
      assert.match(result.violations[0].detail, detail);
      assert.equal(result.route, null);
      assert.equal(result.receipt, undefined);
      assert.equal(result.reviewerInvocation, "not-invoked");
      assert.deepEqual(calls(), []);
      assert.equal(existsSync(checkMarker), false, "refused before declared checks");
    }
    // The same variable with the same value, or with no selection, changes nothing.
    assert.deepEqual(createClaudeRuntime({ effortOverride: "high" }).checkConfiguration!({ effort: "high" }), { supported: true });
    assert.deepEqual(createClaudeRuntime({ effortOverride: "low" }).checkConfiguration!({ model: "m" }), { supported: true });
    // What codex cannot settle offline is forwarded as given, not refused or changed.
    reset({ noCatalog: true });
    assert.deepEqual(checkReviewerConfiguration("codex", { model: "listed-model", effort: "max" }), { supported: true });
    reset();
    assert.deepEqual(checkReviewerConfiguration("codex", { model: "new-model", effort: "max" }), { supported: true });
    // An adapter that cannot forward a selection refuses it; one that throws does too.
    const plain = { ...createClaudeRuntime(), checkConfiguration: undefined } as unknown as ReviewerRuntimePort;
    assert.equal(configurationSupport(plain, { model: "m" }).supported, false);
    assert.equal(configurationSupport({ ...plain, checkConfiguration: () => { throw new Error("x"); } }, { model: "m" }).supported, false);
  });

  await test("an effort the environment sets is named beside the unknown effort, and never recorded as requested or observed", () => {
    const run = (reviewer: string, level: string, ...args: string[]) => {
      reset({ models: ["listed-model"] });
      const { status, result } = torture(live(reviewer, ...args), level === "" ? {} : { CLAUDE_CODE_EFFORT_LEVEL: level });
      assert.equal(status, 0, JSON.stringify(result));
      assert.equal(torture(["verify", "--receipt", result.receiptPath]).status, 0);
      const { requested, reported } = configurationOf(result);
      assert.equal(reported.effort.state, "unknown");
      return { requested: requested.effort, reason: reported.effort.reason as string };
    };
    // PLANT-L101: before this change the receipt read the same with and without
    // the variable, although Claude Code sends the variable's level.
    const unset = "claude does not report the effort it used";
    assert.deepEqual(run("claude", ""), { requested: { state: "omitted" }, reason: unset });
    assert.deepEqual(run("claude", "low"), { requested: { state: "omitted" }, reason: `${unset}; CLAUDE_CODE_EFFORT_LEVEL was set to low, which it reads before --effort and its default` });
    assert.deepEqual(run("claude", "high", "--reviewer-effort", "high").requested, { state: "requested", value: "high" });
    // Only a known level is copied out of the environment.
    const other = run("claude", "not-a-level-secret").reason;
    assert.match(other, /CLAUDE_CODE_EFFORT_LEVEL was set to a value TORTURE does not recognise/);
    assert.doesNotMatch(other, /secret/);
    // Codex does not read the variable.
    assert.equal(run("codex", "low").reason, "codex exec events do not report the effort used");
  });

  await test("prepare-only invokes nothing and refuses a critic selection", () => {
    reset();
    const prepare = ["run", "--intent", intentFile, "--out", outDir, "--prepare-only"];
    assert.equal(torture(prepare).status, 0);
    const refused = torture([...prepare, "--reviewer-model", "m"]);
    assert.equal(refused.status, 64);
    assert.match(refused.stderr, /cannot be combined with --prepare-only/);
    assert.deepEqual(calls(), []);
  });

  await test("a failed critic keeps its request, claims no unreported value and is not retried", () => {
    for (const [models, state] of [[null, "unknown"], [["other-model"], "observed"]] as const) {
      reset({ exit: 3, models });
      const { status, result } = torture(live("claude", "--reviewer-model", "listed-model", "--reviewer-effort", "high"));
      assert.equal(status, 21);
      assert.equal(result.routeReason, "reviewer-nonzero-exit");
      assert.equal(calls().length, 1);
      assert.equal(configurationOf(result).requested.model.value, "listed-model");
      assert.equal(configurationOf(result).reported.model.state, state);
      assert.equal(torture(["verify", "--receipt", result.receiptPath]).status, 0);
    }
  });

  await test("torture review: a difference between requested and reported is visible, not concealed", async () => {
    const cases: [string[] | null, string, RegExp][] = [
      [["listed-model"], "identical", /Critic model: requested listed-model; runtime reported listed-model$/m],
      [["other-model"], "not-identical", /requested listed-model; runtime reported other-model; DIFFERS from the request/],
      [["other-model", "listed-model"], "additional-values", /reported listed-model, other-model; the runtime reported additional models/],
      [null, "unknown", /requested listed-model; used value unknown \(the claude result held no modelUsage\)/]
    ];
    for (const [models, comparison, line] of cases) {
      reset({ models });
      const outcome = await review({ ...request, reviewerModel: "listed-model", reviewerEffort: "high" }, accept);
      assert.equal(outcome.exitCode, 0, JSON.stringify(outcome.result));
      assert.equal(calls().length, 1);
      const view = outcome.result.reviewerConfiguration as any;
      assert.deepEqual(view.comparison, { model: comparison, effort: "unknown" });
      assert.deepEqual((outcome.result.stages as any).handoff.result.provenance.reviewerConfiguration, view);
      assert.match(renderHuman(outcome.result), line);
      assert.match(renderHuman(outcome.result), /Critic effort: requested high; used value unknown/);
      // The receipt holds the two facts; the comparison is a view of them.
      const { comparison: _view, ...facts } = view;
      assert.deepEqual(json((outcome.result.artifacts as any).receipt).reviewerBoundary.configuration, facts);
    }
    const observed = { state: "observed", values: ["family-9-1"], source: "s" } as const;
    assert.equal(compareSetting({ state: "requested", value: "family" }, observed), "not-identical", "an alias is not resolved");
    assert.equal(compareSetting({ state: "omitted" }, observed), "not-requested");
    for (const stdout of ["", "[]", '{"modelUsage":[]}', '{"modelUsage":{}}', '{"modelUsage":{"a\\u001b[31m":{}}}']) {
      assert.equal(claudeReportedConfiguration(stdout).model.state, "unknown", stdout);
    }
  });

  await test("torture review: the scope token binds a supplied selection, and an unsupported one stops the scope call", async () => {
    reset();
    const token = async (overrides: Partial<ReviewRequest>) => {
      const shown = await review({ ...request, ...overrides });
      assert.equal(shown.result.problem, "scope-acceptance-required", JSON.stringify(shown.result));
      return shown.result.scope as any;
    };
    const plain = await token({});
    assert.equal("reviewerConfiguration" in plain, false);
    const configured = await token({ reviewerModel: "listed-model", reviewerEffort: "high" });
    assert.deepEqual(configured.reviewerConfiguration, { model: "listed-model", effort: "high" });
    assert.equal(new Set([plain.token, configured.token, (await token({ reviewerModel: "listed-model" })).token]).size, 3);
    for (const [acceptScope, overrides] of [[plain.token, { reviewerModel: "listed-model" }], [configured.token, {}], [configured.token, { reviewerModel: "listed-model", reviewerEffort: "low" }]] as const) {
      const outcome = await review({ ...request, ...overrides, acceptScope });
      assert.equal(outcome.result.problem, "scope-token-mismatch");
    }
    const unsupported = await review({ ...request, reviewerEffort: "bogus" });
    assert.equal(unsupported.exitCode, 24);
    assert.equal(unsupported.result.problem, "reviewer-configuration-unsupported");
    assert.equal((unsupported.result.stages as any).preparation, undefined);
    assert.equal((await review({ ...request, reviewerModel: "-m" })).exitCode, 64);
    assert.deepEqual(calls(), []);
    assert.equal(existsSync(checkMarker), false);
    const reviewed = await review({ ...request, reviewerModel: "listed-model", reviewerEffort: "high", acceptScope: configured.token });
    assert.equal(reviewed.exitCode, 0, JSON.stringify(reviewed.result));
    assert.equal(calls().length, 1);
  });

  await test("torture review --inspect-packet: declined calls nobody, accepted calls once with the selection", async () => {
    const parsed = parseReviewArgs(["--base", "main", "--input", "i.json", "--inspect-packet", "--reviewer", "codex", "--reviewer-model", "listed-model", "--reviewer-effort", "high"]);
    assert.ok(parsed.ok && parsed.flags.reviewerModel === "listed-model" && parsed.flags.reviewerEffort === "high");
    const configured = { ...request, reviewer: "codex", reviewerModel: "listed-model", reviewerEffort: "high" };
    reset();
    const declined = await review(configured, { ...accept, inspectPacket: () => null });
    assert.equal(declined.result.problem, "packet-inspection-declined");
    assert.deepEqual(calls(), []);
    const accepted = await review(configured, { ...accept, inspectPacket: echo });
    assert.equal(accepted.exitCode, 0, JSON.stringify(accepted.result));
    assert.equal(calls().length, 1);
    assert.equal(occurrences(calls()[0]!.args, "listed-model"), 1);
    assert.equal(occurrences(calls()[0]!.args, 'model_reasoning_effort="high"'), 1);
  });

  await test("a snapshot review writes receipt 1.6 with packet 1.2, and the two kinds stay distinct", async () => {
    const { createHash } = await import("node:crypto");
    const snapshot = {
      repository: "fixture", commit: candidate, tree: git("rev-parse", "HEAD^{tree}"),
      claims: [{ speaker: "fixture", path: "a.txt", line: 1, quote: "candidate", qualifications: "one line", criterion: 0 }],
      requiredByCriterion: [["a.txt"], ["a.txt"]],
      files: [{ path: "a.txt", startLine: 1, endLine: 1, commit: candidate, blob: git("rev-parse", "HEAD:a.txt"), includedContentSha256: createHash("sha256").update("candidate").digest("hex") }]
    };
    reset({
      judgment: { status: "BLOCKED", criticRouting: { returnTo: "Human", reason: "fixture" }, obligationVerdicts: [
        { obligation: "criterion", index: 0, result: "PASS", evidence: "a.txt:1" }, { obligation: "criterion", index: 1, result: "PASS", evidence: "a.txt:1" },
        { obligation: "claim", index: 0, result: "UNSUPPORTED", evidence: "No admitted source shows it." }] }
    });
    const outcome = await review({ ...request, base: undefined, input: { ...input, workerClaims: [], snapshot }, reviewerModel: "listed-model" }, { ...accept, inspectPacket: echo });
    assert.equal(outcome.exitCode, 21, JSON.stringify(outcome.result));
    assert.equal(outcome.result.routeReason, "valid-judgment");
    const artifacts = outcome.result.artifacts as Record<string, string>;
    const packet = json(artifacts.packet!), receipt = json(artifacts.receipt!);
    assert.equal(packet.version, "1.2");
    assert.equal(receipt.version, "1.6");
    assert.deepEqual(outcome.result.unmetObligations, [{ id: "claim:0", obligation: "claim", index: 0, statement: "candidate", result: "UNSUPPORTED", evidence: "No admitted source shows it." }]);
    const { snapshot: _snapshot, ...rest } = receipt.subject;
    for (const subject of [{ ...rest, base }, rest, { ...receipt.subject, base }, { ...receipt.subject, snapshot: null }]) {
      assert.equal(verifyReceipt({ packet, receipt: { ...receipt, subject } }).verified, false);
    }
    assert.equal(verifyReceipt({ packet, receipt: { ...receipt, version: "1.4" } }).verified, false);
  });

  await test("unsupported claims and unmet verdicts are returned beside findings that do not mention them", async () => {
    const unsupportedOrAmbiguousClaims = [{ claim: "the change is documented", status: "UNSUPPORTED", requiredResolution: "Admit the documentation." }];
    reset({
      judgment: { status: "BLOCKED", unsupportedOrAmbiguousClaims, criticRouting: { returnTo: "Human", reason: "fixture" } },
      verdicts: { 1: { result: "UNSUPPORTED", evidence: "No documentation is in the packet." } }
    });
    const outcome = await review(request, accept);
    assert.equal(outcome.exitCode, 21, JSON.stringify(outcome.result));
    const { result } = outcome;
    assert.equal(result.route, "BLOCKED");
    assert.deepEqual(result.findings, [], "nothing is synthesized into findings");
    assert.deepEqual(result.unsupportedClaims, unsupportedOrAmbiguousClaims);
    assert.deepEqual(result.unmetObligations, [{
      id: "criterion:1", obligation: "criterion", index: 1, statement: "the change is documented", result: "UNSUPPORTED", evidence: "No documentation is in the packet."
    }]);
    const receipt = json((result.artifacts as any).receipt);
    assert.deepEqual(receipt.judgment.unsupportedOrAmbiguousClaims, unsupportedOrAmbiguousClaims);
    const handed = (result.stages as any).handoff.result.review;
    assert.deepEqual([handed.findings, handed.unsupportedClaims, handed.unmetObligations], [[], result.unsupportedClaims, result.unmetObligations]);
    const text = renderHuman(result);
    assert.match(text, /Unsupported or ambiguous claims recorded by the critic \(not findings\): 1\n  - \[UNSUPPORTED\] the change is documented\n    Needs: Admit the documentation\./);
    assert.match(text, /Criteria and claims without a PASS verdict \(not findings; criterion:N and claim:N count from 0\): 1\n/);
    assert.match(text, /- criterion:1 \[UNSUPPORTED\] the change is documented\n    Reason: No documentation is in the packet\./);
  });

  await test("a refused judgment contributes no claims, and a stopped review reports null", async () => {
    reset({ judgment: { unsupportedOrAmbiguousClaims: [{ claim: "c", status: "AMBIGUOUS", requiredResolution: "r" }] } });
    const refused = await review(request, accept);
    assert.equal(refused.result.routeReason, "invalid-judgment");
    assert.equal(refused.result.unsupportedClaims, null);
    assert.equal(refused.result.unmetObligations, null);
    reset();
    const stopped = await review(request);
    assert.deepEqual([stopped.result.unsupportedClaims, stopped.result.unmetObligations, stopped.result.reviewerConfiguration], [null, null, null]);
    const approved = await review(request, accept);
    assert.deepEqual([approved.result.unsupportedClaims, approved.result.unmetObligations], [[], []]);
  });

  await test("verification refuses a request that contradicts the recorded invocation flags", () => {
    const rule = (setting: string) => `verify.binding.configuration.requested.${setting}`;
    const requested = (value: string) => ({ state: "requested", value });
    for (const reviewer of ["claude", "codex"]) {
      for (const exit of [0, 3]) {
        reset({ exit, models: ["listed-model"] });
        const selected = torture(live(reviewer, "--reviewer-model", "listed-model", "--reviewer-effort", "high")).result;
        reset({ exit });
        const plain = torture(live(reviewer)).result;
        // Only the recorded request changes; the flags and the rest stay as written.
        const rulesAfter = (result: any, setting: string, request: unknown) => {
          const receipt = json(result.receiptPath), packet = json(result.packetPath);
          assert.deepEqual(verifyReceipt({ packet, receipt }).violations, []);
          receipt.reviewerBoundary.configuration.requested[setting] = request;
          return verifyReceipt({ packet, receipt }).violations.map((entry) => entry.rule);
        };
        assert.deepEqual(rulesAfter(selected, "effort", requested("low")), [rule("effort")]);
        assert.deepEqual(rulesAfter(selected, "model", requested("other-model")), [rule("model")]);
        for (const setting of ["model", "effort"]) {
          assert.deepEqual(rulesAfter(selected, setting, { state: "omitted" }), [rule(setting)]);
          assert.deepEqual(rulesAfter(plain, setting, requested("high")), [rule(setting)]);
        }
      }
    }
    // The other direction, on a frozen receipt: the flags change and the request
    // stays. A repeated or respelled option is a contradiction too.
    const directory = path.join(root, "fixtures", "receipt-compat", "v1.6", "change-omitted-codex");
    const packet = json(path.join(directory, "packet.json"));
    const withFlags = (flags: string[], edit: (runtime: any) => void = () => {}) => {
      const receipt = json(path.join(directory, "receipt.json"));
      receipt.reviewerBoundary.runtime.invocationFlags = flags;
      edit(receipt.reviewerBoundary.runtime);
      return verifyReceipt({ packet, receipt }).violations.map((entry) => entry.rule);
    };
    assert.deepEqual(withFlags(["exec"]), []);
    for (const flags of [["--model", "m"], ["--model=m"], ["-m", "m"], ["-c", 'model="m"']]) assert.deepEqual(withFlags(flags), [rule("model")], flags.join(" "));
    for (const flags of [["--effort", "low"], ["--config", 'model_reasoning_effort="low"'], ["--config=model_reasoning_effort=low"]]) assert.deepEqual(withFlags(flags), [rule("effort")], flags.join(" "));
    // Another runtime's flags have no known meaning, so they are not judged.
    assert.deepEqual(withFlags(["--model", "m"], (runtime) => { runtime.runtime = "stub"; }), []);
  });

  await test("verification refuses a malformed 1.6 configuration and leaves earlier versions alone", () => {
    const directory = path.join(root, "fixtures", "receipt-compat");
    const load = (name: string) => ({ packet: json(path.join(directory, name, "packet.json")) as ReviewPacket, receipt: json(path.join(directory, name, "receipt.json")) });
    const cases = readdirSync(path.join(directory, "v1.6"));
    assert.ok(cases.length >= 3);
    for (const name of cases) {
      const { packet, receipt } = load(`v1.6/${name}`);
      assert.deepEqual(verifyReceipt({ packet, receipt }).violations, []);
      const broken = (edit: (configuration: any, boundary: any) => void) => {
        const copy = structuredClone(receipt);
        edit(copy.reviewerBoundary.configuration, copy.reviewerBoundary);
        return verifyReceipt({ packet, receipt: copy }).verified;
      };
      assert.equal(broken((_configuration, boundary) => { delete boundary.configuration; }), false);
      assert.equal(broken((_configuration, boundary) => { boundary.configuration = null; }), false);
      assert.equal(broken((configuration) => { configuration.requested.model = { state: "omitted", value: "m" }; }), false);
      assert.equal(broken((configuration) => { configuration.requested.effort = { state: "requested" }; }), false);
      assert.equal(broken((configuration) => { configuration.reported.model = { state: "observed", values: [], source: "s" }; }), false);
      assert.equal(broken((configuration) => { configuration.reported.model = { state: "unknown" }; }), false);
      assert.equal(broken((configuration) => { configuration.reported.effort = { state: "observed", values: ["high"] }; }), false);
      assert.equal(broken((configuration) => { configuration.reported.effort = "high"; }), false);
    }
    // Earlier receipts carry no configuration and still verify; the view adds none.
    for (const name of ["v1.4/approved", "v1.5/snapshot-missing-location"]) {
      const { packet, receipt } = load(name);
      assert.equal("configuration" in receipt.reviewerBoundary, false);
      assert.equal(verifyReceipt({ packet, receipt }).verified, true);
    }
    const legacy = load("v1.3/approved");
    assert.equal(claimView(legacy.receipt as ReviewReceipt, legacy.packet).unmetObligations, null);
    assert.deepEqual(recordConfiguration({}, undefined).reported.model, { state: "unknown", reason: "no reviewer result reported it" });
  });
  console.log(`\n${completed} critic configuration checks passed`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
