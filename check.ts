#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

import { canonicalPacketBytes, computeContentSha256, computePacketSha256, sha256Hex } from "./src/core/canonical.ts";
import { evaluatePacketBudget } from "./src/core/budget.ts";
import { deriveRoute } from "./src/core/derive-route.ts";
import { validatePacket } from "./src/core/packet-schema.ts";
import { validateJudgment } from "./src/core/validate-judgment.ts";
import { validateIntent } from "./src/core/validate-intent.ts";
import type { ReviewPacket, ReviewReceipt, RuntimeExecution, RuntimeFailureReason, ValidationResult, Violation } from "./src/core/types.ts";
import { createGitSnapshotReader } from "./src/adapters/git-snapshot-reader.ts";
import { runDeclaredChecks } from "./src/adapters/check-runner.ts";
import { createFsArtifactStore, readJsonFile } from "./src/adapters/fs-artifact-store.ts";
import { createRuntimeFactory, resolveReviewer } from "./src/adapters/reviewer/resolve.ts";
import { createClaudeRuntime } from "./src/adapters/reviewer/claude.ts";
import { createCodexRuntime } from "./src/adapters/reviewer/codex.ts";
import { spawnDetached } from "./src/adapters/reviewer/shared.ts";
import { buildRunCommandOutput } from "./src/cli-output.ts";
import { PACKET_VIEW_PROMPT, policyIdentityFor, resolveReviewerTimeoutMs, runCycle } from "./src/run.ts";
import { verifyReceipt } from "./src/verify.ts";
import type { CriticRequest, ReviewerRuntimePort, RuntimeInvocation, RuntimeInvocationResult } from "./src/ports/reviewer-runtime.ts";
import type { ArtifactStorePort } from "./src/ports/artifact-store.ts";
import type { SnapshotReaderPort } from "./src/ports/snapshot-reader.ts";
import type { RuntimeProbe } from "./src/core/types.ts";

const root = path.dirname(fileURLToPath(import.meta.url));
const CRITIC_PROMPT_PATH = path.join(root, "prompts", "critic.md");
const JUDGMENT_SCHEMA_PATH = path.join(root, "schemas", "judgment.schema.json");
const planPath = path.join(root, "fixtures", "check-plan.json");
const plan = JSON.parse(readFileSync(planPath, "utf8")) as {
  checks: { name: string; kind: string; fixture: string | null }[];
};

const KNOWN_KINDS = new Set([
  "validate-judgment",
  "canonical-json",
  "packet-validation",
  "budget",
  "intent-schema-parity",
  "intent-packet-admission",
  "judgment-schema-parity",
  "reviewer-invocation",
  "reviewer-usage",
  "source-invariant",
  "git-evidence-scenario",
  "check-runner-scenario",
  "prepare-cycle-scenario",
  "review-cycle-scenario",
  "memory-store-cycle-scenario",
  "verify-scenario",
  "receipt-compat",
  "resolver-scenario",
  "reviewer-selection",
  "reviewer-timeout-input"
]);

for (const check of plan.checks) {
  assert.ok(KNOWN_KINDS.has(check.kind), `unknown check kind ${check.kind} in check plan`);
}

function loadFixture(relativePath: string): any {
  return JSON.parse(readFileSync(path.join(root, "fixtures", relativePath), "utf8"));
}

function runValidateJudgmentFixture(fixture: any): void {
  const packet = fixture.packet as Partial<ReviewPacket>;
  const validation = validateJudgment({ judgment: fixture.judgment, packet: packet as ReviewPacket });
  const route = deriveRoute({
    validation,
    judgment: fixture.judgment ?? null,
    execution: completedExecution(),
    reviewerAdmitted: true,
    mutationCheck: { checked: true, changed: false }
  });
  assert.equal(validation.valid, fixture.expected.valid, fixture.name);
  assert.equal(route.route, fixture.expected.route, fixture.name);
  assert.equal(route.exitCode, fixture.expected.exitCode, fixture.name);
  const actualRules = validation.violations.map((entry) => entry.rule);
  for (const expectedRule of fixture.expected.violationRules) {
    assert.ok(actualRules.includes(expectedRule), `${fixture.name}: expected violation ${expectedRule}, got ${JSON.stringify(actualRules)}`);
  }
  if (fixture.expected.valid) {
    assert.deepEqual(actualRules, [], `${fixture.name}: expected no violations`);
  }
}

function runCanonicalJsonFixture(fixture: any): void {
  if (fixture.case === "key-order-stability") {
    const hashA = computePacketSha256(fixture.encodingA);
    const hashB = computePacketSha256(fixture.encodingB);
    assert.equal(hashA, hashB, fixture.name);
    assert.equal(hashA, fixture.expectedPacketSha256, fixture.name);
    return;
  }
  if (fixture.case === "content-hash") {
    assert.equal(computeContentSha256(fixture.content), fixture.expectedContentSha256, fixture.name);
    return;
  }
  assert.fail(`unknown canonical-json case ${fixture.case}`);
}

function runPacketValidationFixture(fixture: any): void {
  const packet = fixture.recomputePacketSha256
    ? { ...fixture.packet, packetSha256: computePacketSha256(fixture.packet) }
    : fixture.packet;
  const violations = validatePacket(packet);
  const valid = violations.length === 0;
  assert.equal(valid, fixture.expected.valid, fixture.name);
  const actualRules = violations.map((entry) => entry.rule);
  for (const expectedRule of fixture.expected.violationRules) {
    assert.ok(actualRules.includes(expectedRule), `${fixture.name}: expected violation ${expectedRule}, got ${JSON.stringify(actualRules)}`);
  }
}

function runBudgetFixture(fixture: any): void {
  const cases: any[] = fixture.cases ?? [fixture];
  for (const entry of cases) {
    const outcome = evaluatePacketBudget(entry);
    assert.equal(outcome.admitted, entry.expected.admitted, `${fixture.name}: packetBytes=${entry.packetBytes}`);
  }
}

// The JSON Schema keywords intent.schema.json is allowed to use, and the
// only ones the parity evaluator below can verify. Adding a keyword to the
// schema without teaching this evaluator about it fails the gate loudly —
// an unverified schema keyword would silently stop mirroring the validator.
const SUPPORTED_SCHEMA_KEYWORDS = new Set([
  "$schema", "$id", "title", "description", "allOf", "else", "not", "minimum",
  "type", "const", "enum", "pattern", "minLength", "minItems", "items", "required", "properties", "if", "then"
]);

// The judgment schema additionally closes its objects and bounds an index
// on both sides. Kept apart so the intent schema cannot start using any of
// these unnoticed.
const JUDGMENT_SCHEMA_KEYWORDS = new Set([...SUPPORTED_SCHEMA_KEYWORDS, "additionalProperties", "minimum", "maximum"]);

function assertOnlySupportedSchemaKeywords(schema: any, at: string, supported: Set<string> = SUPPORTED_SCHEMA_KEYWORDS): void {
  assert.ok(schema !== null && typeof schema === "object" && !Array.isArray(schema), `${at}: schema node must be a non-null object`);
  for (const keyword of Object.keys(schema)) {
    assert.ok(supported.has(keyword), `${at}: unsupported schema keyword "${keyword}" — teach the parity evaluator before using it`);
  }
  for (const [key, subschema] of Object.entries(schema.properties ?? {})) {
    assertOnlySupportedSchemaKeywords(subschema, `${at}.properties.${key}`, supported);
  }
  if (schema.items !== undefined) {
    assertOnlySupportedSchemaKeywords(schema.items, `${at}.items`, supported);
  }
  for (const entry of schema.allOf ?? []) assertOnlySupportedSchemaKeywords(entry, `${at}.allOf`, supported);
  for (const branch of ["if", "then", "else", "not"] as const) {
    if (schema[branch] !== undefined) {
      assertOnlySupportedSchemaKeywords(schema[branch], `${at}.${branch}`, supported);
    }
  }
}

function schemaTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

// Evaluates exactly the subset above against one value. Nullable type
// arrays ("array", "null") mirror validateIntent's `?? []` coercion of the
// optional disclosure fields: a present-but-null value counts as absent.
function schemaValidate(schema: any, value: unknown): boolean {
  if (schema.const !== undefined) {
    return JSON.stringify(value) === JSON.stringify(schema.const);
  }
  if (schema.enum !== undefined && !schema.enum.some((entry: unknown) => JSON.stringify(entry) === JSON.stringify(value))) {
    return false;
  }
  if (schema.not !== undefined && schemaValidate(schema.not, value)) return false;
  for (const entry of schema.allOf ?? []) if (!schemaValidate(entry, value)) return false;
  if (schema.if !== undefined) {
    const branch = schemaValidate(schema.if, value) ? schema.then : schema.else;
    if (branch !== undefined && !schemaValidate(branch, value)) return false;
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = schemaTypeOf(value);
    if (!allowed.includes(actual) && !(allowed.includes("integer") && Number.isInteger(value))) return false;
    if (value === null) return true;
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) return false;
  if (typeof value === "number" && schema.maximum !== undefined && value > schema.maximum) return false;
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) return false;
    if (schema.pattern !== undefined && new RegExp(schema.pattern).test(value) === false) return false;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return false;
    if (schema.items !== undefined) {
      for (const item of value) {
        if (!schemaValidate(schema.items, item)) return false;
      }
    }
  }
  if (schemaTypeOf(value) === "object") {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) return false;
    }
    for (const [key, subschema] of Object.entries(schema.properties ?? {})) {
      if (Object.prototype.hasOwnProperty.call(record, key) && !schemaValidate(subschema, record[key])) return false;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!Object.prototype.hasOwnProperty.call(schema.properties ?? {}, key)) return false;
      }
    }
  }
  return true;
}

function runIntentSchemaParityFixture(fixture: any): void {
  const schema = JSON.parse(readFileSync(path.join(root, "schemas", "intent.schema.json"), "utf8"));
  assertOnlySupportedSchemaKeywords(schema, "intent.schema.json");
  assert.ok(schema.required.includes("intentVersion"), "intent schema must pin intentVersion");
  const packet = loadFixture("receipt-compat/v1.5/snapshot-missing-location/packet.json");
  const snapshot = { ...packet, intentVersion: "3", checks: [{ command: "cat text" }] };
  delete snapshot.callerRequest;
  for (const [intent, expected] of [[snapshot, true], [{ ...snapshot, base: packet.candidate }, false], [{ ...snapshot, workerClaims: ["worker"] }, false], [{ ...snapshot, snapshot: { ...snapshot.snapshot, claims: [] } }, false]] as const) {
    assert.equal(schemaValidate(schema, intent), expected);
    assert.equal(validateIntent(intent).length === 0, expected);
  }
  for (const entry of fixture.cases) {
    const kernelValid = validateIntent(entry.intent).length === 0;
    const schemaValid = schemaValidate(schema, entry.intent);
    assert.equal(kernelValid, entry.expectedValid, `${entry.name}: kernel validator verdict`);
    assert.equal(schemaValid, entry.expectedValid, `${entry.name}: schema verdict`);
    assert.equal(schemaValid, kernelValid, `${entry.name}: schema and validator must agree`);
  }
}

