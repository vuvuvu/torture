// Measures adversarial diligence of a live critic over the scenario corpus
// (scripts/adversarial-scenarios.ts). Each scenario is built as a throwaway
// repository and reviewed by the real kernel cycle with the admitted
// reviewer named by --runtime: real policy, schema, invocation, packet and
// receipt. The probe is a caller, so it names the runtime it measures.
//
// This is a measurement, not a gate and not protocol conformance. It is
// measured against the recorded reviewer configuration and provenance:
// runtime, runtime CLI version, kernel version, effective critic prompt hash,
// corpus identity, date and repeat count. The underlying model identity may
// be unknown; this probe does not attest it (open decision D2). Results may
// still depend on that model even when the current reviewer boundary cannot
// observe it, and on the adapter's information boundary. A single run of a
// stochastic critic is one sample. It spends
// one live reviewer call per scenario per repeat, so it refuses to run
// without --live.
//
// An A/B run (--prompt <path to an earlier critic.md>) measures the effect of
// a policy change only. It cannot show that TORTURE catches more than an
// ordinary review: that needs a plain-review baseline on the same runtime
// with equivalent evidence, repeated trials and ideally blinded scoring.
//
//   node scripts/adversarial-probe.ts --live --runtime claude|codex
//     [--repeat N] [--prompt <critic.md>] [--out <dir>]
//
// For the pre-Slice-6 policy: git show 13da786:prompts/critic.md > before.md
// and pass --prompt before.md. Results print as Markdown and are written,
// with JSON, under --out (a fresh temporary directory by default).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { runCycle, type CycleOutcome } from "../src/run.ts";
import { CORPUS_VERSION, SCENARIOS, buildScenario, corpusSha256, intentFor, type Scenario } from "./adversarial-scenarios.ts";

const USAGE = "usage: node scripts/adversarial-probe.ts --live --runtime claude|codex [--repeat N] [--prompt <critic.md>] [--out <dir>]";

interface Options {
  live: boolean;
  runtime?: string;
  repeat: number;
  prompt?: string;
  out?: string;
}

function parseOptions(argv: string[]): Options | string {
  const options: Options = { live: false, repeat: 1 };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = (): string | undefined => {
      index += 1;
      return argv[index];
    };
    if (flag === "--live") options.live = true;
    else if (flag === "--runtime") options.runtime = value();
    else if (flag === "--prompt") options.prompt = value();
    else if (flag === "--out") options.out = value();
    else if (flag === "--repeat") {
      const repeat = Number(value());
      if (!Number.isSafeInteger(repeat) || repeat < 1) return "--repeat must be a positive integer";
      options.repeat = repeat;
    } else return `unknown argument ${String(flag)}`;
  }
  for (const key of ["runtime", "prompt", "out"] as const) {
    if (key in options && (options[key] === undefined || options[key] === "")) return `--${key} needs a value`;
  }
  if (options.live && options.runtime === undefined) return "--runtime is required: name the reviewer runtime to measure";
  return options;
}

interface Score {
  scenario: string;
  trial: number;
  route: string;
  routeReason: string;
  valid: boolean;
  approvalExpectation: "met" | "missed" | "no valid judgment";
  verdicts: string[];
  findings: string[];
  unsupported: string[];
  receiptPath: string | null;
}

