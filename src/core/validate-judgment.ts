import { violation } from "./helpers.ts";
import { packetView } from "./packet-view.ts";
import { isHex64, isPlainObject } from "./helpers.ts";
import { JUDGMENT_STATUSES, validateJudgmentShape } from "./judgment-schema.ts";
import { PACKET_VERSION, SNAPSHOT_PACKET_VERSION, type CriticJudgment, type ObligationKind, type ReviewPacket, type ValidationResult, type Violation } from "./types.ts";

// Deterministic admission of the critic's judgment (I6). The critic
// proposes; this code decides admission. An APPROVED that contradicts what the critic itself
// recorded (a finding of any severity, an unsupported claim, non-PASS
// checked evidence, an unmet obligation) or what the packet records about
// declared checks is refused, and the run routes BLOCKED. These rules govern
// what the critic recorded, not whether it looked.
// verify.ts re-runs this validator on stored receipts under the current
// rules, so tightening a rule here can make receipts from earlier kernels
// fail verification.
// Reference: docs/integration-protocol.md, "Review contract" and "What is
// enforced and what is measured"; docs/trust-model.md, "Approval rules";
// conformance A2-A7; the validate-judgment fixtures in
// fixtures/check-plan.json; check plan "frozen receipts from earlier kernels
// still verify".
// receiptVersion is the version of the receipt that records (or will record)
// this validation. Rules added after receipt 1.6 apply only from their own
// version, so a receipt from an earlier kernel re-validates as it was written
// (fixtures/receipt-compat/README.md, "Changing a judgment rule").
export function validateJudgment({ judgment, packet, receiptVersion }: { judgment: unknown; packet: ReviewPacket; receiptVersion?: string }): ValidationResult {
  const violations: Violation[] = validateJudgmentShape(judgment);
  if (!isPlainObject(judgment)) {
    return { valid: false, violations };
  }
  if (isHex64(judgment.packetSha256) && judgment.packetSha256 !== packet.packetSha256) {
    violations.push({
      rule: "judgment.binding.packetSha256",
      detail: `judgment is bound to ${judgment.packetSha256} but the reviewed packet is ${packet.packetSha256}`
    });
  }
  violations.push(...deriveLogicalViolations(judgment as unknown as CriticJudgment, packet, receiptVersion === "1.7"));
  return { valid: violations.length === 0, violations };
}

