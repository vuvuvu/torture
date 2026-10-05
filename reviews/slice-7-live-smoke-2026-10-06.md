# Slice 7 live smoke: evidence record

This records the one real Claude critic lifecycle that Vu requested at
16:23Z on 2026-10-05. At 16:24Z Vu chose a fresh run over reusing an
earlier one. The run happened at 16:26Z the same day, at PR #12 head
`8fabf29`, after CI on that head was green. The file name follows Vu's
request.

Exactly one critic call was made for this record, and nothing was
retried. An earlier run at the same head, at 15:49Z, also passed. It is
kept in the project's working notes, not in this repository, and this
record does not rely on it.

The raw evidence is committed beside this file, in
`reviews/slice-7-live-smoke-2026-10-06-artifacts/`:
- the commit, tarball hashes and reviewer environment;
- the preparation result, intent, run result, run stderr and exit code;
- the packet and receipt;
- both verify results, the handoff and the cleanup result;
- the fingerprint script and all nine source fingerprints.

## Result: PASS

All eight of Vu's mechanical pass criteria hold:

| Criterion | Observed | Evidence |
| --- | --- | --- |
| `reviewerInvocation` is `invoked` | `invoked`, with exactly one `execution` recorded: `completed`, exit 0, no signal, no error code | `run.json`; receipt `reviewerBoundary.runtime.execution` |
| `routeReason` is `valid-judgment` | `valid-judgment`, and receipt `validation` is `{valid: true, violations: []}` | `run.json`; receipt |
| A receipt persists | `receiptPersistence.state: persisted`, receipt id `77d25717781d2859f9000d08a5593440` | `run.json` |
| `verify` succeeds before cleanup | exit 0, `verified: true`, no violations | `verify-before.json` |
| The handoff reports `lifecycle.state: verified` | `verified`, no reasons, exit 0 | `handoff.json` |
| Cleanup reports `removed` | `removed`, `artifactRootCheck: clear`, exit 0, and the subject root no longer exists | `cleanup.json` |
| The durable receipt verifies after cleanup | exit 0, `verified: true`, no violations | `verify-after.json` |
| The original source is unchanged | all eight later fingerprints are byte-identical to the first | `src-0` to `src-8` |

The handoff also reported these, which are not criteria:
- `routeSource: receipt`;
- `preparation.continuity: verified`, `subjectRecord: matched`;
- `verification.state: verified`;
- `invocation.state: invoked`;
- `receiptPersistence.atRun: persisted`.

The kernel's own `mutationCheck` was `{checked: true, changed: false}`.

**Route: APPROVED.** There were no findings, no blocker, and no
unsupported or ambiguous claims. The route is evidence the critic
produced, not a pass condition: a valid LOOP or ESCALATE would also have
passed.

The critic recorded the following. This is the critic's text, not a
TORTURE guarantee.
- **Evidence checked:**
  - the diff and full `greet.py`: PASS;
  - the declared check `assert greet("Ada") == "Hello, Ada!"`: PASS,
    with the note "exit status 0, not timed out, run on the candidate
    commit".
- **Obligation verdicts:** the one criterion and the one worker claim are
  both PASS. Each cites the check and the diff.
- **Routing:** `criticRouting.returnTo: Landing`, with the reason "No
  material problems found."

## The run, step by step

1. **Pack the current PR head.**
   - The checkout was clean, and its HEAD and the remote branch were both
     `8fabf2999179b5267c0659819083ccd99ced4f48`.
   - `npm pack` produced `torture-0.1.3+repair.9.tgz`.
2. **Install into a clean consumer.**
   - A fresh temporary package ran `npm install --ignore-scripts
     --no-audit --no-fund --offline <tarball>`.
   - The installed `torture --version` printed `0.1.3+repair.9`.
   - Every TORTURE command below is the installed bin.
3. **Toy fixture and complete source fingerprint.**
   - The fixture was a fresh `git init` repo. The committed `greet.py`
     returned `"Hello " + name`, and the uncommitted change returns
     `"Hello, " + name + "!"`.
   - `fingerprint.sh` runs with `GIT_OPTIONAL_LOCKS=0` so that it never
     rewrites the index. It records:
     - mode, size and SHA-256 of every file under the repo, `.git`
       included (objects, index, config, HEAD, hooks);
     - every directory and symlink;
     - `rev-parse HEAD` and `symbolic-ref HEAD`;
     - `for-each-ref`, `stash list` and `worktree list`;
     - `status --porcelain=v2 --branch --untracked-files=all --ignored`.
   - It was taken twice before any TORTURE command. The two copies were
     identical, so the fingerprint itself is stable.
