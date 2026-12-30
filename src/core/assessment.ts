// Structural evidence assessment only. The kernel checks identity and coverage,
// never whether the critic's observations, inference or self-check are true.
import { canonicalize, sha256Hex } from "./canonical.ts";
import { isPlainObject } from "./helpers.ts";
import { declaredObligations } from "./obligations.ts";
import type { ReviewPacket } from "./types.ts";

const text = { type: "string", minLength: 1 };
const strings = { type: "array", items: text };
const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const evidence = object({ citation: text, observation: text, applicability: text });
export const ASSESSMENT_SCHEMA = object({
  phase: { type: "string", const: "assessment" }, version: { type: "string", const: "1" },
  sessionId: text, packetSha256: text,
  obligations: { type: "array", items: object({
    obligation: { type: "string", enum: ["criterion", "claim"] }, index: { type: "integer", minimum: 0 },
    scopeQualification: text,
    supportingEvidence: { type: "array", items: evidence }, adverseEvidence: { type: "array", items: evidence },
    missingProof: strings, inference: object({ summary: text, evidence: { ...strings, minItems: 1 } }),
    selfCheck: object({ action: { type: "string", enum: ["affirm", "correct"] }, summary: text })
  }) }
});

function keys(value: unknown, expected: string[]): value is Record<string, unknown> {
  return isPlainObject(value) && Object.keys(value).length === expected.length && expected.every(k => Object.hasOwn(value, k));
}
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const textArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(nonempty);
export function assessmentProblem(value: unknown, packet: ReviewPacket, sessionId: string): string | null {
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
export const assessmentHash = (value: unknown): string => sha256Hex(canonicalize(value));
export function judgmentPhaseSchema(schema: string, count: number): string {
  const judgment = JSON.parse(schema);
  delete judgment.$schema; delete judgment.$id;
  judgment.properties.obligationVerdicts.minItems = count;
  judgment.properties.obligationVerdicts.maxItems = count;
  return JSON.stringify(object({ phase: { type: "string", const: "judgment" }, sessionId: text, packetSha256: text,
    assessmentSha256: text, assessmentConsistent: { type: "boolean" }, diagnostic: { type: "string" }, judgment }));
}
export function phaseResult(stdout: string): { envelope: Record<string, unknown>; value: unknown } {
  const envelope: unknown = JSON.parse(stdout);
  if (!isPlainObject(envelope) || envelope.is_error === true || envelope.type !== "result") throw new Error("phase result envelope is invalid");
  const value = typeof envelope.result === "string" ? JSON.parse(envelope.result) : envelope.structured_output;
  if (envelope.structured_output !== undefined && canonicalize(value) !== canonicalize(envelope.structured_output)) throw new Error("phase structured output and result disagree");
  return { envelope, value };
}
export function judgmentPhaseProblem(value: unknown, sessionId: string, packetSha256: string, hash: string): string | null {
  if (!keys(value, ["phase", "sessionId", "packetSha256", "assessmentSha256", "assessmentConsistent", "diagnostic", "judgment"]) || value.phase !== "judgment" || value.sessionId !== sessionId || value.packetSha256 !== packetSha256 || value.assessmentSha256 !== hash) return "judgment phase or continuation identity differs";
  if (value.assessmentConsistent !== true || value.diagnostic !== "") return "critic reported material assessment inconsistency; diagnostic preserved, no retry";
  return null;
}
