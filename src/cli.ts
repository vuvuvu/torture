#!/usr/bin/env node
import path from "node:path";
import { locationViolations, readJsonFile } from "./adapters/fs-artifact-store.ts";
import { configurationViolations } from "./core/critic-configuration.ts";
import { buildRunCommandOutput } from "./cli-output.ts";
import { CLEANUP_SUBJECT_USAGE, cleanupSubject, parseCleanupSubjectArgs } from "./cleanup-subject.ts";
import { DOCTOR_USAGE, parseDoctorArgs, runDoctor } from "./doctor.ts";
import { assembleHandoff, HANDOFF_USAGE, handoffInputFromArgs, parseHandoffArgs } from "./handoff.ts";
import { parsePrepareSubjectArgs, prepareSubject, PREPARE_SUBJECT_USAGE } from "./prepare-subject.ts";
import { operationalFailure, readKernelVersion, runCycle } from "./run.ts";
import { verifyReceipt } from "./verify.ts";

// The general usage is assembled from these parts, and run --help and
// verify --help print the parts for their own command.
const RUN_LINE = "  torture run --intent <intent.json> (--reviewer <name> | --prepare-only) [options]\n";
const VERIFY_LINE = "  torture verify --receipt <receipt.json> [--packet <packet.json>]\n";

const RUN_OPTIONS = `run options:
  --reviewer <name>       reviewer runtime to invoke (codex, claude); required for
                          a live review. TORTURE never chooses one; a caller or
                          skill may discover one and must pass it here.
  --prepare-only          stop after writing packet.json; no kernel critic call
  --out <dir>             base directory for run artifacts
                          (default: $TORTURE_HOME/runs, else ~/.torture/runs)
  --max-packet-bytes <n>  packet byte budget (default: 180000, env TORTURE_MAX_PACKET_BYTES)
  --staged-judgment       opt in to assessment then judgment, two processes in one
                          fresh Claude session. Requires explicit model, effort,
                          timeout and --reviewer-max-budget-usd. No retry.
  --reviewer-max-budget-usd <n>  total estimated spend budget across both processes
  --reviewer-timeout-ms <n>  critic call timeout (default: 1800000, env TORTURE_REVIEWER_TIMEOUT_MS)
  --reviewer-model <m>    critic model, passed to the reviewer unchanged
  --reviewer-effort <e>   critic reasoning effort: low, medium, high, xhigh, max.
                          Without these the reviewer's defaults apply. A
                          selection it is known not to support is refused
                          before checks, never replaced. The receipt records
                          the request and what the runtime reported.
  --help                  show this help
  --version               print the package version
`;

const RUN_NOTES = `run --prepare-only still runs declared checks, which may have their own costs
and effects; prepare-subject reads no intent and runs no declared checks.
Each run writes packet.json and its receipt to one new run directory. What
the checks and the critic returned is kept raw in a capture-* directory
beside it, also when no packet or receipt is written; evidenceCapture in the
result names it and says what is missing or cut. The
default root does not depend on the working directory. Packets contain
source, diffs and check output; run directories are retained, owner-only,
and never pruned by TORTURE. Keep --out outside the source and the prepared
review repository.
`;

const VERIFY_NOTES = `verify re-derives a receipt from its artifacts - packet self-identity, hash
binding and the route, plus, for a receipt that records a critic judgment,
its validity flag and ordered rule ids under current rules (for one without
a judgment, only that it records valid: false) - with zero model calls and
no access to the reviewed repository. It checks that the artifacts agree with
each other, not who wrote them. The packet defaults to packet.json beside the
receipt.
`;

const RUN_EXIT = `The run exit code is normally the route: APPROVED=0 LOOP=20 BLOCKED=21
ESCALATE=22. An unpersisted completed receipt always exits 21 while preserving
its review route in the structured receipt value. An operational failure
(unreadable or invalid intent, invalid budget or timeout configuration,
kernel version unavailable, relative TORTURE_HOME) is not a route: it reports route null with the
cause in problem and exits 21. An unexpected internal error reports
problem internal-error and exits 1. reviewerInvocation reports not-invoked,
invoked or indeterminate on every run result.
`;

const VERIFY_EXIT = "The verify exit code is 0 when the receipt re-derives, 21 when it does not.\n";

const RUN_USAGE = `usage:\n${RUN_LINE}\n${RUN_OPTIONS}\n${RUN_NOTES}\n${RUN_EXIT}A usage error exits 64.`;

