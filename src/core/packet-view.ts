import { canonicalize } from "./canonical.ts";
import type { CheckEvidence, ReviewPacket, SupportingContent } from "./types.ts";

export interface PacketViewFile {
  path: string;
  content: string;
}

// Shorter texts stay in the index, so a small packet needs few reads.
const INLINE_LIMIT = 1000;

// The packet laid out as files a critic can read by line and search. The
// canonical packet is one line of JSON. Reviewer file tools bound what they
// return: with the critic's flags, Claude Code 2.1.357 cut a 145,779-byte
// packet short on a plain read, could not page through it by line, and
// omitted the line from a plain search. A flag on the read tool returned it
// whole, so seeing all of it depended on the critic retrying.
//
// This is a second form of the packet the kernel already hashed and
// validated, not new evidence: it adds, drops and shortens nothing, and
// packet.json, its hash and its budget do not change. A text a UTF-8 file
// would alter (a lone surrogate) stays in the index, where JSON can hold it.
//
// File names are fixed here and never come from the packet: a path in the
// reviewed repository must not choose where the kernel writes, or place a
// file the reviewer CLI would load as instructions.
// Reference: tests/packet-view.ts; docs/walkthrough.md, "Stage 8".
export function packetView(packet: ReviewPacket): PacketViewFile[] {
  const files: PacketViewFile[] = [];
  const place = (path: string, text: string): unknown => {
    if (text.length <= INLINE_LIMIT || Buffer.from(text, "utf8").toString("utf8") !== text) return text;
    files.push({ path, content: text });
    return { file: path, lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0) };
  };
  const index = {
    ...packet,
    ...(packet.diff === undefined ? {} : { diff: place("packet/diff.patch", packet.diff) }),
    checkEvidence: packet.checkEvidence.map((check: CheckEvidence, at) => ({
      ...check,
      stdout: place(`packet/check-${at}-stdout.txt`, check.stdout),
      stderr: place(`packet/check-${at}-stderr.txt`, check.stderr)
    })),
    supportingContents: packet.supportingContents.map((entry: SupportingContent, at) => ({
      ...entry,
      content: place(`packet/supporting-${at}.txt`, entry.content)
    }))
  };
  return [{ path: "packet/index.json", content: `${JSON.stringify(JSON.parse(canonicalize(index)), null, 2)}\n` }, ...files];
}
