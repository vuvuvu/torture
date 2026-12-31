# Two-process judgment: a removed experiment

This page records an experiment. It describes nothing that a current command
does. TORTURE calls the critic once per review, and in that call the critic
assesses every obligation and then gives its overall verdict.

Commits `667c57a` to `a15460d` (PRs #57 and #58, never published to npm) had an
opt-in `--staged-judgment`. It ran an assessment process and then resumed the
same Claude session in a second process for the judgment. The last commit that
runs it is `a15460d571c09ed90278fb31e7effadcef81212c`; its
`docs/staged-judgment.md` and `tests/staged-judgment.ts` hold the full
description and controls.

## Why it was removed

- It needed a saved and resumed session, a second process and a session purge.
  The ordinary review needs none of them.
- It refused to run inside Claude Code sessions, including cloud sessions.
- It was not shown to be more accurate. In three live runs on two small packets
  all 20 results matched the known answers, but earlier single-call reviews had
  also got both packets right. A larger packet stayed unresolved.

## What replaced it

`prompts/critic.md` now ends with an instruction that makes the overall verdict a
separate last responsibility of the same call. Its exact text was tested on 31
December 2026 in four direct policy calls (Opus 5.6, requested effort `high`) on
one packet, two with the instruction and two without:

- All four gave the same seven results, and the six with a known answer matched
  it in all four. The seventh is disputed and was not scored. The instruction
  showed no accuracy or repeatability gain.
- With it, the critic's reason went through every obligation by address and
  separated the deciding gap from the concrete repairs.
- `status` still came before `obligationVerdicts` in all four outputs. The
  instruction does not show in which order the model decided, and neither does
  the output.

Those calls did not run TORTURE itself. No live review has used the instruction
through `torture run` or `torture review`, or with Codex.

The judgment schema is unchanged. Moving `status` after `obligationVerdicts` in
it would change presentation only, and is a separate change to test.

## Receipt 1.7

Only the experiment wrote receipt 1.7. A review writes 1.6, as before the
experiment. `torture verify` still accepts a 1.7 receipt and applies the
experiment's own checks to it, in `src/verify-staged-receipt.ts`, which runs no
critic. They show that the two phases are recorded consistently, not that they
ran. `fixtures/receipt-compat/v1.7` holds receipts that `a15460d` wrote. Versions
0.3.2 and earlier refuse 1.7.