const VERIFY_USAGE = `usage:\n${VERIFY_LINE}\n${VERIFY_NOTES}\n${VERIFY_EXIT}A usage error exits 64.`;

const USAGE = `torture: one bounded review cycle - explicit evidence, one fresh non-editing critic, one decision receipt

usage:
  torture review (--current | --base <ref>) --reviewer <name> --input <file> [options]
  torture review --input <snapshot-file> --inspect-packet --reviewer <name> [options]
  torture doctor [--reviewer <name>] [--expect-version <version>] [--json]
  torture prepare-subject --source <repo> --base <commit> (--candidate <commit> | --current) [--temp-parent <dir>]
${RUN_LINE}${VERIFY_LINE}  torture handoff --scope <disposition> [--preparation <file>] [--run-result <file>] [--packet <file>] [--receipt <file>]
  torture cleanup-subject --preparation <file>

review is the normal entry point: it runs readiness, preparation, your
semantic input, one cycle, a verified handoff and guarded cleanup, and owns
every lifecycle file. The commands below are its low-level stages. See
torture review --help.

${RUN_OPTIONS}
${RUN_NOTES}
${VERIFY_NOTES}
${RUN_EXIT}${VERIFY_EXIT}
doctor is an optional, read-only readiness report: the installed version,
Node, Git, the default artifact root and temporary parent, and which
reviewer runtimes are installed and admitted. It selects no reviewer
runtime, invokes no critic and writes nothing; a live run still needs
--reviewer. Exit 0 ready, 21 not ready, 64 usage, 1 internal error. See
torture doctor --help.

prepare-subject creates the disposable review repository a run reviews, outside
the source and without changing it, and prints its identity, paths, Git
identities, kernel version and ownership record. It derives no route. Exit 0
prepared (or prepared false for no-reviewable-superproject-change), 21 an
expected preparation failure, 64 usage, 1 internal error. See
torture prepare-subject --help.

handoff assembles one lifecycle handoff from the preparation result, the
caller's declared scope disposition, the run result and the persisted
packet and receipt, which it verifies. It invokes no critic, writes
nothing, never changes the review route, and grants no authority. Exit 0
lifecycle verified or unverified, 21 incomplete, 64 usage, 1 internal
error. See torture handoff --help.

cleanup-subject removes a prepared subject only when its preparation result
positively establishes ownership, and refuses otherwise without removing
anything. It needs no handoff or verified review, invokes no critic and
never touches packets, receipts or the source. Its checks are not atomic
against a same-user process swapping paths while it runs. Exit 0 removed
or already absent, 21 refused, 64 usage, 1 internal error. See
torture cleanup-subject --help.
`;

interface RunFlags {
  intent?: string;
  reviewer?: string;
  prepareOnly: boolean;
  out?: string;
  maxPacketBytes?: number;
  reviewerTimeoutMs?: number;
  reviewerModel?: string;
  reviewerEffort?: string;
  stagedJudgment?: boolean;
  reviewerMaxBudgetUsd?: number;
}

// Reviewer-selection usage errors are named on their own line; the full
// usage follows. --reviewer and --prepare-only are mutually exclusive, and
// --reviewer takes a runtime name, never a missing, empty or option value.
const MISSING_REVIEWER = "torture run: a live review needs --reviewer <name> (codex or claude); TORTURE does not choose one. Use --prepare-only to build the packet without a review.";
const INVALID_REVIEWER = "torture run: --reviewer needs a runtime name (codex or claude), not a missing, empty or option value.";
const REVIEWER_WITH_PREPARE_ONLY = "torture run: --reviewer and --prepare-only cannot be combined; --prepare-only builds the packet and invokes no reviewer.";

const CONFIGURATION_WITH_PREPARE_ONLY = "torture run: --reviewer-model and --reviewer-effort configure the critic and cannot be combined with --prepare-only, which invokes none.";

