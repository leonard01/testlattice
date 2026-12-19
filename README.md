# TestLattice

**Deterministic testing for an increasingly non-deterministic development landscape.**

Intelligent by design. Deterministic by default. Community-driven.

TestLattice is an open-source, locally operated testing proof of concept built around Playwright. The project has two complementary aims:

### 1. Deterministic testing and intelligent assistance

Make reliable, reproducible and reviewable testing more accessible as AI-assisted and agentic software development accelerates. Replicate the useful characteristics of agentic assistance through deterministic engineering wherever practical: contextual recommendations, observed state, explicit rules, history and systematic test generation. Use optional agentic services when they provide additional value, not as a prerequisite for core testing.

Expected outcomes must remain explicit and reviewable. Suggestions must not silently change assertions or approved tests. Deterministic test rules do not guarantee deterministic behaviour of the application or its environment.

### 2. Community-driven testing practices

Build an open platform through which QA engineers, developers and domain specialists can contribute reusable testing knowledge, rather than only individual test cases. The long-term aim is to turn that knowledge into configurable, shareable testing profiles, generation strategies, verification rules and coverage criteria.

The core provides the testing infrastructure; contributors bring domain expertise; users retain control over what is tested and what constitutes a successful result.

## GUI preview and API roadmap

The v0.4.0 development candidate focuses on the graphical builder, reusable multi-page journeys, conditional paths, transient Verify and execution history. [Candidate release notes](docs/releases/v0.4.0.md) cover the scope and remaining limitations. Release approval is pending. [Rehearse the GUI demo](docs/manual-testing/v0.4-gui-demo.md) or [check the candidate](docs/manual-testing/v0.4-retest.md).

The separate v0.5.0 API proof of concept will focus on OpenAPI/Swagger ingestion, configurable deterministic test generation and execution. Later v0.5.x work will explore domain-aware profile recommendations and configurable generation profiles.

For example, an API scanner could recognise transaction submission operations, monetary fields and related endpoints using weighted keyword and structural rules. It could recommend a financial transaction profile, explain the matches and expose relevant configuration options for boundary, precision, duplication or idempotency testing. AML profiles could extend this with explicitly supplied risk rules and thresholds. Endpoint names alone cannot establish business expectations or regulatory compliance.

The proposed architecture favours versioned declarative profiles, with customisable strategies, classification rules, configuration and coverage criteria. Optional specialist agentic reviews could use the same profiles to suggest additional coverage. Profile recognition, the profile format, community distribution and specialist reviews are roadmap concepts, not currently available features.

## Contribute: a reverse bug bounty

Rather than only inviting people to find bugs in TestLattice, we also invite people to contribute knowledge that helps TestLattice find bugs in other authorised test systems.