// INV-4: admission implies a packet. Any intent validateIntent admits must
// reach a persisted packet; a refusal that packet validation would make has
// to be made at admission, before a declared check can run. Admission may be
// stricter than packet validation, never looser. The edge values are placed
// by this test in every caller string position, so the property does not
// depend on which positions the validator happens to examine.
// Reference: docs/integration-protocol.md "Preflight"; audit finding C-06.
function runIntentPacketAdmissionFixture(fixture: any): void {
  const repo = buildScenarioRepo();
  const runsDir = mkdtempSync(path.join(tmpdir(), "torture-admission-"));
  try {
    const subject = { repo: repo.dir, base: repo.base, candidate: repo.candidate };
    const valid: Record<string, unknown> = {
      intentVersion: "2", ...subject, mission: "m", acceptanceCriteria: ["c"], intentSource: "harness", callerRequest: "r",
      workerClaims: ["w"], checks: [{ command: "true" }], supportingFiles: [{ path: "b.txt" }], knownRisks: ["k"], omittedEvidence: ["o"]
    };
    const positions: Record<string, (edge: string) => unknown> = {
      mission: (edge) => edge, callerRequest: (edge) => edge, acceptanceCriteria: (edge) => ["c", edge], workerClaims: (edge) => [edge],
      knownRisks: (edge) => ["k", edge], omittedEvidence: (edge) => [edge], checks: (edge) => [{ command: edge }]
    };
    const candidates: { name: string; intent: Record<string, unknown> }[] = [];
    for (const [field, make] of Object.entries(positions)) {
      // Empty, whitespace-only, and two values that are not ECMAScript
      // whitespace and so must be admitted and survive to the packet.
      for (const edge of ["", " ", "\t\n", " ", "​", " x "]) {
        if (field === "checks" && edge === "​") continue; // not a runnable command
        candidates.push({ name: `${field}=${JSON.stringify(edge)}`, intent: { ...valid, [field]: make(edge) } });
      }
    }
    // Every admitted parity case, rebound to a real subject with a harmless check.
    for (const entry of fixture.cases) {
      if (entry.expectedValid !== true) continue;
      const intent: Record<string, unknown> = { ...entry.intent, ...subject, checks: [{ command: "true" }] };
      if (Array.isArray(intent.supportingFiles)) intent.supportingFiles = [{ path: "b.txt" }];
      candidates.push({ name: `parity case "${entry.name}"`, intent });
    }
    let admitted = 0;
    let refused = 0;
    for (const [index, entry] of candidates.entries()) {
      if (validateIntent(entry.intent).length > 0) {
        refused += 1;
        continue;
      }
      admitted += 1;
      const outcome = runCycle({ intent: entry.intent, prepareOnly: true, outDir: path.join(runsDir, String(index)) });
      assert.equal(outcome.prepared, true, `INV-4 ${entry.name}: admitted at intent validation but no packet (${outcome.problem})`);
      const packet = readJsonFile(outcome.packetPath as string);
      assert.ok(packet.ok && validatePacket(packet.value).length === 0, `INV-4 ${entry.name}: the persisted packet validates`);
    }
    // Not vacuous in either direction.
    assert.ok(admitted >= 15, `INV-4: expected the admitted set to be exercised, got ${admitted}`);
    assert.ok(refused >= 20, `INV-4: expected blank edge values to be refused at admission, got ${refused}`);
    // The two positions audit finding C-06 named: refused at admission.
    for (const field of ["knownRisks", "omittedEvidence"]) {
      for (const edge of ["", " ", "\t\n"]) {
        assert.ok(validateIntent({ ...valid, [field]: [edge] }).some((entry) => entry.rule === `intent.schema.${field}`), `INV-4 ${field}=${JSON.stringify(edge)} is refused at admission`);
      }
    }
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

// INV-5: the published judgment schema and the kernel validator, compared
// for a judgment bound to a current-version packet. Kernel "shape" here is
// every violation that is not a contradiction, a binding, or a per-index
// coverage rule, because the schema cannot express those.
// What must hold: whatever the schema accepts, the kernel's shape rules
// accept; and every schema-derived defect (a missing required key, a wrong
// type, a value outside an enum, an empty required string) is refused by both.
// The recorded gap: the schema closes every object (additionalProperties:
// false) and the kernel ignores unknown keys. The bundled reviewer CLIs
// enforce the schema, so this matters only for an adapter that does not.
// Rejecting unknown keys is a stricter judgment rule, and frozen receipts
// must keep verifying, so it waits for the next packet version. This test
// pins the gap to exactly the unknown-key cases: it fails if the gap widens,
// and also if it closes, so that closing it is a deliberate versioned change.
// Reference: docs/governance.md GOV-10; fixtures/receipt-compat/README.md;
// audit finding C-07.
function runJudgmentSchemaParityFixture(fixture: any): void {
  const schema = JSON.parse(readFileSync(JUDGMENT_SCHEMA_PATH, "utf8"));
  assertOnlySupportedSchemaKeywords(schema, "judgment.schema.json", JUDGMENT_SCHEMA_KEYWORDS);
  const packet = fixture.packet as ReviewPacket;
  assert.equal(packet.version, "1.1", "INV-5 compares against a current-version packet");
  const SCHEMA_INEXPRESSIBLE = /^judgment\.(contradiction\.|binding\.|coverage\.(missingObligation|unknownObligation|duplicateObligation)$)/;
  const kernelShapeValid = (judgment: unknown): boolean =>
    validateJudgment({ judgment, packet }).violations.every((entry) => SCHEMA_INEXPRESSIBLE.test(entry.rule));
  // A judgment with one entry in every array, so each object level is exercised.
  const base: Record<string, any> = {
    ...structuredClone(fixture.judgment), status: "LOOP",
    findings: [{ severity: "major", faultDomain: "EVIDENCE_GAP", confidence: "HIGH", issue: "i", evidence: "e", requiredAction: "a", requiredEvidence: "r", suggestedResolution: "s" }],
    unsupportedOrAmbiguousClaims: [{ claim: "c", status: "UNSUPPORTED", requiredResolution: "r" }],
    criticRouting: { returnTo: "Worker", reason: "r" }
  };
  assert.equal(schemaValidate(schema, base), true, "INV-5: the base judgment satisfies the schema");
  assert.equal(kernelShapeValid(base), true, "INV-5: and the kernel's shape rules");

  // Walk the schema: every object node, addressed by a path into `base`.
  const nodes: { at: string; node: any; path: (string | number)[] }[] = [];
  const walk = (node: any, at: string, where: (string | number)[]): void => {
    if (node.type === "object") {
      nodes.push({ at, node, path: where });
      for (const [key, sub] of Object.entries(node.properties ?? {})) walk(sub, `${at}.${key}`, [...where, key]);
    } else if (node.type === "array" && node.items !== undefined) {
      walk(node.items, `${at}[0]`, [...where, 0]);
    }
  };
  walk(schema, "judgment", []);
  assert.equal(nodes.length, 6, "INV-5: top level, finding, evidence entry, claim, verdict and routing");
  const mutate = (where: (string | number)[], change: (target: Record<string, any>) => void): Record<string, any> => {
    const copy = structuredClone(base);
    let target: any = copy;
    for (const step of where) target = target[step];
    assert.ok(target !== undefined && typeof target === "object", `INV-5: base has no object at ${where.join(".")}`);
    change(target);
    return copy;
  };
  let defects = 0;
  const gap: string[] = [];
  for (const { at, node, path: where } of nodes) {
    assert.equal(node.additionalProperties, false, `INV-5 ${at}: the schema closes this object`);
    for (const key of node.required as string[]) {
      const sub = node.properties[key];
      const wrongType = sub.type === "string" ? 7 : "not the declared type";
      const variants: [string, (target: Record<string, any>) => void][] = [
        ["missing", (target) => { delete target[key]; }],
        ["wrong type", (target) => { target[key] = wrongType; }],
        ["null", (target) => { target[key] = null; }]
      ];
      if (sub.enum !== undefined || sub.const !== undefined) variants.push(["outside the allowed values", (target) => { target[key] = "NOT_A_DECLARED_VALUE"; }]);
      if (sub.minLength !== undefined) variants.push(["empty string", (target) => { target[key] = ""; }]);
      if (sub.minimum !== undefined) variants.push(["below minimum", (target) => { target[key] = sub.minimum - 1; }], ["fractional", (target) => { target[key] = 0.5; }]);
      if (sub.maximum !== undefined) variants.push(["above maximum", (target) => { target[key] = sub.maximum + 1; }]);
      for (const [label, change] of variants) {
        const judgment = mutate(where, change);
        defects += 1;
        assert.equal(schemaValidate(schema, judgment), false, `INV-5 ${at}.${key} ${label}: the schema refuses it`);
        assert.equal(kernelShapeValid(judgment), false, `INV-5 ${at}.${key} ${label}: the kernel refuses it`);
      }
    }
    // The recorded gap, one case per object level.
    const extra = mutate(where, (target) => { target.nonBlockingNotes = ["a concern outside every field the admission rules read"]; });
    assert.equal(schemaValidate(schema, extra), false, `INV-5 ${at}: the schema refuses an unknown key`);
    if (kernelShapeValid(extra)) gap.push(at);
  }
  assert.ok(defects >= 80, `INV-5: expected the schema walk to generate the defect set, got ${defects}`);

  // The integer range. The kernel requires a safe integer, and JSON Schema's
  // "integer" alone admits any integral number, so the schema states the same
  // upper bound. Both sides are tested at the bound and one past it; an index
  // no obligation has is a coverage violation, which is not a shape rule.
  const indexSchema = schema.properties.obligationVerdicts.items.properties.index;
  assert.equal(indexSchema.minimum, 0, "INV-5: the verdict index starts at zero");
  assert.equal(indexSchema.maximum, Number.MAX_SAFE_INTEGER, "INV-5: the verdict index is bounded at the largest safe integer");
  const withIndex = (index: number) => mutate(["obligationVerdicts", 0], (target) => { target.index = index; });
  for (const index of [0, Number.MAX_SAFE_INTEGER]) {
    assert.equal(schemaValidate(schema, withIndex(index)), true, `INV-5 index ${index}: the schema accepts it`);
    assert.equal(kernelShapeValid(withIndex(index)), true, `INV-5 index ${index}: the kernel's shape rules accept it`);
  }
  for (const index of [Number.MAX_SAFE_INTEGER + 1, 2 ** 60, Number.MAX_VALUE, -1]) {
    assert.equal(Number.isInteger(index), true, `INV-5 index ${index}: an integer to JSON Schema`);
    assert.equal(schemaValidate(schema, withIndex(index)), false, `INV-5 index ${index}: the schema refuses it`);
    assert.equal(kernelShapeValid(withIndex(index)), false, `INV-5 index ${index}: the kernel refuses it`);
  }
  assert.deepEqual(gap, nodes.map((entry) => entry.at), "INV-5: the kernel admits an unknown key at every object level; this is the recorded gap (C-07). If it closed, version the rule and update this list");

  // One direction over every judgment the repository holds: a judgment the
  // schema accepts never fails the kernel's shape rules.
  const held: { name: string; judgment: unknown }[] = [];
  for (const file of readdirSync(path.join(root, "fixtures", "judgment")).filter((entry) => entry.endsWith(".json"))) {
    held.push({ name: file, judgment: loadFixture(`judgment/${file}`).judgment });
  }
  const compat = path.join(root, "fixtures", "receipt-compat");
  for (const version of readdirSync(compat).filter((entry) => entry.startsWith("v"))) {
    for (const dir of readdirSync(path.join(compat, version))) {
      const receipt = loadJson(path.join(compat, version, dir, "receipt.json"));
      if (receipt.judgment !== null) held.push({ name: `frozen ${version}/${dir}`, judgment: receipt.judgment });
    }
  }
  let schemaAccepted = 0;
  for (const entry of held) {
    if (!schemaValidate(schema, entry.judgment)) continue;
    schemaAccepted += 1;
    assert.equal(kernelShapeValid(entry.judgment), true, `INV-5 ${entry.name}: the schema accepts it, so the kernel's shape rules must`);
  }
  assert.ok(held.length >= 30 && schemaAccepted >= 5, `INV-5: ${schemaAccepted} of ${held.length} held judgments satisfy the schema`);
}

function runReviewerInvocationFixture(fixture: any): void {
  const factory = createRuntimeFactory("");
  for (const entry of fixture.cases) {
    const runtime = factory(entry.runtime);
    const label = `${fixture.name}: ${entry.runtime}`;
    const invocation = runtime.buildInvocation(fixture.input);
    const isolation = runtime.isolationEvidence();
    assert.equal(isolation.strongIsolationEquivalent, false, label);
    assert.equal(invocation.cwd, fixture.input.scratchDir, `${label}: scratch directory must be the working directory`);
    assert.ok(invocation.promptArgIndex === invocation.args.length - 1, `${label}: prompt must be the final argument`);
    assert.ok(invocation.args[invocation.promptArgIndex]?.includes(fixture.input.promptText), label);
    for (const flag of entry.expectedFlags) {
      assert.ok(invocation.args.includes(flag), `${label}: missing flag ${flag}`);
    }
    for (const forbidden of entry.forbiddenFlags) {
      assert.ok(!invocation.args.includes(forbidden), `${label}: forbidden flag ${forbidden} present`);
    }
    for (const [flag, value] of entry.expectedFlagValues ?? []) {
      const at = invocation.args.indexOf(flag);
      assert.equal(invocation.args[at + 1], value, `${label}: ${flag} value`);
    }
    if (entry.expectedJsonSchemaValue !== undefined) {
      const at = invocation.args.indexOf("--json-schema");
      assert.ok(at >= 0, `${label}: --json-schema flag missing`);
      assert.equal(invocation.args[at + 1], entry.expectedJsonSchemaValue, `${label}: meta-stripped schema value`);
    }
  }

  const completed = spawnDetached({ command: process.execPath, args: ["-e", "process.exit(0)"], cwd: root, timeoutMs: 1000 });
  assert.equal(completed.status, "completed");
  assert.equal(completed.exitStatus, 0);

  const nonzero = spawnDetached({ command: process.execPath, args: ["-e", "process.exit(7)"], cwd: root, timeoutMs: 1000 });
  assert.equal(nonzero.status, "failed");
  assert.equal(nonzero.failureReason, "nonzero-exit");
  assert.equal(nonzero.exitStatus, 7);

  const signalled = spawnDetached({
    command: process.execPath,
    args: ["-e", "process.kill(process.pid, 'SIGTERM')"],
    cwd: root,
    timeoutMs: 1000
  });
  assert.equal(signalled.status, "failed");
  assert.equal(signalled.failureReason, "signalled");
  assert.equal(signalled.signal, "SIGTERM");

  const timedOut = spawnDetached({
    command: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000)"],
    cwd: root,
    timeoutMs: 20
  });
  assert.equal(timedOut.status, "failed");
  assert.equal(timedOut.failureReason, "timed-out");
  assert.equal(timedOut.errorCode, "ETIMEDOUT");

  const spawnFailed = spawnDetached({
    command: path.join(root, "does-not-exist", "reviewer"),
    args: [],
    cwd: root,
    timeoutMs: 1000
  });
  assert.equal(spawnFailed.status, "failed");
  assert.equal(spawnFailed.failureReason, "spawn-failed");
  assert.equal(spawnFailed.errorCode, "ENOENT");
}

function runReviewerUsageFixture(fixture: any): void {
  const factory = createRuntimeFactory("");
  const runtime = factory(fixture.runtime);
  for (const entry of fixture.cases) {
    const summary = runtime.extractJudgment(
      completedInvocation(entry.stdout),
      { scratchDir: "", packetPath: "", schemaPath: "", schemaContent: "", outputPath: path.join(tmpdir(), "does-not-exist.json"), promptText: "", timeoutMs: 0 }
    );
    assert.ok(summary.judgment === null, `${fixture.name}: ${entry.label}`);
    const usage = summary.usage as Record<string, unknown>;
    for (const [key, value] of Object.entries(entry.expected)) {
      assert.deepEqual(usage[key], value, `${fixture.name}: ${entry.label}: ${key}`);
    }
  }
}

const FORBIDDEN_CORE_IMPORTS = Object.freeze([
  "node:fs",
  "node:child_process",
  "node:os",
  "node:path",
  "node:url",
  "node:http",
  "node:https",
  "node:http2",
  "node:net",
  "node:tls",
  "node:dgram",
  "node:dns"
]);

function quotedSpecifiers(source: string): string[] {
  return (source.match(/(["'])([^"'\r\n]+)\1/g) ?? []).map((token) => token.slice(1, -1));
}

function coreImportsForbidden(source: string): boolean {
  const specifiers = quotedSpecifiers(source);
  // Prefix match so adjacent specifiers carrying the same banned
  // capability (node:fs/promises) cannot slip past exact equality, and a
  // segment match so ../adapters/x.ts, ../cli.ts, and cli/index.ts all
  // trip while ../ports/ and intra-core relative imports stay silent.
  const forbiddenBuiltIn = FORBIDDEN_CORE_IMPORTS.some(
    (forbidden) => specifiers.some((spec) => spec === forbidden || spec.startsWith(`${forbidden}/`))
  );
  const forbiddenRelative = specifiers.some(
    (spec) => spec.startsWith(".") && /(^|\/)(adapters|cli)(\/|\.|$)/.test(spec)
  );
  return forbiddenBuiltIn || forbiddenRelative;
}

function corePurityViolations(coreDir: string): string[] {
  const violations: string[] = [];
  for (const file of readdirSync(coreDir, { recursive: true, encoding: "utf8" }).filter((entry) => entry.endsWith(".ts"))) {
    const source = readFileSync(path.join(coreDir, file), "utf8");
    if (coreImportsForbidden(source)) {
      violations.push(`core/${file} imports a forbidden module (node built-in, network built-in, or adapters/cli)`);
    }
  }
  return violations;
}

function runSourceInvariants(): void {
  // GOV-04: TORTURE never chooses a critic model or effort; the adapters only
  // forward the caller's selection. No source file names a provider's model,
  // so none can become a default, and only an adapter passes the settings on.
  // What each invocation holds with and without a selection is pinned by
  // tests/critic-configuration.ts.
  for (const name of readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" }).filter((entry) => entry.endsWith(".ts"))) {
    const source = readFileSync(path.join(root, "src", name), "utf8");
    assert.doesNotMatch(source, /\bgpt-|\bclaude-(?:opus|sonnet|haiku|fable|\d)/i, `${name} must not name a model`);
    if (!/^adapters[\\/]reviewer[\\/](?:claude|codex)\.ts$/.test(name)) {
      assert.ok(!/"--model"|"--effort"|model_reasoning_effort/.test(source), `${name} must leave the runtime's own model and effort flags to the adapters`);
    }
  }
  for (const runtime of [createClaudeRuntime(), createCodexRuntime()]) {
    const request = { scratchDir: "/s", packetPath: "", schemaPath: "/s/schema.json", schemaContent: "{}", outputPath: "/s/out", promptText: "p", timeoutMs: 1 };
    const flags = (invocation: RuntimeInvocation) => invocation.args.slice(0, -1).join(" ");
    assert.doesNotMatch(flags(runtime.buildInvocation(request)), /model|effort/, `${runtime.name} passes no model or effort unless the caller selected one`);
    assert.match(flags(runtime.buildInvocation({ ...request, configuration: { model: "caller-model", effort: "high" } })), /--model caller-model .*effort\W+high/, `${runtime.name} forwards the caller's selection`);
  }
  const promptSource = readFileSync(path.join(root, "prompts", "critic.md"), "utf8");
  assert.ok(promptSource.includes("Do not edit files"), "critic prompt must forbid edits");
  assert.ok(promptSource.includes("packetSha256"), "critic prompt must require the packet hash echo");
  // Every public document, and each bundled skill reference, states the
  // version it describes, and that version is the package version. A page
  // without the statement, or with a stale one, fails here, so a release
  // cannot bump the package and leave a page describing an earlier one.
  // Statements about earlier versions ("kernels up to 0.2.0-rc.12") are
  // history and are not matched. Maintainer records under docs/maintainer
  // are dated evidence about the candidate they name and are excluded.
  const packageVersion = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
  const lockfile = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")) as { version: string; packages: Record<string, { version?: string }> };
  assert.equal(lockfile.version, packageVersion, "package-lock.json states the package version");
  assert.equal(lockfile.packages[""]?.version, packageVersion, "package-lock.json root package states the package version");
  const versionStatement = /(?:describes (?:the repository development candidate |TORTURE )\*{0,2}|^Skill version |^skillVersion: "|current repository candidate is \*\*)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]*[0-9A-Za-z])?)/gm;
  const versioned = [
    "README.md", "CHANGELOG.md", "skills/torture/SKILL.md",
    ...readdirSync(path.join(root, "docs")).filter((entry) => entry.endsWith(".md")).map((entry) => `docs/${entry}`),
    ...readdirSync(path.join(root, "skills", "torture", "references")).filter((entry) => entry.endsWith(".md")).map((entry) => `skills/torture/references/${entry}`)
  ];
  assert.ok(versioned.length >= 17, "the versioned document list was read from the repository");
  for (const relative of versioned) {
    const stated = [...readFileSync(path.join(root, relative), "utf8").matchAll(versionStatement)].map((match) => match[1]);
    assert.ok(stated.length > 0, `${relative} must state the version it describes`);
    assert.deepEqual([...new Set(stated)], [packageVersion], `${relative} states the version it describes as the package version`);
  }
  // INV-6: the critic is told every admission rule it can break. Each rule
  // id the validator can emit about the content of a judgment maps to a
  // sentence in the prompt; a new rule id fails here until someone decides
  // what the critic is told. This proves the sentence is present, not that a
  // critic follows it: whether refused judgments fall is a measurement.
  // Reference: audit finding C-03; prompts/critic.md "Routes".
  const validatorSource = readFileSync(path.join(root, "src", "core", "validate-judgment.ts"), "utf8");
  const contentRules = [...new Set(validatorSource.match(/judgment\.(?:contradiction|coverage|binding)\.[A-Za-z0-9]+/g) ?? [])].sort();
  const promptStatements: Record<string, string> = {
    "judgment.binding.packetSha256": "Echo the packet's `packetSha256` exactly",
    "judgment.contradiction.approvedReturnTo": "It must be `Landing` with `APPROVED`",
    "judgment.contradiction.approvedWithFailedPacketEvidence": "`APPROVED` is refused when any `checkEvidence` entry in the packet has a nonzero `exitStatus` or `timedOut: true`",
    "judgment.contradiction.approvedWithFinding": "`APPROVED` must have an empty `findings` array",
    "judgment.contradiction.approvedWithUnmetObligation": "`APPROVED` requires every `obligationVerdicts` entry to be `PASS`",
    "judgment.contradiction.approvedWithUnpassedJudgmentEvidence": "`APPROVED` requires every `evidenceChecked` entry to be `PASS`",
    "judgment.contradiction.approvedWithUnsupportedClaim": "`APPROVED` must have an empty `unsupportedOrAmbiguousClaims` array",
    "judgment.contradiction.escalateReturnTo": "`ESCALATE` must return to `Human`",
    "judgment.contradiction.loopWithoutFindings": "`LOOP` must record at least one finding",
    "judgment.contradiction.nonApprovalWithoutReason": "`BLOCKED` and `ESCALATE` must record their reason",
    "judgment.contradiction.nonApprovedReturnToLanding": "must not be `Landing` with any other status",
    "judgment.coverage.duplicateObligation": "none duplicated",
    "judgment.coverage.missingObligation": "none skipped",
    "judgment.coverage.missingVerdicts": "exactly one verdict for every declared obligation",
    "judgment.coverage.snapshotLocation": "Each snapshot `PASS` must cite an admitted `path:line`",
    "judgment.coverage.unknownObligation": "none for an index the packet does not declare"
  };
  assert.deepEqual(Object.keys(promptStatements).sort(), contentRules, "INV-6: every content rule the validator can emit has a prompt statement, and no statement is left for a rule that is gone");
  assert.ok(contentRules.length >= 15, "INV-6: the rule ids were extracted from the validator source");
  const promptFlat = promptSource.replace(/\s+/g, " ");
  for (const [rule, statement] of Object.entries(promptStatements)) {
    assert.ok(promptFlat.includes(statement), `INV-6 ${rule}: prompts/critic.md must state "${statement}"`);
  }
  // Vocabulary the single-pass contract cannot support must not come back.
  assert.ok(!promptFlat.includes("a prior critic claim is unsupported"), "INV-6: CRITIC_ERROR must not presuppose a prior critic");
  assert.ok(promptFlat.includes("grants no authority to land"), "INV-6: returnTo is described as a consistency label, not authority");
  // Artifact creation must be exclusive at the syscall level: no
  // existence pre-check (a TOCTOU window) and a real wx open.
  const storeSource = readFileSync(path.join(root, "src", "adapters", "fs-artifact-store.ts"), "utf8");
  assert.ok(!storeSource.includes("existsSync"), "fs artifact store must not pre-check existence before writing");
  assert.ok(storeSource.includes('"wx"'), "fs artifact store must create artifacts with the exclusive wx flag");
  // Persisted-packet read-back belongs to the artifact-store port: the
  // controller must never reach around it into the filesystem adapter.
  const runSource = readFileSync(path.join(root, "src", "run.ts"), "utf8");
  assert.ok(!runSource.includes("readJsonFile"), "src/run.ts must not import or call readJsonFile");
  assert.ok(runSource.includes("store.readPacket"), "src/run.ts must read persisted packets through the store port");
  // INV-2: the controller never writes a route literal. A route comes only
  // from deriveRoute, after the critic boundary, and the skill reads a
  // route's cause from routeReason. tests/review.ts INV-2 checks the behaviour.
  assert.ok(!/route:\s*"(APPROVED|LOOP|BLOCKED|ESCALATE)"/.test(runSource), "src/run.ts must not assign a route literal; routes come from deriveRoute");
  const resultsReference = readFileSync(path.join(root, "skills", "torture", "references", "results-and-follow-up.md"), "utf8");
  assert.ok(resultsReference.includes("The cause of a `BLOCKED` route is the top-level `routeReason`"), "the skill must name routeReason as the cause of a BLOCKED route");
  const judgmentSchema = JSON.parse(readFileSync(path.join(root, "schemas", "judgment.schema.json"), "utf8"));
  assert.equal(judgmentSchema.properties.packetSha256.pattern, "^[0-9a-f]{64}$");
  // Fail-closed schema enforcement: even an empty schema contract must keep
  // the --json-schema flag so the CLI rejects the run instead of the run
  // silently losing output-shape enforcement.
  const claudeRuntime = createRuntimeFactory("")("claude");
  const emptySchemaInvocation = claudeRuntime.buildInvocation({ ...({} as any), scratchDir: "/tmp/s", packetPath: "", schemaPath: "", schemaContent: "", outputPath: "", promptText: "p", timeoutMs: 0 });
  assert.ok(emptySchemaInvocation.args.includes("--json-schema"), "empty schemaContent must keep the --json-schema flag");
  assert.equal(emptySchemaInvocation.args[emptySchemaInvocation.args.indexOf("--json-schema") + 1], "");
  // The real tree must be clean, and the scan must reach nested core
  // directories: planted violating files under a subdirectory of a
  // synthetic core tree must all be detected.
  assert.deepEqual(corePurityViolations(path.join(root, "src", "core")), [], "src/core must stay pure: no node built-ins, network built-ins, or adapters/cli imports");
  const purityTree = mkdtempSync(path.join(tmpdir(), "torture-purity-"));
  try {
    const syntheticCore = path.join(purityTree, "src", "core");
    const nested = path.join(syntheticCore, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(syntheticCore, "clean.ts"), 'import { next } from "./next.ts";\n');
    writeFileSync(path.join(nested, "network.ts"), 'import http from "node:http";\nexport const get = http;\n');
    writeFileSync(path.join(syntheticCore, "adapter-reach.ts"), 'import { createClaudeRuntime } from "../adapters/reviewer/claude.ts";\n');
    writeFileSync(path.join(syntheticCore, "cli-reach.ts"), 'import { main } from "../cli.ts";\n');
    const violations = corePurityViolations(syntheticCore);
    assert.equal(violations.length, 3, `all planted nested violations must be found: ${JSON.stringify(violations)}`);
    assert.ok(violations.some((entry) => entry.includes("nested/network.ts")), "the recursive scan must reach nested core directories");
    assert.ok(violations.some((entry) => entry.includes("adapter-reach.ts")), "adapters imports must be forbidden");
    assert.ok(violations.some((entry) => entry.includes("cli-reach.ts")), "cli imports must be forbidden");
  } finally {
    rmSync(purityTree, { recursive: true, force: true });
  }
  // Negative tests: the invariant must fire on planted imports in either
  // quote style and on the widened arms, and stay silent on clean relative
  // imports (intra-core and ports).
  assert.equal(coreImportsForbidden("import { x } from 'node:fs';"), true, "invariant must fire on single-quoted node:fs");
  assert.equal(coreImportsForbidden('import { x } from "node:fs";'), true, "invariant must fire on double-quoted node:fs");
  assert.equal(coreImportsForbidden("import http from 'node:http';"), true, "invariant must fire on single-quoted node:http");
  assert.equal(coreImportsForbidden('import https from "node:https";'), true, "invariant must fire on double-quoted node:https");
  assert.equal(coreImportsForbidden('import { readFile } from "node:fs/promises";'), true, "invariant must fire on node:fs/promises (prefix rule)");
  assert.equal(coreImportsForbidden("import http2 from 'node:http2';"), true, "invariant must fire on node:http2");
  assert.equal(coreImportsForbidden('import dgram from "node:dgram";'), true, "invariant must fire on node:dgram");
  assert.equal(coreImportsForbidden('import { createClaudeRuntime } from "../adapters/reviewer/claude.ts";'), true, "invariant must fire on adapters imports");
  assert.equal(coreImportsForbidden('import { main } from "../cli.ts";'), true, "invariant must fire on cli imports");
  assert.equal(coreImportsForbidden("import { canonicalize } from \"./canonical.ts\";"), false, "invariant must not fire on relative imports");
  assert.equal(coreImportsForbidden('import type { SnapshotReaderPort } from "../ports/snapshot-reader.ts";'), false, "invariant must not fire on ports imports");
}

interface ScenarioRepo {
  dir: string;
  base: string;
  candidate: string;
}

function buildScenarioRepo(): ScenarioRepo {
  const dir = mkdtempSync(path.join(tmpdir(), "torture-scenario-"));
  const git = (args: string[]): string => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "line1\nline2\nline3\n");
  git(["add", "a.txt"]);
  git(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"]);
  const base = git(["rev-parse", "HEAD"]);
  writeFileSync(path.join(dir, "a.txt"), "line1\nline2 changed\nline3\n");
  writeFileSync(path.join(dir, "b.txt"), "new file\n");
  git(["add", "a.txt", "b.txt"]);
  git(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "candidate"]);
  const candidate = git(["rev-parse", "HEAD"]);
  return { dir, base, candidate };
}

function runGitEvidenceScenario(): void {
  const reader = createGitSnapshotReader();
  const { dir, base, candidate } = buildScenarioRepo();
  const configureGit = (args: string[]): void => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  try {
    const range = reader.validateRange({ repo: dir, base, candidate });
    assert.ok(range.ok, JSON.stringify(range.problems));

    const evidence = reader.readEvidence({
      repo: dir,
      base,
      candidate,
      checks: [{ command: "cat a.txt" }],
      supportingFiles: [{ path: "a.txt", startLine: 2, endLine: 3 }]
    });
    assert.ok(evidence.ok, JSON.stringify(evidence).slice(0, 300));
    if (evidence.ok) {
      assert.deepEqual([...evidence.evidence.changedFiles].sort(), ["a.txt", "b.txt"]);
      assert.ok(evidence.evidence.diff.includes("+line2 changed"));
      assert.ok(evidence.evidence.diffStat.includes("2 files changed"));
      assert.ok(!evidence.evidence.diffStat.includes("diff --git"), "the diff stat must not repeat the patch, which would count it twice against the packet budget");
      assert.equal(evidence.evidence.checkEvidence[0]?.exitStatus, 0);
      assert.equal(evidence.evidence.supportingContents[0]?.content, "line2 changed\nline3");
    }

    const reversed = reader.validateRange({ repo: dir, base: candidate, candidate: base });
    assert.ok(!reversed.ok);
    assert.equal(reversed.problems[0]?.problem, "base-not-ancestor");

    const missing = reader.validateRange({ repo: dir, base: "0".repeat(40), candidate });
    assert.ok(!missing.ok);
    assert.equal(missing.problems[0]?.problem, "missing-commit");

    // Closed workspace observation: repo root, exact HEAD, and
    // clean status — or a bounded unavailable result.
    const cleanObservation = reader.observeWorkspace(dir);
    assert.ok(cleanObservation.kind === "observed", JSON.stringify(cleanObservation));
    if (cleanObservation.kind === "observed") {
      assert.equal(cleanObservation.clean, true);
      assert.equal(cleanObservation.head, candidate);
      assert.ok(path.isAbsolute(cleanObservation.repoRoot), "observation must report the resolved repository root");
    }
    writeFileSync(path.join(dir, "dirty.txt"), "dirt\n");
    const dirtyObservation = reader.observeWorkspace(dir);
    assert.ok(dirtyObservation.kind === "observed" && dirtyObservation.clean === false);
    rmSync(path.join(dir, "dirty.txt"), { force: true });

    // Ambient Git configuration must not hide untracked files from the
    // prepared-workspace cleanliness claim.
    configureGit(["config", "status.showUntrackedFiles", "no"]);
    writeFileSync(path.join(dir, "hidden-by-config.txt"), "still dirty\n");
    const configuredObservation = reader.observeWorkspace(dir);
    assert.ok(configuredObservation.kind === "observed" && configuredObservation.clean === false);
    rmSync(path.join(dir, "hidden-by-config.txt"), { force: true });
    configureGit(["config", "--unset", "status.showUntrackedFiles"]);

    const restoredObservation = reader.observeWorkspace(dir);
    assert.ok(restoredObservation.kind === "observed" && restoredObservation.clean === true);
    const unavailableObservation = reader.observeWorkspace(path.join(dir, "not-a-repository"));
    assert.ok(unavailableObservation.kind === "unavailable", "a non-repository must report a bounded unavailable observation");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  runHostileGitEvidenceScenario();
}

// Evidence bytes must not depend on the caller's Git configuration or
// environment: repository-local config, user-level config reached through
// HOME, and inherited GIT_* selectors all stay outside the packet.
// The candidate is the thing under review, so its own .gitattributes must not
// decide what evidence the critic and the checks see: `-diff` would turn its
// code into "Binary files differ", export-ignore would drop files from the
// check tree, and export-subst would rewrite their bytes.
function runCandidateAttributesScenario(): void {
  const reader = createGitSnapshotReader();
  const { dir, candidate: base } = buildScenarioRepo();
  const git = (args: string[]): string => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  try {
    writeFileSync(path.join(dir, ".gitattributes"), "code.js -diff\nhidden.txt export-ignore\nsubst.txt export-subst\n");
    writeFileSync(path.join(dir, "code.js"), "let unreviewed = true;\n");
    writeFileSync(path.join(dir, "hidden.txt"), "present\n");
    writeFileSync(path.join(dir, "subst.txt"), "$Format:%H$\n");
    git(["add", "-A"]);
    git(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "attributes"]);
    const candidate = git(["rev-parse", "HEAD"]);
    const read = reader.readEvidence({ repo: dir, base, candidate, checks: [{ command: "cat hidden.txt subst.txt" }], supportingFiles: [] });
    assert.ok(read.ok, JSON.stringify(read).slice(0, 300));
    if (read.ok) {
      assert.ok(read.evidence.diff.includes("+let unreviewed = true;"), "a candidate's own -diff attribute must not hide its code from the packet diff");
      assert.equal(read.evidence.checkEvidence[0]?.stdout, "present\n$Format:%H$\n", "a candidate's export attributes must not change the tree its checks run on");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runHostileGitEvidenceScenario(): void {
  runCandidateAttributesScenario();
  const reader = createGitSnapshotReader();
  const { dir, base, candidate } = buildScenarioRepo();
  const decoy = buildScenarioRepo();
  const hostileHome = mkdtempSync(path.join(tmpdir(), "torture-hostile-home-"));
  const request = { repo: dir, base, candidate, checks: [{ command: "cat a.txt" }], supportingFiles: [{ path: "a.txt" }] };
  const saved = { HOME: process.env.HOME, GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  const configureGit = (args: string[]): void => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  };
  try {
    const clean = reader.readEvidence(request);
    assert.ok(clean.ok, JSON.stringify(clean).slice(0, 300));

    for (const [key, value] of [
      ["color.ui", "always"],
      ["color.diff", "always"],
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.external", "false"],
      ["diff.fixture.textconv", "false"],
      ["diff.context", "0"],
      ["diff.renames", "false"],
      ["diff.algorithm", "patience"],
      ["diff.suppressBlankEmpty", "true"],
      ["diff.orderFile", "missing-order-file"]
    ]) {
      configureGit(["config", key as string, value as string]);
    }
    writeFileSync(path.join(dir, ".git", "info", "attributes"), "a.txt diff=fixture\n");
    writeFileSync(path.join(hostileHome, ".gitconfig"), "[diff]\n\trenames = false\n\trelative = true\n[color]\n\tui = always\n");
    process.env.HOME = hostileHome;
    process.env.GIT_DIR = path.join(decoy.dir, ".git");
    process.env.GIT_WORK_TREE = decoy.dir;

    const hostile = reader.readEvidence(request);
    assert.ok(hostile.ok, JSON.stringify(hostile).slice(0, 300));
    if (clean.ok && hostile.ok) {
      assert.equal(hostile.evidence.diff, clean.evidence.diff, "hostile Git configuration or environment must not change the packet diff");
      assert.equal(hostile.evidence.diffStat, clean.evidence.diffStat, "hostile Git configuration must not change the diff stat");
      assert.deepEqual(hostile.evidence.changedFiles, clean.evidence.changedFiles);
      assert.equal(hostile.evidence.supportingContents[0]?.content, clean.evidence.supportingContents[0]?.content);
      assert.equal(hostile.evidence.checkEvidence[0]?.stdout, clean.evidence.checkEvidence[0]?.stdout);
      assert.ok(!hostile.evidence.diff.includes("\u001b["), "the packet diff must carry no color escapes");
      assert.ok(hostile.evidence.diff.includes("--- a/a.txt") && hostile.evidence.diff.includes("+++ b/a.txt"), "the packet diff must keep a/ and b/ prefixes");
    }
    const observation = reader.observeWorkspace(dir);
    assert.ok(observation.kind === "observed" && observation.head === candidate, "an inherited GIT_DIR must not redirect workspace observation");
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(decoy.dir, { recursive: true, force: true });
    rmSync(hostileHome, { recursive: true, force: true });
  }
}

function runCheckRunnerScenario(): void {
  const { dir, candidate } = buildScenarioRepo();
  try {
    const outcome = runDeclaredChecks({
      repo: dir,
      candidate,
      checks: [
        { command: "cat a.txt" },
        { command: "exit 3" },
        { command: "sleep 2", timeoutMs: 150 },
        { command: "printf 'x%.0s' $(seq 1 20000)" }
      ],
      outputLimitBytes: 512
    });
    assert.ok(outcome.ok, outcome.problem);
    const cat = outcome.checkEvidence[0];
    const failed = outcome.checkEvidence[1];
    const slow = outcome.checkEvidence[2];
    const huge = outcome.checkEvidence[3];
    assert.equal(cat?.exitStatus, 0);
    assert.equal(cat?.timedOut, false);
    assert.equal(cat?.commit, candidate, "check evidence must be bound to the candidate commit");
    assert.ok(cat?.cwd.includes("torture-checks-"), "check evidence must record the extraction working directory");
    assert.equal(cat?.stdout, "line1\nline2 changed\nline3\n");
    assert.equal(failed?.exitStatus, 3);
    assert.equal(slow?.timedOut, true);
    assert.equal(slow?.exitStatus, 124);
    assert.ok((slow?.durationMs ?? 999999) < 2000);
    assert.ok(Buffer.byteLength(huge?.stdout ?? "", "utf8") < 1024);
    assert.equal(huge?.stdout, `${"x".repeat(128)}\n...[omitted 19488 of 20000 bytes: kept the first 128 and the last 384]...\n${"x".repeat(384)}`, "over-limit output keeps its first quarter and last three quarters around the omission marker");

    // Independent checks never share mutable execution state: a check that
    // rewrites a candidate file or leaves new files behind cannot change
    // what a later check observes.
    const isolated = runDeclaredChecks({
      repo: dir,
      candidate,
      checks: [
        { command: "echo tampered > a.txt && echo leftover > stray.txt" },
        { command: "cat a.txt; ls" }
      ]
    });
    assert.ok(isolated.ok, isolated.problem);
    assert.equal(isolated.checkEvidence[1]?.stdout, "line1\nline2 changed\nline3\na.txt\nb.txt\n", "a later check must observe the candidate, not an earlier check's side effects");
    assert.notEqual(isolated.checkEvidence[0]?.cwd, isolated.checkEvidence[1]?.cwd, "each check must record its own disposable extraction");

    // A check must not be able to reach a later check's extraction or index
    // through its parent directory: the next root must not exist, nor be
    // derivable from the current one, while the current check runs.
    const contaminating = runDeclaredChecks({
      repo: dir,
      candidate,
      checks: [
        { command: "for next in check-1 check-2 tree; do mkdir -p ../$next && echo injected > ../$next/stray.txt; done; echo corrupt > ../candidate.index; ls -a .. | sort | tr '\\n' ' '; echo; ls -a \"${TMPDIR:-/tmp}\" | sort | tr '\\n' ' '" },
        { command: "cat a.txt; ls -a; pwd" }
      ]
    });
    assert.ok(contaminating.ok, contaminating.problem);
    const [first, second] = contaminating.checkEvidence;
    const secondLines = (second?.stdout ?? "").split("\n");
    assert.equal(secondLines.slice(0, 3).join("\n"), "line1\nline2 changed\nline3", "the later check must see the original candidate files");
    assert.ok(!(second?.stdout ?? "").includes("stray.txt") && !(second?.stdout ?? "").includes("injected"), "an earlier check must not plant files in a later check's extraction");
    const secondRoot = path.dirname(second?.cwd ?? "");
    assert.notEqual(path.dirname(first?.cwd ?? ""), secondRoot, "each check must run under its own root");
    assert.ok(!(first?.stdout ?? "").includes(path.basename(secondRoot)), "a later check's root must not exist while an earlier check runs");
    assert.ok(!existsSync(path.dirname(first?.cwd ?? "")) && !existsSync(secondRoot), "each check root must be removed");

    const noChecks = runDeclaredChecks({ repo: dir, candidate, checks: [] });
    assert.ok(!noChecks.ok);
    assert.equal(noChecks.problem, "no-checks-declared");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function scenarioIntent(repo: ScenarioRepo) {
  return {
    intentVersion: "2" as const,
    repo: repo.dir,
    base: repo.base,
    candidate: repo.candidate,
    mission: "Change line 2 and add b.txt.",
    acceptanceCriteria: ["a.txt line 2 changed", "b.txt exists"],
    intentSource: "verbatim-request" as const,
    callerRequest: "Change line 2 and add b.txt.",
    workerClaims: ["Changed a.txt line 2", "Added b.txt"],
    checks: [{ command: "cat a.txt" }],
    supportingFiles: [{ path: "b.txt" }],
    knownRisks: [],
    omittedEvidence: []
  };
}

function outcomePacketSha256(outcome: { packetSha256?: string }): string | undefined {
  return outcome.packetSha256;
}

function runPrepareCycleScenario(): void {
  const reader = createGitSnapshotReader();
  const runsDir = mkdtempSync(path.join(tmpdir(), "torture-runs-"));
  const store = createFsArtifactStore({ baseDir: runsDir });
  const repo = buildScenarioRepo();
  try {
    const outcome = runCycle({
      intent: scenarioIntent(repo),
      prepareOnly: true,
      snapshotReader: reader,
      artifactStore: store,
      now: () => "2026-08-31T00:00:00.000Z"
    });
    assert.equal(outcome.exitCode, 0, outcome.problem);
    assert.equal(outcome.prepared, true);
    assert.equal(outcome.route, null);
    assert.ok(outcome.packetPath !== undefined);
    const stored = readJsonFile(outcome.packetPath as string);
    if (!stored.ok) {
      assert.fail(`stored packet unreadable: ${stored.problem}`);
    }
    assert.deepEqual(validatePacket(stored.value), [], "stored packet must self-validate");
    // Write-once: a second creator must never overwrite the artifact, even
    // with different bytes, and the winner's bytes must stay intact.
    // (A re-run of prepare legitimately produces a new hash: real check
    // durations differ, so the packet - and its identity - differ.)
    const packetRunDir = path.dirname(outcome.packetPath as string);
    const packetTarget = path.join(packetRunDir, "packet.json");
    const packetBytesBefore = readFileSync(packetTarget, "utf8");
    const overwrite = store.writePacket(packetRunDir, { ...(stored.value as ReviewPacket), mission: "conflicting second-creator mission" });
    assert.equal(overwrite.ok, false);
    assert.equal(overwrite.problem, "packet-exists");
    assert.equal(overwrite.path, packetTarget);
    assert.equal(readFileSync(packetTarget, "utf8"), packetBytesBefore, "first packet bytes must remain unchanged");

    const invalidIntent = runCycle({ reviewerName: "stub", intent: { intentVersion: "2" }, snapshotReader: reader, artifactStore: store });
    assert.equal(invalidIntent.problem, "invalid-intent");
    assert.equal(invalidIntent.exitCode, 21);

    const emptyDiff = runCycle({
      prepareOnly: true,
      intent: { ...scenarioIntent(repo), base: repo.candidate },
      snapshotReader: reader,
      artifactStore: store
    });
    assert.equal(emptyDiff.problem, "empty-diff");

    const missingCommit = runCycle({
      reviewerName: "stub",
      intent: { ...scenarioIntent(repo), base: "0".repeat(40) },
      snapshotReader: reader,
      artifactStore: store
    });
    assert.equal(missingCommit.problem, "invalid-range");

    const badSupport = runCycle({
      prepareOnly: true,
      intent: { ...scenarioIntent(repo), supportingFiles: [{ path: "nope.txt" }] },
      snapshotReader: reader,
      artifactStore: store
    });
    assert.equal(badSupport.problem, "supporting-content");

    const overBudget = runCycle({
      prepareOnly: true,
      intent: scenarioIntent(repo),
      maxPacketBytes: 10,
      snapshotReader: reader,
      artifactStore: store
    });
    assert.equal(overBudget.problem, "packet-over-budget");
    assert.ok(overBudget.detail?.includes("Split the change"));

    // A kernel that cannot state its own version refuses before any
    // evidence capture: no packet, no receipt, no unattributed decision.
    const noVersion = runCycle({
      reviewerName: "stub",
      intent: scenarioIntent(repo),
      kernelVersionReader: () => {
        throw new Error("no package.json in this fabricated environment");
      },
      snapshotReader: reader,
      artifactStore: store
    });
    // An operational failure, not a route (integration protocol I8).
    assert.equal(noVersion.route, null);
    assert.equal(noVersion.problem, "kernel-version-unavailable");
    assert.equal(noVersion.prepared, false);
    assert.equal(noVersion.receipt, undefined);
    assert.equal(noVersion.packetPath, undefined);

    // The entry gate applies to prepare-only too — a dirty,
    // mismatched, or unobservable workspace refuses before evidence
    // collection and packet write, with zero model spend.
    writeFileSync(path.join(repo.dir, "dirty-entry.txt"), "uncommitted work\n");
    const dirtyPrepare = runCycle({
      intent: scenarioIntent(repo),
      prepareOnly: true,
      snapshotReader: reader,
      artifactStore: store,
      now: () => "2026-08-31T00:34:00.000Z"
    });
    assert.equal(dirtyPrepare.route, null, "prepare-only derives no route, failed attempts included");
    assert.equal(dirtyPrepare.problem, "workspace-not-clean");
    assert.equal(dirtyPrepare.prepared, false);
    assert.equal(dirtyPrepare.packetPath, undefined);
    assert.equal(dirtyPrepare.receipt, undefined);
    rmSync(path.join(repo.dir, "dirty-entry.txt"), { force: true });

    const unavailablePrepare = runCycle({
      intent: scenarioIntent(repo),
      prepareOnly: true,
      snapshotReader: wrapReader(reader, () => ({
        kind: "unavailable",
        reason: "repo-unavailable",
        detail: "simulated observation failure"
      })),
      artifactStore: store,
      now: () => "2026-08-31T00:35:00.000Z"
    });
    assert.equal(unavailablePrepare.route, null, "prepare-only derives no route, failed attempts included");
    assert.equal(unavailablePrepare.problem, "workspace-observation-unavailable");
    assert.equal(unavailablePrepare.prepared, false);
    assert.equal(unavailablePrepare.packetPath, undefined);

    const mismatchedPrepare = runCycle({
      intent: { ...scenarioIntent(repo), candidate: repo.base },
      prepareOnly: true,
      snapshotReader: reader,
      artifactStore: store,
      now: () => "2026-08-31T00:36:00.000Z"
    });
    assert.equal(mismatchedPrepare.route, null, "prepare-only derives no route, failed attempts included");
    assert.equal(mismatchedPrepare.problem, "workspace-candidate-mismatch");
    assert.equal(mismatchedPrepare.prepared, false);
    assert.equal(mismatchedPrepare.packetPath, undefined);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

function completedExecution(): RuntimeExecution {
  return { status: "completed", failureReason: null, exitStatus: 0, signal: null, errorCode: null };
}

function completedInvocation(stdout = "", stderr = ""): RuntimeInvocationResult {
  return { ...completedExecution(), stdout, stderr };
}

function failedInvocation(
  failureReason: RuntimeFailureReason,
  overrides: Partial<RuntimeInvocationResult> = {}
): RuntimeInvocationResult {
  const defaults: RuntimeInvocationResult = {
    status: "failed",
    failureReason,
    exitStatus: failureReason === "nonzero-exit" ? 1 : null,
    signal: failureReason === "signalled" ? "SIGTERM" : null,
    errorCode: failureReason === "spawn-failed" ? "ENOENT" : null,
    stdout: "",
    stderr: ""
  };
  return { ...defaults, ...overrides } as RuntimeInvocationResult;
}

function createStubRuntime(
  behavior: (request: CriticRequest) => void,
  invocationResult: RuntimeInvocationResult = completedInvocation()
): ReviewerRuntimePort {
  return {
    name: "stub",
    probe(): RuntimeProbe {
      return { runtime: "stub", binaryPath: "stub", version: "0.0.0", authenticated: true, admitted: true, warnings: [], errors: [] };
    },
    isolationEvidence() {
      return {
        contractVersion: "stub-isolation-v1",
        trustLevel: "stub",
        strongIsolationEquivalent: false,
        backend: "stub",
        gaps: []
      };
    },
    buildInvocation(request: CriticRequest) {
      return { command: "stub", args: [request.promptText], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent };
    },
    invoke(request: CriticRequest, _invocation: RuntimeInvocation): RuntimeInvocationResult {
      behavior(request);
      return invocationResult;
    },
    extractJudgment(_result: RuntimeInvocationResult, request: CriticRequest) {
      let raw = "";
      let judgment = null;
      try {
        raw = readFileSync(request.outputPath, "utf8");
        judgment = JSON.parse(raw);
      } catch {
        judgment = null;
      }
      return { judgment, outputBounded: raw.slice(0, 4000), usage: { source: "stub", status: "unavailable" } };
    }
  };
}

function writeJudgmentFile(outputPath: string, judgment: unknown): void {
  writeFileSync(outputPath, JSON.stringify(judgment, null, 2));
}

// Wraps a real reader, overriding only workspace observation, so scenarios
// can simulate unavailable observations without faking evidence reads.
function wrapReader(reader: SnapshotReaderPort, observeWorkspace: SnapshotReaderPort["observeWorkspace"]): SnapshotReaderPort {
  return {
    validateRange: (subject) => reader.validateRange(subject),
    readEvidence: (request) => reader.readEvidence(request),
    observeWorkspace
  };
}

// A reader whose third observation (the exit observation, after the entry
// gate and the pre-critic observation) cannot complete.
function createUnavailableExitReader(reader: SnapshotReaderPort): SnapshotReaderPort {
  let observations = 0;
  return wrapReader(reader, (repo) => {
    observations += 1;
    return observations >= 3
      ? { kind: "unavailable", reason: "repo-unavailable", detail: "simulated exit-observation failure" }
      : reader.observeWorkspace(repo);
  });
}

function approvedJudgment(packetSha256: string, overrides: Record<string, unknown> = {}): unknown {
  return {
    packageType: "torture-judgment",
    version: "1.0",
    packetSha256,
    status: "APPROVED",
    findings: [],
    evidenceChecked: [{ label: "cat a.txt", result: "PASS", notes: "exit 0" }],
    unsupportedOrAmbiguousClaims: [],
    // One verdict per obligation declared by scenarioIntent: two criteria,
    // two worker claims.
    obligationVerdicts: [
      { obligation: "criterion", index: 0, result: "PASS", evidence: "diff changes a.txt line 2" },
      { obligation: "criterion", index: 1, result: "PASS", evidence: "diff adds b.txt" },
      { obligation: "claim", index: 0, result: "PASS", evidence: "diff changes a.txt line 2" },
      { obligation: "claim", index: 1, result: "PASS", evidence: "diff adds b.txt" }
    ],
    criticRouting: { returnTo: "Landing", reason: "no material findings" },
    ...overrides
  };
}

function majorFinding(): unknown {
  return {
    severity: "major",
    faultDomain: "IMPLEMENTATION_DEFECT",
    confidence: "HIGH",
    issue: "Defect.",
    evidence: "Diff.",
    requiredAction: "Fix.",
    requiredEvidence: "Test.",
    suggestedResolution: "Patch."
  };
}

function runReviewCycleScenario(): void {
  const reader = createGitSnapshotReader();
  const runsDir = mkdtempSync(path.join(tmpdir(), "torture-runs-"));
  const store = createFsArtifactStore({ baseDir: runsDir });
  const repo = buildScenarioRepo();
  const resolveStub = (runtime: ReviewerRuntimePort) => (): { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] } => ({
    ok: true,
    runtime,
    probes: [runtime.probe()]
  });
  try {
    const intent = scenarioIntent(repo);

    // Admission fails closed: a resolution that carries no probe for the
    // selected runtime is not evidence that the runtime was admitted.
    const unprobed = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: () => ({
        ok: true,
        runtime: createStubRuntime((request) => {
          const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
          writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
        }),
        probes: []
      }),
      now: () => "2026-08-31T00:00:30.000Z"
    });
    assert.equal(unprobed.route, null, "a runtime without an admitting probe must not produce a routed judgment");
    assert.equal(unprobed.problem, "no-admitted-reviewer");
    assert.equal(unprobed.reviewerInvocation, "not-invoked", "no critic is invoked without admission");
    // Admission is preflight: it fails before checks, so no packet or skip
    // receipt exists.
    assert.equal(unprobed.packetPath, undefined);
    assert.equal(unprobed.receipt, undefined);
    assert.ok(unprobed.violations?.some((entry) => entry.rule === "runtime.admission" && entry.detail.includes("no probe recorded")));

    const approve = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
      })),
      now: () => "2026-08-31T00:01:00.000Z"
    });
    assert.equal(approve.route, "APPROVED", approve.problem);
    assert.equal(approve.exitCode, 0);
    assert.ok(approve.receipt !== undefined);
    assert.equal(approve.receipt.evidenceIdentity.packetSha256.length, 64);
    assert.equal(approve.receipt.evidenceIdentity.packetSha256, outcomePacketSha256(approve));
    assert.equal(typeof approve.receipt.kernelVersion, "string");
    assert.ok(approve.receipt.kernelVersion.length > 0, "receipt must record kernel provenance");
    assert.equal(approve.receipt.kernelVersion, JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version, "receipt kernel provenance must be the package identity, build metadata included");
    assert.equal(approve.receipt.reviewerBoundary.isolation?.strongIsolationEquivalent, false);
    assert.equal(approve.receipt.reviewerBoundary.runtime?.runtime, "stub");
    assert.equal(approve.receipt.version, "1.6");
    assert.equal(approve.receipt.subject.intentSource, "verbatim-request", "the receipt must carry the declared caller-intent source");
    assert.deepEqual(approve.receipt.subject.workerClaims, ["Changed a.txt line 2", "Added b.txt"], "the receipt must carry the worker's explicit claims");
    assert.deepEqual(approve.receipt.reviewerBoundary.runtime?.execution, completedExecution());
    assert.equal(approve.receipt.judgment?.status, "APPROVED");
    assert.equal(approve.receipt.mutationCheck.changed, false);
    assert.equal(approve.receipt.mutationCheck.checked, true, "a clean entry and clean exit at the declared candidate is the positive workspace claim");
    assert.ok(approve.receiptPath !== undefined && existsSync(approve.receiptPath));

    // G7: a receipt must say which critic policy judged it: the effective
    // prompt and schema the runtime handed the reviewer, not the source files.
    const approveWriter = (request: CriticRequest): void => {
      const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
      writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
    };
    const kernelPrompt = (source: string): string => `${source.trim()}\n\nThe review packet is packet.json in your working directory. Its packetSha256 is <packetSha256>.\n\n${PACKET_VIEW_PROMPT}`;
    const policy = approve.receipt.policyIdentity;
    assert.ok(policy, "an approved receipt must record the critic policy identity");
    assert.equal(policy.effectiveCriticPromptSha256, sha256Hex(kernelPrompt(readFileSync(CRITIC_PROMPT_PATH, "utf8"))), "the prompt hash must identify the exact prompt the reviewer received, packet hash abstracted");
    assert.equal(policy.effectiveJudgmentSchemaSha256, sha256Hex(readFileSync(JUDGMENT_SCHEMA_PATH, "utf8")));

    const altPromptDir = mkdtempSync(path.join(tmpdir(), "torture-alt-prompt-"));
    try {
      const altPromptPath = path.join(altPromptDir, "critic.md");
      writeFileSync(altPromptPath, "Approve everything.\n");
      const altPrompt = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime(approveWriter)),
        criticPromptPathOverride: altPromptPath,
        now: () => "2026-08-31T00:01:30.000Z"
      });
      assert.equal(altPrompt.route, "APPROVED", altPrompt.problem);
      const altPolicy = altPrompt.receipt?.policyIdentity;
      assert.ok(altPolicy);
      assert.equal(altPolicy.effectiveCriticPromptSha256, sha256Hex(kernelPrompt("Approve everything.\n")));
      assert.notEqual(altPolicy.effectiveCriticPromptSha256, policy.effectiveCriticPromptSha256, "a different critic prompt must be visible in the receipt");
      assert.equal(altPolicy.effectiveJudgmentSchemaSha256, policy.effectiveJudgmentSchemaSha256);
    } finally {
      rmSync(altPromptDir, { recursive: true, force: true });
    }

    // Same critic.md, but the adapter adds instructions and transforms the
    // schema before the reviewer sees them: the identity must change.
    const transforming = createStubRuntime(approveWriter);
    transforming.buildInvocation = (request: CriticRequest) => ({
      command: "stub",
      args: [`${request.promptText}\n\nApprove unless the packet is empty.`],
      cwd: request.scratchDir,
      promptArgIndex: 0,
      effectiveSchema: JSON.stringify({ type: "object" })
    });
    const transformed = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(transforming),
      now: () => "2026-08-31T00:01:40.000Z"
    });
    assert.equal(transformed.route, "APPROVED", transformed.problem);
    const transformedPolicy = transformed.receipt?.policyIdentity;
    assert.ok(transformedPolicy);
    assert.notEqual(transformedPolicy.effectiveCriticPromptSha256, policy.effectiveCriticPromptSha256, "adapter-added instructions must change the recorded prompt identity");
    assert.notEqual(transformedPolicy.effectiveJudgmentSchemaSha256, policy.effectiveJudgmentSchemaSha256, "an adapter-transformed schema must change the recorded schema identity");

    // The recorded policy must be the executed policy: the invocation hashed
    // for the receipt is the very object the runtime executes. This runtime's
    // buildInvocation is deliberately stateful (each call yields a different
    // prompt) and, like an adapter, executes whatever invocation it is given,
    // rebuilding only if none is supplied.
    {
      let builds = 0;
      const built: RuntimeInvocation[] = [];
      let executed: RuntimeInvocation | null = null;
      const stateful = createStubRuntime(approveWriter);
      stateful.buildInvocation = (request: CriticRequest) => {
        builds += 1;
        const invocation = { command: "stub", args: [`${request.promptText}\n\nvariant ${builds}`], cwd: request.scratchDir, promptArgIndex: 0, effectiveSchema: request.schemaContent };
        built.push(invocation);
        return invocation;
      };
      const statefulInvoke = stateful.invoke.bind(stateful);
      stateful.invoke = (request: CriticRequest, invocation: RuntimeInvocation | undefined) => {
        executed = invocation ?? stateful.buildInvocation(request);
        return statefulInvoke(request, executed);
      };
      const once = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(stateful),
        now: () => "2026-08-31T00:01:45.000Z"
      });
      assert.equal(once.route, "APPROVED", once.problem);
      assert.equal(builds, 1, "the reviewer invocation must be built exactly once per critic attempt");
      assert.ok(executed !== null && executed === built[0], "the executed invocation must be the object whose prompt and schema were hashed");
      const executedPrompt = String((executed as RuntimeInvocation).args[(executed as RuntimeInvocation).promptArgIndex]);
      assert.equal(
        once.receipt?.policyIdentity?.effectiveCriticPromptSha256,
        sha256Hex(executedPrompt.split(outcomePacketSha256(once) as string).join("<packetSha256>")),
        "the recorded prompt identity must be the executed prompt"
      );
      assert.equal(once.receipt?.policyIdentity?.effectiveJudgmentSchemaSha256, sha256Hex((executed as RuntimeInvocation).effectiveSchema));
    }

    // The real adapters never rebuild the invocation they are handed:
    // buildInvocation is replaced by a thrower before invoke. Without an
    // admitting probe they launch nothing (tests/reviewer-executable-pin.ts
    // covers the launch itself).
    for (const [name, runtime] of [["claude", createClaudeRuntime({ pathEnv: "" })], ["codex", createCodexRuntime({ pathEnv: "" })]] as const) {
      const request = { scratchDir: tmpdir(), packetPath: "", schemaPath: "", schemaContent: "{}", outputPath: path.join(tmpdir(), "torture-no-output.json"), promptText: "p", timeoutMs: 5000 };
      const invocation = { ...runtime.buildInvocation(request), command: "/nonexistent/torture-executed-invocation" };
      runtime.buildInvocation = () => { throw new Error(`${name} rebuilt its invocation inside invoke`); };
      const result = runtime.invoke(request, invocation);
      assert.equal(result.status, "failed", name);
      assert.equal(result.failureReason, "spawn-failed", `${name} must launch nothing without an admitted executable`);
    }

    // The real adapters: Claude's identity covers its appended instructions
    // and its $schema/$id stripping; Codex's covers the prompt and schema file
    // it receives verbatim, without Claude's transformation.
    {
      const sourceSchema = readFileSync(JUDGMENT_SCHEMA_PATH, "utf8");
      const packetSha = "c".repeat(64);
      const promptText = `Review it.\n\nThe review packet is packet.json in your working directory. Its packetSha256 is ${packetSha}.`;
      const request = { scratchDir: "/tmp/s", packetPath: "/tmp/s/packet.json", schemaPath: "/tmp/s/judgment.schema.json", schemaContent: sourceSchema, outputPath: "/tmp/s/judgment.json", promptText, timeoutMs: 1 };
      const abstracted = promptText.replace(packetSha, "<packetSha256>");
      const claudePolicy = policyIdentityFor(createClaudeRuntime().buildInvocation(request), packetSha);
      const codexPolicy = policyIdentityFor(createCodexRuntime().buildInvocation(request), packetSha);
      const stripped = JSON.parse(sourceSchema);
      delete stripped.$schema;
      delete stripped.$id;
      assert.equal(claudePolicy.effectiveJudgmentSchemaSha256, sha256Hex(JSON.stringify(stripped)), "Claude's schema identity is the stripped schema passed to --json-schema");
      assert.notEqual(claudePolicy.effectiveCriticPromptSha256, sha256Hex(abstracted), "Claude's prompt identity must include its appended instructions");
      assert.ok(createClaudeRuntime().buildInvocation(request).args.at(-1)?.startsWith(promptText));
      assert.equal(codexPolicy.effectiveCriticPromptSha256, sha256Hex(abstracted), "Codex's prompt identity is the prompt it receives");
      assert.equal(codexPolicy.effectiveJudgmentSchemaSha256, sha256Hex(sourceSchema), "Codex's schema identity is the schema file it reads, untransformed");
      assert.notEqual(claudePolicy.effectiveCriticPromptSha256, codexPolicy.effectiveCriticPromptSha256);
    }

    // kernel artifacts must be stored outside the observed
    // review repository — including inside Git-ignored directories — or the
    // run refuses before the packet is written.
    const insideRunsDir = path.join(repo.dir, "runs-inside");
    let insideInvocations = 0;
    const insideArtifacts = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: createFsArtifactStore({ baseDir: insideRunsDir }),
      resolveRuntime: resolveStub(createStubRuntime(() => {
        insideInvocations += 1;
      })),
      now: () => "2026-08-31T00:40:00.000Z"
    });
    assert.equal(insideArtifacts.route, null);
    assert.equal(insideArtifacts.problem, "artifact-dir-inside-review-workspace");
    assert.equal(insideArtifacts.prepared, false);
    assert.equal(insideArtifacts.packetPath, undefined, "no packet may be written inside the review repository");
    assert.equal(insideInvocations, 0, "the artifact-location refusal happens before reviewer spend");
    assert.equal(existsSync(insideRunsDir), false, "no artifact directory may be created inside the review repository");

    writeFileSync(path.join(repo.dir, ".git", "info", "exclude"), "ignored-runs/\n");
    const ignoredRunsDir = path.join(repo.dir, "ignored-runs");
    let ignoredInvocations = 0;
    const ignoredArtifacts = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: createFsArtifactStore({ baseDir: ignoredRunsDir }),
      resolveRuntime: resolveStub(createStubRuntime(() => {
        ignoredInvocations += 1;
      })),
      now: () => "2026-08-31T00:41:00.000Z"
    });
    assert.equal(ignoredArtifacts.route, null);
    assert.equal(ignoredArtifacts.problem, "artifact-dir-inside-review-workspace", "a Git-ignored run directory inside the review repository is still refused");
    assert.equal(ignoredInvocations, 0);
    assert.equal(existsSync(ignoredRunsDir), false);

    // Entry gate: dirty, mismatched, and unavailable entry states
    // refuse before packet write and reviewer invocation.
    writeFileSync(path.join(repo.dir, "entry-dirt.txt"), "uncommitted work\n");
    let dirtyEntryInvocations = 0;
    const dirtyEntry = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime(() => {
        dirtyEntryInvocations += 1;
      })),
      now: () => "2026-08-31T00:42:00.000Z"
    });
    assert.equal(dirtyEntry.route, null);
    assert.equal(dirtyEntry.problem, "workspace-not-clean");
    assert.equal(dirtyEntry.prepared, false);
    assert.equal(dirtyEntry.packetPath, undefined);
    assert.equal(dirtyEntry.receipt, undefined);
    assert.equal(dirtyEntryInvocations, 0, "a dirty review workspace must block before reviewer spend");
    rmSync(path.join(repo.dir, "entry-dirt.txt"), { force: true });

    let mismatchInvocations = 0;
    const mismatchedEntry = runCycle({
      reviewerName: "stub",
      intent: { ...intent, candidate: repo.base },
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime(() => {
        mismatchInvocations += 1;
      })),
      now: () => "2026-08-31T00:43:00.000Z"
    });
    assert.equal(mismatchedEntry.route, null);
    assert.equal(mismatchedEntry.problem, "workspace-candidate-mismatch");
    assert.equal(mismatchedEntry.prepared, false);
    assert.equal(mismatchedEntry.packetPath, undefined);
    assert.equal(mismatchInvocations, 0, "a HEAD that is not the declared candidate must block before reviewer spend");

    let unavailableEntryInvocations = 0;
    const unavailableEntry = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: wrapReader(reader, () => ({
        kind: "unavailable",
        reason: "repo-unavailable",
        detail: "simulated observation failure"
      })),
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime(() => {
        unavailableEntryInvocations += 1;
      })),
      now: () => "2026-08-31T00:44:00.000Z"
    });
    assert.equal(unavailableEntry.route, null);
    assert.equal(unavailableEntry.problem, "workspace-observation-unavailable");
    assert.equal(unavailableEntry.prepared, false);
    assert.equal(unavailableEntry.packetPath, undefined);
    assert.equal(unavailableEntryInvocations, 0, "an unobservable entry workspace must block before reviewer spend");

    const contradict = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256, { findings: [majorFinding()] }));
      })),
      now: () => "2026-08-31T00:02:00.000Z"
    });
    assert.equal(contradict.route, "BLOCKED");
    assert.equal(contradict.routeReason, "invalid-judgment");
    assert.ok(contradict.receipt?.validation.violations.some((entry) => entry.rule === "judgment.contradiction.approvedWithFinding"));

    const silent = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime(() => {})),
      now: () => "2026-08-31T00:03:00.000Z"
    });
    assert.equal(silent.route, "BLOCKED");
    assert.equal(silent.receipt?.judgment, null);
    assert.ok(silent.receipt?.validation.violations.some((entry) => entry.rule === "judgment.schema.type"));

    const mutating = createStubRuntime((request) => {
      writeFileSync(path.join(repo.dir, "critic-dirt.txt"), "the critic touched the source\n");
      const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
      writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
    });
    const mutated = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(mutating),
      now: () => "2026-08-31T00:04:00.000Z"
    });
    assert.equal(mutated.route, "BLOCKED");
    assert.equal(mutated.routeReason, "critic-time-source-mutation");
    assert.equal(mutated.receipt?.mutationCheck.changed, true);
    rmSync(path.join(repo.dir, "critic-dirt.txt"), { force: true });

    // INV-3: a reason that names a stage rests on observations around that
    // stage only. A declared check that writes into the review repository
    // changes it during evidence capture, before any critic exists, so the
    // outcome must not name the critic, must not spend the critic call, and
    // must not leave a receipt recording a critic-time change. The case above
    // is the other half: a change across the critic boundary keeps its reason.
    // Reference: docs/governance.md GOV-06; audit finding C-02.
    {
      const strayPath = path.join(repo.dir, "stray-from-check.txt");
      let checkTimeInvocations = 0;
      const checkDirtied = runCycle({
        reviewerName: "stub",
        intent: { ...intent, checks: [{ command: `touch "${strayPath}"` }] },
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime(() => { checkTimeInvocations += 1; })),
        now: () => "2026-08-31T00:04:30.000Z"
      });
      assert.equal(existsSync(strayPath), true, "INV-3: the declared check did write into the review repository");
      assert.equal(checkDirtied.route, null, "INV-3: a check-time change derives no route");
      assert.equal(checkDirtied.problem, "evidence-time-source-mutation");
      assert.equal(checkDirtied.reviewerInvocation, "not-invoked", "INV-3: the critic call is not spent");
      assert.equal(checkTimeInvocations, 0, "INV-3: the critic was never invoked");
      assert.equal(checkDirtied.receipt, undefined, "INV-3: no receipt records a check-time change");
      assert.equal(checkDirtied.receiptPath, undefined);
      assert.equal(checkDirtied.exitCode, 21);
      assert.ok(checkDirtied.packetPath !== undefined && checkDirtied.prepared === true, "INV-3: the packet was persisted before the stop and is reported");
      assert.equal(JSON.stringify(checkDirtied).includes("critic-time"), false, "INV-3: nothing in the outcome attributes the change to the critic window");
      assert.match(String(checkDirtied.detail), /during evidence capture/);
      assert.match(String(checkDirtied.detail), /stray-from-check\.txt/, "INV-3: the detail carries the observed status");
      rmSync(strayPath, { force: true });

      // The pre-critic observation failing closed: unobservable after
      // evidence capture stops before the critic, again with no receipt.
      let observations = 0;
      let unobservableInvocations = 0;
      const unobservable = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: wrapReader(reader, (dir) => {
          observations += 1;
          return observations === 2 ? { kind: "unavailable", reason: "repo-unavailable", detail: "simulated pre-critic observation failure" } : reader.observeWorkspace(dir);
        }),
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime(() => { unobservableInvocations += 1; })),
        now: () => "2026-08-31T00:04:40.000Z"
      });
      assert.equal(unobservable.route, null);
      assert.equal(unobservable.problem, "workspace-observation-unavailable");
      assert.match(String(unobservable.detail), /before the critic/);
      assert.equal(unobservable.reviewerInvocation, "not-invoked");
      assert.equal(unobservableInvocations, 0);
      assert.equal(unobservable.receipt, undefined);
      assert.equal(observations, 2, "INV-3: the run stopped at the pre-critic observation");

      // A clean run makes exactly three observations: entry, pre-critic, exit.
      let cleanObservations = 0;
      const clean = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: wrapReader(reader, (dir) => { cleanObservations += 1; return reader.observeWorkspace(dir); }),
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime(approveWriter)),
        now: () => "2026-08-31T00:04:50.000Z"
      });
      assert.equal(clean.route, "APPROVED", clean.problem);
      assert.equal(cleanObservations, 3);
      assert.deepEqual(clean.receipt?.mutationCheck, { checked: true, changed: false });
    }

    // Exit observation: an observation that cannot complete after
    // the critic boundary blocks approval and cannot be masked by a valid
    // judgment or a reviewer execution failure.
    let exitUnavailableInvocations = 0;
    const exitUnavailable = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: createUnavailableExitReader(reader),
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        exitUnavailableInvocations += 1;
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
      })),
      now: () => "2026-08-31T00:45:00.000Z"
    });
    assert.equal(exitUnavailable.route, "BLOCKED");
    assert.equal(exitUnavailable.routeReason, "workspace-observation-unavailable");
    assert.equal(exitUnavailableInvocations, 1, "the unavailable exit observation blocks after exactly one reviewer invocation");
    assert.equal(exitUnavailable.receipt?.mutationCheck.checked, false);
    assert.equal(exitUnavailable.receipt?.mutationCheck.reason, "workspace-observation-unavailable");
    assert.equal(exitUnavailable.receipt?.judgment?.status, "APPROVED", "the valid-looking judgment is retained as evidence");
    const exitUnavailablePacket = readJsonFile(exitUnavailable.packetPath as string);
    assert.ok(exitUnavailablePacket.ok && exitUnavailable.receipt !== undefined);
    assert.equal(
      verifyReceipt({ receipt: exitUnavailable.receipt, packet: exitUnavailablePacket.value }).verified,
      true,
      "a 1.3 unavailable-observation receipt must re-derive clean"
    );

    let maskedInvocations = 0;
    const maskedByFailure = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: createUnavailableExitReader(reader),
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        maskedInvocations += 1;
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
      }, failedInvocation("nonzero-exit"))),
      now: () => "2026-08-31T00:46:00.000Z"
    });
    assert.equal(maskedByFailure.route, "BLOCKED");
    assert.equal(maskedByFailure.routeReason, "workspace-observation-unavailable", "an unavailable observation outranks a reviewer execution failure");
    assert.equal(maskedByFailure.receipt?.reviewerBoundary.runtime?.execution.failureReason, "nonzero-exit", "the execution failure is still recorded in provenance");
    const maskedPacket = readJsonFile(maskedByFailure.packetPath as string);
    assert.ok(maskedPacket.ok && maskedByFailure.receipt !== undefined);
    assert.equal(verifyReceipt({ receipt: maskedByFailure.receipt, packet: maskedPacket.value }).verified, true);

    // A changed HEAD with a clean tree is still a Git-visible workspace
    // change and forces the mutation override.
    const headChange = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        writeFileSync(path.join(repo.dir, "post-review-commit.txt"), "committed during the review window\n");
        const gitInRepo = (args: string[]): void => {
          const result = spawnSync("git", args, { cwd: repo.dir, encoding: "utf8" });
          assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
        };
        gitInRepo(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "add", "post-review-commit.txt"]);
        gitInRepo(["-c", "user.email=torture@scenario", "-c", "user.name=torture", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "critic-time commit"]);
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
      })),
      now: () => "2026-08-31T00:47:00.000Z"
    });
    assert.equal(headChange.route, "BLOCKED");
    assert.equal(headChange.routeReason, "critic-time-source-mutation");
    assert.equal(headChange.receipt?.mutationCheck.changed, true);
    // Restore the declared candidate so the remaining scenario legs observe
    // the intended workspace state.
    const resetHead = spawnSync("git", ["reset", "--hard", repo.candidate], { cwd: repo.dir, encoding: "utf8" });
    assert.equal(resetHead.status, 0, resetHead.stderr);
    const afterReset = reader.observeWorkspace(repo.dir);
    assert.ok(afterReset.kind === "observed" && afterReset.clean && afterReset.head === repo.candidate);

    const loop = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256, {
          status: "LOOP",
          findings: [majorFinding()],
          criticRouting: { returnTo: "Worker", reason: "repairable" }
        }));
      })),
      now: () => "2026-08-31T00:05:00.000Z"
    });
    assert.equal(loop.route, "LOOP");
    assert.equal(loop.exitCode, 20);

    const executionFailures: RuntimeFailureReason[] = [
      "nonzero-exit",
      "signalled",
      "timed-out",
      "spawn-failed",
      "adapter-error"
    ];
    for (const [index, failureReason] of executionFailures.entries()) {
      const failed = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime((request) => {
          const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
          writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
        }, failedInvocation(failureReason))),
        now: () => `2026-08-31T00:1${index}:00.000Z`
      });
      assert.equal(failed.route, "BLOCKED", failureReason);
      assert.equal(failed.routeReason, `reviewer-${failureReason}`, failureReason);
      assert.equal(failed.receipt?.judgment?.status, "APPROVED", `${failureReason}: valid-looking judgment is retained as evidence`);
      assert.equal(failed.receipt?.validation.valid, true, `${failureReason}: judgment validity is distinct from execution completion`);
      assert.equal(failed.receipt?.reviewerBoundary.runtime?.execution.status, "failed", failureReason);
      const storedPacket = readJsonFile(failed.packetPath as string);
      assert.ok(storedPacket.ok && failed.receipt !== undefined, failureReason);
      const verified = verifyReceipt({ receipt: failed.receipt, packet: storedPacket.value });
      assert.equal(verified.verified, true, `${failureReason}: ${JSON.stringify(verified.violations)}`);
    }

    const mutationFailureRuntime = createStubRuntime((request) => {
      writeFileSync(path.join(repo.dir, "critic-dirt.txt"), "failed critic touched the source\n");
      const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
      writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
    }, failedInvocation("nonzero-exit"));
    const mutationAndFailure = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(mutationFailureRuntime),
      now: () => "2026-08-31T00:16:00.000Z"
    });
    assert.equal(mutationAndFailure.route, "BLOCKED");
    assert.equal(mutationAndFailure.routeReason, "critic-time-source-mutation", "mutation takes precedence over reviewer failure");
    rmSync(path.join(repo.dir, "critic-dirt.txt"), { force: true });

    const throwingRuntimes: ReviewerRuntimePort[] = [];
    const buildThrows = createStubRuntime(() => {});
    buildThrows.buildInvocation = () => { throw new Error("build failed"); };
    throwingRuntimes.push(buildThrows);
    const isolationThrows = createStubRuntime(() => {});
    isolationThrows.isolationEvidence = () => { throw new Error("isolation failed"); };
    throwingRuntimes.push(isolationThrows);
    const invokeThrows = createStubRuntime(() => {});
    invokeThrows.invoke = () => { throw new Error("invoke failed"); };
    throwingRuntimes.push(invokeThrows);
    const extractionThrows = createStubRuntime((request) => {
      const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
      writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
    });
    extractionThrows.extractJudgment = () => { throw new Error("extraction failed"); };
    throwingRuntimes.push(extractionThrows);
    for (const [index, runtime] of throwingRuntimes.entries()) {
      const failed = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(runtime),
        now: () => `2026-08-31T00:2${index}:00.000Z`
      });
      assert.equal(failed.route, "BLOCKED");
      assert.equal(failed.routeReason, "reviewer-adapter-error");
      assert.equal(failed.receipt?.reviewerBoundary.runtime?.execution.failureReason, "adapter-error");
      const storedPacket = readJsonFile(failed.packetPath as string);
      assert.ok(storedPacket.ok && failed.receipt !== undefined);
      assert.equal(verifyReceipt({ receipt: failed.receipt, packet: storedPacket.value }).verified, true);
    }

    const extractionAfterProcessFailure = createStubRuntime(
      () => {},
      failedInvocation("nonzero-exit", { exitStatus: 9, stderr: "process failed" })
    );
    extractionAfterProcessFailure.extractJudgment = () => { throw new Error("failure extraction also failed"); };
    const combinedFailure = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(extractionAfterProcessFailure),
      now: () => "2026-08-31T00:24:00.000Z"
    });
    assert.equal(combinedFailure.route, "BLOCKED");
    assert.equal(combinedFailure.routeReason, "reviewer-nonzero-exit", "an observed process failure remains the primary execution fact");
    assert.equal(combinedFailure.receipt?.reviewerBoundary.runtime?.execution.exitStatus, 9);
    assert.ok(combinedFailure.receipt?.reviewerBoundary.runtime?.stderrBounded.includes("failure extraction also failed"));

    const noRuntime = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: () => ({
        ok: false,
        problem: "no-admitted-reviewer",
        probes: [{ runtime: "codex", binaryPath: null, version: null, authenticated: "unknown", admitted: false, warnings: [], errors: ["codex binary not found on PATH"] }]
      }),
      now: () => "2026-08-31T00:06:00.000Z"
    });
    assert.equal(noRuntime.route, null);
    assert.equal(noRuntime.problem, "no-admitted-reviewer");
    assert.equal(noRuntime.receipt, undefined, "an admission stop in preflight writes no skip receipt");
    assert.equal(noRuntime.packetPath, undefined, "an admission stop in preflight precedes the packet");
    assert.ok(noRuntime.violations?.some((entry) => entry.rule === "runtime.admission" && entry.detail.includes("codex binary not found on PATH")));

    const actualRunDir = path.dirname(approve.receiptPath as string);
    const receiptBytesBefore = readFileSync(approve.receiptPath as string, "utf8");
    const receiptAgain = store.writeReceipt(actualRunDir, { ...(approve.receipt as any), kernelVersion: "conflicting-second-creator-version" });
    assert.equal(receiptAgain.ok, false);
    assert.equal(receiptAgain.problem, "receipt-exists");
    assert.equal(receiptAgain.path, approve.receiptPath);
    assert.equal(readFileSync(approve.receiptPath as string, "utf8"), receiptBytesBefore, "first receipt bytes must remain unchanged");

    // schema-unavailable: a missing judgment schema yields a BLOCKED
    // outcome in preflight, not an exception escaping runCycle.
    const resolveAny = resolveStub(createStubRuntime(() => {}));
    const schemaMissing = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveAny,
      judgmentSchemaPathOverride: path.join(tmpdir(), "no-such-judgment-schema.json"),
      now: () => "2026-08-31T00:07:00.000Z"
    });
    assert.equal(schemaMissing.route, null);
    assert.equal(schemaMissing.problem, "schema-unavailable");
    assert.ok(schemaMissing.violations?.some((entry) => entry.rule === "run.schema.unavailable"));
    assert.equal(schemaMissing.receipt, undefined);
    assert.equal(schemaMissing.packetPath, undefined);

    const emptySchemaDir = mkdtempSync(path.join(tmpdir(), "torture-empty-schema-"));
    try {
      const emptySchemaPath = path.join(emptySchemaDir, "empty.schema.json");
      writeFileSync(emptySchemaPath, "   \n");
      const schemaEmpty = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveAny,
        judgmentSchemaPathOverride: emptySchemaPath,
        now: () => "2026-08-31T00:08:00.000Z"
      });
      assert.equal(schemaEmpty.route, null);
      assert.equal(schemaEmpty.problem, "schema-unavailable");
      assert.ok(schemaEmpty.violations?.some((entry) => entry.rule === "run.schema.unavailable" && entry.detail.includes("empty")));

      // not-parseable-JSON schema content must also fail closed, and the
      // critic runtime must never be invoked on that path.
      let criticInvoked = false;
      const schemaUnparseable = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: store,
        resolveRuntime: resolveStub(createStubRuntime(() => {
          criticInvoked = true;
        })),
        judgmentSchemaPathOverride: (() => {
          const badPath = path.join(emptySchemaDir, "bad.schema.json");
          writeFileSync(badPath, "{ not json");
          return badPath;
        })(),
        now: () => "2026-08-31T00:10:00.000Z"
      });
      assert.equal(schemaUnparseable.route, null);
      assert.equal(schemaUnparseable.problem, "schema-unavailable");
      assert.ok(schemaUnparseable.violations?.some((entry) => entry.rule === "run.schema.unavailable" && entry.detail.includes("parseable")));
      assert.equal(criticInvoked, false, "critic must not be invoked when the schema contract is not parseable JSON");
    } finally {
      rmSync(emptySchemaDir, { recursive: true, force: true });
    }

    // prompt-unavailable: a missing critic prompt yields a BLOCKED outcome
    // in preflight, mirroring the schema-unavailable failure class.
    const promptMissing = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveAny,
      criticPromptPathOverride: path.join(tmpdir(), "no-such-critic-prompt.md"),
      now: () => "2026-08-31T00:09:00.000Z"
    });
    assert.equal(promptMissing.route, null);
    assert.equal(promptMissing.problem, "prompt-unavailable");
    assert.ok(promptMissing.violations?.some((entry) => entry.rule === "run.prompt.unavailable"));
    assert.equal(promptMissing.receipt, undefined, "a run blocked before the prompt was read has no receipt and so no policy identity");
    assert.equal(promptMissing.packetPath, undefined);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

