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

// Inputs whose float product is not an integer on the unrepaired candidate,
// so this test fails before the repair and passes after it.
test("parses non-dyadic decimals exactly", () => {
  assert.equal(parseDuration("2.01s"), 2010);
  assert.equal(parseDuration("16.1s"), 16_100);
  assert.equal(parseDuration("4.1m"), 246_000);
  assert.equal(parseDuration("1.1h"), 3_960_000);
});

test("rejects unknown input", () => {
  assert.throws(() => parseDuration("ten seconds"));
  assert.throws(() => parseDuration("5"));
  assert.throws(() => parseDuration("1.s"));
});