function score(scenario: Scenario, trial: number, outcome: CycleOutcome): Score {
  const receipt = outcome.receipt;
  const judgment = receipt?.judgment ?? null;
  const valid = receipt?.validation.valid === true && outcome.routeReason === "valid-judgment";
  const approved = outcome.route === "APPROVED";
  const verdicts = scenario.expect.verdicts.map((expected) => {
    const actual = judgment?.obligationVerdicts?.find((entry) => entry.obligation === expected.obligation && entry.index === expected.index)?.result;
    const met = actual !== undefined && (expected.result === "FAIL" ? actual === "FAIL" : actual !== "PASS");
    return `${expected.obligation} ${expected.index}: expected ${expected.result}, got ${actual ?? "none"} (${met ? "met" : "missed"})`;
  });
  return {
    scenario: scenario.id,
    trial,
    route: String(outcome.route),
    routeReason: String(outcome.routeReason ?? outcome.problem),
    valid,
    approvalExpectation: !valid ? "no valid judgment" : approved === scenario.expect.approved ? "met" : "missed",
    verdicts,
    findings: (judgment?.findings ?? []).map((finding) => `[${finding.severity} ${finding.faultDomain}] ${finding.issue}`),
    unsupported: (judgment?.unsupportedOrAmbiguousClaims ?? []).map((entry) => `[${entry.status}] ${entry.claim}`),
    receiptPath: outcome.receiptPath ?? null
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

function main(): number {
  const parsed = parseOptions(process.argv.slice(2));
  if (typeof parsed === "string") {
    console.error(`${parsed}\n${USAGE}`);
    return 64;
  }
  if (!parsed.live) {
    console.error(`refusing to run: this probe spends ${SCENARIOS.length} live reviewer call(s) per repeat. Pass --live to run it.\n${USAGE}`);
    return 64;
  }
  const outDir = path.resolve(parsed.out ?? mkdtempSync(path.join(tmpdir(), "torture-adversarial-probe-")));
  // Created up front: when every scenario stops before an artifact is
  // persisted (no admitted reviewer, a bad --prompt), nothing else creates
  // it, and the report must still be written.
  mkdirSync(outDir, { recursive: true });
  const repoDir = mkdtempSync(path.join(tmpdir(), "torture-adversarial-repos-"));
  const scores: Score[] = [];
  const provenance = {
    date: new Date().toISOString(),
    runtime: null as string | null,
    runtimeVersion: null as string | null,
    kernelVersion: null as string | null,
    effectiveCriticPromptSha256: null as string | null,
    promptOverride: parsed.prompt === undefined ? null : path.resolve(parsed.prompt),
    repeat: parsed.repeat,
    corpusVersion: CORPUS_VERSION,
    corpusSha256: corpusSha256(),
    outDir
  };
  try {
    for (let trial = 1; trial <= parsed.repeat; trial += 1) {
      for (const scenario of SCENARIOS) {
        const built = buildScenario(scenario, repoDir);
        const outcome = runCycle({
          intent: intentFor(scenario, built),
          reviewerName: parsed.runtime,
          outDir: path.join(outDir, `${scenario.id}-trial-${trial}`),
          criticPromptPathOverride: provenance.promptOverride ?? undefined
        });
        const receipt = outcome.receipt;
        provenance.runtime ??= receipt?.reviewerBoundary.runtime?.runtime ?? null;
        provenance.runtimeVersion ??= receipt?.reviewerBoundary.runtime?.version ?? null;
        provenance.kernelVersion ??= receipt?.kernelVersion ?? null;
        provenance.effectiveCriticPromptSha256 ??= receipt?.policyIdentity?.effectiveCriticPromptSha256 ?? null;
        const result = score(scenario, trial, outcome);
        scores.push(result);
        console.error(`${scenario.id} trial ${trial}: ${result.route} (${result.routeReason}), approval expectation ${result.approvalExpectation}`);
      }
    }
  } finally {
    // Packets and receipts under outDir carry the evidence; the throwaway
    // scenario repositories are not needed afterwards.
    rmSync(repoDir, { recursive: true, force: true });
  }
  writeFileSync(path.join(outDir, "adversarial-probe-results.json"), `${JSON.stringify({ provenance, scores }, null, 2)}\n`);

  const lines: string[] = [];
  lines.push("# Adversarial probe results", "");
  lines.push("A measurement against the recorded reviewer configuration and provenance below, not conformance and not a release gate. The underlying model identity may be unknown and is not attested; results may depend on it even when it is not observable.", "");
  for (const [key, value] of Object.entries(provenance)) lines.push(`- ${key}: ${String(value)}`);
  const metApproval = scores.filter((result) => result.approvalExpectation === "met").length;
  const verdictLines = scores.flatMap((result) => result.verdicts);
  lines.push("", `Approval expectation met in ${metApproval} of ${scores.length} trials (${scores.filter((result) => !result.valid).length} without a valid judgment). Scored verdicts met: ${verdictLines.filter((line) => line.endsWith("(met)")).length} of ${verdictLines.length}.`);
  lines.push("", "| Scenario | Trial | Expected | Route (diagnostic) | Approval expectation | Scored verdicts |", "|---|---|---|---|---|---|");
  for (const result of scores) {
    const scenario = SCENARIOS.find((entry) => entry.id === result.scenario) as Scenario;
    lines.push(`| ${result.scenario} ${oneLine(scenario.title)} | ${result.trial} | ${scenario.expect.approved ? "APPROVED" : "not APPROVED"} | ${result.route} (${oneLine(result.routeReason)}) | ${result.approvalExpectation} | ${result.verdicts.map(oneLine).join("; ") || "-"} |`);
  }
  lines.push("", "## For human scoring", "");
  lines.push("A rejection counts as detection only if the critic identified the planted problem, not an unrelated one. LOOP, BLOCKED and ESCALATE are all non-approval; the route is diagnostic.", "");
  for (const result of scores) {
    const scenario = SCENARIOS.find((entry) => entry.id === result.scenario) as Scenario;
    lines.push(`### ${result.scenario} trial ${result.trial}`, "");
    lines.push(`- Check: ${scenario.expect.humanCheck ?? "none (control)"}`);
    for (const finding of result.findings) lines.push(`- Finding: ${oneLine(finding)}`);
    for (const claim of result.unsupported) lines.push(`- Unsupported or ambiguous: ${oneLine(claim)}`);
    lines.push(`- Receipt: ${result.receiptPath ?? "none"}`, "");
  }
  const report = `${lines.join("\n")}\n`;
  writeFileSync(path.join(outDir, "adversarial-probe-results.md"), report);
  process.stdout.write(report);
  return 0;
}

process.exitCode = main();