4. **Prepare the subject.**
   - Installed `prepare-subject --source <fixture> --base caf9b45…
     --current --temp-parent <scratch>` exited 0.
   - The full result is saved outside the subject as `prep.json`.
   - The fingerprint matched afterwards.
5. **Scope gate.** A script asserted each of these and stops on any
   failure:
   - `prepared: true`;
   - the base is the requested base;
   - the source is the requested source;
   - the candidate is a full commit different from the base (`c9cfa22…`,
     a temporary commit);
   - `omittedEvidence` is reported (it was `[]`);
   - an ownership token is present;
   - the subject is outside the source.

   All passed, and the fingerprint matched.
6. **Intent from the literal request.** Written to `intent.json`, outside
   the subject:
   - `intentSource: verbatim-request`;
   - `mission` and `callerRequest` both set to the literal request
     `Make greet() return "Hello, <name>!".`;
   - one acceptance criterion and one worker claim;
   - one declared check, a `python3` assert;
   - `supportingFiles: greet.py`;
   - `omittedEvidence` copied from the preparation.

   The fingerprint matched.
7. **Run.** Installed `run --intent intent.json --reviewer claude`, with
   a fresh `TORTURE_HOME`.
   - This was the one critic call.
   - It ran from 16:26:43Z to 16:26:51Z.
   - It exited 0 with empty stderr.
   - The fingerprint matched.
8. **Verify.** Installed `verify --receipt <receipt>` exited 0, and the
   fingerprint matched.
9. **Handoff.** Installed `handoff --scope accepted --preparation
   prep.json --run-result run.json` exited 0, and the fingerprint
   matched.
10. **Cleanup.** Installed `cleanup-subject --preparation prep.json`
    exited 0 with `removed`.
    - The run directory still holds `packet.json` and the receipt.
    - The fingerprint matched.
11. **Verify again.** Installed `verify --receipt <receipt>` on the
    durable artifacts exited 0.
12. **Compare the source.** The final fingerprint is byte-identical to
    step 3.

**Deviations from the procedure:** none.

The fingerprint covers file contents, modes and sizes, but not
timestamps. Both the scope gate and the fingerprint are stricter than in
the earlier 15:49Z run, which checked the gate by eye and fingerprinted
less.

## Provenance

- **TORTURE commit:** `8fabf2999179b5267c0659819083ccd99ced4f48` (PR #12
  head).
- **Kernel version:** `0.1.3+repair.9`. The preparation, the receipt and
  the handoff all report it, and the handoff gives `versionsDiffer:
  false`.
- **Package identity:**
  - `torture-0.1.3+repair.9.tgz`, 66,665 bytes;
  - SHA-256
    `7657c667038091f32ab24aeeaa4f23daeb6d9e834759b39949dbb11ba8670b8d`;
  - npm integrity
    `sha512-H23xotoSEgHoIwZyhC0tSMGEWePGhMyea0Cb1IdDU8sDj24HQFNxYSOjuEs8RQ1kJTgXW/QUw3t7ha5gqfloPA==`.
  - This is byte-identical to the 15:49Z pack, so packing is
    reproducible at this head.
- **Claude CLI:** `2.1.289 (Claude Code)`, admitted. The receipt records
  these invocation flags:
  - `--print --output-format json`;
  - `--permission-mode plan`;
  - `--no-session-persistence --restricted --strict-mcp-config`;
  - `--json-schema <judgment schema>`.
- **Other runtimes:**
  - Node `v24.21.0`;
  - Git `2.43.0`;
  - Python `3.11.15`, used by the declared check.
- **Reasoning settings:** the caller requested none; the values below
  were inherited from the environment.
  - `CLAUDE_EFFORT=high` and `MAX_THINKING_TOKENS=31999` were set in the
    container and passed through to the reviewer.
  - TORTURE passes no effort or thinking flag, and the receipt does not
    record either value. This is the reviewer-environment observation
    carried forward from Slice 6; it is recorded here, not fixed.
- **Model overrides:** none.
  - `ANTHROPIC_MODEL` was unset.
  - No Claude settings file was present, and `--restricted` ignores
    user, project and local settings files in any case.
