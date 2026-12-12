## Candidate and provenance

- Version:
- Public release branch: `release/vX.Y.Z`
- Private reviewed source commit SHA:
- Exported file manifest or comparison:
- Public PR head SHA:
- Public PR merge/check-out SHA (from Actions summary):

## Release scope

- Approved features/tickets:
- Deliberately excluded or deferred work:
- Known limitations (not silently waived):

## Required quality evidence

- [ ] Private Codex implementation and focused test evidence reviewed
- [ ] Independent targeted/live-site QA and negative cases reviewed
- [ ] Public `release-regression` status check passed on current PR revision
- [ ] Typecheck, build, unit, smoke and full deterministic browser regression completed
- [ ] Actual test counts and first failures reviewed; no skipped/blocked test treated as a pass
- [ ] No secrets, private handovers, internal QA evidence or credentials in public export
- [ ] README, changelog, examples/screenshots and roadmap reviewed against public export
- [ ] Public and development roadmap content matches (where both are updated)
- [ ] Required final release review completed
- [ ] Maintainer expressly approved merge/tag/publication

## Release handling

A green CI check **does not authorize merge or publish**. Changes after validation require a fresh run against the updated PR. Fixes originate from private development, pass targeted testing, and are re-exported to this branch. Do not publish internal reports or secrets simply to gain public Actions minutes.