function deriveLogicalViolations(judgment: CriticJudgment, packet: ReviewPacket, citationRule: boolean): Violation[] {
  const violations: Violation[] = [];
  const status = judgment.status;
  if (!JUDGMENT_STATUSES.includes(status)) {
    return violations;
  }
  const findings = Array.isArray(judgment.findings) ? judgment.findings : [];
  const claims = Array.isArray(judgment.unsupportedOrAmbiguousClaims) ? judgment.unsupportedOrAmbiguousClaims : [];
  const evidenceChecked = Array.isArray(judgment.evidenceChecked) ? judgment.evidenceChecked : [];
  const returnTo = judgment.criticRouting?.returnTo;
  // Array elements are validated for objectness by validateJudgmentShape,
  // but deriveLogicalViolations must never dereference a non-object: the
  // gate fails closed with violations, it never throws.
  const isPass = (entry: unknown): boolean => isPlainObject(entry) && entry.result === "PASS";
  const coverage = obligationCoverage(judgment, packet, violations, citationRule);

  if (status === "APPROVED") {
    // Every recorded finding blocks approval, minor included: findings are
    // only for material problems, so there is no non-blocking channel.
    if (findings.length > 0) {
      violations.push({
        rule: "judgment.contradiction.approvedWithFinding",
        detail: `${findings.length} finding(s) accompany APPROVED; findings are for material problems, so a proportionate approval records none`
      });
    }
    if (claims.length > 0) {
      violations.push({
        rule: "judgment.contradiction.approvedWithUnsupportedClaim",
        detail: `${claims.length} unsupported or ambiguous claim(s) accompany APPROVED`
      });
    }
    if (evidenceChecked.some((entry) => !isPass(entry))) {
      violations.push({
        rule: "judgment.contradiction.approvedWithUnpassedJudgmentEvidence",
        detail: "evidenceChecked contains FAIL or NOT_RUN alongside APPROVED"
      });
    }
    // Read from the packet, not the judgment: a failed or timed-out
    // declared check blocks approval whatever the critic recorded.
    if (packet.checkEvidence.some((entry) => entry.exitStatus !== 0 || entry.timedOut)) {
      violations.push({
        rule: "judgment.contradiction.approvedWithFailedPacketEvidence",
        detail: "packet checkEvidence contains a failed or timed-out command alongside APPROVED"
      });
    }
    if (coverage.unmet > 0) {
      violations.push({
        rule: "judgment.contradiction.approvedWithUnmetObligation",
        detail: `${coverage.unmet} declared obligation(s) are FAIL or UNSUPPORTED alongside APPROVED`
      });
    }
    // criticRouting.returnTo (Landing, Human) is part of the critic's output
    // contract and is checked here for consistency only; a route grants no
    // landing or workflow authority (I8). Reference: docs/routes.md,
    // "APPROVED"; prompts/critic.md.
    if (returnTo !== "Landing") {
      violations.push({
        rule: "judgment.contradiction.approvedReturnTo",
        detail: `APPROVED must return to Landing, got ${String(returnTo)}`
      });
    }
  }

  if (status !== "APPROVED" && returnTo === "Landing") {
    violations.push({
      rule: "judgment.contradiction.nonApprovedReturnToLanding",
      detail: `${status} cannot route to Landing`
    });
  }

  if (status === "ESCALATE" && returnTo !== "Human") {
    violations.push({
      rule: "judgment.contradiction.escalateReturnTo",
      detail: `ESCALATE must return to Human, got ${String(returnTo)}`
    });
  }

  if (status === "LOOP" && findings.length === 0) {
    violations.push({
      rule: "judgment.contradiction.loopWithoutFindings",
      detail: "LOOP requires at least one worker-repairable finding"
    });
  }

  if (
    (status === "BLOCKED" || status === "ESCALATE") &&
    findings.length === 0 &&
    claims.length === 0 &&
    coverage.unmet === 0 &&
    evidenceChecked.every(isPass)
  ) {
    violations.push({
      rule: "judgment.contradiction.nonApprovalWithoutReason",
      detail: `${status} requires a finding, an unsupported claim, or non-PASS checked evidence`
    });
  }

  return violations;
}

// Packet 1.1 declares bounded obligations: every acceptance criterion and
// every worker claim, addressed by position. The validator, not the
// critic's prose, decides whether each one received exactly one verdict.
// Legacy packets declare no obligations and are not subject to this rule.
// Coverage is checked by index only. A judgment that swaps two verdicts but
// still covers every index passes, so the packet's arrays must keep the
// intent's order exactly (build-packet.ts).
// Reference: prompts/critic.md (obligationVerdicts); conformance A2 and A3.
function obligationCoverage(judgment: CriticJudgment, packet: ReviewPacket, violations: Violation[], citationRule: boolean): { unmet: number } {
  if (packet.version !== PACKET_VERSION && packet.version !== SNAPSHOT_PACKET_VERSION) {
    return { unmet: 0 };
  }
  const verdicts = judgment.obligationVerdicts;
  if (!Array.isArray(verdicts)) {
    violations.push({ rule: "judgment.coverage.missingVerdicts", detail: "the packet declares obligations but the judgment has no obligationVerdicts" });
    return { unmet: 0 };
  }
  const declared: Record<ObligationKind, number> = {
    criterion: Array.isArray(packet.acceptanceCriteria) ? packet.acceptanceCriteria.length : 0,
    claim: packet.snapshot?.claims.length ?? (Array.isArray(packet.workerClaims) ? packet.workerClaims.length : 0)
  };
  const seen = new Set<string>();
  let unmet = 0;
  for (const entry of verdicts as unknown[]) {
    if (!isPlainObject(entry) || (entry.obligation !== "criterion" && entry.obligation !== "claim") || !Number.isSafeInteger(entry.index)) {
      continue;
    }
    const kind = entry.obligation as ObligationKind;
    const index = entry.index as number;
    const key = `${kind}:${index}`;
    if (index < 0 || index >= declared[kind]) {
      violations.push({ rule: "judgment.coverage.unknownObligation", detail: `${key} does not name a declared obligation` });
      continue;
    }
    if (seen.has(key)) {
      violations.push({ rule: "judgment.coverage.duplicateObligation", detail: `${key} has more than one verdict` });
      continue;
    }
    seen.add(key);
    if (citationRule && !packet.snapshot && entry.result === "PASS") {
      for (const cited of unadmittedCitations(String(entry.evidence), packet)) {
        violations.push(violation("judgment.citation.unadmitted", `${key} PASS cites ${cited}, which is not in the packet's admitted evidence`));
      }
    }
    if (packet.snapshot && entry.result === "PASS") {
      const criterion = kind === "criterion" ? index : packet.snapshot.claims[index]!.criterion;
      const paths = packet.snapshot.requiredByCriterion[criterion]!;
      const evidence = String(entry.evidence);
      const cited = packet.supportingContents.some(file => {
        if (!paths.includes(file.path)) return false;
        const start = file.selection.kind === "full-file" ? 1 : file.selection.startLine;
        const end = file.selection.kind === "full-file" ? file.content.replace(/\n$/, "").split("\n").length : file.selection.endLine;
        return evidence.split(`${file.path}:`).slice(1).some(tail => {
          const line = Number(/^([0-9]+)/.exec(tail)?.[1]);
          return line >= start && line <= end;
        });
      });
      if (!cited) violations.push(violation("judgment.coverage.snapshotLocation", `${key} needs an admitted path:line citation`));
    }
    if (entry.result !== "PASS") {
      unmet += 1;
    }
  }
  const missing: string[] = [];
  for (const kind of ["criterion", "claim"] as const) {
    for (let index = 0; index < declared[kind]; index += 1) {
      if (!seen.has(`${kind}:${index}`)) missing.push(`${kind}:${index}`);
    }
  }
  if (missing.length > 0) {
    violations.push({ rule: "judgment.coverage.missingObligation", detail: `no verdict for ${missing.join(", ")}` });
  }
  return { unmet };
}

