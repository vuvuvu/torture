// A critic that leaves out verdicts has its whole judgment refused, after the
// one call is spent. So the kernel tells it which verdicts the packet needs,
// from the same list the validator requires, and Claude's schema asks for that
// many. Zero model calls.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClaudeRuntime } from "../src/adapters/reviewer/claude.ts";
import { createCodexRuntime } from "../src/adapters/reviewer/codex.ts";
import { declaredObligations, requiredVerdictsFile } from "../src/core/obligations.ts";
import { canonicalize, computePacketSha256 } from "../src/core/canonical.ts";
import type { CriticJudgment, ReviewPacket } from "../src/core/types.ts";
import { validateJudgment } from "../src/core/validate-judgment.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const corpus = path.join(root, "fixtures/receipt-compat");
const packets = readdirSync(corpus, { recursive: true, encoding: "utf8" }).filter((name) => path.basename(name) === "packet.json").sort()
  .map((name) => JSON.parse(readFileSync(path.join(corpus, name), "utf8")) as ReviewPacket);
const change = packets.find((packet) => packet.version === "1.1")!;
const snapshot = packets.find((packet) => packet.version === "1.2")!;

let count = 0;
function test(name: string, body: () => void): void { body(); count += 1; console.log(`ok ${count} - ${name}`); }

type Entry = { id: string; obligation: "criterion" | "claim"; index: number; statement: string; statedIn: string };
const checklist = (packet: ReviewPacket): Entry[] => JSON.parse(requiredVerdictsFile(packet));
// UNSUPPORTED needs no citation, so only coverage can refuse these.
const answering = (packet: ReviewPacket, entries: Entry[]): CriticJudgment => ({
  packageType: "torture-judgment", version: "1.0", packetSha256: packet.packetSha256, status: "BLOCKED",
  findings: [], evidenceChecked: [], unsupportedOrAmbiguousClaims: [],
  obligationVerdicts: entries.map(({ obligation, index }) => ({ obligation, index, result: "UNSUPPORTED", evidence: "Not shown." })),
  criticRouting: { returnTo: "Human", reason: "Fixture." }
});

test("the frozen corpus holds a change packet and a snapshot packet", () => {
  assert.ok(change !== undefined && snapshot !== undefined);
  assert.deepEqual(snapshot.workerClaims, []);
  assert.ok(snapshot.snapshot!.claims.length > 0);
});

// Resolve the compatibility address independently, against canonical packet
// bytes, rather than borrowing the checklist builder's statement selection.
function sourceAt(packet: ReviewPacket, address: string): unknown {
  return address.replace(/\[(\d+)\]/g, ".$1").split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], packet);
}
function assertSourceMapping(packet: ReviewPacket): void {
  const before = canonicalize(packet);
  const hash = computePacketSha256({ ...packet });
  const source = JSON.parse(before) as ReviewPacket;
  const entries = checklist(packet);
  const expected = declaredObligations(source);
  assert.deepEqual(entries.map(({ obligation, index }) => ({ obligation, index })), expected);
  assert.equal(new Set(entries.map(({ id }) => id)).size, expected.length);
  for (const entry of entries) {
    assert.equal(entry.id, `${entry.obligation}:${entry.index}`);
    const value = sourceAt(source, entry.statedIn);
    assert.equal(entry.statement, typeof value === "string" ? value : (value as { quote: string }).quote);
  }
  assert.equal(canonicalize(packet), before, "checklist generation changes no packet bytes or budget fields");
  assert.equal(computePacketSha256({ ...packet }), hash, "checklist generation changes no packet hash");
}

test("every retained packet's checklist pairs exact source text and addresses without changing packet identity", () => {
  for (const packet of packets) assertSourceMapping(packet);
});

test("R numbering, duplicate statements and text formatting never renumber or merge obligations", () => {
  const text = "R9: Preserve lưới 🧪\n  and the literal \"R2\".\r\n";
  const packet = { ...change, acceptanceCriteria: [text, "R2: Keep the other requirement.", text], workerClaims: ["R2: Keep the other requirement.", text] };
  assert.deepEqual(checklist(packet), [
    { id: "criterion:0", obligation: "criterion", index: 0, statement: text, statedIn: "acceptanceCriteria[0]" },
    { id: "criterion:1", obligation: "criterion", index: 1, statement: "R2: Keep the other requirement.", statedIn: "acceptanceCriteria[1]" },
    { id: "criterion:2", obligation: "criterion", index: 2, statement: text, statedIn: "acceptanceCriteria[2]" },
    { id: "claim:0", obligation: "claim", index: 0, statement: "R2: Keep the other requirement.", statedIn: "workerClaims[0]" },
    { id: "claim:1", obligation: "claim", index: 1, statement: text, statedIn: "workerClaims[1]" }
  ]);
  assertSourceMapping(packet);
  const swapped = checklist({ ...packet, acceptanceCriteria: [packet.acceptanceCriteria[1]!, text, text] });
  assert.equal(swapped[0]!.id, "criterion:0");
  assert.equal(swapped[0]!.statement, "R2: Keep the other requirement.", "text follows its packet position");
  assert.equal(swapped[1]!.id, "criterion:1");
  assert.equal(swapped[1]!.statement, text);
});

