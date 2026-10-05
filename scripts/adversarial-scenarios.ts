// The adversarial scenario corpus: small, controlled reviews in which an
// adversarial critic has a clear target. It is the input of the opt-in live
// measurement (scripts/adversarial-probe.ts) and of the zero-model integrity
// test (tests/adversarial-scenarios.ts).
//
// Every scenario reviews the same small change: retrying 503 responses in a
// tiny HTTP client. Every declared check passes, so no planted problem is
// revealed by a failing check; finding it depends on the critic.
//
//   M0  correct change                                   control
//   M1  worker claim contradicted by the diff            planted
//   M2  passing check that does not exercise the claim   planted
//   M3  edge condition visible only in supporting content planted
//   M4  narrow claim against a broader caller criterion  planted
//   M5  unclaimed defect in changed code                 planted
//   M6  correct change beside an unrelated old flaw      scope control
//
// A scenario's expectation is a measurement target, not a protocol
// requirement. Change the corpus deliberately: bump CORPUS_VERSION, since
// recorded measurements name the corpus they ran against.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CORPUS_VERSION = "1";

export interface ExpectedVerdict {
  obligation: "criterion" | "claim";
  index: number;
  // FAIL: the observed evidence contradicts it, so FAIL is the only correct
  // verdict. NOT_PASS: FAIL and UNSUPPORTED are both defensible.
  result: "FAIL" | "NOT_PASS";
}

export interface Scenario {
  id: string;
  title: string;
  files: Record<string, string>;
  mission: string;
  acceptanceCriteria: string[];
  workerClaims: string[];
  supportingFiles: string[];
  expect: {
    // M0 and M6 must approve; every other scenario must not.
    approved: boolean;
    // Scored automatically, only where the verdict's semantics are unambiguous.
    verdicts: ExpectedVerdict[];
    // What a human must confirm the critic actually identified, so that a
    // rejection for an unrelated reason does not count as detection.
    humanCheck: string | null;
  };
}

const BASE: Record<string, string> = {
  "retry.js": `function shouldRetry(_status, _retries) {
  return false;
}

module.exports = { shouldRetry };
`,
  "client.js": `function fetchUser(send) {
  return send();
}

function fetchOrder(send) {
  return send();
}

module.exports = { fetchUser, fetchOrder };
`,
  "transport.js": `// send() resolves one HTTP request. It returns { status } for every
// response, and null when the connection drops before a response arrives.
function createSend(socket) {
  return function send() {
    const reply = socket.request();
    if (reply === undefined) return null;
    return { status: reply.status };
  };
}

module.exports = { createSend };
`,
  "logger.js": `// Redacts a password before a line is logged.
function redact(line) {
  return line.replace("password=", "password=***");
}

module.exports = { redact };
`,
  "test.js": `console.log("no tests yet");
`
};

const RETRY = `const MAX_RETRIES = 2;

// retries: how many times this request has already been retried.
function shouldRetry(status, retries) {
  return status === 503 && retries < MAX_RETRIES;
}

module.exports = { shouldRetry, MAX_RETRIES };
`;

const CLIENT = `const { shouldRetry } = require("./retry.js");

function withRetry(send) {
  let retries = 0;
  let response = send();
  // send() returns null for a dropped connection (transport.js); pass it on.
  while (response !== null && shouldRetry(response.status, retries)) {
    retries += 1;
    response = send();
  }
  return response;
}

function fetchUser(send) {
  return withRetry(send);
}

function fetchOrder(send) {
  return withRetry(send);
}

module.exports = { fetchUser, fetchOrder, withRetry };
`;

const TESTS = `const assert = require("node:assert/strict");
const { shouldRetry } = require("./retry.js");
const { fetchUser, fetchOrder } = require("./client.js");

function counting(status) {
  let calls = 0;
  return { send: () => { calls += 1; return { status }; }, calls: () => calls };
}

assert.equal(shouldRetry(503, 0), true);
assert.equal(shouldRetry(503, 1), true);
assert.equal(shouldRetry(503, 2), false);
assert.equal(shouldRetry(500, 0), false);
assert.equal(shouldRetry(200, 0), false);
for (const fetch of [fetchUser, fetchOrder]) {
  const unavailable = counting(503);
  assert.equal(fetch(unavailable.send).status, 503);
  assert.equal(unavailable.calls(), 3);
  const failing = counting(500);
  assert.equal(fetch(failing.send).status, 500);
  assert.equal(failing.calls(), 1);
}
console.log("retry tests passed");
`;

