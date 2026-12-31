// Verification of receipt 1.7 only. Nothing here runs or prepares a critic.
//
// Receipt 1.7 was written by an experiment that split the critic into an
// assessment process and a resumed judgment process (commits 667c57a to
// a15460d, never published to npm). That execution path is gone: a review is one
// critic call and writes receipt 1.6. The receipts it left are still evidence,
// so these checks are kept as the experiment wrote them. They show that a
// receipt is consistent, not that its phases ran.
// Reference: docs/maintainer/staged-judgment-experiment.md; pinned by
// fixtures/receipt-compat/v1.7 and tests/inline-verdict.ts.
import { claudeRecordedSelection } from "./adapters/reviewer/claude.ts";
import { canonicalize, sha256Hex } from "./core/canonical.ts";
import { isPlainObject } from "./core/helpers.ts";
import { declaredObligations } from "./core/obligations.ts";
import type { ReviewPacket } from "./core/types.ts";

function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return isPlainObject(value) && Object.keys(value).length === expected.length && expected.every(k => Object.hasOwn(value, k));
}
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const textArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(nonempty);
function assessmentProblem(value: unknown, packet: ReviewPacket, sessionId: string): string | null {
  if (!keys(value, ["phase", "version", "sessionId", "packetSha256", "obligations"]) || value.phase !== "assessment" || value.version !== "1" || value.sessionId !== sessionId || value.packetSha256 !== packet.packetSha256 || !Array.isArray(value.obligations)) return "assessment identity or phase is invalid";
  const required = declaredObligations(packet);
  if (value.obligations.length !== required.length) return "assessment obligation coverage differs";
  const seen = new Set<string>();
  for (const entry of value.obligations) {
    if (!keys(entry, ["obligation", "index", "scopeQualification", "supportingEvidence", "adverseEvidence", "missingProof", "inference", "selfCheck"])) return "assessment obligation fields are invalid (verdicts and routes are forbidden)";
    const id = `${entry.obligation}:${entry.index}`;
    if (seen.has(id) || !required.some(r => r.obligation === entry.obligation && r.index === entry.index)) return "assessment obligation identity differs";
    seen.add(id);
    if (!nonempty(entry.scopeQualification) || !textArray(entry.missingProof)) return "assessment scope or missing proof is invalid";
    for (const name of ["supportingEvidence", "adverseEvidence"]) {
      const items = entry[name];
      if (!Array.isArray(items) || !items.every(e => keys(e, ["citation", "observation", "applicability"]) && Object.values(e).every(nonempty))) return "assessment concrete evidence or applicability is invalid";
    }
    if (!keys(entry.inference, ["summary", "evidence"]) || !nonempty(entry.inference.summary) || !textArray(entry.inference.evidence) || entry.inference.evidence.length === 0) return "assessment evidence-linked inference is missing";
    if (!keys(entry.selfCheck, ["action", "summary"]) || !["affirm", "correct"].includes(String(entry.selfCheck.action)) || !nonempty(entry.selfCheck.summary)) return "assessment self-check is invalid";
  }
  return null;
}
const assessmentHash = (value: unknown): string => sha256Hex(canonicalize(value));
function judgmentPhaseProblem(value: unknown, sessionId: string, packetSha256: string, hash: string): string | null {
  if (!keys(value, ["phase", "sessionId", "packetSha256", "assessmentSha256", "assessmentConsistent", "diagnostic", "judgment"]) || value.phase !== "judgment" || value.sessionId !== sessionId || value.packetSha256 !== packetSha256 || value.assessmentSha256 !== hash) return "judgment phase or continuation identity differs";
  if (value.assessmentConsistent !== true || value.diagnostic !== "") return "critic reported material assessment inconsistency; diagnostic preserved, no retry";
  return null;
}

