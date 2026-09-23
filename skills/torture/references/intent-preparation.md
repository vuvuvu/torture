# Intent preparation

The skill writes `intent.json`; the human supplies the goal and resolves consequential ambiguities. The critic should understand the intent without the calling agent's conversation.

Resolve full base and candidate commit IDs. The base must be an ancestor of the candidate. Inspect the actual diff and relevant requirements before selecting the mission and criteria. Do not assume `HEAD~1` covers the requested change.

The reviewed checkout must be at the candidate and have empty output from `git status --porcelain --untracked-files=all`. An isolated checkout of a committed candidate can preserve unrelated work in the original repository. Report its location and do not imply that uncommitted changes in the original were reviewed.

Write the intent outside the reviewed checkout:

```json
{
  "intentVersion": "1",
  "repo": "/absolute/path/to/clean-review-checkout",
  "base": "1111111111111111111111111111111111111111",
  "candidate": "2222222222222222222222222222222222222222",
  "mission": "Retry HTTP 503 responses without changing other response behavior.",
  "acceptanceCriteria": [
    "503 responses are retried at most twice",
    "Successful responses are not retried",
    "Other error responses retain their existing behavior"
  ],
  "checks": [
    { "command": "npm ci && npm test" }
  ],
  "supportingFiles": [
    { "path": "src/retry-policy.ts" }
  ],
  "knownRisks": [],
  "omittedEvidence": []
}
```

Replace every example value with observed repository facts. Choose checks that test the claimed behavior; at least one check is required. Never substitute a trivial successful command to make a review admissible.

Checks run in an extraction of tracked candidate files with no `.git` directory or preinstalled `node_modules`. Arrange required dependencies in the declared command when appropriate. Do not assume earlier tests in the development checkout supply TORTURE's evidence. Disclose unavailable checks and preserve actual failures.

Select supporting files from the candidate using repository-relative paths. Include unchanged context when it matters to judging the diff. Current intent supports whole files, not the older skill's range selectors or untracked-file admission fields. Keep context relevant to the mission and disclose consequential omissions in `omittedEvidence`; use `knownRisks` for known limitations and uncertainties.

Choose an explicit output directory outside the reviewed repository. The default `torture-runs` is relative to the invocation directory and can be rejected if it lands inside the checkout. Keep the intent outside as well, so creating it does not dirty or change the candidate.

If the packet exceeds its budget, inspect what contributes to it. Reduce unnecessary supporting context, or propose an honestly narrower review boundary. Do not hide material evidence or present a partial review as coverage of the original request.
