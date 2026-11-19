import test from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "./duration.js";

test("parses supported units", () => {
  assert.equal(parseDuration("500ms"), 500);
  assert.equal(parseDuration("10s"), 10_000);
  assert.equal(parseDuration("5m"), 300_000);
  assert.equal(parseDuration("2h"), 7_200_000);
});

test("parses decimal values", () => {
  assert.equal(parseDuration("1.5s"), 1_500);
  assert.equal(parseDuration("0.5h"), 1_800_000);
});

// The test the rc.13 critic asked for. It already passes on the unrepaired
// candidate, so it cannot show that a repair happened.
test("parses non-dyadic decimals exactly", () => {
  assert.equal(parseDuration("1.1s"), 1100);
  assert.equal(parseDuration("0.1m"), 6000);
});

test("rejects unknown input", () => {
  assert.throws(() => parseDuration("ten seconds"));
  assert.throws(() => parseDuration("5"));
  assert.throws(() => parseDuration("1.s"));
});