- **Policy identity:**
  - effective critic prompt SHA-256
    `fe9fdd14e5ebf3190a78ba1e741b32f0ed24d42b54ebb2a1a8274039fdb37c66`;
  - effective judgment schema SHA-256
    `c59b9a8adbbf22c13dac216549d0de1dccdfeaf7d936758781e07af30237fc20`.
- **Isolation evidence:**
  - `reviewer-isolation-evidence-v2`;
  - `trustLevel: permission-policy-contract`;
  - backend `direct-cli`;
  - `strongIsolationEquivalent: false`.
- **Usage, as reported by the CLI's result JSON:**
  - 4 input tokens, the uncached count;
  - 759 output tokens;
  - `totalCostUsd` 0.0668.
- **Subject:**
  - base `caf9b45a38afe378224e435979b491092df2b832`;
  - candidate `c9cfa22621dad56e033ba07025d81cadb936b505`;
  - candidate tree `96a7dce163bc788490f3343b08d32f0ce738653e`;
  - preparation id `6077f241-6789-479c-b3b3-9622dfd91045`.
- **Packet and receipt:**
  - packet SHA-256
    `f6ef3c1e4fc539c4552b52fb5c232c387890e91632766de8839086d60794b5db`;
  - receipt id `77d25717781d2859f9000d08a5593440`, created
    `2026-10-05T16:26:51.671Z`.
- **Paths:**
  - The run directory was
    `<scratch>/smoke2/home/runs/20261005162644-f6ef3c1e/`, in a
    temporary scratch directory that no longer exists. The committed
    copies in the artifacts folder are the durable evidence.
  - The subject was `<scratch>/smoke2/torture-review-qD3Yvl`; cleanup
    removed it.
- **Route and findings:**
  - `APPROVED`, `valid-judgment`;
  - findings `[]`;
  - unsupported or ambiguous claims `[]`;
  - both obligation verdicts PASS.
- **Model identity is not attested (D2).** The result holds for the
  recorded reviewer configuration: runtime, runtime version, kernel
  version and policy identity. It says nothing about which model served
  the call.

## The committed artifacts

**Re-verify.** `packet.json` and the receipt are byte-exact copies of
what the run persisted. Verification does not depend on where they sit,
so the committed copies verify in place:

```sh
torture verify --receipt reviews/slice-7-live-smoke-2026-10-06-artifacts/receipt-77d25717781d2859.json
```

A relocated copy was checked this way before committing; it exits 0
with `verified: true`.

**Inspected before committing.** The files were searched for API keys,
OAuth or bearer tokens, passwords, e-mail addresses, home directories,
user and host names, and environment dumps. None of these is present.

**What the files do contain:**

- **The run's temporary paths.** Absolute paths under the scratch
  directory of the ephemeral container the run used,
  `/tmp/claude-0/<container session id>/scratchpad/smoke2/...`. These
  appear in the packet and the receipt themselves. Rewriting them would
  change the hashed bytes and break verification; this was tested, and a
  rewritten copy fails `verify.packet.schema`. So they stay as recorded.
  They name a container that no longer exists and grant nothing.
- **The ownership token.** `prep.json` and `handoff.json` contain the
  preparation's ownership token. It is a single-use disposal identity
  for the prepared subject. Cleanup consumed it and removed the subject,
  so it authorizes nothing. It is not a credential.
- **Reviewer environment.** No process environment was captured.
  `reviewer-env.txt` holds only the three deliberately recorded
  provenance fields: `CLAUDE_EFFORT`, `MAX_THINKING_TOKENS` and
  `ANTHROPIC_MODEL`.
- **Tarball hash.** `tarball.sha256` names the file only, not its local
  path.

**What is not committed:**

- the tarball itself;
- the consumer's `node_modules`;
- the toy fixture repository. It is fully described by the fingerprints
  and by step 3.

**The npm package is unaffected.** `reviews/` is outside the package's
`files` list, so these files do not ship.

## What this shows and does not show

**It shows** that an external consumer can compose the full supported
lifecycle through the published package's public commands against a real
critic. In this run:
- the critic was invoked exactly once;
- the receipt and the handoff were verified;
- cleanup disposed of the subject safely;
- the receipt was verified again afterwards;
- the source stayed untouched at every stage boundary.

The run exposed no defect, so it prompts no kernel, schema, protocol or
identity change.

**It does not show** that the critic was diligent, or that APPROVED was
the right judgment. One approval of a correct toy change cannot measure
diligence. The deterministic L cases and the adversarial corpus own
those questions.