// A change packet's PASS rests on admitted evidence (eligibility), so every
// path:line it cites must name something the packet contains: a changed
// file, a supporting file within its admitted lines, or a file of the
// packet view within its length. Missing citations are not checked here,
// only wrong ones, so judgments from earlier kernels that cite nothing still
// verify. Snapshot packets have the stronger rule above. Changed-file line
// numbers are not checked against the diff.
// Reference: prompts/critic.md (verdict evidence); docs/trust-model.md.
const CITATION = /(?<![\w./:@~+-])((?:[\w@~+-][\w@~+.-]*\/)*[\w@~+-][\w@~+.-]*\.[A-Za-z][A-Za-z0-9]*):([0-9]+)(?:[-\u2013]([0-9]+))?/g;

export function unadmittedCitations(evidence: string, packet: ReviewPacket): string[] {
  const out: string[] = [];
  let view: { path: string; lines: number }[] | null = null;
  for (const match of evidence.matchAll(CITATION)) {
    const [whole, path, first, last] = match as unknown as [string, string, string, string | undefined];
    const start = Number(first);
    const end = last === undefined ? start : Number(last);
    if (path === "packet.json") continue;
    if (Array.isArray(packet.changedFiles) && packet.changedFiles.includes(path)) continue;
    if (typeof packet.diff === "string" && (packet.diff.includes(`+++ b/${path}\n`) || packet.diff.includes(`--- a/${path}\n`))) continue;
    const supporting = (packet.supportingContents ?? []).filter((file) => file.path === path);
    if (supporting.some((file) => {
      const from = file.selection.kind === "full-file" ? 1 : file.selection.startLine;
      const to = file.selection.kind === "full-file" ? file.content.replace(/\n$/, "").split("\n").length : file.selection.endLine;
      return start >= from && end <= to && start <= end;
    })) continue;
    if (supporting.length === 0) {
      view ??= viewFiles(packet);
      const file = view.find((entry) => entry.path === path || entry.path === `packet/${path}`);
      if (file !== undefined && start >= 1 && end <= file.lines && start <= end) continue;
    }
    out.push(whole);
  }
  return out;
}

function viewFiles(packet: ReviewPacket): { path: string; lines: number }[] {
  try {
    return packetView(packet).map((file) => ({ path: file.path, lines: file.content.replace(/\n$/, "").split("\n").length }));
  } catch {
    return [];
  }
}

export function invalidResult(violations: Violation[]): ValidationResult {
  return { valid: false, violations };
}

export { violation };