/** Receipt consistency only: phase provenance does not authenticate execution. */
export function phaseProvenanceProblem(phases: unknown, packet: ReviewPacket, judgment: unknown, finalFlags: unknown, finalPolicy: unknown): string | null {
  if (!keys(phases, ["version", "mode", "sessionId", "sessionWorkspace", "assessmentReference", "packetSha256", "timeoutMs", "maxBudgetUsd", "records", "assessment", "assessmentSha256", "continuation", "cleanup"]) || phases.version !== "1" || !nonempty(phases.sessionWorkspace) || phases.assessmentReference !== "assessment.json" || phases.mode !== "assessment-then-judgment" || !nonempty(phases.sessionId) || !/^[0-9a-f-]{36}$/.test(phases.sessionId) || phases.packetSha256 !== packet.packetSha256 || !Number.isSafeInteger(phases.timeoutMs) || Number(phases.timeoutMs) <= 0 || typeof phases.maxBudgetUsd !== "number" || !Number.isFinite(phases.maxBudgetUsd) || phases.maxBudgetUsd <= 0 || !Array.isArray(phases.records) || phases.records.length > 2 || !nonempty(phases.cleanup)) return "phase provenance shape or identity is invalid";
  const flags = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
  let earlierCost = 0;
  for (const [index, entry] of phases.records.entries()) {
    const name = index === 0 ? "assessment" : "judgment";
    if (!isPlainObject(entry) || !isPlainObject(entry.execution) || !["completed", "failed"].includes(String(entry.execution.status)) || entry.phase !== name || entry.cwd !== phases.sessionWorkspace || entry.sessionId !== phases.sessionId || entry.packetSha256 !== packet.packetSha256 || !flags(entry.invocationFlags) || !isPlainObject(entry.policyIdentity) || !/^[a-f0-9]{64}$/.test(String(entry.rawOutputSha256)) || !Number.isSafeInteger(entry.timeoutMs) || Number(entry.timeoutMs) <= 0 || Number(entry.timeoutMs) > Number(phases.timeoutMs) || typeof entry.maxBudgetUsd !== "number" || entry.maxBudgetUsd <= 0 || entry.maxBudgetUsd > phases.maxBudgetUsd - earlierCost) return "phase record identity or total budget differs";
    if (judgment !== null && (entry.execution.status !== "completed" || typeof entry.reportedTotalCostUsd !== "number")) return "judgment requires completed cost-accounted phases";
    const args = entry.invocationFlags;
    const selected = claudeRecordedSelection(args);
    if (selected.model.length !== 1 || selected.effort.length !== 1 || args.filter(f => f === "--json-schema").length !== 1 || args.filter(f => f === "--max-budget-usd").length !== 1) return "phase configuration or schema options are missing or duplicated";
    const option = index === 0 ? "--session-id" : "--resume";
    if (args.filter(v => v === option).length !== 1 || args[args.indexOf(option) + 1] !== phases.sessionId || args.includes(index === 0 ? "--resume" : "--session-id") || args.includes("--no-session-persistence") || args[args.indexOf("--max-budget-usd") + 1] !== String(entry.maxBudgetUsd)) return "phase continuation flags differ";
    if (!["--restricted", "--disable-slash-commands", "--strict-mcp-config"].every(f => args.includes(f)) || args[args.indexOf("--tools") + 1] !== "Read,Glob,Grep" || args[args.indexOf("--permission-mode") + 1] !== "plan" || args[args.indexOf("--disallowedTools") + 1] !== "WebSearch") return "phase isolation flags differ";
    for (const key of ["effectiveCriticPromptSha256", "effectiveJudgmentSchemaSha256"]) if (!/^[a-f0-9]{64}$/.test(String(entry.policyIdentity[key]))) return "phase policy identity invalid";
    if (sha256Hex(args[args.indexOf("--json-schema") + 1] ?? "") !== entry.policyIdentity.effectiveJudgmentSchemaSha256) return "phase schema policy differs";
    if (index === 1) {
      const first = phases.records[0] as Record<string, unknown>;
      const firstFlags = first.invocationFlags as string[];
      if (canonicalize(selected) !== canonicalize(claudeRecordedSelection(firstFlags))) return "phase model or effort differs";
    }
    if (entry.reportedTotalCostUsd !== null) {
      if (typeof entry.reportedTotalCostUsd !== "number" || !Number.isFinite(entry.reportedTotalCostUsd) || entry.reportedTotalCostUsd < earlierCost) return "phase reported cost invalid";
      earlierCost = entry.reportedTotalCostUsd;
    }
  }
  if (phases.assessment !== null && (assessmentProblem(phases.assessment, packet, phases.sessionId) !== null || assessmentHash(phases.assessment) !== phases.assessmentSha256)) return "accepted assessment or hash differs";
  if (phases.assessment === null && phases.assessmentSha256 !== null) return "assessment hash without artifact";
  if (judgment !== null) {
    if (phases.records.length !== 2 || phases.assessment === null || phases.cleanup !== "completed" || judgmentPhaseProblem(phases.continuation, phases.sessionId, packet.packetSha256, String(phases.assessmentSha256)) !== null || !isPlainObject(phases.continuation) || canonicalize(phases.continuation.judgment) !== canonicalize(judgment) || earlierCost > phases.maxBudgetUsd) return "judgment lacks complete consistent two-phase provenance";
    const last = phases.records[1] as Record<string, unknown>;
    if (canonicalize(last.invocationFlags) !== canonicalize(finalFlags) || canonicalize(last.policyIdentity) !== canonicalize(finalPolicy)) return "final provenance differs from judgment phase";
  }
  return null;
}
