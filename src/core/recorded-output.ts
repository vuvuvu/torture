import { canonicalize } from "./canonical.ts";
import { isPlainObject } from "./helpers.ts";

// The bundled adapters parse the critic's final message into the judgment and
// keep the first bytes of the same text as runtime.outputBounded, so a receipt
// holds the judgment twice. This compares the two. Text that was cut short
// still shows the values it reached, which is where a status or a removed
// finding usually sits; what lies past the cut is not compared.
//
// It is consistency, not authentication: an edit that rewrites both copies
// alike agrees with itself.
// Reference: docs/trust-model.md, "What an edited artifact can still pass";
// tests/forged-approval.ts.

// The marker boundText (adapters/check-runner.ts) has appended since 0.1.3.
const TRUNCATED = /\n\.\.\.\[truncated [0-9]+ of [0-9]+ bytes\]$/;

export function outputAgreesWithJudgment(output: string, judgment: Record<string, unknown>): boolean {
  if (TRUNCATED.test(output)) {
    const read = readPrefix(output.replace(TRUNCATED, ""));
    return read !== null && agrees(read, judgment);
  }
  try {
    return canonicalize(JSON.parse(output)) === canonicalize(judgment);
  } catch {
    return false;
  }
}

// A JSON value read from text that may stop anywhere. `closed` values were
// read whole; an open object or array holds what it had reached.
type Prefix =
  | { closed: true; value: unknown }
  | { closed: false; members: Map<string, Prefix> }
  | { closed: false; elements: Prefix[] }
  | null;

function agrees(read: Prefix, actual: unknown): boolean {
  if (read === null) return true;
  if (read.closed) return canonicalize(read.value) === canonicalize(actual);
  if ("members" in read) {
    return isPlainObject(actual) &&
      [...read.members].every(([key, value]) => Object.hasOwn(actual, key) && agrees(value, actual[key]));
  }
  return Array.isArray(actual) && read.elements.length <= actual.length &&
    read.elements.every((value, index) => agrees(value, actual[index]));
}

function readPrefix(text: string): Prefix {
  let at = 0;
  const token = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const space = (): void => { token(/[ \t\n\r]*/y); };
  const string = (): string | undefined => {
    const found = token(/"(?:[^"\\]|\\.)*"/ys);
    if (found === undefined) return undefined;
    try {
      return JSON.parse(found) as string;
    } catch {
      return undefined;
    }
  };

  // null: the text stopped before this value could be told.
  const value = (): Prefix => {
    space();
    if (text[at] === "{") return object();
    if (text[at] === "[") return array();
    if (text[at] === '"') {
      const found = string();
      return found === undefined ? null : { closed: true, value: found };
    }
    // Needs the character after it: "1" may be the start of "12".
    const scalar = token(/(?:true|false|null|-?[0-9][0-9.eE+-]*)(?=[\s,\]}])/y);
    return scalar === undefined ? null : { closed: true, value: JSON.parse(scalar) as unknown };
  };
  const object = (): Prefix => {
    const members = new Map<string, Prefix>();
    at += 1;
    space();
    if (text[at] === "}") { at += 1; return { closed: true, value: {} }; }
    for (;;) {
      space();
      const key = string();
      space();
      if (key === undefined || text[at] !== ":") return { closed: false, members };
      at += 1;
      const member = value();
      if (member === null) return { closed: false, members };
      members.set(key, member);
      space();
      if (member.closed && text[at] === ",") { at += 1; continue; }
      if (member.closed && text[at] === "}") {
        at += 1;
        return { closed: true, value: Object.fromEntries([...members].map(([name, entry]) => [name, (entry as { value: unknown }).value])) };
      }
      return { closed: false, members };
    }
  };
  const array = (): Prefix => {
    const elements: Prefix[] = [];
    at += 1;
    space();
    if (text[at] === "]") { at += 1; return { closed: true, value: [] }; }
    for (;;) {
      const element = value();
      if (element === null) return { closed: false, elements };
      elements.push(element);
      space();
      if (element.closed && text[at] === ",") { at += 1; continue; }
      if (element.closed && text[at] === "]") {
        at += 1;
        return { closed: true, value: elements.map((entry) => (entry as { value: unknown }).value) };
      }
      return { closed: false, elements };
    }
  };

  try {
    return value();
  } catch {
    return null;
  }
}