function parseFlags(args: string[]): RunFlags | string | null {
  const flags: RunFlags = { prepareOnly: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    switch (arg) {
      case "--intent":
        flags.intent = args[index + 1];
        index += 1;
        break;
      case "--reviewer": {
        const value = args[index + 1];
        if (value === undefined || value.length === 0 || value.startsWith("-")) return INVALID_REVIEWER;
        flags.reviewer = value;
        index += 1;
        break;
      }
      case "--staged-judgment":
        if (flags.stagedJudgment) return "torture run: --staged-judgment may be given once.";
        flags.stagedJudgment = true;
        break;
      case "--reviewer-max-budget-usd": {
        const raw = args[++index] ?? "";
        const n = Number(raw);
        if (flags.reviewerMaxBudgetUsd !== undefined || !/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(n) || n <= 0) return "torture run: --reviewer-max-budget-usd needs one positive number.";
        flags.reviewerMaxBudgetUsd = n;
        break;
      }
      case "--prepare-only":
        flags.prepareOnly = true;
        break;
      case "--out":
        flags.out = args[index + 1];
        index += 1;
        break;
      case "--max-packet-bytes": {
        // Digits only, as --reviewer-timeout-ms below: parseInt would read
        // "12abc" as 12 and "2e5" as 2.
        const raw = args[index + 1] ?? "";
        if (!/^\d+$/.test(raw)) return null;
        const value = Number(raw);
        if (!Number.isSafeInteger(value) || value <= 0) return null;
        flags.maxPacketBytes = value;
        index += 1;
        break;
      }
      case "--reviewer-timeout-ms": {
        const raw = args[index + 1] ?? "";
        if (!/^\d+$/.test(raw)) return null;
        const value = Number(raw);
        if (!Number.isSafeInteger(value) || value <= 0) return null;
        flags.reviewerTimeoutMs = value;
        index += 1;
        break;
      }
      case "--reviewer-model":
      case "--reviewer-effort": {
        const setting = arg === "--reviewer-model" ? "model" : "effort";
        const key = setting === "model" ? "reviewerModel" : "reviewerEffort";
        const value = args[index + 1] ?? "";
        const problem = configurationViolations({ [setting]: value })[0];
        if (flags[key] !== undefined) return `torture run: ${arg} may be given once.`;
        if (problem !== undefined) return `torture run: ${arg} ${problem.detail}.`;
        flags[key] = value;
        index += 1;
        break;
      }
      default:
        return null;
    }
  }
  if (flags.prepareOnly && (flags.stagedJudgment || flags.reviewerMaxBudgetUsd !== undefined)) return "torture run: staged critic options cannot be combined with --prepare-only.";
  if (flags.intent === undefined) return null;
  if (flags.prepareOnly && flags.reviewer !== undefined) return REVIEWER_WITH_PREPARE_ONLY;
  if (flags.prepareOnly && (flags.reviewerModel !== undefined || flags.reviewerEffort !== undefined)) return CONFIGURATION_WITH_PREPARE_ONLY;
  // A live review runs only the reviewer runtime the caller names.
  if (!flags.prepareOnly && flags.reviewer === undefined) return MISSING_REVIEWER;
  return flags;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function parseVerifyFlags(args: string[]): { receipt: string; packet?: string } | null {
  const flags: { receipt?: string; packet?: string } = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) break;
    if (arg === "--receipt" || arg === "--packet") {
      const value = args[index + 1];
      if (typeof value !== "string" || value.length === 0) return null;
      flags[arg === "--receipt" ? "receipt" : "packet"] = value;
      index += 1;
    } else {
      return null;
    }
  }
  return typeof flags.receipt === "string" ? { receipt: flags.receipt, packet: flags.packet } : null;
}

// The subcommand help form shared by every low-level command.
function isHelp(args: string[]): boolean {
  return args.length === 1 && (args[0] === "--help" || args[0] === "help");
}

const [command, ...rest] = process.argv.slice(2);

