import { canonicalize, computeContentSha256 } from "./canonical.ts";
import { isHex64, isPlainObject, violation } from "./helpers.ts";
import type { SnapshotSubject, Violation } from "./types.ts";

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function objectId(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export function snapshotViolations(record: Record<string, unknown>, packet: boolean): Violation[] {
  const subject = record.snapshot;
  const criteria = record.acceptanceCriteria;
  const problems: Violation[] = [];
  const fail = (detail: string) => problems.push(violation("snapshot.binding", detail));
  if (!isPlainObject(subject) || !text(subject.repository) || !objectId(subject.commit) ||
      subject.commit !== record.candidate || !objectId(subject.tree) || subject.tree.length !== subject.commit.length ||
      (packet && subject.tree !== record.candidateTree)) fail("Expected matching snapshot repository, commit and tree");
  if (["base", "diff", "diffStat", "changedFiles", "current", "supportingFiles"].some(key => key in record) ||
      !Array.isArray(record.workerClaims) || record.workerClaims.length !== 0) fail("Snapshot cannot contain change fields or worker claims");
  if (!isPlainObject(subject) || !Array.isArray(criteria) || !criteria.length || !Array.isArray(subject.files) ||
      !subject.files.length || !Array.isArray(subject.requiredByCriterion) || subject.requiredByCriterion.length !== criteria.length ||
      !Array.isArray(subject.claims) || !subject.claims.length) {
    fail("Declare snapshot claims, files and required evidence for every criterion");
    return problems;
  }
  const files = new Map<string, number>();
  for (const [index, file] of subject.files.entries()) {
    if (!isPlainObject(file) || !text(file.path) || file.path.split("/").some(part => !part || part === "." || part === "..") ||
        files.has(file.path) || file.commit !== subject.commit || !objectId(file.blob) || !isHex64(file.includedContentSha256) ||
        (("startLine" in file || "endLine" in file) && (!Number.isSafeInteger(file.startLine) || !Number.isSafeInteger(file.endLine) ||
          Number(file.startLine) < 1 || Number(file.endLine) < Number(file.startLine)))) {
      fail(`Invalid or wrong-revision evidence reference: files[${index}]`);
      continue;
    }
    files.set(file.path, index);
  }
  for (const [index, required] of subject.requiredByCriterion.entries()) {
    if (!Array.isArray(required) || !required.length) fail(`Evidence gap for criterion:${index}`);
    else for (const path of required) if (!text(path) || !files.has(path)) fail(`Evidence gap for criterion:${index}: ${JSON.stringify(path)}`);
  }
  for (const [index, claim] of subject.claims.entries()) {
    if (!isPlainObject(claim) || !text(claim.speaker) || !text(claim.quote) || !text(claim.qualifications) ||
        !text(claim.path) || !files.has(claim.path) || !Number.isSafeInteger(claim.line) || Number(claim.line) < 1 ||
        !Number.isSafeInteger(claim.criterion) || !Array.isArray(subject.requiredByCriterion[Number(claim.criterion)]) ||
        !subject.requiredByCriterion[Number(claim.criterion)].includes(claim.path)) fail(`Missing attribution or evidence for claim:${index}`);
  }
  if (packet) {
    if (!Array.isArray(record.checkEvidence) || !record.checkEvidence.length || record.checkEvidence.some(check =>
      !isPlainObject(check) || !text(check.command) || /\.\.\.\[(?:omitted|truncated) \d+ of \d+ bytes/.test(`${check.stdout}\n${check.stderr}`))) fail("Missing or truncated snapshot check");
    if (Number(record.maxPacketBytes) > 180000 || Number(record.packetBytes) > Number(record.maxPacketBytes)) fail("Snapshot exceeds maximum budget");
    if (!problems.length) problems.push(...snapshotContentViolations(subject as unknown as SnapshotSubject, record.supportingContents));
  }
  return problems;
}

export function snapshotContentViolations(subject: SnapshotSubject, contents: unknown): Violation[] {
  const gap = (detail: string) => [violation("snapshot.evidence", detail)];
  if (!Array.isArray(contents) || contents.length !== subject.files.length) return gap("Missing selected snapshot evidence");
  for (const [index, file] of subject.files.entries()) {
    const entry = contents[index];
    const selection = file.startLine === undefined ? { kind: "full-file" } : { kind: "line-range", startLine: file.startLine, endLine: file.endLine };
    if (!isPlainObject(entry) || entry.path !== file.path || canonicalize(entry.selection) !== canonicalize(selection) ||
        !text(entry.content) || computeContentSha256(entry.content) !== file.includedContentSha256) return gap(`Evidence mismatch: ${file.path}`);
    for (const claim of subject.claims.filter(item => item.path === file.path)) {
      const offset = claim.line - (file.startLine ?? 1);
      const lines = entry.content.split("\n");
      if (offset < 0 || !lines.slice(offset, offset + claim.quote.split("\n").length).join("\n").includes(claim.quote)) {
        return gap(`Quotation mismatch: ${file.path}:${claim.line}`);
      }
    }
  }
  return [];
}