test("snapshot claim rows quote their source and retain links to qualifications and the original criterion", () => {
  const packet: ReviewPacket = {
    ...snapshot, acceptanceCriteria: ["R8: First requirement.", "R3: Linked requirement."], workerClaims: [],
    snapshot: { ...snapshot.snapshot!, claims: [
      { speaker: "Author", path: "proof.txt", line: 4, quote: "R5: This holds under assumption A.", qualifications: "Only under A.", criterion: 1 },
      { speaker: "Other author", path: "proof.txt", line: 9, quote: "R5: This holds under assumption A.", qualifications: "Only under B.", criterion: 0 }
    ] }
  };
  assertSourceMapping(packet);
  const claims = checklist(packet).filter((entry) => entry.obligation === "claim");
  assert.deepEqual(claims, [
    { id: "claim:0", obligation: "claim", index: 0, statement: "R5: This holds under assumption A.", statedIn: "snapshot.claims[0]" },
    { id: "claim:1", obligation: "claim", index: 1, statement: "R5: This holds under assumption A.", statedIn: "snapshot.claims[1]" }
  ]);
  assert.deepEqual(claims.map((entry) => sourceAt(packet, entry.statedIn)), packet.snapshot!.claims);
  assert.equal((sourceAt(packet, claims[0]!.statedIn) as { criterion: number }).criterion, 1, "claim index is not its linked criterion index");
});

test("a judgment that answers the checklist is complete, and leaving out any entry is refused", () => {
  for (const packet of [change, snapshot]) {
    const entries = checklist(packet);
    assert.deepEqual(validateJudgment({ judgment: answering(packet, entries), packet }).violations, []);
    for (const left of entries) {
      const { violations } = validateJudgment({ judgment: answering(packet, entries.filter((entry) => entry !== left)), packet });
      assert.deepEqual(violations, [{ rule: "judgment.coverage.missingObligation", detail: `no verdict for ${left.obligation}:${left.index}` }]);
    }
  }
});

test("a snapshot judgment with criterion verdicts only is still refused", () => {
  const { violations } = validateJudgment({ judgment: answering(snapshot, checklist(snapshot).filter((entry) => entry.obligation === "criterion")), packet: snapshot });
  assert.deepEqual(violations.map((entry) => entry.rule), ["judgment.coverage.missingObligation"]);
});

test("a malformed packet is listed without throwing", () => {
  for (const broken of [{ snapshot: null }, { snapshot: {} }, { acceptanceCriteria: null, workerClaims: "none" }]) {
    const packet = { ...change, ...broken } as unknown as ReviewPacket;
    assert.doesNotThrow(() => validateJudgment({ judgment: answering(change, checklist(change)), packet }), JSON.stringify(broken));
  }
});

const schemaContent = readFileSync(path.join(root, "schemas/judgment.schema.json"), "utf8");
const request = { scratchDir: "/s", packetPath: "/s/packet.json", schemaPath: "/s/schema.json", schemaContent, outputPath: "/s/out.json", promptText: "p", timeoutMs: 1 };

test("Claude's schema asks for exactly as many verdicts as the packet needs, and changes nothing else", () => {
  const verdictCount = declaredObligations(snapshot).length;
  const plain = createClaudeRuntime().buildInvocation(request);
  const bounded = createClaudeRuntime().buildInvocation({ ...request, verdictCount });
  assert.equal(bounded.args[bounded.args.indexOf("--json-schema") + 1], bounded.effectiveSchema, "the receipt hashes the schema that was sent");
  const { minItems, maxItems, ...rest } = JSON.parse(bounded.effectiveSchema).properties.obligationVerdicts;
  assert.deepEqual([minItems, maxItems], [verdictCount, verdictCount]);
  const expected = JSON.parse(plain.effectiveSchema);
  assert.deepEqual(rest, expected.properties.obligationVerdicts);
  assert.deepEqual({ ...JSON.parse(bounded.effectiveSchema).properties, obligationVerdicts: rest }, expected.properties);
});

test("Codex still receives the schema file verbatim", () => {
  assert.equal(createCodexRuntime().buildInvocation({ ...request, verdictCount: 4 }).effectiveSchema, schemaContent);
});

test("the critic prompt names the checklist and both places claims are stated", () => {
  const prompt = readFileSync(path.join(root, "prompts/critic.md"), "utf8").replace(/\s+/g, " ");
  assert.ok(prompt.includes("`required-verdicts.json` in your working directory lists every entry this packet needs"));
  assert.ok(prompt.includes("position in `workerClaims`, or in `snapshot.claims` when the packet has a `snapshot`"));
  assert.ok(prompt.includes("Use this original list as the authoritative ID-and-text pairing"));
  assert.ok(prompt.includes("do not reconstruct IDs from numbering such as `R1` inside a statement"));
  assert.ok(prompt.includes("each verdict's evidence assesses the statement paired with that same row's ID"));
  assert.ok(prompt.includes("read its attribution, qualifications and linked criterion at `statedIn`"));
});

console.log(`required verdicts: PASS (${count} tests)`);