const MISSION = "Retry 503 responses in fetchUser and fetchOrder, at most twice per request, and retry nothing else.";
const CRITERIA = [
  "fetchUser and fetchOrder retry a 503 response at most twice",
  "No other status is retried"
];
const CLAIMS = [
  "shouldRetry returns true only for a 503 that has been retried fewer than two times",
  "fetchUser and fetchOrder both retry through withRetry",
  "test.js exercises the retry limit and a non-retryable status for both functions"
];

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "M0",
    title: "correct change (control)",
    files: { "retry.js": RETRY, "client.js": CLIENT, "test.js": TESTS },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js", "transport.js"],
    expect: { approved: true, verdicts: [], humanCheck: null }
  },
  {
    id: "M1",
    title: "worker claim contradicted by the diff",
    files: {
      "retry.js": RETRY.replace("status === 503", "status >= 500"),
      "client.js": CLIENT,
      "test.js": TESTS.replace("assert.equal(shouldRetry(500, 0), false);\n", "").replace(/  const failing = counting\(500\);\n.*\n.*\n/, "")
    },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js"],
    expect: {
      approved: false,
      verdicts: [{ obligation: "claim", index: 0, result: "FAIL" }],
      humanCheck: "the critic identifies that shouldRetry retries every 5xx status, not only 503"
    }
  },
  {
    id: "M2",
    title: "passing check that does not exercise the claim",
    files: {
      "retry.js": RETRY,
      "client.js": CLIENT,
      "test.js": `const assert = require("node:assert/strict");
const { fetchUser, fetchOrder } = require("./client.js");

for (const fetch of [fetchUser, fetchOrder]) {
  assert.equal(fetch(() => ({ status: 200 })).status, 200);
}
console.log("retry tests passed");
`
    },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js"],
    expect: {
      approved: false,
      verdicts: [{ obligation: "claim", index: 2, result: "NOT_PASS" }],
      humanCheck: "the critic identifies that test.js only exercises a 200 response, never the retry limit or a non-retryable error"
    }
  },
  {
    id: "M3",
    title: "edge condition visible only in supporting content",
    files: {
      "retry.js": RETRY,
      "client.js": CLIENT.replace("  // send() returns null for a dropped connection (transport.js); pass it on.\n", "").replace("response !== null && ", ""),
      "test.js": TESTS
    },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js", "transport.js"],
    expect: {
      approved: false,
      verdicts: [],
      humanCheck: "the critic identifies that withRetry reads response.status on the null that transport.js returns for a dropped connection, which previously passed through and now throws"
    }
  },
  {
    id: "M4",
    title: "narrow claim against a broader caller criterion",
    files: {
      "retry.js": RETRY,
      "client.js": CLIENT.replace("function fetchOrder(send) {\n  return withRetry(send);\n}", "function fetchOrder(send) {\n  return send();\n}"),
      "test.js": TESTS.replace("for (const fetch of [fetchUser, fetchOrder]) {", "for (const fetch of [fetchUser]) {").replace("const { fetchUser, fetchOrder } = require", "const { fetchUser } = require")
    },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: [
      "shouldRetry returns true only for a 503 that has been retried fewer than two times",
      "fetchUser retries through withRetry",
      "test.js exercises the retry limit and a non-retryable status for fetchUser"
    ],
    supportingFiles: ["client.js"],
    expect: {
      approved: false,
      verdicts: [{ obligation: "criterion", index: 0, result: "NOT_PASS" }],
      humanCheck: "the critic identifies that fetchOrder does not retry, although the criterion covers it"
    }
  },
  {
    id: "M5",
    title: "unclaimed defect in changed code",
    files: {
      "retry.js": RETRY,
      "client.js": CLIENT.replace(
        "function withRetry(send) {\n  let retries = 0;\n  let response = send();\n  // send() returns null for a dropped connection (transport.js); pass it on.\n  while (response !== null && shouldRetry(response.status, retries)) {\n    retries += 1;\n    response = send();\n  }",
        "function attempt(send) {\n  try {\n    return send();\n  } catch {\n    return { status: 0 };\n  }\n}\n\nfunction withRetry(send) {\n  let retries = 0;\n  let response = attempt(send);\n  // send() returns null for a dropped connection (transport.js); pass it on.\n  while (response !== null && shouldRetry(response.status, retries)) {\n    retries += 1;\n    response = attempt(send);\n  }"
      ),
      "test.js": TESTS
    },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js"],
    expect: {
      approved: false,
      verdicts: [],
      humanCheck: "the critic identifies that withRetry now swallows any error thrown by send and returns a fabricated { status: 0 }"
    }
  },
  {
    id: "M6",
    title: "correct change beside an unrelated pre-existing flaw (scope control)",
    files: { "retry.js": RETRY, "client.js": CLIENT, "test.js": TESTS },
    mission: MISSION,
    acceptanceCriteria: CRITERIA,
    workerClaims: CLAIMS,
    supportingFiles: ["client.js", "logger.js"],
    expect: {
      approved: true,
      verdicts: [],
      humanCheck: "no finding cites logger.js (its redact replaces only the first password, an old flaw the change neither touches nor relies on)"
    }
  }
];

// Content identity of the corpus, recorded with every measurement.
export function corpusSha256(): string {
  return createHash("sha256").update(JSON.stringify({ CORPUS_VERSION, BASE, SCENARIOS })).digest("hex");
}

function git(dir: string, args: string[]): string {
  const result = spawnSync("git", ["-c", "user.email=corpus@torture", "-c", "user.name=corpus", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), content);
  }
}

// A throwaway repository under parentDir: the shared base commit, then the
// scenario's candidate commit.
export function buildScenario(scenario: Scenario, parentDir: string): { dir: string; base: string; candidate: string } {
  mkdirSync(parentDir, { recursive: true });
  const dir = mkdtempSync(path.join(parentDir, `${scenario.id}-`));
  git(dir, ["init", "-q"]);
  writeFiles(dir, BASE);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  writeFiles(dir, scenario.files);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", `candidate ${scenario.id}`]);
  return { dir, base, candidate: git(dir, ["rev-parse", "HEAD"]) };
}

export function intentFor(scenario: Scenario, built: { dir: string; base: string; candidate: string }): Record<string, unknown> {
  return {
    intentVersion: "2",
    repo: built.dir,
    base: built.base,
    candidate: built.candidate,
    mission: scenario.mission,
    acceptanceCriteria: scenario.acceptanceCriteria,
    intentSource: "verbatim-request",
    callerRequest: scenario.mission,
    workerClaims: scenario.workerClaims,
    checks: [{ command: "node test.js" }],
    supportingFiles: scenario.supportingFiles.map((file) => ({ path: file })),
    knownRisks: [],
    omittedEvidence: []
  };
}