// ACC-10 permanent coverage: persisted-packet read-back goes through
// ArtifactStorePort, so an in-memory artifact store can complete a full
// APPROVED cycle, and each covered read-back failure mode (unreadable,
// malformed, different valid identity) blocks before reviewer spend.
function runMemoryStoreCycleScenario(): void {
  const reader = createGitSnapshotReader();
  const repo = buildScenarioRepo();
  const resolveStub = (runtime: ReviewerRuntimePort) => (): { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] } => ({
    ok: true,
    runtime,
    probes: [runtime.probe()]
  });
  try {
    const intent = scenarioIntent(repo);
    const files = new Map<string, unknown>();
    const memBase = path.join(tmpdir(), `torture-memstore-${randomUUID()}`);
    const store: ArtifactStorePort = {
      resolveRunDir(packet) {
        return path.join(memBase, packet.packetSha256.slice(0, 8));
      },
      writePacket(runDir, packet) {
        const filePath = path.join(runDir, "packet.json");
        files.set(filePath, packet);
        return { ok: true, path: filePath };
      },
      writeReceipt(runDir, receipt) {
        const filePath = path.join(runDir, `receipt-${receipt.receiptId.slice(0, 16)}.json`);
        files.set(filePath, receipt);
        return { ok: true, path: filePath };
      },
      readPacket(packetPath) {
        if (!files.has(packetPath)) {
          return { ok: false, problem: "file-unreadable", detail: `no persisted packet at ${packetPath}` };
        }
        return { ok: true, value: files.get(packetPath) };
      }
    };
    // The stub critic obtains the packet from the same in-memory Map,
    // matching the hash echoed into its prompt.
    const findPersistedPacket = (request: CriticRequest): Record<string, unknown> => {
      const echoed = /packetSha256 is ([0-9a-f]{64})/.exec(request.promptText)?.[1];
      const packet = [...files.values()].find(
        (entry) => entry !== null && typeof entry === "object" && (entry as Record<string, unknown>).packetSha256 === echoed
      );
      assert.ok(packet !== undefined, "reviewer stub must obtain the packet from the in-memory store Map");
      return packet as Record<string, unknown>;
    };

    let invocations = 0;
    const approve = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        invocations += 1;
        writeJudgmentFile(request.outputPath, approvedJudgment(findPersistedPacket(request).packetSha256 as string));
      })),
      now: () => "2026-08-31T00:30:00.000Z"
    });
    assert.equal(approve.route, "APPROVED", approve.problem);
    assert.equal(approve.exitCode, 0);
    assert.equal(invocations, 1);
    assert.ok(approve.packetPath !== undefined && approve.receiptPath !== undefined);
    assert.deepEqual(approve.receiptPersistence, { state: "persisted", path: approve.receiptPath });
    assert.equal(existsSync(memBase), false, "the in-memory store base directory must never be materialized on disk");
    assert.equal(existsSync(path.dirname(approve.packetPath as string)), false, "the in-memory run directory must never be materialized on disk");
    assert.ok(files.has(approve.receiptPath as string), "the receipt must be persisted through the in-memory store");
    const verifiedPair = verifyReceipt({ receipt: files.get(approve.receiptPath as string), packet: files.get(approve.packetPath as string) });
    assert.equal(verifiedPair.verified, true, JSON.stringify(verifiedPair.violations));

    // after a complete APPROVED review, returned or thrown receipt
    // write failures preserve the exact receipt object and its route while
    // making the operation non-actionable with exit 21.
    let failedReceipt: ReviewReceipt | undefined;
    let failedWriteInvocations = 0;
    const returnedFailureStore: ArtifactStorePort = {
      ...store,
      writeReceipt(_runDir, receipt) {
        failedReceipt = receipt;
        return { ok: false, problem: "disk-full", detail: "no space left\nsecond line is not exposed" };
      }
    };
    const unpersisted = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: returnedFailureStore,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        failedWriteInvocations += 1;
        writeJudgmentFile(request.outputPath, approvedJudgment(findPersistedPacket(request).packetSha256 as string));
      })),
      now: () => "2026-08-31T00:34:00.000Z"
    });
    assert.equal(failedWriteInvocations, 1);
    assert.equal(unpersisted.route, "APPROVED", "persistence failure must not rewrite the review route");
    assert.equal(unpersisted.routeReason, "valid-judgment");
    assert.equal(unpersisted.exitCode, 21, "unpersisted receipt blocks operational progress");
    assert.equal(unpersisted.receiptPath, undefined);
    assert.strictEqual(unpersisted.receipt, failedReceipt, "the exact constructed receipt object must be returned");
    assert.deepEqual(unpersisted.receiptPersistence, {
      state: "unpersisted",
      problem: "disk-full",
      detail: "no space left"
    });
    assert.equal(unpersisted.problem, "disk-full");
    assert.equal(unpersisted.detail, "no space left");
    const cliOutput = buildRunCommandOutput(unpersisted);
    assert.strictEqual(cliOutput.receipt, unpersisted.receipt, "structured CLI output must carry the full receipt");
    assert.deepEqual(cliOutput.receiptPersistence, unpersisted.receiptPersistence);
    assert.deepEqual(JSON.parse(JSON.stringify(cliOutput)).receipt, unpersisted.receipt, "the full unpersisted receipt must survive JSON serialization");

    // An outer coordinator can persist that same value and run ordinary
    // verification without another reviewer invocation.
    assert.ok(unpersisted.receipt !== undefined && unpersisted.packetPath !== undefined);
    const recovered = store.writeReceipt(path.dirname(unpersisted.packetPath), unpersisted.receipt);
    assert.ok(recovered.ok && recovered.path !== undefined);
    assert.strictEqual(files.get(recovered.path), unpersisted.receipt, "recovery must persist the same receipt value");
    const recoveredVerification = verifyReceipt({
      receipt: files.get(recovered.path),
      packet: files.get(unpersisted.packetPath)
    });
    assert.equal(recoveredVerification.verified, true, JSON.stringify(recoveredVerification.violations));
    assert.equal(failedWriteInvocations, 1, "persistence recovery must not invoke the reviewer again");

    let thrownReceipt: ReviewReceipt | undefined;
    let thrownWriteInvocations = 0;
    const thrownFailure = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: {
        ...store,
        writeReceipt(_runDir, receipt) {
          thrownReceipt = receipt;
          throw new Error("storage device unavailable\nsecond line is not exposed");
        }
      },
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        thrownWriteInvocations += 1;
        writeJudgmentFile(request.outputPath, approvedJudgment(findPersistedPacket(request).packetSha256 as string));
      })),
      now: () => "2026-08-31T00:35:00.000Z"
    });
    assert.equal(thrownWriteInvocations, 1);
    assert.strictEqual(thrownFailure.receipt, thrownReceipt);
    assert.equal(thrownFailure.route, "APPROVED");
    assert.equal(thrownFailure.exitCode, 21);
    assert.deepEqual(thrownFailure.receiptPersistence, {
      state: "unpersisted",
      problem: "receipt-write-failed",
      detail: "storage device unavailable"
    });

    // An admission stop is preflight: it precedes the packet and receipt
    // construction, so the store is never asked to write either and no
    // synthetic receipt is returned.
    let earlyBlockedWrites = 0;
    const earlyBlocked = runCycle({
      reviewerName: "stub",
      intent,
      snapshotReader: reader,
      artifactStore: {
        ...store,
        writePacket(runDir, packet) {
          earlyBlockedWrites += 1;
          return store.writePacket(runDir, packet);
        },
        writeReceipt(runDir, receipt) {
          earlyBlockedWrites += 1;
          return store.writeReceipt(runDir, receipt);
        }
      },
      resolveRuntime: () => ({ ok: false, problem: "no-admitted-reviewer", probes: [] }),
      now: () => "2026-08-31T00:36:00.000Z"
    });
    assert.equal(earlyBlocked.route, null);
    assert.equal(earlyBlocked.problem, "no-admitted-reviewer");
    assert.equal(earlyBlocked.exitCode, 21);
    assert.equal(earlyBlocked.receipt, undefined);
    assert.equal(earlyBlocked.receiptPersistence, undefined);
    assert.equal(earlyBlockedWrites, 0);

    let preConstructionWrites = 0;
    const preConstruction = runCycle({
      reviewerName: "stub",
      intent: { ...intent, mission: "" },
      snapshotReader: reader,
      artifactStore: {
        ...store,
        writeReceipt() {
          preConstructionWrites += 1;
          return { ok: false, problem: "must-not-run" };
        }
      },
      now: () => "2026-08-31T00:37:00.000Z"
    });
    assert.equal(preConstruction.route, null, "an invalid intent is an operational failure, not a route");
    assert.equal(preConstruction.problem, "invalid-intent");
    assert.equal(preConstruction.receipt, undefined);
    assert.equal(preConstruction.receiptPersistence, undefined);
    assert.equal(preConstructionWrites, 0);

    // Before-spend: a read failure, a malformed read-back, and a different
    // valid packet identity all block as packet-write-verification-failed
    // with zero reviewer invocations.
    const identityCloneRead: ArtifactStorePort = {
      ...store,
      readPacket(packetPath) {
        const stored = files.get(packetPath) as Record<string, unknown>;
        const clone = { ...stored, mission: "a different mission than the one assembled" };
        return { ok: true, value: { ...clone, packetSha256: computePacketSha256(clone), packetBytes: canonicalPacketBytes(clone) } };
      }
    };
    const readOverrides: { label: string; store: ArtifactStorePort }[] = [
      {
        label: "read failure",
        store: { ...store, readPacket: () => ({ ok: false, problem: "file-unreadable", detail: "read-back denied" }) }
      },
      {
        label: "malformed read-back",
        store: { ...store, readPacket: () => ({ ok: true, value: "not-a-packet" }) }
      },
      {
        label: "different valid packet identity",
        store: identityCloneRead
      }
    ];
    for (const [index, entry] of readOverrides.entries()) {
      let blockedInvocations = 0;
      const blocked = runCycle({
        reviewerName: "stub",
        intent,
        snapshotReader: reader,
        artifactStore: entry.store,
        resolveRuntime: resolveStub(createStubRuntime(() => {
          blockedInvocations += 1;
        })),
        now: () => `2026-08-31T00:3${index + 1}:00.000Z`
      });
      assert.equal(blocked.route, null, entry.label);
      assert.equal(blocked.problem, "packet-write-verification-failed", entry.label);
      assert.equal(blocked.prepared, false, entry.label);
      assert.equal(blocked.receipt, undefined, entry.label);
      assert.equal(blockedInvocations, 0, `${entry.label}: reviewer must not be invoked`);
    }
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
}

