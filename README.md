# TestLattice

**Intelligent by design. Deterministic by default. Community-driven.**

TestLattice is an open-source software quality engineering platform for browser and API testing. Start with a page or an API specification, decide what should happen, then run a fixed revision and inspect the evidence. The application runs locally with Node.js and Playwright. No AI account or provider key is required.

[Quick start](#quick-start) · [API guide](docs/api-workspace.md) · [Browser examples](docs/examples/README.md) · [Release notes](docs/releases/v0.5.0.md) · [Roadmap](ROADMAP.md)

## New in v0.5.0 · Deterministic API Testing POC

| Watch the annotated demonstration | What to look for |
| --- | --- |
| [From specification to defect detection](https://github.com/leonard01/testlattice/releases/download/v0.5.0/TestLattice-v0.5.0-Warehouse-Demonstration.mp4) · 2 min 16 s | Generate 1,000 warehouse cases, review status rules, run one approval twice and inspect a shipment failure. |
| [Public API compatibility](https://github.com/leonard01/testlattice/releases/download/v0.5.0/TestLattice-v0.5.0-Public-API-Demonstration.mp4) · 2 min 25 s | Compare five saved catalogues and see how a separately authorised GET checks both status and response data. |

### From a contract to a result

1. **Import.** In **API Testing**, choose **Import warehouse demo**, upload JSON or YAML, or select an approved specification URL. TestLattice reads supported subsets of Swagger 2.0 and OpenAPI 3.0. Check the source, discovered GET and POST operations and any unsupported features.
2. **Generate.** Choose happy paths, negative tests, boundaries, enhanced input variance and pairwise combinations. **Complete** uses all supported strategies within your budget, up to 5,000 cases per generation. Save the seed, specification and settings to reproduce the designs. Check operation, field, constraint, technique and available pairwise coverage for omissions.
3. **Review.** Inspect an individual request, expected status and response assertions. Documented mappings take precedence over operation, suite and application policies. Preview bulk decisions, exclude exceptions and resolve remaining uncertainties. A Low, Medium or High warning explains risk or contract deviation separately from the test verdict.
4. **Save and approve.** Use **Save Suite** to keep a named API suite. Select eligible cases and choose **Run tests…** to review the plan. Approval pins the selection and expectations. Confirm the target and grant separate POST permission before execution.
5. **Investigate.** Compare expected and observed status, supported body or schema checks, failure groups and redacted evidence. Reopen earlier revisions in **History**. The local item fixture also supports a POST followed by one GET using its returned ID. A failed prerequisite stops the dependent read.

### What the warehouse demonstrates

The controlled fixture exposes six operations. With Complete mode, high variance, pairwise sampling, seed 27 and a 1,000-case budget, **the same approved revision** produced these results.

| Warehouse behaviour | Passed | Failed cases |
| --- | ---: | ---: |
| Normal | 1,000 | 0 |
| Synthetic defects | 847 | 153 |

Several cases can expose the same defect. In the recording, a shipment returned HTTP 200 where its documented contract required 202.

**Why your review count may differ.** The video chooses **Manual review** for invalid requests without a mapped error. Of 1,000 cases, 456 have documented outcomes. Two bulk decisions set 422 for 91 shipment cases and 400 for the other 453. The recommended **400 or 422** policy can resolve all 544 automatically. Even when no cases need review, you still approve the selection before running. Use the [warehouse walkthrough](docs/manual-testing/api-workspace.md) to reproduce the stricter benchmark.

### Five public specifications

Each specification used the same generation settings and a 1,000-case limit. The configured policy allowed either 400 or 422 for unmapped invalid input.

| API | Generated | Approval eligible | Mandatory review |
| --- | ---: | ---: | ---: |
| Swagger Petstore | 1,000 | 911 | 89 |
| Fake REST API | 1,000 | 878 | 122 |
| DummyJSON | 1,000 | 762 | 238 |
| HTTPBin | 1,000 | 627 | 373 |
| Expand Testing | 1,000 | 663 | 337 |
| **Total** | **5,000** | **3,841** | **1,159** |

The catalogues represented **169 of 171** supported operations. All five suites saved and reopened. Canonical definitions matched after reopening and deterministic regeneration. Each suite reached its budget. **76.82%** of designs were eligible for approval. Eligibility grants no execution permission and says nothing about how the service will respond.

No generated suite was sent to a public API. The public demonstration ran **six separately approved GETs** across the five providers. All six passed their status and body checks.

### API limits and safety

- Public execution is off by default. Only [listed operations](examples/api-specifications/public/README.md) with explicit permission can run. Public requests run serially, at most one per second and no more than 20 per run, with stricter provider limits. No automatic retries or redirects. High-volume execution belongs on controlled local fixtures.
- Complex schemas, prose-only constraints, media version qualifiers and authentication or resource preconditions have limited support. Material uncertainty can require review even after a status is selected. Arbitrary targets, general request chains and mixed UI/API runs are outside this POC.
- Sensitive response evidence is filtered before storage and export. Use synthetic data and keep the workspace private. **Media type only. Response body contents remain unverified.** This warning means a matching representation leaves the actual body unchecked.

[Execution safeguards](docs/api-execution-policy.md) · [Generation](docs/api-generation.md) · [Review and reporting](docs/api-results.md)

## Browser testing

Discover and save page elements, build reusable flows across multiple pages and compose named test suites. Author tests in the standard editor or graphical builder. Add explicit assertions and conditional branches, verify a draft and approve a revision. Execution history preserves reports for the tested revision, including the path taken through a condition.

The optional AI assistant can propose a draft. You decide what a result should mean. Share a testing rule, synthetic fixture or example through [GitHub Issues](https://github.com/leonard01/testlattice/issues).

## Graphical builder · v0.4.0

The **Visual Test Builder (Experimental)** lets you combine individual actions, checks and reusable flows on one canvas. I wanted to be able to ask a simple question like “What happens when the item is out of stock?” and see the evidence for each answer.

[Watch the v0.4.0 demonstration (WebM, 65 seconds)](https://github.com/leonard01/testlattice/releases/download/v0.4.0/TestLattice-v0.4.0-demo.webm) · [Quick start](#quick-start) · [Illustrated stock example](docs/examples/06-graphical-stock.md) · [Release notes](docs/releases/v0.4.0.md)

The recording follows the TRUE path of a package journey. An incomplete heading fails exact matching. After correcting the draft, I can verify it, approve a revision and reopen its run in History. The separate stock example below exercises both paths on one revision.

![Practice stock with the In stock checkbox, two actions, a join and a shared check](docs/examples/assets/graphical/approved.png)

### Try the graphical builder

1. In **Discovery → Elements**, create a suite, add the pages you need and save controls. Open **Visual Test Builder (Experimental) → + New Test**. Check **Begin test** for the starting page. One eligible page is selected automatically.
2. Use **Add Step** for an action, verification, reusable flow, page transition or IF. Choose the **+** on a connection to insert there. For the stock test, use **In stock** with **checked**. The checkbox exists even when the product is sold out.
3. Use **Save draft** to keep unfinished work. Open **Verify**, review the scope and confirm before the browser acts. Verify can change the tested application. Its result stays temporary.
4. **Validate** reviews the graph and dependencies. **Approve** saves a fixed revision. Use **Run saved revision** or select it in **Run Tests**. Inspect the selected path, then change the fixture and repeat to exercise the other arm.

[Build a test](docs/manual-testing/visual-builder.md) · [Switch editors](docs/manual-testing/editor-switch.md) · [Verify a draft](docs/manual-testing/verification.md) · [Understand branch coverage](docs/conditional-testing.md) · [Manage revisions](docs/manual-testing/visual-persistence.md)

## Contribute: a reverse bug bounty

A useful contribution might help TestLattice find bugs in someone else's authorised test system. I call that a reverse bug bounty.

Have experience in payments, AML, e-commerce, accessibility, data integrity or another domain? Propose a reusable testing profile, generation rule, test oracle, fixture or coverage strategy through [GitHub Issues](https://github.com/leonard01/testlattice/issues). Developers are welcome to fork the project and submit improvements through pull requests.

A useful proposal explains the domain, the signals that identify relevant operations, the scenarios to generate, the expected behaviour and its source, and synthetic examples demonstrating the approach. Contributions should be reviewable, reproducible and safe to execute against authorised fixtures. Do not submit credentials, production data or proprietary rules without permission.

The intended future workflow is to validate community profiles against known fixtures, review their domain assumptions and publish versioned profiles independently of the core where practical. Existing approved suites should not silently change when a profile is updated.

This is a voluntary contribution idea. There is no paid bounty programme, profile registry or automatic distribution.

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

| Area | Browser features in v0.5.0 |
| --- | --- |
| **Discovery** | Create named Test Suites with pages from one or more sites, discover suggested linked pages, choose pages to scan, review optional redacted previews and save controls in separate batches. |
| **Discovery — Elements** | Scan one rendered page, identify controls using their descriptions, and save the selected controls under your chosen names. Rescan to review changed targets. |
| **Discovery — Flows** | Build single- or multi-page flows using saved controls from suite pages, including reviewed cross-domain transitions. Verify actual destinations in one run; refine exact text assertions and review scope. |
| **Reusable flow composition** | Insert saved flows alongside individual steps, inspect pinned revisions, verify the composed journey and control which dependent flows receive later edits. |
| **Experimental Click suggestions** | While adding a Flow step, review a suggested eligible saved Click target, choose another saved target or dismiss the suggestion without changing the draft. A suggestion is advisory, not an executed or approved step. |
| **Flow verification** | Execute a saved flow directly from Discovery, inspect step outcomes, correct the flow and verify again. |
| **Graphical Test Builder** | Connect actions, checks and pinned reusable flows across pages. Insert steps on a branch or connection. Save incomplete drafts and review local recovery copies. |
| **Conditions** | Combine observations with nested AND/OR groups, nest IFs and join branches. Review TRUE and FALSE coverage for each saved revision. |
| **Editor compatibility** | Switch views on a working copy. Edit supported fields in either view. Conditional structure and dependency changes stay in the builder. |
| **Transient Verify** | Review and check a draft, a prefix, a supported independent step or a pinned flow instance without adding a permanent run. |
| **New Test** | Select a saved flow by suite or starting URL, review its resolved steps, approve and save a fixed test snapshot without AI. |
| **Test Management** | Manage named suites, pages and reusable flows; move approved tests while retaining historical runs. |
| **Offline asset transfer** | Export or import selected testing assets and workspace bundles with saved dependencies for local review. |
| **Run Tests** | Run a selected test or suite batch of approved ordinary, saved-flow and graphical tests. Each test starts at its own approved URL. |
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

Install **Node.js 22**, npm and Git. Use a clean directory. Including development dependencies installs the local TypeScript compiler.

```sh
git clone --depth 1 --branch v0.5.0 https://github.com/leonard01/testlattice.git
cd testlattice
npm ci --include=dev
npx playwright install chromium
npm start
```

Open [TestLattice](http://127.0.0.1:3100/) and keep the terminal running. Use **Help** to check the installed version. No model key is needed for the deterministic workflows.

### API Testing

Open [API Testing](http://127.0.0.1:3100/api-testing) and choose **Import warehouse demo** for the local walkthrough. Use **Example APIs and import help** for the [bundled Petstore file and approved URLs](examples/api-specifications/public/README.md). A saved file is a snapshot. The online specification may change. Automated generation requires a supported contract. For individual requests you can also use the request builder.

- Fake REST API · [official project](https://github.com/kasuken/fakerestapi) · [Swagger UI](https://fakerestapi.azurewebsites.net/index.html) · [current JSON](https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json)
- Swagger Petstore v3 · [official project](https://github.com/swagger-api/swagger-petstore) · [Swagger UI](https://petstore3.swagger.io/) · [current JSON](https://petstore3.swagger.io/api/v3/openapi.json)

The [earlier Authors exercise](https://github.com/leonard01/testlattice/actions/runs/50630675646) demonstrated an authorised GET and a separately authorised simulated POST. An echo does not guarantee persistence. See [public execution limits](docs/api-workspace.md#public-demonstration).

### Browser demo

Stop the review server with **Ctrl+C** and run `npm run start:demo` in the same checkout. This starts TestLattice at [http://127.0.0.1:3100/](http://127.0.0.1:3100/) together with the bundled test sites.

For the [stock example](docs/examples/06-graphical-stock.md), also start `node dist/demo/conditional-fixture.js` in a second terminal after the build. Open [practice settings](http://127.0.0.1:3204/setup). Stop both processes with Ctrl+C when finished.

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

- **Graphical tests.** New interactions use saved controls. Some standard-origin steps can only be inspected. Credential-backed flows are excluded. Conditional execution has limited screenshots and traces. A pass applies to the path actually taken.
- **Working with drafts.** Narrow screens can make graphs hard to read. You may occasionally need to select a page again. A slow scoped Verify was observed during acceptance.
- **Scope.** No comprehensive accessibility or external website compatibility assessment has been completed. The 95% compatibility and functional testability targets remain unproven. Avoid production data, untrusted imports, public deployment and security-critical use.

- **Safety and reliability.** Treat captures, page text and exported files as potentially sensitive. Check the [previously reported dependency and reliability issues](CHANGELOG.md) before use. Search, Rescan and long destination captures can fail intermittently.
- **Live-site compatibility.** Some reviewed switches can report a missed destination. Whole-page Find text can reach its capture limit on large pages.
- **Reviewed multi-page Discovery.** Reviewed visits and revisits use one Chromium session within the flow budget. Ordinary in-suite transitions are verified against the next step's expected page. Unreviewed or wrong destinations and ambiguous identities stop execution. Saved flow insertion and controlled revision propagation are available; graphical authoring is experimental.
- **Bounded DOM observations.** Use **Rescan** after an interaction to author on the page the reviewed prefix actually reached. After explicitly authorising replay, check the observed URL and review the found controls before saving. Slow or unstable pages can return an incomplete scan, and controls that could not be reliably identified cannot be saved from that scan.
- **Reviewed query destinations.** Use the exact URL with its functional query in **Switch page** and when recalling flows on that exact page. Sensitive query values and unsupported addresses are refused. **Review destination** checks that the preceding action reaches the expected document.
- **Supported interactions only:** custom widgets, frames, shadow DOM and complex browser interactions are not comprehensively supported. Credential and sensitive forms are restricted. Dedicated authentication and advanced application memory are disabled.
- **Experimental suggestions.** Both Flow editors exclude unsupported fragment and placeholder Clicks from fresh scans. The ordinary Find text editor offers prominent text from a recent Discovery scan in the current tab. Select **Scan for updated suggestions** to review evidence at the authored position. Earlier actions can repeat during confirmed replay. Choose **Use suggestion** or enter the exact expected text manually.
- **Human-controlled expectations:** AI-generated drafts require review. No guarantee of live-model quality. A passing test does not establish requirement completeness or backend correctness. Screenshots/traces are available on some execution paths, not all.
- **Local Chromium POC:** no API, mobile or load testing, or manual interaction recorder yet. Suite execution is serial; History is not an immutable audit log. Protected sites may refuse automation; no CAPTCHA or access-control bypass.
- **History retention.** Correcting an approved ordinary test replaces its runnable version. Previous run reports keep their original URLs and contents. Use **Save as new test** to keep both tests runnable.

See the [changelog](CHANGELOG.md) for previous validation results and known issues.

## What's next

The [modular roadmap](ROADMAP.md) explores repeatable text inputs, parameterised execution, negative UI cases, integrated UI/API journeys and community-contributed methods. Dedicated Discovery sign-in and advanced memory remain paused.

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

Run the focused smoke checks with `npm run test:smoke` or build and use `npm run test:smoke:extended`. The [release procedure](docs/public-release-pipeline.md) covers focused packs, approval and recovery.

## Documentation

| Guide | Focus |
| --- | --- |
| [Release notes](CHANGELOG.md) | Version history, capabilities and limitations |
| [Graphical tests in a suite](docs/manual-testing/graphical-library.md) | Insert nodes, verify, approve and exercise both paths |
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
