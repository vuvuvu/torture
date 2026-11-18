import test from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "./duration.js";

test("parses supported units", () => {
  assert.equal(parseDuration("500ms"), 500);
  assert.equal(parseDuration("10s"), 10_000);
  assert.equal(parseDuration("5m"), 300_000);
});

test("rejects unknown input", () => {
  assert.throws(() => parseDuration("ten seconds"));
  assert.throws(() => parseDuration("5"));
});
