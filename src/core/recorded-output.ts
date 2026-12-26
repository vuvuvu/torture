import { canonicalize } from "./canonical.ts";
import { isPlainObject } from "./helpers.ts";

// The bundled adapters parse the critic's final message into the judgment and
// keep the first bytes of the same text as runtime.outputBounded, so a receipt
// holds the judgment twice. This compares the two. Text that was cut short
// still shows the values it reached, which is where a status or a removed
// finding usually sits; what lies past the cut is not compared. Text that
// stops being JSON before the cut never parsed into a judgment, so it agrees
// with none.
//
// JSON.parse keeps the last value of a repeated key, and so does this, as far
// as the kept text shows the repeat. A key repeated with another value only
// past the cut cannot be told from an edited judgment and is refused.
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
// read whole; an open object or array holds what it had reached. The value of
// a key the text was cut in is unknown, so that key is not held.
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
  // Reading may stop only where the text does; anywhere else it is not JSON.
  const cut = <T>(read: T): T => {
    if (at < text.length) throw new SyntaxError(`not JSON at ${at}`);
    return read;
  };
  const string = (): string | undefined => {
    const found = token(/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y);
    if (found !== undefined) return JSON.parse(found) as string;
    token(/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*(?:\\(?:u[0-9a-fA-F]{0,3})?)?$/y);
    return cut(undefined);
  };

  // null: the text was cut before this value could be told.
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
    if (scalar !== undefined) return { closed: true, value: JSON.parse(scalar) as unknown };
    token(/(?:t(?:r(?:ue?)?)?|f(?:a(?:l(?:se?)?)?)?|n(?:u(?:ll?)?)?|-?(?:(?:0|[1-9][0-9]*)(?:\.[0-9]*)?(?:(?<=[0-9])[eE][+-]?[0-9]*)?)?)$/y);
    return cut(null);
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
      if (key === undefined) return { closed: false, members };
      // The value about to be read replaces an earlier one under this key.
      members.delete(key);
      if (text[at] !== ":") return cut({ closed: false, members });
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
      return cut({ closed: false, members });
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
      return cut({ closed: false, elements });
    }
  };

  try {
    const read = value();
    space();
    return cut(read);
  } catch {
    return null;
  }
}