Have experience in payments, AML, e-commerce, accessibility, data integrity or another domain? Propose a reusable testing profile, generation rule, test oracle, fixture or coverage strategy through [GitHub Issues](https://github.com/leonard01/testlattice/issues). Developers are welcome to fork the project and submit improvements through pull requests.

A useful proposal explains the domain, the signals that identify relevant operations, the scenarios to generate, the expected behaviour and its source, and synthetic examples demonstrating the approach. Contributions should be reviewable, reproducible and safe to execute against authorised fixtures. Do not submit credentials, production data or proprietary rules without permission.

The intended future workflow is to validate community profiles against known fixtures, review their domain assumptions and publish versioned profiles independently of the core where practical. Existing approved suites should not silently change when a profile is updated.

“Reverse bug bounty” describes an open contribution model that improves defect-finding capability, not a paid bounty programme. There is no promised payment, automatic acceptance or deployment. A profile registry and import/export workflow remain future work.

## Try the current development capabilities

**Verify a working test** in either editor on the development branch. Review the entire draft, a prefix, one independent step or a pinned flow instance before confirming browser interactions. Results stay temporary. Only an approved Run adds permanent history. [Try six Verify journeys](docs/manual-testing/verification.md)

On the development branch, switch between **Standard editor** and **Graphical builder** to work on the same test. Edits stay in the current tab until you explicitly save. Review pinned steps in context and return to the original editor for approval. Signed graphical revisions run from the builder or Run Tests. Unsigned legacy snapshots remain inspection-only. [Switch editors and inspect past revisions](docs/manual-testing/editor-switch.md)

[Version 0.3.10 release candidate and validation guide](docs/releases/v0.3.10.md)

On the development branch, open **Discovery → Visual Test Builder (Experimental)**. Choose a named suite and **New Test**. Connect cards in the intended order, search inside flows and select a validation issue to locate its source. Save unfinished work and recover edits in the same browser. **Validate** checks all paths and pinned dependencies. **Approve** creates a separate immutable revision. Use **Add Step → IF condition** and configure the first observation at the top of Properties. Add conditions or groups for combined logic. Inspect both arms in the read-only Standard editor. [Six conditional journeys](docs/manual-testing/conditional-testing.md) · [Observation and coverage rules](docs/conditional-testing.md). Use only synthetic, non-sensitive data. [Try the builder](docs/manual-testing/visual-builder.md) · [Manage revisions](docs/manual-testing/visual-persistence.md) · [Review and navigate a graph](docs/manual-testing/visual-review.md)

The header keeps **Save draft**, **Verify**, **Validate** and **Approve** or **Run saved revision** together. **More actions** opens test settings and the Standard editor. Use **Add Step** to append, **View** for grouping, selection and the minimap, and **Advanced options** for additional node settings. Expand the validation strip to navigate findings. Zero reported errors before validation does not mean the draft passed. [Compact builder walkthrough](docs/manual-testing/compact-builder.md)

Use **Insert on TRUE**, **Insert on FALSE** or a connection’s **+** to choose a node directly. **Test Management → Drafts** lists saved graphical tests even before a suite has any approved tests. Reopen the draft to **Verify**, **Validate** and **Approve**, then use **Run Tests**. **More actions → Test details** can move a saved draft before its first approval when its dependencies are available in the destination. Conditional tests run as whole tests and do not appear in saved-flow selectors. [Check insertion, suite membership and both outcomes](docs/manual-testing/graphical-library.md)

In a new graphical test, **Begin test** holds the starting page. The builder selects a sole eligible page. With multiple choices, select one there. **Add Step → Verification** checks exact visible text on the incoming page by default. Enter **Expected text**. **Find text location** lets you review and confirm a prefix before observing a possible area. **Advanced options** contains other assertion types, scopes and target settings.

Use **Properties** to choose a saved control and interaction, set maximum waits, enter an explicit assertion or inspect and replace a pinned flow. Count zero requires no matches. An empty text expectation needs explicit selection. Use **Elements** to review temporary images before leaving the scan. Credential-backed flows remain excluded.

Connect draft cards by dragging from an output to an input or selecting both ports with the keyboard. Solid arrows determine the path. Dashed suggestions require acceptance. Choose **View → Group by page** to inspect repeated visits. A page transition can describe direct navigation or the destination expected from a preceding click. Use **Review destination** to verify the preceding click. Conditional graphs use labelled insertions and paired joins. [Try connections and page visits](docs/manual-testing/visual-connections.md)

I started TestLattice as an experiment in AI-assisted software testing. As it developed, I became more interested in the parts that could work reliably without AI: discovering controls, building reusable flows and checking explicit expectations against a real browser.

I'm a QA engineer, and this is a personal project for exploring those ideas. I use AI development tools to help build it, but deterministic execution is the part I want to get right. Optional AI authoring is still available; the core workflow does not depend on it.

The project is a locally operated Playwright proof of concept, not a finished testing platform. There are rough edges, and I'm interested in finding where the approach works and where it breaks.

**Use trusted applications, fixtures and synthetic data only.** Ordinary heading observation can reveal marked-private text. The local POC has a known runtime dependency advisory and intermittent execution, Search and Rescan failures. Long flows can stop during destination capture. Avoid sensitive production data, untrusted imports, public deployment and security-critical testing. [Release limitations and validation results](CHANGELOG.md)

**No AI account or API key is required for Discovery, saved flows, approved test execution or reporting.**

[Examples and walkthroughs](docs/examples/README.md) · [Books to Scrape walkthrough](#walkthrough-a-three-page-books-to-scrape-test) · [Watch the demo](#watch-the-testlattice-v030-demo) · [Current functionality](#current-functionality) · [Quick start](#quick-start) · [Local task-list tutorial](#discovery-to-results-tutorial) · [Known limitations](#limitations-and-known-gaps) · [Release notes](CHANGELOG.md)

> TestLattice is an actively developed proof of concept, not a production-ready testing platform. Each release aims to expand supported functionality and improve reliability. The bundled test sites provide a practical indication of current capabilities; success on these sites does not guarantee compatibility with every website.

See [Suite pages, reusable flows and workspace transfer](docs/group-flows-and-transfer.md) for the v0.3.7 workflow. The [illustrated walkthroughs](docs/examples/README.md) show the updated authoring controls.

## Walkthrough: a three-page Books to Scrape test

Create a named Test Suite, discover pages, build reusable flows, compose a larger journey, and run two approved tests — without an AI call. This example uses the public [Books to Scrape](https://books.toscrape.com/) sandbox for read-only catalogue browsing. No account, cart mutation or purchase is needed. Start TestLattice using the [quick start](#quick-start).

**Goal:** Home → Travel → A Summer In Europe. Verify the actual product page and its exact title and UPC. The expected values are explicit test requirements, not inferred from successful clicks.

### 1. Create a suite and discover pages

1. Open **Discovery → Elements → New suite**. Name it `Books to Scrape`, enter `https://books.toscrape.com/` as the first page and choose **Find linked pages**. Select the Travel suggestion, add it and choose **Create suite**. The first-page scan is retained when available.
2. Select Travel in the suite page table and choose **Scan selected URL**. Expand **Suggested pages** and add the link to A Summer In Europe. Alternatively, add its exact URL using **Manage pages**. Scan the product page. Use **Scan pages** when several pages need scanning. In **Manage pages**, mark Travel as a starting page so its flow can also be verified independently.
3. Review **Found elements** on each relevant page. Optionally enable public-page preview capture. Save the following named controls using **Save selected elements**. Select the actual text link with a reviewed, usable identity. A missing preview does not prevent saving an otherwise eligible element.

| Page | URL | Control to save |
| --- | --- | --- |
| Home | `https://books.toscrape.com/` | Travel (link) |
| Travel | `https://books.toscrape.com/catalogue/category/books/travel_2/index.html` | A Summer In Europe (text link) |
| Book details | `https://books.toscrape.com/catalogue/a-summer-in-europe_458/index.html` | No additional control required for text assertions |

If the live site has changed or a link lacks a usable identity, review the scan and report the limitation rather than selecting an arbitrary duplicate. The bundled tutorial below works without an external website.

### 2. Build two reusable flows

Open **Discovery → Flows → Saved suite flows**. Choose the Books to Scrape suite and relevant saved pages. In **Saved group flow**, choose **New flow**, enter a name and open **Add step**. For each row, select **Page for the next step**, the saved element or **Visible page text**, and the interaction, then select **Insert step**.

Create these two flows separately:

| Flow | Page for the next step | Element / target | Interaction | Value |
| --- | --- | --- | --- | --- |
| Open Travel | Home | Travel | Click | — |
| Open Travel | Travel | Visible page text | Find text | Travel |
| Check travel book | Travel | A Summer In Europe | Click | — |
| Check travel book | Book details | Visible page text | Find text | A Summer In Europe |
| Check travel book | Book details | Visible page text | Find text | cc1936a9f4e93477 |

Save each with **Save flow**, reopen the editor and saved definition if necessary, and choose **Verify with test run**. Check the actual reached destination and exact assertions. The first flow ends on Travel; the second begins there.

### 3. Compose a larger journey

1. Choose **New flow** and name it `Browse and check travel book`. Choose **Add Flow**, then select **Open Travel**.
2. Choose **Add Flow** again and select **Check travel book**. Expand an inserted flow to inspect its steps and pinned revision.
3. Add an individual step on Book details: **Visible page text → Find text**, with expected value `Product Information`. Save the composed flow.
4. Reopen the flow and select **Verify with test run**. Inspect both page transitions and the explicit assertions. Use **Configure transition** on the departing step to review navigation where required; verify the complete composition before approval. Use **Finish on page** or an explicit reviewed Switch page when arrival alone is the final outcome.

The composed journey uses a single browser session. A wrong destination stops dependent steps before they can interact with controls on an unintended page.

To reuse a section of a draft, select consecutive steps and choose **Save as Flow**. Leave **Replace selected steps with the new subset** unchecked to keep the existing steps in place. Check it to replace just that selection with the new named subset. Saving a renamed source also offers a way to keep the original as a separate flow.

### 4. Approve tests, execute the suite and inspect History

1. Open **New Test**, select the Books to Scrape **Test suite**, and leave **Generate with** set to **Use saved flow**. Select **Open Travel** in **Saved flow to reuse**, confirm the exact Home Application URL and enter test name `Books - open Travel`. Choose **Generate draft**, review the resolved steps, approve and **Save Test**.
2. Repeat for **Browse and check travel book**, naming the test `Books - verify travel book`. Alternatively, choose **Review as test** from the reusable-flow editor.
3. Open **Run Tests**, select the named Books to Scrape suite and both approved tests, then choose **Run selected suite**. Inspect the individual results, reached destinations, exact assertions and any failed or unexecuted steps.
4. Open **Reports → Test Execution History** and reopen the recorded suite result. Editing a source flow does not silently rewrite an approved snapshot or its recorded results.

For a deliberate failure, save a separately named variant of the book-check flow with an incorrect UPC and verify a journey using that variant. The incorrect expectation should fail. Keep the original approved tests unchanged.

### 5. Maintain and share your flows

When editing a reused flow, review its consumers in the save dialog. Choose **Update all affected flows**, **Update selected flows only**, or **Save as new flow**. Unselected consumers keep their pinned revisions; approved tests still require explicit review to adopt changes.

In **Test Management**, use the import/export controls to transfer selected authoring assets or a workspace bundle offline. Saved dependencies travel with the export; execution history, credentials and cookies do not. Review test data before sharing.

See the [illustrated Books guide](docs/examples/03-reusable-flows.md) for screenshots, the deliberate assertion failure and the transfer review. Live availability, page contents and usable target identities can vary.

## Watch the TestLattice v0.3.0 demo

The 1:23 demo recording shows a genuine deterministic journey: discover controls, create and verify a flow, approve and run a test, and reopen its passing result from History.

**[Watch the demonstration (1080p MP4)](https://github.com/leonard01/testlattice/releases/download/v0.3.0/TestLattice-v0.3.0-demo.mp4)** · [Download video](https://github.com/leonard01/testlattice/releases/download/v0.3.0/TestLattice-v0.3.0-demo.mp4)

## Current functionality

| Area | What is available in v0.3.10 |
| --- | --- |
| **Discovery** | Create named Test Suites with pages from one or more sites, discover suggested linked pages, choose pages to scan, review optional redacted previews and save controls in separate batches. |
| **Discovery — Elements** | Scan one rendered page, identify controls using their descriptions, and save the selected controls under your chosen names. Rescan to review changed targets. |
| **Discovery — Flows** | Build single- or multi-page flows using saved controls from suite pages, including reviewed cross-domain transitions. Verify actual destinations in one run; refine exact text assertions and review scope. |
| **Reusable flow composition** | Insert saved flows alongside individual steps, inspect pinned revisions, verify the composed journey and control which dependent flows receive later edits. |
| **Experimental Click suggestions** | While adding a Flow step, review a suggested eligible saved Click target, choose another saved target or dismiss the suggestion without changing the draft. A suggestion is advisory, not an executed or approved step. |
| **Flow verification** | Execute a saved flow directly from Discovery, inspect step outcomes, correct the flow and verify again. |
| **New Test** | Select a saved flow by suite or starting URL, review its resolved steps, approve and save a fixed test snapshot without AI. |
| **Test Management** | Manage named suites, pages and reusable flows; move approved tests while retaining historical runs. |
| **Offline asset transfer** | Export or import selected testing assets and workspace bundles with saved dependencies for local review. |
| **Run Tests** | Run a selected test or suite batch of approved ordinary and saved-flow tests. Each test starts at its own approved URL. |
| **Results** | Inspect passed, failed and skipped steps, first-failure details and available expected/observed evidence. Preview and download supported single-run HTML reports. |
| **Reports and History** | Open recorded executions, distinguish current membership from the suite as run, and inspect pass/fail trends and heatmaps. |
| **Optional AI authoring** | Generate proposed steps from natural-language instructions using GroqCloud, review/edit drafts and use incremental reinterpretation or current-run diagnostic suggestions. |
| **Additional tooling** | Working drafts, suite-based organisation, requirements traceability, supported ordinary-script Playwright export, CLI execution and local regression commands. |
| **Interface** | Dark, Light and System appearance and a locally hosted workspace. |

Saved-flow execution uses reviewed, fixed test snapshots. Editing a source flow does not silently rewrite an approved test. The runner rejects unconfirmed target identities rather than knowingly interacting with a replacement.

### Supported Discovery interactions

| Element | Supported interaction |
| --- | --- |
| Button and eligible link | Click within the saved page or before a reviewed page transition |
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

Requires Node.js 22+, npm and Playwright Chromium. The example below checks out the release candidate. Run in Git Bash on Windows or a shell on macOS/Linux:

```bash
git clone --depth 1 --branch release/v0.3.10 https://github.com/leonard01/testlattice.git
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

Use the bundled practice site to try reviewed navigation without an external website.

1. Open **Discovery → Elements → New suite**. Name it `Practice shop`, enter `http://127.0.0.1:3203/` and choose **Find linked pages**. Add the catalog suggestion, create the suite and scan `http://127.0.0.1:3203/catalog`.
2. Save **Open catalog** on Home. In **Discovery → Flows → Saved suite flows**, select the suite and create a new flow. Add **Open catalog → Click** on Home.
3. Use **Configure transition** to review the catalog destination, then assert terminal arrival or add a reviewed action or check on the catalog page. Save and reopen the flow, then select **Verify with test run** and inspect the reached URL.
4. Use **Review as test** or **New Test → Use saved flow** with Practice shop selected. Approve, save, run and reopen the result in History.

See the [bundled suite-page walkthrough](docs/manual-testing/v0.3.7-suite-pages.md) for more detail.

## Discovery-to-Results tutorial

This local tutorial uses the standalone single-page workflow. In New Test, use the exact starting URL if the page does not belong to a named suite.

**Goal:** add a task called `Release checklist` to the bundled task list and verify that the page reports one task, with none completed.

```text
Scan page → Save elements → Build flow → Verify flow
    → Create test → Review and approve → Save → Run → Results → History
```

Start the demo servers using the instructions above. Open the [task list](http://127.0.0.1:3000/) in another tab and note its **Task** input and **Add** button. A fresh page shows `0 tasks, 0 completed`.

### 1. Discover and save elements

1. Open **Discovery → Elements → Scan a single page**.
2. Enter `http://127.0.0.1:3000/` in **Page URL**.
3. Click **Scan page**.
4. In **Found elements**, use **On the page** to identify the **Task** field and **Add** button. Select those rows.
5. Name the textbox `Task input` and the button `Add task`.
6. Click **Save selected elements**. Confirm if prompted. Both controls should appear under **Saved elements**.

If a control is already saved, use its existing saved name. When repeating the tutorial, choose unique flow and test names.

### 2. Build a reusable flow

1. Close the single-page scan with **Back to suite pages**, then open **Discovery → Flows**.
2. Choose `http://127.0.0.1:3000/` in **Pages for flows**. You can also enter it in **Flow page URL** and click **Create/Edit Flows**.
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
3. Click **Refine search**. This opens a fresh browser session and can repeat the side effects of the preceding steps. Select the **Tasks** area for the exact match and choose **Apply selected area**. Optional area previews use the same observation when capture is enabled.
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
- **Reviewed multi-page Discovery.** Reviewed visits and revisits use one Chromium session within the flow budget. Ordinary in-suite transitions are verified against the next step's expected page. Unreviewed or wrong destinations and ambiguous identities stop execution. Saved flow insertion and controlled revision propagation are available; the graphical builder is experimental on the v0.4.0 development branch.
- **Bounded DOM observations.** Use **Rescan** after an interaction to author on the page the reviewed prefix actually reached. After explicitly authorising replay, check the observed URL and review the found controls before saving. Slow or unstable pages can return an incomplete scan, and controls that could not be reliably identified cannot be saved from that scan.
- **Reviewed query destinations.** Use the exact URL with its functional query in **Switch page** and when recalling flows on that exact page. Sensitive query values and unsupported addresses are refused. **Review destination** checks that the preceding action reaches the expected document.
- **Supported interactions only:** custom widgets, frames, shadow DOM and complex browser interactions are not comprehensively supported. Credential and sensitive forms are restricted. Dedicated authentication and advanced application memory are disabled.
- **Experimental suggestions.** Both Flow editors exclude unsupported fragment and placeholder Clicks from fresh scans. The ordinary Find text editor offers prominent text from a recent Discovery scan in the current tab. Select **Scan for updated suggestions** to review evidence at the authored position. Earlier actions can repeat during confirmed replay. Choose **Use suggestion** or enter the exact expected text manually.
- **Human-controlled expectations:** AI-generated drafts require review. No guarantee of live-model quality. A passing test does not establish requirement completeness or backend correctness. Screenshots/traces are available on some execution paths, not all.
- **Local Chromium POC:** no API, mobile or load testing, or manual interaction recorder yet. Suite execution is serial; History is not an immutable audit log. Protected sites may refuse automation; no CAPTCHA or access-control bypass.
- **History retention.** Correcting an approved ordinary test replaces its runnable version. Previous run reports keep their original URLs and contents. Use **Save as new test** to keep both tests runnable.

See the [v0.3.10 candidate notes](CHANGELOG.md) and the [v0.3.0 feature overview](CHANGELOG.md#030--testlattice-discovery-and-reporting).

## What's next

These are the directions I'm working towards. Some are experiments, and the order can change as I learn more:

| Stage | Planned capability |
| --- | --- |
| v0.3.7 | Unified suite pages, reusable flows, reviewed navigation and offline workspace transfer |
| v0.3.8 | Authoring usability, text verification refinements, experimental Click suggestions and focused compatibility fixes |
| v0.3.9 | Reusable flow composition, explicit copy and replace, experimental verification suggestions |
| v0.3.10 (candidate) | Multi-domain suites, shared controls, reviewed transitions and improved previews |
| v0.4.0 (in development) | Graphical authoring, reusable flows, structured branching, execution feedback, transient verification and history fixes. Independent retest pending |
| v0.5.0 (planned) | Separate deterministic API testing POC with OpenAPI/Swagger import, configuration, execution, demo and UAT |
| Later v0.5.x | Domain-aware API profile recommendations and configurable generation, starting with financial transactions |
| Future exploration | AML, optional specialist agentic reviews, declarative community profiles, contribution validation, import/export and versioned distribution |
| Around stable composition — number unassigned | Reviewed deterministic sign-in using configured accounts and secure credential references |
| Early v0.4.x — numbers unassigned | Experimental manual interaction recording into ordinary saved flows, with graphical authoring and execution/results improvements in separate increments |
| Later increments | Integrated recording within Flows (record a full flow, insert recorded steps or re-record a step), screenshot playback, richer components, static parameters, safe test editing with version history and suite automation; deterministic test effectiveness and expanded optional advisory assistance follow the longer-term plan |

Authentication is paused in the current product. The graphical builder can ship independently of sign-in. Recording is an early priority and does not depend on full screenshot playback or an expanded graphical editor.

Planned features and compatibility targets are not claims of current support. The [roadmap](ROADMAP.md) explains the release sequence, authentication scope, execution/results work and capabilities awaiting a release assignment. Published functionality is recorded in the [changelog](CHANGELOG.md).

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

Run the focused smoke checks with `npm run test:smoke` or build and use `npm run test:smoke:extended`. The [validation guide](docs/releases/v0.3.10.md) explains focused packs and [the release procedure](docs/public-release-pipeline.md) covers approval and recovery.

## Documentation

| Guide | Focus |
| --- | --- |
| [Release notes](CHANGELOG.md) | Version history, capabilities and limitations |
| [Examples and walkthroughs](docs/examples/README.md) | Guided practice for the core workflows |
| [Suite pages and reusable flows](docs/group-flows-and-transfer.md) | Composition, reviewed transitions, revision propagation and workspace transfer |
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
| Saved flow is not listed | Confirm the selected suite/page group or exact starting URL and refresh saved flows. |
| Assertion failed | Compare approved expected text with observed text and scope. |
| Execution error | Check target identity, ambiguity, supported interactions and page boundaries. |
| Hosted AI generation unavailable | Check provider/key/quota. Use saved flows or the prewritten demo without AI. |

Feedback and reproducible defect reports are welcome through [GitHub Issues](https://github.com/leonard01/testlattice/issues). See [GitHub Releases](https://github.com/leonard01/testlattice/releases) for published versions.
