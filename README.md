# TestLattice

**Discover elements. Build reusable flows. Run approved tests. Investigate results.**

TestLattice v0.3.7 is a local, Playwright-powered browser testing proof of concept. Build tests through the interface without writing automation code or calling an AI model. AI-assisted authoring is available as an experimental option.

**No AI account or API key is required for Discovery, saved flows, approved test execution or reporting.**

[DemoQA walkthrough](#walkthrough-a-three-page-demoqa-test) · [Watch the demo](#watch-the-testlattice-v030-demo) · [Current functionality](#current-functionality) · [Quick start](#quick-start) · [Local task-list tutorial](#discovery-to-results-tutorial) · [Known limitations](#limitations-and-known-gaps) · [Release notes](CHANGELOG.md#037--suite-pages-and-reusable-flows)

> TestLattice is an actively developed proof of concept, not a production-ready testing platform. Each release aims to expand supported functionality and improve reliability. The bundled test sites provide a practical indication of current capabilities; success on these sites does not guarantee compatibility with every website.

See [Suite pages, reusable flows and workspace transfer](docs/group-flows-and-transfer.md) for the new 0.3.7 workflow.

## Walkthrough: a three-page DemoQA test

Start at the [DemoQA home page](https://demoqa.com/), follow **Elements → Web Tables**, then click **Add**. The test passes when it finds the exact text `Registration Form` in the dialog that opens. The test ends there, before any record is created. If this is your first run, follow the [quick start](#quick-start) and open TestLattice.

### Scan the three pages as a group

1. Open **Discovery → Elements → New suite**. Name it `DemoQA web tables`, add the three URLs below and choose **Create suite**.
2. Select the suite, enable **Capture previews for this public or synthetic page**, then choose **Scan pages**. Select each suite page to review its discovered elements.
3. For each page, find the control in the table below. Open its preview when available, check its label and type, then select the row, choose **Use suggested name** and click **Save selected elements**. If a preview is unavailable, the row still shows the control description.

| URL to add | Control to save | What it does |
| --- | --- | --- |
| `https://demoqa.com/` | **Elements** (link) | Opens the Elements section |
| `https://demoqa.com/elements` | **Web Tables** (link) | Opens the table |
| `https://demoqa.com/webtables` | **Add** (button) | Opens the registration dialog |

### Build and verify the journey

1. In **Discovery → Flows**, open `https://demoqa.com/` with **Create/Edit Flows**, choose **New Flow** and name it `DemoQA open registration`. Add a **Click** step using the saved **Elements** link.
2. Choose **Switch page**. Enter `https://demoqa.com/elements` as the **Expected destination URL**, click **Save flow**, then **Review destination → Run and review**. Check that the click reached that exact URL. Use **Recall destination controls** if you need to load the controls saved by the group scan.
3. On the Elements page, add **Web Tables → Click**. Add a second **Switch page** to `https://demoqa.com/webtables`. Save and review this destination the same way.
4. On the Web Tables page, add **Add → Click**, then **Visible page text → Find text** with the exact expected text `Registration Form`. Click **Save flow → Verify with test run**. Check both page switches and the final text assertion in the result.

### Approve, run and inspect the test

In **New Test**, enter `DemoQA registration dialog` as the test name and `https://demoqa.com/` as the **Application URL**. Choose **Use saved flow**, select `DemoQA open registration` and click **Generate draft**. Review the two destinations and the expected dialog text, then choose **Approve all steps → Save Test**.

In **Run Tests**, choose the DemoQA website and `DemoQA registration dialog`, then click **Run selected test**. Open **Results** to check the recorded verdict for the final assertion. You can reopen that same run under **Reports → Test Execution History**.

## Watch the TestLattice v0.3.0 demo

The 1:23 demo recording shows a genuine deterministic journey: discover controls, create and verify a flow, approve and run a test, and reopen its passing result from History.

**[Watch the demonstration (1080p MP4)](https://github.com/leonard01/testlattice/releases/download/v0.3.0/TestLattice-v0.3.0-demo.mp4)** · [Download video](https://github.com/leonard01/testlattice/releases/download/v0.3.0/TestLattice-v0.3.0-demo.mp4)

## Current functionality

| Area | What you can do in v0.3.7 |
| --- | --- |
| **Discovery** | Scan named URL Groups (experimental POC), filter found controls, review optional redacted previews and save controls in separate batches. |
| **Discovery — Elements** | Scan one rendered page, identify controls using their descriptions, and save the selected controls under your chosen names. Rescan to review changed targets. |
| **Discovery — Flows** | Construct and save reusable single-page flows or experimental multi-page flows with reviewed same-origin switches. Replay the steps preceding a **Find text** assertion to review visible matches and select a search scope. Keep one working draft while visiting other workspaces. |
| **Flow verification** | Execute a saved flow directly from Discovery, inspect step outcomes, correct the flow and verify again. |
| **New Test** | Create a test from one saved flow (the default), review its resolved steps, approve and save it without AI. |
| **Test Management** | Create named suites, move approved tests between suites and keep recorded runs after membership changes. |
| **Run Tests** | Run one approved test or a mixed batch of ordinary and saved-flow tests. Each test starts at its own approved URL. |
| **Results** | Inspect passed, failed and skipped steps, first-failure details and available expected/observed evidence. Preview and download supported single-run HTML reports. |
| **Reports and History** | Open recorded executions, distinguish current membership from the suite as run, and inspect pass/fail trends and heatmaps. |
| **Optional AI authoring** | Generate proposed steps from natural-language instructions using GroqCloud, review/edit drafts and use incremental reinterpretation or current-run diagnostic suggestions. |
| **Additional tooling** | Working drafts, website-based organisation, requirements traceability, supported ordinary-script Playwright export, CLI execution and local regression commands. |
| **Interface** | Dark, Light and System appearance and a locally hosted workspace. |

Saved-flow execution uses reviewed, fixed test snapshots. Editing a source flow does not silently rewrite an approved test. The runner rejects unconfirmed target identities rather than knowingly interacting with a replacement.

### Supported Discovery interactions

| Element | Supported interaction |
| --- | --- |
| Button and eligible link | Click within the saved page or before a reviewed same-origin switch |
| Eligible ordinary textbox | Enter text, clear text |
| Checkbox | Check, uncheck |
| Native radio button | Select radio |
| Native single-select dropdown | Select an exact, unique enabled option label |
| Native number and range inputs | Enter number, set slider value |
| Native date, time and colour inputs | Set the corresponding value |
| Native disclosure and checkbox-backed switch | Expand/collapse; turn on/off |
| File input | Attach the bundled sample on the local prototype fixture only |

**Assertions:** use **Find text** for exact visible page text, text within a selected results area, or native heading text. A blank expected value is for temporary observation, not an executable approved assertion. Discovering a control does not guarantee every interaction is supported.

## Quick start

Requires Node.js **22+**, npm and Playwright Chromium. Run the following in Git Bash on Windows or a shell on macOS/Linux:

```bash
git clone --branch v0.3.7 --depth 1 https://github.com/leonard01/testlattice.git
cd testlattice
npm ci
npx playwright install chromium
npm run start:demo
```

Open [TestLattice — http://127.0.0.1:3100/](http://127.0.0.1:3100/). Keep the terminal running. This starts the application and its bundled test sites together. No provider key is required.

| Bundled test site | What to try |
| --- | --- |
| [Task list](http://127.0.0.1:3000/) | Start here for the complete tutorial below. |
| [Element Discovery](http://127.0.0.1:3201/) | Scan, name and save page elements. |
| [Manual flows](http://127.0.0.1:3201/flow) | Build longer sequences of supported interactions. |
| [Native controls](http://127.0.0.1:3201/controls) | Native form control interactions. |
| [Prototype controls](http://127.0.0.1:3201/prototype-controls) | Sliders, dates, times, colours, disclosures, switches and sample attachment. |
| [Headings](http://127.0.0.1:3201/headings) and [Results areas](http://127.0.0.1:3201/text-areas) | Scoped text checks and failure cases. |
| [Four-page practice site](http://127.0.0.1:3203/) | Try a stateful journey through setup, catalog, details and review. |
| [Capability laboratory](http://127.0.0.1:3202/) | A broader range of controls, including intentionally unsupported cases. |
| [Authentication fixture](http://127.0.0.1:3200/login) | Provides a controlled example for scanning visible field labels. Dedicated Discovery authentication is disabled. |

Press **Ctrl+C** in the terminal to stop the demo servers. Use `npm start` to start only the review UI.

## Try a two-page flow

1. Start the bundled demo. In **Discovery → Elements**, scan `http://127.0.0.1:3203/`. Select **Open catalog**, click **Use suggested name**, then **Save selected elements**.
2. In **Discovery → Flows**, open the same URL with **Create/Edit Flows**. Click **New Flow**, enter a name, then add **Open catalog → Click**.
3. Click **Switch page**. Enter `http://127.0.0.1:3203/catalog` under **Expected destination URL**, then click **Save flow**.
4. Choose **Review destination → Run and review**. Once the destination is reviewed, click **Save flow** if the editor has unsaved changes, then **Verify with test run**. The run should pass and report the reached catalog URL. You can add catalog steps or checks when the test calls for them.
5. In **New Test**, set the application URL to the start page and choose **Use saved flow**. Generate, review, approve and save the draft. Execute it in **Run Tests** and reopen the result from **Reports → Test Execution History**.

## Discovery-to-Results tutorial

**Goal:** add a task called `Release checklist` to the bundled task list and verify that the page reports one task, with none completed.

```text
Scan page → Save elements → Build flow → Verify flow
    → Create test → Review and approve → Save → Run → Results → History
```

Start the demo servers using the instructions above. Open the [task list](http://127.0.0.1:3000/) in another tab and note its **Task** input and **Add** button. A fresh page shows `0 tasks, 0 completed`.

### 1. Discover and save elements

1. Open **Discovery → Elements**.
2. Enter `http://127.0.0.1:3000/` in **Page URL**.
3. Click **Scan page**.
4. In **Found elements**, use **On the page** to identify the **Task** field and **Add** button. Select those rows.
5. Name the textbox `Task input` and the button `Add task`.
6. Click **Save selected elements**. Confirm if prompted. Both controls should appear under **Saved elements**.

If a control is already saved, use its existing saved name. When repeating the tutorial, choose unique flow and test names.

### 2. Build a reusable flow

1. Open **Discovery → Flows**.
2. Choose `http://127.0.0.1:3000/` in **Scanned pages for flows**. You can also enter it in **Flow page URL** and click **Create/Edit Flows**.
3. Click **New Flow** and name it `Add task and verify`.
4. Use **Add step** to create these steps in order:

| Step | Element | Interaction | Value / expected text |
| --- | --- | --- | --- |
| 1 | Task input | Enter text | Release checklist |
| 2 | Add task | Click | — |
| 3 | Visible page text | Find text | 1 task, 0 completed |

5. Click **Save flow**.

The last step is an explicit expected outcome, not a result inferred from the button click.

### 3. Verify the flow

1. Click **Verify with test run**.
2. Wait for verification to finish.
3. Confirm that all three authored steps pass.

If a step fails, inspect the message, correct the flow or reviewed element as appropriate, save and verify again. Verification checks the flow without creating an approved test.

### 4. Create and approve a test

1. Open **New Test**.
2. Enter `Task list - add task` in **Test name**.
3. Set **Application URL** to `http://127.0.0.1:3000/`.
4. Leave **Generate with** set to **Use saved flow** (the default).
5. Select `Add task and verify` under **Saved flow to reuse**. If necessary, click **Refresh saved flows**.
6. Click **Generate draft**. Review the opening URL, ordered actions and exact expected text.
7. Click **Approve all steps**, then **Save Test**.

The approved test is stored in the website catalog. Creating a draft from a saved flow makes no AI calls. Saving and execution are separate actions.

### 5. Execute the approved test

1. Open **Run Tests**.
2. Choose `http://127.0.0.1:3000` under **Test suite (website URL)**.
3. Choose `Task list - add task` under **Test**.
4. Click **Run selected test** and wait for completion.

### 6. Inspect the test results

Expect **PASSED**, with the three authored steps in order.

Inspect the exact text assertion, individual verdicts and available evidence in **Results**. Note the run ID. For a supported completed single-test report, use **Download report** to preview and save an offline HTML report.

A passing result means the approved sequence and its explicit assertion passed. It does not establish that every requirement of the target website is correct.

### 7. Review History and reports

1. Open **Reports → Test Execution History**.
2. Find `Task list - add task` and click **Open results**.
3. Confirm that the run ID, verdict and steps match your completed execution.
4. Click **Show graphs** to explore run trends. Repeat the test to add another real run to History.

You have now completed the Discovery-to-Results journey without an AI call.

### Try a deliberate failure

Create a separate flow using the same controls and values, but change the final expected text to `2 tasks, 0 completed`. Save it with a different name and verify. Expect the first two steps to pass and the assertion to fail. Create a separate approved test from this flow, run it and examine its failing assertion in Results and History. Leave the original passing test unchanged.

### Refine a text assertion

1. With `npm run start:demo` running, scan `http://127.0.0.1:3201/text-areas` in **Discovery → Elements**. Save the **Task** field and **Add task** button with recognisable names.
2. In **Flows**, open the scanned page and create a flow that enters `Review report` in the task field and clicks **Add task**. Add **Visible page text → Find text** and enter `Review report` in **Expected text**.
3. Click **Run preceding steps and find text**. This opens a fresh browser session and can repeat the side effects of the preceding steps. In the resulting **Tasks** row, click **Use text + area**.
4. Confirm **Search scope** shows **Saved area · Tasks**. Click **Save flow**, then **Verify with test run**. Expect one exact match within that scope. **Review assertion** returns focus to the editor.

### Discover controls that appear after a step

1. With `npm run start:demo` running, scan `http://127.0.0.1:3201/delayed-discovery` in **Discovery → Elements**. Save **Reveal fields** under that name.
2. Open the same URL in **Discovery → Flows** and add **Reveal fields → Click**. Click **Rescan**, choose **5 seconds**, and review and run that prefix. Select **Additional note**, name it, confirm that you reviewed the control, and click **Save selected elements**.
3. Add **Additional note → Enter text** with `Discovery example`. On **Reveal fields**, open **Wait for next step** and select **5 seconds**. Save and verify the flow. The next step runs when the field appears. You can reuse the verified flow in **New Test** through **Use saved flow**.

Each Rescan opens a fresh session and replays the reviewed interactions. Use an authorised test page and review any side effects before confirming.

## Other test creation methods

| Method | Purpose |
| --- | --- |
| **Use saved flow** (default) | Your own deterministic flow created from discovered controls. No AI. |
| **Prewritten demonstration · no AI** | Load a fixed bundled task-list example without creating a flow or entering instructions. |
| **GroqCloud · AI generation (experimental, free tier)** | Generate proposed steps from natural-language instructions. Requires a provider key and human review. |

For the prewritten example, open **New Test**, enter a unique test name and the task-list URL, choose **Prewritten demonstration · no AI**, then click **Generate draft**. Review, approve, save and run. This is a fixed example, not an AI-generated result.

### GroqCloud API setup (optional)

Only needed for hosted AI generation or reinterpretation. Copy the example environment file in the repository root:

```bash
cp .env.example .env
```

Obtain a key from [GroqCloud](https://console.groq.com/keys) and set your local `.env`:

```dotenv
GROQ_API_KEY=gsk_your_actual_key
GROQ_MODEL=openai/gpt-oss-20b
```

The model setting is optional. Restart the server, choose **GroqCloud** in New Test, enter your instructions and review the proposed steps before approval. Provider quotas and errors apply. **Never commit API keys or .env files.** Already approved execution does not require AI.

## Limitations and known gaps

- **Live-site compatibility.** Some reviewed switches can report a missed destination. Whole-page Find text can reach its capture limit on large pages.
- **Reviewed multi-page Discovery.** The experimental preview supports reviewed visits and revisits in one Chromium session, within the 50-step flow budget. Each switch follows a reviewed click to an exact same-origin URL. The editor shows the execution page and the saved-control source. Suite page groups now support inserting saved flows and choosing which consumers receive later changes.
- **Bounded DOM observations.** Initial scans show existing controls. Use **Rescan** after a reviewed flow prefix to find changes on the reached page. Query and fragment URLs have save and recall restrictions.
- **Supported interactions only:** custom widgets, frames, shadow DOM and complex browser interactions are not comprehensively supported. Credential and sensitive forms are restricted. Dedicated authentication and advanced application memory are disabled.
- **Human-controlled expectations:** AI-generated drafts require review. No guarantee of live-model quality. A passing test does not establish requirement completeness or backend correctness. Screenshots/traces are available on some execution paths, not all.
- **Local Chromium POC:** no API, mobile or load testing, manual interaction recorder or full component composer yet. Suite execution is serial; History is not an immutable audit log. Protected sites may refuse automation; no CAPTCHA or access-control bypass.
- **History retention.** Replacing an approved ordinary test can remove its previous runs from History. Use **Save as new test** to keep the original and its run history.

See the [v0.3.7 release notes](CHANGELOG.md#037--suite-pages-and-reusable-flows) and the [v0.3.0 feature overview](CHANGELOG.md#030--testlattice-discovery-and-reporting).

## What's next

Small, independently validated releases expand the complete test lifecycle:

| Stage | Planned capability |
| --- | --- |
| v0.3.7 | Reusable group flows, suite pages and workspace transfer |
| v0.4.0 | Dependable multi-page tests in one browser session, a basic graphical builder, and flow/step results |
| Around stable composition — number unassigned | Reviewed deterministic sign-in using configured accounts and secure credential references |
| Early v0.4.x — numbers unassigned | Manual interaction recording, with graphical authoring and execution/results improvements in separate increments |
| Later increments | Screenshot playback, richer components, static parameters, safe test editing with version history and suite automation; dynamic execution, optional intelligence and REST API testing follow the longer-term plan |

Authentication is paused in the current product. The first composition milestone can ship independently of sign-in. Recording is an early priority and does not depend on full screenshot playback or an expanded graphical editor.

These are future capabilities. The [roadmap](ROADMAP.md) explains the release sequence, authentication scope, execution/results work and capabilities awaiting a release assignment. Published functionality is recorded in the [changelog](CHANGELOG.md).

## CLI and automation

The local CLI supports ordinary JSON test execution and export. Start the bundled demo site before running the sample case.

```bash
npm run agent -- run examples/add-task.json
npm run agent -- run examples/add-task.json --headed
npm run agent -- export examples/add-task.json --base-url http://127.0.0.1:3000 --output generated/add-task.spec.ts
npm run generate -- generate --provider fixture --requirements examples/requirements-task-list.md --output generated/fixture-draft.json
```

The current execution backend is Playwright. Export applies to supported ordinary tests; do not assume every Discovery flow-derived test is exportable. Local run artifacts are written to `run-results/` where applicable.

## Regression testing

```bash
npm run typecheck
npm run build
npm run test:unit
npm run test:smoke
npm test
```

The v0.3.1 release candidate passed 424 unit tests, 20 smoke tests, and 442 browser and runner tests. These tests use controlled fixtures and exercise application behavior without live AI.

Local regression concurrency can be selected with `npm run test:low-spec`, `npm run test:parallel` or `npm run test:performance`. Run history is retained under `regression-history/`.

## Documentation

| Guide | Focus |
| --- | --- |
| [Release notes](CHANGELOG.md) | Version history, capabilities and limitations |
| [Live websites and tested interactions](docs/live-site-examples.md) | Practice websites, verified workflows and known limitations |
| [Test review UI](docs/test-review-ui.md) | Ordinary test review and execution |
| [Requirements generation](docs/requirements-generation.md) | Optional provider configuration |
| [Website test suites](docs/website-test-suites.md) | Organisation and suite execution |
| [Execution history](docs/persistent-history.md) | Recorded results and storage |
| [Playwright export](docs/playwright-export.md) | Supported portable ordinary tests |
| [Requirements traceability](docs/requirements-traceability.md) | Human-reviewed requirement mappings |

## Troubleshooting

| Symptom | Check |
| --- | --- |
| npm not recognised | Install Node.js 22+ and reopen the terminal. |
| Chromium missing | Run `npx playwright install chromium`. |
| Port already in use | Stop another instance of the demo or review server. |
| Saved flow is not listed | Confirm the exact page URL and refresh saved flows. |
| Assertion failed | Compare approved expected text with observed text and scope. |
| Execution error | Check target identity, ambiguity, supported interactions and page boundaries. |
| Hosted AI generation unavailable | Check provider/key/quota. Use saved flows or the prewritten demo without AI. |

Feedback and reproducible defect reports are welcome through [GitHub Issues](https://github.com/leonard01/testlattice/issues). See [GitHub Releases](https://github.com/leonard01/testlattice/releases) for published versions.
