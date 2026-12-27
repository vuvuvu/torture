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

type Entry = { obligation: "criterion" | "claim"; index: number; statedIn: string };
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

test("the checklist names every criterion and claim, and where the packet states it", () => {
  for (const [packet, claims, field] of [[change, change.workerClaims, "workerClaims"], [snapshot, snapshot.snapshot!.claims, "snapshot.claims"]] as const) {
    assert.deepEqual(checklist(packet), [
      ...packet.acceptanceCriteria.map((_, index) => ({ obligation: "criterion", index, statedIn: `acceptanceCriteria[${index}]` })),
      ...claims.map((_, index) => ({ obligation: "claim", index, statedIn: `${field}[${index}]` }))
    ]);
  }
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
});

console.log(`required verdicts: PASS (${count} tests)`);