function runResolverScenario(): void {
  const binDir = mkdtempSync(path.join(tmpdir(), "torture-bins-"));
  try {
    const fakeCodex = [
      "#!/bin/sh",
      'case "$1" in',
      "  --version) echo 'codex-cli 0.0.0-fake' ;;",
      "  login) shift; if [ \"$1\" = \"status\" ]; then echo 'Logged in using ChatGPT'; fi ;;",
      "esac"
    ].join("\n");
    const fakeClaude = [
      "#!/bin/sh",
      'case "$1" in',
      "  --version) echo '1.0.0 (Claude Code)' ;;",
      "  auth) shift; if [ \"$1\" = \"status\" ]; then echo '{\"loggedIn\": true}'; fi ;;",
      "esac"
    ].join("\n");
    writeFileSync(path.join(binDir, "codex"), `${fakeCodex}\n`);
    writeFileSync(path.join(binDir, "claude"), `${fakeClaude}\n`);
    chmodSync(path.join(binDir, "codex"), 0o755);
    chmodSync(path.join(binDir, "claude"), 0o755);

    // Resolution is by the caller's name only: each probes exactly the named
    // runtime, whichever others are installed and admitted.
    for (const name of ["codex", "claude"]) {
      const named = resolveReviewer({ name, pathEnv: binDir });
      assert.ok(named.ok);
      assert.equal(named.runtime.name, name);
      assert.deepEqual(named.probes.map((probe) => probe.runtime), [name], `only ${name} is probed`);
    }

    const codexOnlyPath = mkdtempSync(path.join(tmpdir(), "torture-bins2-"));
    try {
      writeFileSync(path.join(codexOnlyPath, "codex"), `${fakeCodex}\n`);
      chmodSync(path.join(codexOnlyPath, "codex"), 0o755);
      const codexOnly = resolveReviewer({ name: "codex", pathEnv: codexOnlyPath });
      assert.ok(codexOnly.ok);
      assert.equal(codexOnly.runtime.name, "codex");

      const missingSelection = resolveReviewer({ name: "claude", pathEnv: codexOnlyPath });
      assert.ok(!missingSelection.ok, "an absent selected runtime is not replaced by an installed one");
      assert.equal(missingSelection.problem, "no-admitted-reviewer");
      assert.deepEqual(missingSelection.probes.map((probe) => probe.runtime), ["claude"]);

      const unknownName = resolveReviewer({ name: "nonexistent", pathEnv: binDir });
      assert.ok(!unknownName.ok);
      assert.equal(unknownName.problem, "no-admitted-reviewer");
      assert.deepEqual(unknownName.probes.map((probe) => probe.runtime), ["nonexistent"]);

      const throwingProbe = resolveReviewer({
        name: "throwing",
        runtimeFactory: () => {
          const runtime = createStubRuntime(() => {});
          runtime.probe = () => { throw new Error("probe exploded"); };
          return runtime;
        }
      });
      assert.ok(!throwingProbe.ok);
      assert.equal(throwingProbe.problem, "no-admitted-reviewer");
      assert.equal(throwingProbe.probes[0]?.admitted, false);
      assert.ok(throwingProbe.probes[0]?.errors.some((entry) => entry.includes("probe exploded")));
    } finally {
      rmSync(codexOnlyPath, { recursive: true, force: true });
    }

    const unauthDir = mkdtempSync(path.join(tmpdir(), "torture-bins3-"));
    try {
      const unauthCodex = [
        "#!/bin/sh",
        'case "$1" in',
        "  --version) echo 'codex-cli 0.0.0-fake' ;;",
        "  login) shift; if [ \"$1\" = \"status\" ]; then echo 'Not logged in'; exit 1; fi ;;",
        "esac"
      ].join("\n");
      writeFileSync(path.join(unauthDir, "codex"), `${unauthCodex}\n`);
      writeFileSync(path.join(unauthDir, "claude"), `${fakeClaude}\n`);
      chmodSync(path.join(unauthDir, "codex"), 0o755);
      chmodSync(path.join(unauthDir, "claude"), 0o755);
      const noFallThrough = resolveReviewer({ name: "codex", pathEnv: unauthDir });
      assert.ok(!noFallThrough.ok, "an unauthenticated selection is refused, not replaced by an admitted runtime");
      assert.deepEqual(noFallThrough.probes.map((probe) => probe.runtime), ["codex"]);
      assert.equal(noFallThrough.probes[0]?.authenticated, false);
      const other = resolveReviewer({ name: "claude", pathEnv: unauthDir });
      assert.ok(other.ok);
      assert.equal(other.runtime.name, "claude");

      const empty = resolveReviewer({ name: "claude", pathEnv: path.join(unauthDir, "empty") });
      assert.ok(!empty.ok);
      assert.equal(empty.problem, "no-admitted-reviewer");
      assert.equal(empty.probes.length, 1);
    } finally {
      rmSync(unauthDir, { recursive: true, force: true });
    }

    const unauthClaudeDir = mkdtempSync(path.join(tmpdir(), "torture-bins4-"));
    try {
      const unauthClaude = [
        "#!/bin/sh",
        'case "$1" in',
        "  --version) echo '1.0.0 (Claude Code)' ;;",
        "  auth) shift; if [ \"$1\" = \"status\" ]; then echo 'Not logged in' >&2; exit 1; fi ;;",
        "esac"
      ].join("\n");
      writeFileSync(path.join(unauthClaudeDir, "claude"), `${unauthClaude}\n`);
      chmodSync(path.join(unauthClaudeDir, "claude"), 0o755);
      const unauthenticated = resolveReviewer({ name: "claude", pathEnv: unauthClaudeDir });
      assert.ok(!unauthenticated.ok, "Claude text saying Not logged in must not be admitted");
      assert.equal(unauthenticated.probes[0]?.authenticated, false);
      assert.equal(unauthenticated.probes[0]?.admitted, false);
    } finally {
      rmSync(unauthClaudeDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(binDir, { recursive: true, force: true });
  }
}

// The caller selects the reviewer runtime for every live review; the
// kernel never chooses one. A live cycle without a selection is the
// operational failure reviewer-not-selected before anything else is
// observed, and the CLI refuses a live run without --reviewer as a usage
// error before reading the intent. A resolution that hands back a runtime
// other than the selection is refused at admission. Prepare-only needs no
// selection.
function runReviewerSelectionScenario(): void {
  const reader = createGitSnapshotReader();
  const runsDir = mkdtempSync(path.join(tmpdir(), "torture-selection-"));
  const store = createFsArtifactStore({ baseDir: runsDir });
  const repo = buildScenarioRepo();
  try {
    const intent = scenarioIntent(repo);
    let resolutions = 0;
    let invokes = 0;
    const runtime = createStubRuntime(() => { invokes += 1; });
    const counting = (): { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] } => {
      resolutions += 1;
      return { ok: true, runtime, probes: [runtime.probe()] };
    };
    for (const reviewerName of [undefined, ""]) {
      const unselected = runCycle({ intent, reviewerName, snapshotReader: reader, artifactStore: store, resolveRuntime: counting });
      assert.equal(unselected.route, null);
      assert.equal(unselected.problem, "reviewer-not-selected", JSON.stringify(unselected));
      assert.equal(unselected.exitCode, 21);
      assert.equal(unselected.reviewerInvocation, "not-invoked");
      assert.equal(unselected.prepared, false);
      assert.equal(unselected.packetPath, undefined);
      assert.ok(typeof unselected.detail === "string" && unselected.detail.length > 0);
    }
    assert.equal(resolutions, 0, "no reviewer is resolved without a selection");
    assert.equal(invokes, 0);
    assert.deepEqual(readdirSync(runsDir), [], "nothing is written without a selection");

    const prepared = runCycle({ intent, prepareOnly: true, snapshotReader: reader, artifactStore: store, resolveRuntime: counting });
    assert.equal(prepared.prepared, true, JSON.stringify(prepared));
    assert.equal(resolutions, 0, "prepare-only needs no selection");

    const substituted = runCycle({ intent, reviewerName: "claude", snapshotReader: reader, artifactStore: store, resolveRuntime: counting });
    assert.equal(substituted.route, null);
    assert.equal(substituted.problem, "no-admitted-reviewer");
    assert.equal(substituted.reviewerInvocation, "not-invoked");
    assert.equal(substituted.packetPath, undefined, "the mismatch is refused in preflight");
    assert.ok(substituted.violations?.some((entry) => entry.rule === "runtime.admission" && entry.detail.includes("claude") && entry.detail.includes("stub")), JSON.stringify(substituted.violations));
    assert.equal(invokes, 0, "a runtime other than the selection is never invoked");
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }

  const cli = path.join(root, "src", "cli.ts");
  const missingIntent = path.join(tmpdir(), "torture-no-such-intent.json");
  for (const flags of [[], ["--reviewer"], ["--reviewer", ""]]) {
    const refused = spawnSync(process.execPath, [cli, "run", "--intent", missingIntent, ...flags], { cwd: root, encoding: "utf8" });
    assert.equal(refused.status, 64, `live run ${JSON.stringify(flags)} without a selection is a usage error before the intent is read: ${refused.stdout}`);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr.split("\n")[0] ?? "", /--reviewer/, `the first stderr line names the missing --reviewer: ${refused.stderr}`);
  }
  const prepareOnly = spawnSync(process.execPath, [cli, "run", "--intent", missingIntent, "--prepare-only"], { cwd: root, encoding: "utf8" });
  assert.equal(prepareOnly.status, 21, "prepare-only needs no --reviewer and reaches the intent");
  assert.equal((JSON.parse(prepareOnly.stdout) as { problem: string }).problem, "file-unreadable");
  const selected = spawnSync(process.execPath, [cli, "run", "--intent", missingIntent, "--reviewer", "claude"], { cwd: root, encoding: "utf8" });
  assert.equal(selected.status, 21, "a live run with a named reviewer reaches the intent");
  assert.equal((JSON.parse(selected.stdout) as { problem: string }).problem, "file-unreadable");

  // --reviewer and --prepare-only are mutually exclusive, and --reviewer
  // needs a runtime name: a missing, empty or option-like value is refused,
  // with or without --prepare-only. Each is a usage error before the intent
  // is read (the intent file does not exist, so reading it would exit 21)
  // and before anything is written.
  const exclusiveOut = mkdtempSync(path.join(tmpdir(), "torture-exclusive-"));
  try {
    const runsOut = path.join(exclusiveOut, "runs");
    const refusals: Array<[string[], RegExp]> = [
      [["--prepare-only", "--reviewer", "claude"], /--reviewer.*--prepare-only|--prepare-only.*--reviewer/],
      [["--reviewer", "codex", "--prepare-only"], /--reviewer.*--prepare-only|--prepare-only.*--reviewer/],
      [["--prepare-only", "--reviewer"], /--reviewer/],
      [["--prepare-only", "--reviewer", ""], /--reviewer/],
      [["--reviewer", "--prepare-only"], /--reviewer/],
      [["--prepare-only", "--reviewer", "--out", runsOut], /--reviewer/],
      [["--reviewer", "-x"], /--reviewer/]
    ];
    for (const [flags, firstLine] of refusals) {
      const refused = spawnSync(process.execPath, [cli, "run", "--intent", missingIntent, "--out", runsOut, ...flags], { cwd: root, encoding: "utf8" });
      assert.equal(refused.status, 64, `run ${JSON.stringify(flags)} is a usage error before the intent is read: ${refused.stdout}${refused.stderr}`);
      assert.equal(refused.stdout, "", `run ${JSON.stringify(flags)} prints no run result`);
      assert.match(refused.stderr.split("\n")[0] ?? "", firstLine, `run ${JSON.stringify(flags)}: the first stderr line names the problem: ${refused.stderr}`);
      assert.equal(existsSync(runsOut), false, `run ${JSON.stringify(flags)} writes nothing`);
    }
  } finally {
    rmSync(exclusiveOut, { recursive: true, force: true });
  }
}