if (command === "review") {
  // Loaded only for review, so the low-level commands do not depend on it.
  const { runReviewCommand } = await import("./review-cli.ts");
  process.exitCode = await runReviewCommand(rest);
} else if (command === "doctor") {
  if (isHelp(rest)) {
    console.log(DOCTOR_USAGE);
    process.exitCode = 0;
  } else {
    const parsed = parseDoctorArgs(rest);
    if (!parsed.ok) {
      if (parsed.message !== undefined) console.error(`${parsed.message}\n`);
      console.error(DOCTOR_USAGE);
      process.exitCode = 64;
    } else {
      const outcome = runDoctor(parsed.args);
      printJson(outcome.result);
      process.exitCode = outcome.exitCode;
    }
  }
} else if (command === "prepare-subject") {
  if (isHelp(rest)) {
    console.log(PREPARE_SUBJECT_USAGE);
    process.exitCode = 0;
  } else {
    const request = parsePrepareSubjectArgs(rest);
    if (request === null) {
      console.error(PREPARE_SUBJECT_USAGE);
      process.exitCode = 64;
    } else {
      const outcome = prepareSubject(request);
      printJson(outcome.result);
      process.exitCode = outcome.exitCode;
    }
  }
} else if (command === "run") {
  const flags = isHelp(rest) ? "help" : parseFlags(rest);
  if (flags === "help") {
    console.log(RUN_USAGE);
    process.exitCode = 0;
  } else if (flags === null || typeof flags === "string") {
    if (flags !== null) console.error(`${flags}\n`);
    console.error(USAGE);
    process.exitCode = 64;
  } else {
    const loaded = readJsonFile(flags.intent as string);
    if (!loaded.ok) {
      const outcome = operationalFailure({ problem: loaded.problem, detail: loaded.detail, prepareOnly: flags.prepareOnly });
      printJson(buildRunCommandOutput(outcome));
      process.exitCode = outcome.exitCode;
    } else {
      const outcome = runCycle({
        intent: loaded.value,
        reviewerName: flags.reviewer,
        prepareOnly: flags.prepareOnly,
        outDir: flags.out,
        maxPacketBytes: flags.maxPacketBytes,
        reviewerTimeoutMs: flags.reviewerTimeoutMs,
        reviewerModel: flags.reviewerModel,
        reviewerEffort: flags.reviewerEffort,
        stagedJudgment: flags.stagedJudgment, reviewerMaxBudgetUsd: flags.reviewerMaxBudgetUsd
      });
      printJson(buildRunCommandOutput(outcome));
      process.exitCode = outcome.exitCode;
    }
  }
} else if (command === "verify") {
  const flags = isHelp(rest) ? "help" : parseVerifyFlags(rest);
  if (flags === "help") {
    console.log(VERIFY_USAGE);
    process.exitCode = 0;
  } else if (flags === null) {
    console.error(USAGE);
    process.exitCode = 64;
  } else {
    const loadedReceipt = readJsonFile(flags.receipt as string);
    const packetPath = flags.packet ?? path.join(path.dirname(path.resolve(flags.receipt as string)), "packet.json");
    const loadedPacket = readJsonFile(packetPath);
    if (!loadedReceipt.ok || !loadedPacket.ok) {
      const violations = [];
      if (!loadedReceipt.ok) {
        violations.push({ rule: "verify.receipt.unreadable", detail: `${flags.receipt}: ${loadedReceipt.problem}${loadedReceipt.detail ? ` (${loadedReceipt.detail})` : ""}` });
      }
      if (!loadedPacket.ok) {
        violations.push({ rule: "verify.packet.unreadable", detail: `${packetPath}: ${loadedPacket.problem}${loadedPacket.detail ? ` (${loadedPacket.detail})` : ""}` });
      }
      printJson({ command: "verify", verified: false, receiptPath: flags.receipt, packetPath, violations });
      process.exitCode = 21;
    } else {
      const violations = [
        ...verifyReceipt({ receipt: loadedReceipt.value, packet: loadedPacket.value }).violations,
        ...locationViolations({ receiptPath: flags.receipt as string, packetPath }, loadedReceipt.value, loadedPacket.value)
      ];
      const verified = violations.length === 0;
      printJson({ command: "verify", verified, receiptPath: flags.receipt, packetPath, violations });
      process.exitCode = verified ? 0 : 21;
    }
  }
} else if (command === "handoff") {
  if (isHelp(rest)) {
    console.log(HANDOFF_USAGE);
    process.exitCode = 0;
  } else {
    const args = parseHandoffArgs(rest);
    if (args === null) {
      console.error(HANDOFF_USAGE);
      process.exitCode = 64;
    } else {
      const outcome = assembleHandoff(handoffInputFromArgs(args));
      printJson(outcome.result);
      process.exitCode = outcome.exitCode;
    }
  }
} else if (command === "cleanup-subject") {
  if (isHelp(rest)) {
    console.log(CLEANUP_SUBJECT_USAGE);
    process.exitCode = 0;
  } else {
    const args = parseCleanupSubjectArgs(rest);
    if (args === null) {
      console.error(CLEANUP_SUBJECT_USAGE);
      process.exitCode = 64;
    } else {
      const outcome = cleanupSubject({ preparation: readJsonFile(args.preparation) });
      printJson(outcome.result);
      process.exitCode = outcome.exitCode;
    }
  }
} else if (command === "--version" || command === "version") {
  console.log(readKernelVersion());
  process.exitCode = 0;
} else {
  console.error(USAGE);
  process.exitCode = command === "help" || command === "--help" ? 0 : 64;
}
