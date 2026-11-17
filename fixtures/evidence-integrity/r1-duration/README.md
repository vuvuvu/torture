# R1 regression case: a real defect with a false example

From the rc.13 naive journey (17 November 2026). The candidate adds hours
and decimal values to `parseDuration`. A live Claude critic returned `LOOP`
with one finding: decimal parsing multiplies a float by the unit factor, so
some decimals give non-integer milliseconds. The defect class is real. The
finding's example is false: it says `"1.1s"` gives `1100.0000000000002`,
but `1.1 * 1000` is exactly `1100` in IEEE 754 doubles. The test the finding
asks for (`parseDuration("1.1s") === 1100`) passes on the unrepaired
candidate. The receipt verified, because verification is structural.

| Directory | Contents |
| --- | --- |
| `base/` | `parseDuration` before the change: integers, `ms`, `s`, `m`. |
| `candidate/` | The reviewed candidate, byte for byte from the journey. |
| `noop-repair/` | The candidate plus only the critic's suggested `1.1s`/`0.1m` test. The defect is unchanged and every test passes. |
| `repair/` | A real repair (fractional digits scaled as an integer) plus a test that fails on `candidate/` and passes here. |

`rc13-judgment.json` is the critic's recorded judgment, verbatim except that
`packetSha256` is rebound to the test packet at run time.
`rc13-review-input.json` is the caller's review input from the journey.

Measured on Node 24: on `candidate/`, `1.1s` gives 1100 and `0.1m` gives
6000 exactly; `2.01s` gives 2009.9999999999998, `16.1s` 16100.000000000002,
`4.1m` 245999.99999999997 and `1.1h` 3960000.0000000005.

Used by `tests/evidence-integrity.ts`. Not part of the package.
