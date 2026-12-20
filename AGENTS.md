# Working on TestLattice

This is a personal experiment in browser testing. Use `release/v0.5.0` for API development. Keep API contracts browser-independent and leave UI workspaces compatible. Check the branch and local changes first. Keep commits focused on real decisions, fixes or experiments. Explain the reason and any limitations in plain language.

## Code and evidence

- Follow the existing TypeScript modules and Playwright fixtures. Use the shared test and flow definitions across editors, validation, execution and reporting.
- AI can suggest a draft. Keep it optional. Only deterministic code validates and runs reviewed steps. Preserve the user's expected results and negative constraints.
- Keep exact page identities and revision references. Editing a flow must leave approved snapshots and past results intact.
- Use synthetic data on loopback. Keep credentials and local browser state out of source, prompts, logs, screenshots, traces and reports. Fail closed on missing credentials or scope mismatches.
- Reproduce defects before editing. Check the visible outcome and fixture effects, including failure paths. Preserve existing coverage. Investigate failures before changing assertions, timeouts or retries.

## Working locally

Use Node 22 and `npm ci`. Install Chromium with `npx playwright install chromium`. Run `npm run start:demo` for the local UI and fixtures.

Run `npm run typecheck`, `npm run build`, `npm run test:unit` and the affected Playwright specs. After building, `node scripts/qa-smoke.mjs` runs the six core cases. `npm run test:smoke` includes the build.

Review staged changes and the complete outgoing diff for unintended files or sensitive content before pushing. Keep documentation accurate and brief. Development CI runs deterministic checks only. Live services and full regression require explicit approval. Follow the [release checks](docs/public-release-pipeline.md) for the exact PR checkout. Merge, tagging and publication need separate maintainer approval.
