# Public release candidate pipeline

This is a staging design for v0.3.9 and later releases. It does not authorize release.

## Developer and release workflow

1. Implement in the private development repository; Codex runs typecheck, build, unit and focused Playwright acceptance inside its development environment. Keep exact source SHA and independent QA records.
2. Only after maintainer approval **to disclose the candidate source**, prepare a curated, reproducible export from that reviewed private SHA. Check the file inventory, license, README/changelog, screenshots and relative links, redactions and no private QA/handover/secrets. Do not copy all private files by default.
3. Push/export the selected candidate to this public `release/v0.3.9` branch. Document its source commit SHA and export manifest in the PR. Any subsequent code fix must be made in private and re-exported, not silently patched only in public.
4. Open a **draft** PR `release/v0.3.9 → main` for public review. The public-only workflow `.github/workflows/public-release-regression.yml` performs a full deterministic gate for PRs with `release/` head branches. It is intentionally **not** triggered by pushes to the candidate branch, so merely preparing the branch will not run expensive tests.
5. Check the `release-regression` job against the newest PR head and recorded checkout SHA, inspect test counts/errors, and complete independent release QA and the documentation review. If code changes, rerun CI; never claim the previous green job covers a different candidate.
6. Configure repository branch rules in GitHub settings to require the `release-regression` status check, prohibit direct pushes to `main` and require pull-request review (as available on the repository's plan). These repository settings are not controlled by the documentation or workflow file.
7. After explicit maintainer approval, merge, tag and publish. Never auto-merge just because CI is green.

## Security and cost boundaries

- The public PR contains publicly visible code **before merging**, which the maintainer accepts.
- Run deterministic tests without Groq/API tokens. Do not use `pull_request_target`, privileged tokens or secret-dependent test paths for candidate code.
- The workflow uses read-only repository permissions; default public-hosted runners are subject to GitHub concurrency/storage limits even when standard compute minutes are free.
- This workflow is public-only and does not consume private repository Actions minutes.
- The original private `main` CI push and pull-request triggers are unchanged. Avoid unnecessary private PR/push jobs until January's quota refresh or configure a separate private low-CI plan after review.
- Build/test environment: Node 22, locked npm dependencies, Playwright Chromium. CI smoke + full regression are separate and must both succeed.
- If the candidate's export lacks required build/tests, the gate fails. Don't replace failing tests with skips to get a green check.

## Current setup

- Candidate public branch: `release/v0.3.9`.
- Public workflow: `.github/workflows/public-release-regression.yml`.
- PR template: `.github/pull_request_template.md`.
- No release-candidate code export, PR, CI execution, branch protection change or release publication was performed as part of the initial pipeline setup.