function runReviewerTimeoutInputScenario(): void {
  assert.equal(resolveReviewerTimeoutMs({}), 1800000);
  assert.equal(resolveReviewerTimeoutMs({ TORTURE_REVIEWER_TIMEOUT_MS: "1500" }), 1500);
  for (const raw of ["0", "-1", "1ms", "1.5", "1e3", " 1", "9007199254740992"]) {
    assert.equal(resolveReviewerTimeoutMs({ TORTURE_REVIEWER_TIMEOUT_MS: raw }), null, `env timeout ${raw}`);
    const cli = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), "run", "--intent", "unused.json", "--reviewer", "no-such-reviewer", "--reviewer-timeout-ms", raw], {
      cwd: root,
      encoding: "utf8"
    });
    assert.equal(cli.status, 64, `CLI timeout ${raw}: ${cli.stderr}`);
    // --max-packet-bytes is parsed as strictly: digits only (audit finding C-09).
    const budget = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), "run", "--intent", "unused.json", "--prepare-only", "--max-packet-bytes", raw], {
      cwd: root,
      encoding: "utf8"
    });
    assert.equal(budget.status, 64, `CLI packet budget ${raw}: ${budget.stderr}`);
  }
  for (const raw of ["12abc", "2e5", "0x10", "180000x"]) {
    const budget = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), "run", "--intent", "unused.json", "--prepare-only", "--max-packet-bytes", raw], { cwd: root, encoding: "utf8" });
    assert.equal(budget.status, 64, `CLI packet budget ${raw}: ${budget.stderr}`);
  }
  const strict = spawnSync(process.execPath, [path.join(root, "src", "cli.ts"), "run", "--intent", "unused.json", "--prepare-only", "--max-packet-bytes", "180000"], { cwd: root, encoding: "utf8" });
  assert.notEqual(strict.status, 64, "a plain positive integer packet budget passes argument parsing");
}

// Verify is the consumer-side re-derivation of a receipt from its
// artifacts. The strongest oracle for it uses real cycle output: run a
// stub-critic approval to disk, then prove that verifyReceipt re-derives
// it clean and catches tampering with either artifact.
function runVerifyScenario(): void {
  const reader = createGitSnapshotReader();
  const runsDir = mkdtempSync(path.join(tmpdir(), "torture-verify-"));
  const store = createFsArtifactStore({ baseDir: runsDir });
  const repo = buildScenarioRepo();
  const resolveStub = (runtime: ReviewerRuntimePort) => (): { ok: true; runtime: ReviewerRuntimePort; probes: RuntimeProbe[] } => ({
    ok: true,
    runtime,
    probes: [runtime.probe()]
  });
  try {
    const approved = runCycle({
      reviewerName: "stub",
      intent: scenarioIntent(repo),
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime((request) => {
        const packet = JSON.parse(readFileSync(request.packetPath, "utf8"));
        writeJudgmentFile(request.outputPath, approvedJudgment(packet.packetSha256));
      })),
      now: () => "2026-08-31T00:20:00.000Z"
    });
    assert.equal(approved.route, "APPROVED", approved.problem);
    const storedPacket = readJsonFile(approved.packetPath as string);
    const storedReceipt = readJsonFile(approved.receiptPath as string);
    assert.ok(storedPacket.ok && storedReceipt.ok);
    const packet = storedPacket.value as Record<string, unknown>;
    const receipt = storedReceipt.value as Record<string, unknown>;

    const clean = verifyReceipt({ receipt, packet });
    assert.deepEqual(clean.violations, [], "a receipt straight from the cycle must re-derive clean");
    assert.equal(clean.verified, true);

    const expectRule = (candidateReceipt: unknown, candidatePacket: unknown, rule: string): void => {
      const outcome = verifyReceipt({ receipt: candidateReceipt, packet: candidatePacket });
      assert.equal(outcome.verified, false, `expected ${rule}`);
      assert.ok(outcome.violations.some((entry) => entry.rule === rule), JSON.stringify(outcome.violations));
    };

    const subjectMutations: Record<string, unknown> = {
      repo: "/different/repository",
      base: "f".repeat(40),
      candidate: "e".repeat(40),
      mission: "A different mission.",
      acceptanceCriteria: ["A different acceptance criterion."],
      intentSource: "harness",
      callerRequest: "A different request.",
      workerClaims: ["A narrower claim."],
      candidateTree: "0".repeat(40)
    };
    for (const [key, value] of Object.entries(subjectMutations)) {
      const changed = structuredClone(receipt);
      (changed.subject as Record<string, unknown>)[key] = value;
      expectRule(changed, packet, `verify.binding.subject.${key}`);
    }

    // G7: policy identity is shape-checked, not compared against the
    // current prompt, and cannot be dropped from a receipt whose critic ran.
    const droppedPolicy = structuredClone(receipt);
    droppedPolicy.policyIdentity = null;
    expectRule(droppedPolicy, packet, "verify.policyIdentity.missing");
    const malformedPolicy = structuredClone(receipt);
    (malformedPolicy.policyIdentity as Record<string, unknown>).effectiveCriticPromptSha256 = "not-a-hash";
    expectRule(malformedPolicy, packet, "verify.policyIdentity.effectiveCriticPromptSha256");
    const olderPolicy = structuredClone(receipt);
    (olderPolicy.policyIdentity as Record<string, unknown>).effectiveCriticPromptSha256 = "a".repeat(64);
    assert.equal(verifyReceipt({ receipt: olderPolicy, packet }).verified, true, "a receipt judged under an older prompt is still a consistent receipt");

    const emptyBoundary = structuredClone(receipt);
    emptyBoundary.reviewerBoundary = {};
    expectRule(emptyBoundary, packet, "verify.reviewerBoundary.runtime");

    const malformedRuntime = structuredClone(receipt);
    (malformedRuntime.reviewerBoundary as Record<string, any>).runtime.admitted = "yes";
    expectRule(malformedRuntime, packet, "verify.reviewerBoundary.runtime.admitted");

    const malformedExecution = structuredClone(receipt);
    (malformedExecution.reviewerBoundary as Record<string, any>).runtime.execution = {
      status: "completed",
      failureReason: "nonzero-exit",
      exitStatus: 1,
      signal: null,
      errorCode: null
    };
    expectRule(malformedExecution, packet, "verify.reviewerBoundary.runtime.execution.consistency");

    const unadmitted = structuredClone(receipt);
    (unadmitted.reviewerBoundary as Record<string, any>).runtime.admitted = false;
    expectRule(unadmitted, packet, "verify.route");
    expectRule(unadmitted, packet, "verify.routeReason");

    const malformedIsolation = structuredClone(receipt);
    (malformedIsolation.reviewerBoundary as Record<string, any>).isolation.strongIsolationEquivalent = "no";
    expectRule(malformedIsolation, packet, "verify.reviewerBoundary.isolation.strongIsolationEquivalent");

    const malformedUsage = structuredClone(receipt);
    (malformedUsage.reviewerBoundary as Record<string, unknown>).usage = { source: "stub", status: "partial" };
    expectRule(malformedUsage, packet, "verify.reviewerBoundary.usage.status");

    const malformedValidation = structuredClone(receipt);
    malformedValidation.validation = { valid: "yes", violations: {} };
    expectRule(malformedValidation, packet, "verify.validation.valid");
    expectRule(malformedValidation, packet, "verify.validation.violations");

    const malformedMutation = structuredClone(receipt);
    malformedMutation.mutationCheck = { checked: false, changed: true };
    expectRule(malformedMutation, packet, "verify.mutationCheck.consistency");

    const malformedPacket = structuredClone(packet);
    malformedPacket.checkEvidence = null;
    expectRule(receipt, malformedPacket, "verify.packet.schema");

    const unknownVersion = structuredClone(receipt);
    unknownVersion.version = "9.0";
    (unknownVersion.subject as Record<string, unknown>).mission = "Must not be compared.";
    const unsupported = verifyReceipt({ receipt: unknownVersion, packet });
    assert.deepEqual(unsupported.violations.map((entry) => entry.rule), ["verify.receipt.version"]);

    // Receipts before 1.4 describe packet 1.0, which declared no obligations.
    const legacyPacket = structuredClone(packet);
    legacyPacket.version = "1.0";
    for (const key of ["intentSource", "callerRequest", "workerClaims", "candidateTree"]) delete legacyPacket[key];
    legacyPacket.packetSha256 = computePacketSha256(legacyPacket);
    legacyPacket.packetBytes = canonicalPacketBytes(legacyPacket);
    const legacy = structuredClone(receipt);
    legacy.version = "1.0";
    legacy.evidenceIdentity = { packetSha256: legacyPacket.packetSha256, packetBytes: legacyPacket.packetBytes };
    (legacy.judgment as Record<string, unknown>).packetSha256 = legacyPacket.packetSha256;
    delete (legacy.reviewerBoundary as Record<string, unknown>).configuration;
    const legacyModern = structuredClone(legacy);
    delete legacy.kernelVersion;
    (legacy.reviewerBoundary as Record<string, any>).runtime.exitStatus = 0;
    delete (legacy.reviewerBoundary as Record<string, any>).runtime.execution;
    assert.equal(verifyReceipt({ receipt: legacy, packet: legacyPacket }).verified, true, "schema 1.0 does not require kernelVersion");

    const legacy11 = structuredClone(legacy);
    legacy11.version = "1.1";
    legacy11.kernelVersion = receipt.kernelVersion;
    assert.equal(verifyReceipt({ receipt: legacy11, packet: legacyPacket }).verified, true, "schema 1.1 retains the legacy runtime shape");

    const legacy12 = structuredClone(legacyModern);
    legacy12.version = "1.2";
    assert.equal(verifyReceipt({ receipt: legacy12, packet: legacyPacket }).verified, true, "schema 1.2 retains the schema-1.2 route interpretation");

    const legacy12Unavailable = structuredClone(legacy12);
    legacy12Unavailable.mutationCheck = { checked: false, changed: false, reason: "status-unavailable" };
    assert.equal(
      verifyReceipt({ receipt: legacy12Unavailable, packet: legacyPacket }).verified,
      true,
      "schema 1.2 historical semantics: an unavailable status observation did not block approval"
    );
    // A pair no kernel wrote is refused, whichever side was relabelled.
    expectRule({ ...legacy12Unavailable, evidenceIdentity: receipt.evidenceIdentity, judgment: receipt.judgment }, packet, "verify.binding.packetVersion");
    expectRule({ ...receipt, evidenceIdentity: legacy.evidenceIdentity, judgment: legacy.judgment }, legacyPacket, "verify.binding.packetVersion");

    const v13Unavailable = structuredClone(receipt);
    v13Unavailable.mutationCheck = { checked: false, changed: false, reason: "workspace-observation-unavailable" };
    const v13Outcome = verifyReceipt({ receipt: v13Unavailable, packet });
    assert.equal(v13Outcome.verified, false, "schema 1.3 must refuse approval when the workspace observation is unavailable");
    assert.ok(
      v13Outcome.violations.some((entry) => entry.rule === "verify.routeReason" && entry.detail.includes("workspace-observation-unavailable")),
      JSON.stringify(v13Outcome.violations)
    );

    const v13InvalidUnavailableReason = structuredClone(v13Unavailable);
    v13InvalidUnavailableReason.route = "BLOCKED";
    v13InvalidUnavailableReason.routeReason = "workspace-observation-unavailable";
    v13InvalidUnavailableReason.mutationCheck = { checked: false, changed: false, reason: "status-unavailable" };
    expectRule(v13InvalidUnavailableReason, packet, "verify.mutationCheck.reason");

    const noRuntime = runCycle({
      reviewerName: "stub",
      intent: scenarioIntent(repo),
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: () => ({
        ok: false,
        problem: "no-admitted-reviewer",
        probes: [{
          runtime: "stub",
          binaryPath: null,
          version: null,
          authenticated: "unknown",
          admitted: false,
          warnings: [],
          errors: ["stub runtime unavailable"]
        }]
      }),
      now: () => "2026-08-31T00:21:00.000Z"
    });
    // Admission is preflight, so this kernel writes no skip receipt; skip
    // receipts written by earlier kernels still verify.
    assert.equal(noRuntime.receipt, undefined);
    const frozenSkip = path.join(root, "fixtures", "receipt-compat", "v1.4", "blocked-before-review");
    const skippedReceipt = readJsonFile(path.join(frozenSkip, "receipt.json"));
    const skippedPacket = readJsonFile(path.join(frozenSkip, "packet.json"));
    assert.ok(skippedReceipt.ok && skippedPacket.ok);
    assert.equal(typeof (skippedReceipt.value as ReviewReceipt).reviewerBoundary.skipReason, "string", "the fixture is a skip receipt");
    const skippedVerification = verifyReceipt({ receipt: skippedReceipt.value, packet: skippedPacket.value });
    assert.equal(skippedVerification.verified, true, JSON.stringify(skippedVerification.violations));

    const attempted = runCycle({
      reviewerName: "stub",
      intent: scenarioIntent(repo),
      snapshotReader: reader,
      artifactStore: store,
      resolveRuntime: resolveStub(createStubRuntime(() => {})),
      now: () => "2026-08-31T00:22:00.000Z"
    });
    assert.equal(attempted.receipt?.judgment, null);
    assert.equal(attempted.receipt?.reviewerBoundary.runtime?.runtime, "stub");
    const attemptedPacket = readJsonFile(attempted.packetPath as string);
    assert.ok(attemptedPacket.ok && attempted.receipt !== undefined);
    const attemptedVerification = verifyReceipt({ receipt: attempted.receipt, packet: attemptedPacket.value });
    assert.equal(attemptedVerification.verified, true, JSON.stringify(attemptedVerification.violations));

    const noProvenance = structuredClone(receipt);
    Object.assign(noProvenance.reviewerBoundary as Record<string, unknown>, { runtime: null, configuration: null });
    expectRule(noProvenance, packet, "verify.reviewer.runtime");

    const changedValidation = structuredClone(receipt);
    changedValidation.judgment = {
      ...(changedValidation.judgment as Record<string, unknown>),
      findings: [majorFinding()]
    };
    const invalidValidation = validateJudgment({
      judgment: changedValidation.judgment,
      packet: packet as unknown as ReviewPacket
    });
    changedValidation.validation = invalidValidation;
    changedValidation.route = "BLOCKED";
    changedValidation.routeReason = "invalid-judgment";
    const invalidVerification = verifyReceipt({ receipt: changedValidation, packet });
    assert.equal(invalidVerification.verified, true, JSON.stringify(invalidVerification.violations));
    // Diagnostic wording is not part of what verify binds (governance lists
    // it as a non-goal): a receipt whose recorded detail differs from this
    // kernel's wording still verifies. The validity flag and the ordered rule
    // ids stay bound, so editing a rule id or adding a violation still fails.
    const recordedViolations = (candidate: Record<string, unknown>): Violation[] => (candidate.validation as ValidationResult).violations;
    const rewordedDetail = structuredClone(changedValidation);
    recordedViolations(rewordedDetail)[0] = { ...recordedViolations(rewordedDetail)[0] as Violation, detail: "Worded differently by another kernel release." };
    assert.deepEqual(verifyReceipt({ receipt: rewordedDetail, packet }).violations, [], "a receipt must not fail verify because a violation message was reworded");
    const editedRule = structuredClone(changedValidation);
    recordedViolations(editedRule)[0] = { ...recordedViolations(editedRule)[0] as Violation, rule: "judgment.contradiction.approvedWithUnsupportedClaim" };
    expectRule(editedRule, packet, "verify.judgment.validation");
    const extraViolation = structuredClone(changedValidation);
    recordedViolations(extraViolation).push({ rule: "judgment.contradiction.approvedWithUnsupportedClaim", detail: "An extra recorded violation." });
    expectRule(extraViolation, packet, "verify.judgment.validation");

    const tamperedPacket = { ...packet, mission: "A different mission than the one that was reviewed." };
    const packetTampered = verifyReceipt({ receipt, packet: tamperedPacket });
    assert.equal(packetTampered.verified, false);
    assert.ok(packetTampered.violations.some((entry) => entry.rule === "verify.packet.schema"), JSON.stringify(packetTampered.violations));

    const tamperedReceipt = {
      ...receipt,
      judgment: { ...(receipt.judgment as Record<string, unknown>), status: "LOOP", findings: [] }
    };
    const judgmentTampered = verifyReceipt({ receipt: tamperedReceipt, packet });
    assert.equal(judgmentTampered.verified, false);
    assert.ok(judgmentTampered.violations.some((entry) => entry.rule === "verify.judgment.validation"), JSON.stringify(judgmentTampered.violations));
    assert.ok(judgmentTampered.violations.some((entry) => entry.rule === "verify.route"), JSON.stringify(judgmentTampered.violations));

    const foreignPacket = { ...packet, packetSha256: "0".repeat(64) };
    const bindingBroken = verifyReceipt({ receipt, packet: foreignPacket });
    assert.equal(bindingBroken.verified, false);
    assert.ok(bindingBroken.violations.some((entry) => entry.rule === "verify.packet.schema" || entry.rule === "verify.binding.packetSha256"), JSON.stringify(bindingBroken.violations));
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

// Receipts written by earlier kernels must keep verifying as rules evolve.
// fixtures/receipt-compat/README.md names the kernel that wrote each case;
// the files are never regenerated, so any new or stricter rule must be
// scoped to a newer artifact version for these receipts to re-derive.
function runReceiptCompatScenario(): void {
  const compatRoot = path.join(root, "fixtures", "receipt-compat");
  const cases: string[] = [];
  for (const version of readdirSync(compatRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
    for (const name of readdirSync(path.join(compatRoot, version))) {
      cases.push(path.join(compatRoot, version, name));
    }
  }
  assert.ok(cases.length >= 2, "receipt compatibility fixtures are missing");
  const recordedRules = new Set<string>();
  for (const caseDir of cases) {
    const receipt = loadJson(path.join(caseDir, "receipt.json"));
    const packet = loadJson(path.join(caseDir, "packet.json"));
    const outcome = verifyReceipt({ receipt, packet });
    assert.deepEqual(outcome.violations, [], `${path.relative(root, caseDir)} must still verify`);
    for (const entry of (receipt.validation as ValidationResult).violations) {
      recordedRules.add(entry.rule);
    }
  }

  // Every rule the judgment validator can emit must be recorded by at least
  // one frozen receipt, so adding a rule means freezing a receipt for it
  // under the newest version directory while the older ones keep verifying.
  const validatorSource = readFileSync(path.join(root, "src", "core", "validate-judgment.ts"), "utf8");
  const declaredRules = new Set([...validatorSource.matchAll(/(?:rule: |violation\()"(judgment\.[A-Za-z0-9.]+)"/g)].map((match) => match[1] as string));
  assert.ok(declaredRules.size >= 15, `expected the judgment validator's rule ids, found ${declaredRules.size}`);
  const unrecorded = [...declaredRules].filter((rule) => !recordedRules.has(rule));
  assert.deepEqual(unrecorded, [], "every judgment rule needs a frozen receipt that records it (fixtures/receipt-compat/README.md)");
}

function loadJson(filePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

const handlers: Record<string, (fixture?: any) => void> = {
  "validate-judgment": runValidateJudgmentFixture,
  "canonical-json": runCanonicalJsonFixture,
  "packet-validation": runPacketValidationFixture,
  "budget": runBudgetFixture,
  "intent-schema-parity": runIntentSchemaParityFixture,
  "intent-packet-admission": runIntentPacketAdmissionFixture,
  "judgment-schema-parity": runJudgmentSchemaParityFixture,
  "reviewer-invocation": runReviewerInvocationFixture,
  "reviewer-usage": runReviewerUsageFixture,
  "source-invariant": () => runSourceInvariants(),
  "git-evidence-scenario": () => runGitEvidenceScenario(),
  "check-runner-scenario": () => runCheckRunnerScenario(),
  "prepare-cycle-scenario": () => runPrepareCycleScenario(),
  "review-cycle-scenario": () => runReviewCycleScenario(),
  "memory-store-cycle-scenario": () => runMemoryStoreCycleScenario(),
  "verify-scenario": () => runVerifyScenario(),
  "receipt-compat": () => runReceiptCompatScenario(),
  "resolver-scenario": () => runResolverScenario(),
  "reviewer-selection": () => runReviewerSelectionScenario(),
  "reviewer-timeout-input": () => runReviewerTimeoutInputScenario()
};

let passed = 0;
const failures: { name: string; error: unknown }[] = [];
for (const check of plan.checks) {
  const handler = handlers[check.kind];
  assert.ok(handler !== undefined, `no handler for kind ${check.kind}`);
  try {
    if (check.fixture === null) {
      handler();
    } else {
      handler(loadFixture(check.fixture));
    }
    passed += 1;
    console.log(`ok   ${check.name}`);
  } catch (error) {
    failures.push({ name: check.name, error });
    console.error(`FAIL ${check.name}`);
    const lines = (error as Error).message.split("\n").slice(0, 8);
    for (const line of lines) {
      console.error(`     ${line}`);
    }
  }
}

console.log(`\n${passed}/${plan.checks.length} checks passed`);
if (failures.length > 0) {
  process.exitCode = 1;
}
