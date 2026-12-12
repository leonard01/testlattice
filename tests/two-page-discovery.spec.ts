import { expect, test, type APIRequestContext, type Browser, type BrowserContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";
import { restrictFlowPage } from "../src/discovery-flow-run-policy.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected a loopback server address.");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  server.closeAllConnections();
  if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
}

async function fixture(browser: Browser, request: APIRequestContext) {
  const root = await mkdtemp(join(tmpdir(), "two-page-discovery-"));
  const effects: { source: string; count: string; wrongPage: string; cleared?: string; outsideText?: string }[] = [];
  const newContext = async (...args: Parameters<Browser["newContext"]>): Promise<BrowserContext> => {
    const context = await browser.newContext(...args);
    const closeContext = context.close.bind(context);
    context.close = async options => {
      try {
        const page = context.pages()[0];
        if (page) {
          const effect = await page.evaluate(() => ({
            source: document.querySelector<HTMLElement>("#item-details")?.dataset.addedFrom ?? "",
            count: document.querySelector<HTMLElement>("#item-details")?.dataset.addCount ?? "",
            wrongPage: document.body?.dataset.wrongPageAction ?? "",
            ...(document.querySelector<HTMLElement>("#item-details")?.dataset.cleared && {
              cleared: "true", outsideText: document.querySelector("#item-echo")?.textContent ?? "",
            }),
          })).catch(() => undefined);
          if (effect) effects.push(effect);
        }
      } finally { await closeContext(options); }
    };
    return context;
  };
  const tracked = new Proxy(browser, { get(target, property) {
    return property === "newContext" ? newContext : Reflect.get(target, property, target);
  } });
  const target = createDiscoveryElementsFixture();
  let destinationRequests = 0;
  const longJourneyVisits: string[] = [];
  target.on("request", request => {
    if (request.url === "/two-page/details") destinationRequests++;
    if (request.url?.startsWith("/long-journey/")) longJourneyVisits.push(request.url);
  });
  const app = await listen(target);
  const startReview = () => createReviewServer(root, tracked, async () => { throw Error("Unexpected provider call"); });
  let review = await startReview(), origin = await listen(review);
  return {
    app, source: app + "/two-page/start", destination: app + "/two-page/details", effects, longJourneyVisits,
    get origin() { return origin; },
    get destinationRequests() { return destinationRequests; },
    post: (path: string, data: object) => request.post(origin + "/api/" + path, { data }),
    async restart() { await close(review); review = await startReview(); origin = await listen(review); },
    async close() { await Promise.all([close(review), close(target)]); await rm(root, { recursive: true, force: true }); },
  };
}

test("two-page-stateful-journey", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const f = await fixture(browser, request);
  try {
    await page.goto(f.destination);
    await expect(page.getByRole("button", { name: "Add item", exact: true })).toHaveCount(0);
    await page.goto(f.origin);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const confirm = () => page.once("dialog", dialog => dialog.accept());
    const submit = async (endpoint: string, name: string) => {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/api/" + endpoint)), button(name).click(),
      ]);
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await label("Page URL").fill(f.source);
    await submit("discovery-elements/scan", "Scan page");
    const link = page.getByRole("row", { name: /Open details link/ });
    await link.getByRole("button", { name: "Use suggested name" }).click();
    await link.getByRole("checkbox").check();
    const sourceCatalog = await submit("discovery-elements/save", "Save selected elements");
    await button("Flows").click();
    await label("Flow page URL").fill(f.source);
    await submit("manual-discovery-flows/recall", "Create/Edit Flows");
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Continuous entry flow");
    await button("Add step").click();
    await label("Step 1 element").selectOption({ label: "Open details link (Link)" });
    await label("Step 1 interaction").selectOption("click");
    await button("Switch page").click();
    const title = "Continuous entry flow";
    const advanceSourceRevision = async (name: string) => {
      const saved = await f.post("manual-discovery-flows/recall", { url: f.source }).then(response => response.json());
      const unrelated = await f.post("manual-discovery-flows/save", {
        url: f.source, expectedRevision: saved.revision, name,
        steps: saved.flows[0].steps.map((step: { id: string }) => ({ ...step, id: randomUUID() })),
      });
      expect(unrelated.ok(), await unrelated.text()).toBe(true);
    };
    const saveStatus = page.locator("#manual-flow-save-status");
    await label("Expected destination URL").fill(f.destination);
    const originalLink = sourceCatalog.elements[0].id;
    const removed = await f.post("discovery-elements/remove", {
      url: f.source, id: originalLink, expectedRevision: sourceCatalog.revision, confirmed: true,
    });
    expect(removed.ok(), await removed.text()).toBe(true);
    const sourceScan = await f.post("discovery-elements/scan", { url: f.source }).then(response => response.json());
    const linkAgain = sourceScan.elements.find((item: { description?: { text: string } }) => item.description?.text === "Open details link");
    const resaved = await f.post("discovery-elements/save", {
      url: f.source, scanId: sourceScan.scanId, expectedRevision: (await removed.json()).revision,
      selected: [{ id: linkAgain.id, name: "Open details link" }],
    });
    expect(resaved.ok(), await resaved.text()).toBe(true);
    const replacement = (await resaved.json()).elements[0].id;
    expect(replacement).not.toBe(originalLink);
    const beforeSourceSave = f.destinationRequests;
    const [missingTarget] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(missingTarget.status()).toBe(409);
    expect(missingTarget.request().postDataJSON()).toMatchObject({ url: f.source, steps: [{ elementId: originalLink }] });
    expect(await missingTarget.json()).toMatchObject({ category: "discovery-target-missing" });
    await expect(saveStatus).toContainText("Step 1 on Page A uses an element that is no longer saved.");
    await expect(saveStatus).toBeFocused();
    await expect(label("Step 1 element").locator("option:checked")).toHaveText("Saved element unavailable");
    await expect(label("Expected destination URL")).toHaveValue(f.destination);
    await expect(page.locator("#manual-flow-name")).toHaveValue(title);
    expect((await f.post("manual-discovery-flows/recall", { url: f.source }).then(response => response.json())).flows).toEqual([]);
    await label("Step 1 element").selectOption(replacement);
    await submit("discovery-two-page/saveDraft", "Save flow");
    const recoveredSource = await f.post("manual-discovery-flows/recall", { url: f.source }).then(response => response.json());
    expect(recoveredSource.flows[0].steps[0].elementId).toBe(replacement);
    expect((await f.post("discovery-elements/recall", { url: f.destination }).then(response => response.json())).elements).toEqual([]);
    expect(f.destinationRequests).toBe(beforeSourceSave);
    const unreviewedDraft = await f.post("saved-flow-tests/draft", { url: f.source, id: recoveredSource.flows[0].id,
      expectedRevision: recoveredSource.revision, expectedElementRevision: recoveredSource.elementRevision, testName: "Unreviewed switch" });
    expect(unreviewedDraft.status()).toBe(409);
    expect(await unreviewedDraft.json()).toMatchObject({ error: expect.stringContaining("review the Switch page destination") });
    const boundary = page.getByRole("region", { name: "Switch to Page B", exact: true });
    await expect(boundary).toBeVisible();
    await expect(boundary.getByLabel("Expected destination URL")).toHaveValue(f.destination);
    await expect(button("Switch page")).toBeDisabled();
    await button("Review and discover destination elements").click();
    const scanned = await submit("discovery-two-page/capture", "Run and scan");
    expect(scanned.report.steps[0]).toMatchObject({
      pageUrl: f.source, transition: { expectedUrl: f.destination, actualUrl: f.destination, timeoutMs: 5000 },
    });
    expect(scanned.elements).toHaveLength(1);
    const destinationTable = page.getByRole("table", { name: "Discovered destination elements" });
    const addItem = destinationTable.getByRole("row").filter({ has: label("Select Add item") });
    await label("Select Add item").check();
    await expect(destinationTable.getByRole("columnheader")).toHaveText([
      "Select / status", "Name", "On the page", "Type", "Observed state", "Potential interactions", "Preview",
    ]);
    await expect(addItem.getByLabel("Name for Add item")).toHaveValue("button1");
    await expect(addItem).toContainText("Visible");
    await expect(addItem).toContainText("Click");
    const saveDestination = button("Save selected destination controls");
    const reviewedDestination = label("I reviewed the selected destination controls");
    await expect(saveDestination).toBeDisabled();
    await reviewedDestination.check();
    await expect(saveDestination).toBeEnabled();
    await addItem.getByRole("button", { name: "Use suggested name" }).click();
    await expect(addItem.getByLabel("Name for Add item")).toHaveValue("Add item");
    await expect(reviewedDestination).not.toBeChecked();
    await expect(saveDestination).toBeDisabled();
    await label("I reviewed the selected destination controls").check();
    const destCatalog = await submit("discovery-two-page/saveElements", "Save selected destination controls");
    const entryCatalog = await f.post("discovery-elements/recall", { url: f.source }).then(response => response.json());
    expect(entryCatalog.elements.map(({ name }: { name: string }) => name)).toEqual(["Open details link"]);

    await submit("discovery-two-page/saveDraft", "Save flow");
    confirm();
    const arrival = await submit("discovery-two-page/verify", "Verify with test run");
    expect(arrival.status).toBe("passed");
    expect(arrival.steps).toHaveLength(1);
    expect(arrival.steps[0].transition.actualUrl).toBe(f.destination);
    expect(f.effects.at(-1)).toEqual({ source: "", count: "", wrongPage: "" });

    await button("Add step").click();
    await label("Step 2 element").selectOption({ label: "Add item (Button)" });
    await label("Step 2 interaction").selectOption("click");
    await expect(button("Move up step 2")).toBeDisabled();
    await button("Expand Switch page").click();
    await label("Destination observation window").selectOption("3000");
    await advanceSourceRevision("Another saved flow before Save");
    const beforeSave = f.effects.length;
    const [rejectedSave] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/discovery-two-page/saveDraft")),
      button("Save flow").click(),
    ]);
    expect(rejectedSave.status()).toBe(409);
    expect(await rejectedSave.json()).toMatchObject({ category: "discovery-entry-stale" });
    await expect(saveStatus).toContainText("The two-page flow was not saved. Page A changed.");
    await expect(saveStatus).toBeFocused();
    await expect(saveStatus).toBeInViewport();
    await expect(button("Verify with test run")).toBeDisabled();
    await submit("manual-discovery-flows/recall", "Reload Page A flow");
    await expect(saveStatus).toContainText("Page A reloaded. Save flow to keep your Page B changes before verifying.");
    await expect(label("Step 2 element")).toHaveValue(destCatalog.elements[0].id);
    await expect(label("Destination observation window")).toHaveValue("3000");
    expect(f.effects).toHaveLength(beforeSave);
    await submit("discovery-two-page/saveDraft", "Save flow");
    await expect(saveStatus).toHaveText(/^Flow and destination steps saved\./);
    await expect(button("Verify with test run")).toBeEnabled();
    page.once("dialog", dialog => dialog.dismiss());
    await button("Remove Switch page").click();
    await expect(label("Step 2 element")).toHaveValue(destCatalog.elements[0].id);
    confirm();
    await button("Remove Switch page").click();
    await expect(label("Step 2 element")).toHaveCount(0);
    await submit("discovery-two-page/saveDraft", "Save flow");
    await page.reload();
    await button("Discovery").click();
    await button("Flows").click();
    await label("Flow page URL").fill(f.source);
    await submit("manual-discovery-flows/recall", "Create/Edit Flows");
    await label("Saved flow").selectOption({ label: title });
    await expect(label("Step 1 element")).toBeAttached();
    await expect(button("Expand step 1")).toHaveAttribute("aria-expanded", "false");
    await button("Restore Switch page").click();
    await button("Expand step 2").click();
    await expect(label("Step 2 element")).toHaveValue(destCatalog.elements[0].id);
    await submit("discovery-two-page/saveDraft", "Save flow");
    await advanceSourceRevision("Another saved flow before Verify");
    const beforeRecovery = f.effects.length;
    confirm();
    const [stale] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/discovery-two-page/verify")),
      button("Verify with test run").click(),
    ]);
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ category: "discovery-entry-stale" });
    await expect(page.locator("#manual-flow-setup-error")).toContainText("Your Page B steps are still here.");
    await submit("manual-discovery-flows/recall", "Reload Page A flow");
    await expect(saveStatus).toContainText("Page A reloaded.");
    await expect(label("Expected destination URL")).toHaveValue(f.destination);
    await expect(label("Step 2 element")).toHaveValue(destCatalog.elements[0].id);
    expect(f.effects).toHaveLength(beforeRecovery);

    const beforeVerify = f.destinationRequests;
    confirm();
    const report = await submit("discovery-two-page/verify", "Verify with test run");
    expect(report.status).toBe("passed");
    expect(f.destinationRequests - beforeVerify).toBe(1);
    expect(report.steps.map(({ pageUrl }: { pageUrl: string }) => pageUrl)).toEqual([f.source, f.destination]);
    expect(f.effects.at(-1)).toEqual({ source: "link", count: "1", wrongPage: "" });

    await button("Add step").click();
    await label("Step 3 element").selectOption({ label: "Visible page text" });
    await label("Step 3 expected text").fill("Choose an item");
    await button("Add step").click();
    await label("Step 4 element").selectOption({ label: "Add item (Button)" });
    await label("Step 4 interaction").selectOption("click");
    await submit("discovery-two-page/saveDraft", "Save flow");
    confirm();
    const mismatch = await submit("discovery-two-page/verify", "Verify with test run");
    expect(mismatch.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed", "assertion-failed", "skipped"]);
    expect(mismatch.steps[2].flowText.evidence.count).toBe(0);
    expect(f.effects.at(-1)).toEqual({ source: "link", count: "1", wrongPage: "" });
    await button("Remove step 4").click();
    await button("Expand step 3").click();
    await button("Remove step 3").click();
    await submit("discovery-two-page/saveDraft", "Save flow");

    const review = await submit("discovery-two-page/draft", "Review test");
    expect(review.flowSource.destinationUrl).toBe(f.destination);
    expect(review.flowSource.steps).toHaveLength(2);
    await expect(page.getByText("Reviewed destination · " + f.destination, { exact: true })).toBeVisible();
    await button("Approve all steps").click();
    const { id } = await submit("saved-flow-tests/approve", "Save Test");
    const renamed = await f.post("discovery-elements/rename", {
      url: f.destination, id: destCatalog.elements[0].id, expectedRevision: destCatalog.revision, name: "Renamed after approval",
    });
    expect(renamed.ok(), await renamed.text()).toBe(true);
    await f.restart();

    await page.goto(f.origin);
    await button("Run Tests").click();
    const run = page.getByRole("region", { name: "Run Tests", exact: true });
    await run.getByLabel("Test suite (website URL)", { exact: true }).selectOption(f.app);
    await run.getByLabel("Test", { exact: true }).selectOption(id);
    const beforeRun = f.destinationRequests;
    const launched = await submit("run", "Run selected test");
    await expect.poll(async () => (await request.get(f.origin + "/api/runs/" + launched.id).then(response => response.json())).state,
      { timeout: 15_000 }).toBe("finished");
    const executed = await request.get(f.origin + "/api/runs/" + launched.id).then(response => response.json());
    expect(executed.report.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed"]);
    expect(f.destinationRequests - beforeRun).toBe(1);
    expect(executed.report.steps[1].description).toBe("Click — Add item");
    expect(f.effects.at(-1)).toEqual({ source: "link", count: "1", wrongPage: "" });
    await expect(page.locator("#run-summary")).toContainText(title);
    await button("Test Execution History").click();
    const row = page.getByRole("row", { name: /Continuous entry flow/ });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "Open results" }).click();
    await expect(page.getByText("Reached · " + f.destination, { exact: true })).toBeAttached();
  } finally { await f.close(); }
});

test("page-b-authoring-parity", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const f = await fixture(browser, request);
  try {
    const title = "Page B authoring parity";
    await page.goto(f.origin);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const confirm = () => page.once("dialog", dialog => dialog.accept());
    const submit = async (endpoint: string, trigger: string) => {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/api/" + endpoint)), button(trigger).click(),
      ]);
      expect(response.ok(), await response.text()).toBe(true);
      return response;
    };
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await label("Page URL").fill(f.source);
    await submit("discovery-elements/scan", "Scan page");
    const link = page.getByRole("row", { name: /Open details link/ });
    await link.getByRole("button", { name: "Use suggested name" }).click();
    await link.getByRole("checkbox").check();
    const sourceCatalog = await submit("discovery-elements/save", "Save selected elements").then(response => response.json());
    await button("Flows").click();
    await label("Flow page URL").fill(f.source);
    await submit("manual-discovery-flows/recall", "Create/Edit Flows");
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill(title);
    await button("Add step").click();
    await label("Step 1 element").selectOption({ label: "Open details link (Link)" });
    await label("Step 1 interaction").selectOption("click");
    await button("Switch page").click();
    await label("Expected destination URL").fill(f.destination);
    await label("Destination observation window").selectOption("3000");
    await submit("discovery-two-page/saveDraft", "Save flow");
    await button("Review and discover destination elements").click();
    const capture = await submit("discovery-two-page/capture", "Run and scan").then(response => response.json());
    expect(capture.report.status).toBe("passed");
    expect(capture, JSON.stringify({ status: capture.captureStatus, limitations: capture.limitations, count: capture.elements?.length }))
      .toMatchObject({ scanId: expect.any(String) });
    const destinationTable = page.getByRole("table", { name: "Discovered destination elements" });
    const addItem = destinationTable.getByRole("row").filter({ has: label("Select Add item") });
    await label("Select Add item").check();
    await addItem.getByRole("button", { name: "Use suggested name" }).click();
    await label("I reviewed the selected destination controls").check();
    await submit("discovery-two-page/saveElements", "Save selected destination controls");
    await button("Add step").click();
    await label("Step 2 element").selectOption({ label: "Add item (Button)" });
    await label("Step 2 interaction").selectOption("click");
    await button("Add step").click();
    await label("Step 3 element").selectOption({ label: "Visible page text" });
    await submit("discovery-two-page/saveDraft", "Save flow");
    await expect(button("Review test")).toBeDisabled();
    const beforeObserve = f.destinationRequests;
    confirm();
    const observed = await submit("discovery-two-page/refine", "Verify with test run").then(response => response.json());
    expect(observed).toMatchObject({ status: "observed", destinationUrl: f.destination });
    expect(f.destinationRequests - beforeObserve).toBe(1);
    expect(observed.textObservation.entries).not.toEqual(expect.arrayContaining([expect.objectContaining({ text: "Choose an item" })]));
    await page.getByRole("radio", { name: /Item added · item-result/ }).check();
    await button("Apply selected area").click();
    await expect(label("Step 3 search scope").locator("option:checked")).toHaveText("Saved area · item-result");
    await expect(label("Step 3 expected text")).toHaveValue("Item added");

    await button("Expand step 2").click();
    await button("Rescan after step 2").click();
    await page.locator("#manual-element-observation-window").selectOption("3000");
    const rescan = await submit("discovery-two-page/discover", "Run and scan");
    const { windowMs: _window, confirmed: _confirmed, collectPageSuggestions: _suggestions, ...observation } = rescan.request().postDataJSON();
    const observedElements = await rescan.json();
    expect(observedElements).toMatchObject({ url: f.destination, stable: true });
    const clear = observedElements.elements.find((element: { description?: { text: string } }) => element.description?.text === "Clear item");
    expect(clear).toMatchObject({ canSave: true });
    const stale = await f.post("discovery-two-page/saveDiscovered", {
      observation: { ...observation, steps: observation.steps.map((step: { id: string }) => ({ ...step, id: randomUUID() })),
        stepId: randomUUID() },
      scanId: observedElements.scanId, selected: [{ id: clear.id, name: "Wrong prefix" }], confirmNew: true,
    });
    expect(stale.status()).toBe(409);
    const beforeSave = await f.post("discovery-elements/recall", { url: f.destination }).then(response => response.json());
    expect(beforeSave.elements.map((element: { name: string }) => element.name)).toEqual(["Add item"]);
    const rescanTable = page.getByRole("table", { name: "Discovered elements from Rescan" });
    await expect(rescanTable.getByRole("columnheader")).toHaveText([
      "Select / status", "Name", "On the page", "Type", "Observed state", "Potential interactions", "Preview",
    ]);
    await rescanTable.getByRole("row").filter({ has: label("Select Clear item") })
      .getByRole("button", { name: "Use suggested name" }).click();
    await expect(label("Name for Clear item")).toHaveValue("Clear item");
    const filters = page.getByRole("group", { name: "Filter rescan elements" });
    await expect(filters).toBeVisible();
    await filters.getByLabel("Element type").selectOption("button");
    await filters.getByRole("searchbox").fill("clear item");
    await expect(rescanTable.locator("tbody tr")).toHaveCount(1);
    await label("Select Clear item").check();
    await label("Name for Clear item").fill("Clear item edited");
    await filters.getByRole("searchbox").fill("absent control");
    await expect(rescanTable.locator("tbody tr")).toHaveCount(0);
    await expect(filters.getByRole("status")).toContainText("No matching elements");
    await expect(page.locator("#manual-element-observation-selected-count")).toContainText("1 selected");
    await filters.getByRole("button", { name: "Clear filters" }).click();
    await expect(label("Select Clear item")).toBeChecked();
    await expect(label("Name for Clear item")).toHaveValue("Clear item edited");
    await label("Name for Clear item").fill("Clear item");
    await expect(button("Save selected elements")).toBeDisabled();
    await label("I reviewed the selected controls").check();
    await submit("discovery-two-page/saveDiscovered", "Save selected elements");
    const afterSource = await f.post("discovery-elements/recall", { url: f.source }).then(response => response.json());
    expect(afterSource.revision).toBe(sourceCatalog.revision);
    expect(afterSource.elements.map((element: { name: string }) => element.name)).toEqual(["Open details link"]);

    await button("Add step").click();
    await label("Step 4 element").selectOption({ label: "Clear item (Button)" });
    await label("Step 4 interaction").selectOption("click");
    await button("Move up step 4").click();
    await submit("discovery-two-page/saveDraft", "Save flow");
    confirm();
    const mismatch = await submit("discovery-two-page/verify", "Verify with test run").then(response => response.json());
    expect(mismatch.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed", "passed", "assertion-failed"]);
    expect(mismatch.steps[3].flowText).toMatchObject({ scope: "item-result", evidence: { count: 0 } });
    expect(f.effects.at(-1)).toEqual({ source: "link", count: "1", wrongPage: "", cleared: "true", outsideText: "Item added" });

    await button("Move down step 3").click();
    await submit("discovery-two-page/saveDraft", "Save flow");
    const beforeGeneration = f.destinationRequests;
    await button("New Test").click();
    const testTitle = "Page B authoring parity from New Test";
    await page.locator("#test-name").fill(testTitle);
    await page.locator("#base-url").fill(f.source);
    await label("Saved flow to reuse").selectOption({ label: title + " · 4 steps · 2 pages" });
    const draft = await submit("saved-flow-tests/draft", "Generate draft").then(response => response.json());
    expect(draft.definition.title).toBe(testTitle);
    expect(draft.flowSource.steps[0]).toMatchObject({ pageUrl: f.source, destinationUrl: f.destination });
    expect(draft.flowSource.steps[2]).toMatchObject({ element: "item-result", pageUrl: f.destination,
      region: { locator: { by: "id", value: "item-result" } } });
    expect(draft.definition.steps[3].action).toMatchObject({ kind: "assert-text", expected: "Item added" });
    await expect(page.locator("#step-list").getByText("Switch page", { exact: true })).toBeVisible();
    await expect(page.getByText("Reviewed destination · " + f.destination, { exact: true })).toBeVisible();
    await button("Approve all steps").click();
    const { id } = await submit("saved-flow-tests/approve", "Save Test").then(response => response.json());
    expect(f.destinationRequests).toBe(beforeGeneration);
    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(f.app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(id);
    const launched = await submit("run", "Run selected test").then(response => response.json());
    const readRun = () => request.get(f.origin + "/api/runs/" + launched.id).then(response => response.json());
    await expect.poll(async () => (await readRun()).state, { timeout: 15_000 }).toBe("finished");
    const executed = await readRun();
    expect(executed.report.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed", "passed", "passed"]);
    expect(executed.report.steps[2].flowText).toMatchObject({ scope: "item-result", evidence: { count: 1 } });
    expect(f.effects.at(-1)).toEqual({ source: "link", count: "1", wrongPage: "", cleared: "true", outsideText: "Item added" });
    await expect(page.locator("#run-summary")).toContainText(testTitle);
    await button("Test Execution History").click();
    await page.getByRole("row", { name: /Page B authoring parity/ }).getByRole("button", { name: "Open results" }).click();
    await expect(page.getByText("Search scope: item-result", { exact: true })).toBeAttached();
  } finally { await f.close(); }
});

test("a reviewed JavaScript button reaches only the declared destination and stale capture saves fail closed", async ({ browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const scanned = await f.post("discovery-elements/scan", { url: f.source }).then(response => response.json());
    const selected = scanned.elements.find((element: { description?: { text: string } }) => element.description?.text === "Open details button");
    const saved = await f.post("discovery-elements/save", {
      url: f.source, scanId: scanned.scanId, expectedRevision: 0, selected: [{ id: selected.id, name: "Open details button" }],
    }).then(response => response.json());
    const flow = await f.post("manual-discovery-flows/save", { url: f.source, expectedRevision: 0, name: "Button entry",
      steps: [{ id: randomUUID(), action: "click", elementId: saved.elements[0].id, timeoutMs: 3000 }],
    }).then(response => response.json());
    const entry = { url: f.source, id: flow.flows[0].id, expectedRevision: flow.revision, expectedElementRevision: saved.revision };
    const prefix = { entry, destination: f.destination, destinationRevision: 0, draftId: randomUUID() };
    const capture = (destination: string) => f.post("discovery-two-page/capture", { ...prefix, destination, confirmed: true, windowMs: 1000 });
    const wrong = await capture(f.app + "/other").then(response => response.json());
    expect(wrong.report.steps[0]).toMatchObject({
      status: "execution-error", transition: { expectedUrl: f.app + "/other", timeoutMs: 3000 },
    });
    expect(wrong.scanId).toBeUndefined();
    expect((await capture("https://example.test/details")).status()).toBe(400);
    const observed = await capture(f.destination).then(response => response.json());
    expect(observed.report.status).toBe("passed");
    expect(observed.report.steps[0].transition.actualUrl).toBe(f.destination);
    const stale = await f.post("discovery-two-page/saveElements", {
      prefix: { ...prefix, draftId: randomUUID() }, scanId: observed.scanId,
      selected: [{ id: observed.elements[0].id, name: "Add item" }], confirmed: true,
    });
    expect(stale.status()).toBe(409);
    const after = await f.post("discovery-elements/recall", { url: f.destination }).then(response => response.json());
    expect(after.elements).toEqual([]);

    const destCatalog = await f.post("discovery-two-page/saveElements", {
      prefix, scanId: observed.scanId, selected: [{ id: observed.elements[0].id, name: "Add item" }], confirmed: true,
    }).then(response => response.json());
    const journey = { ...prefix, destinationRevision: destCatalog.revision, title: "Button entry",
      steps: [{ id: randomUUID(), elementId: destCatalog.elements[0].id, action: "click" }] };
    const recorded = await f.post("discovery-two-page/saveDraft", { ...journey, expectedDraftRevision: 0 });
    expect(recorded.ok(), await recorded.text()).toBe(true);
    const choices = await f.post("saved-flow-tests/choices", { url: f.source }).then(response => response.json());
    const choice = choices.flows.find((item: { id: string }) => item.id === entry.id);
    expect(choice).toMatchObject({ destinationUrl: f.destination, journeyRevision: (await recorded.json()).revision });
    const selection = { ...entry, expectedJourneyRevision: choice.journeyRevision, testName: "Staged journey" };
    const staged = await f.post("saved-flow-tests/draft", selection).then(response => response.json());
    expect(staged.flowSource.destinationUrl).toBe(f.destination);
    const suspended = await f.post("discovery-two-page/saveDraft", {
      ...journey, suspended: true, expectedDraftRevision: choice.journeyRevision,
    });
    expect(suspended.ok(), await suspended.text()).toBe(true);
    const outdated = await f.post("saved-flow-tests/draft", selection);
    expect(outdated.status()).toBe(409);
    expect(await outdated.json()).toMatchObject({ error: expect.stringContaining("Refresh saved flows") });
    const outdatedApproval = await f.post("saved-flow-tests/approve", { testName: selection.testName,
      draftId: staged.draftId, approvedStepIds: staged.definition.steps.map(({ id }: { id: string }) => id) });
    expect(outdatedApproval.status()).toBe(409);
  } finally { await f.close(); }
});

test("a reviewed transition rejects redirects, history, popup, reload, other origins, and a second document", async ({ browser }) => {
  const received: string[] = [];
  const variants = ["redirect", "history", "popup", "reload", "foreign", "valid"] as const;
  let mode: (typeof variants)[number] = "redirect";
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    received.push(path);
    response.setHeader("Content-Type", "text/html");
    if (path === "/approved" && mode === "redirect") { response.writeHead(302, { Location: "/unreviewed" }).end(); return; }
    if (path === "/entry") {
      const clientActions: Partial<Record<(typeof variants)[number], string>> = {
        history: "history.pushState({}, &quot;&quot;, &quot;/approved&quot;)",
        popup: "window.open(&quot;/unreviewed&quot;)",
        reload: "location.reload()",
        foreign: "location.href = &quot;http://localhost:&quot; + location.port + &quot;/unreviewed&quot;",
      };
      const clientAction = clientActions[mode];
      response.end(clientAction ? '<button onclick="' + clientAction + '">Go</button>' : "<a href='/approved'>Go</a>");
      return;
    }
    response.end("<a href='/unreviewed'>Continue</a>");
  });
  const origin = await listen(server);
  try {
    for (const variant of variants) {
      mode = variant;
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const policy = await restrictFlowPage(context, page, origin + "/entry", 3000);
        await page.goto(origin + "/entry");
        const follow = () => policy.follow(origin + "/approved", () => page.getByText("Go", { exact: true }).click(), () => 3000);
        if (variant === "valid") {
          await follow();
          await page.getByText("Continue", { exact: true }).click().catch(() => {});
          await expect(policy.check()).rejects.toThrow();
        } else await expect(follow()).rejects.toThrow();
      } finally { await context.close(); }
    }
    expect(received).not.toContain("/unreviewed");
    expect(received.filter(path => path === "/approved")).toHaveLength(2);
  } finally { await close(server); }
});

test("eleven-page discovery reopens and executes one reviewed visit per page", async ({ page, browser, request }) => {
  test.setTimeout(125_000);
  const f = await fixture(browser, request);
  const visitUrl = (visit: number) => f.app + "/long-journey/" + visit;
  const expectedVisits = (length: number) => Array.from({ length }, (_, index) => "/long-journey/" + (index + 1));
  const title = "Approved eleven-page route";
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  async function post(path: string, data: object) {
    const response = await f.post(path, data);
    expect(response.ok(), path + ": " + await response.text()).toBe(true);
    return response.json();
  }
  const findText = (value: string) => ({ id: randomUUID(), action: "find-text", value });
  try {
    const catalogues: { elements: { id: string }[] }[] = [];
    for (let visit = 1; visit <= 10; visit++) {
      const url = visitUrl(visit);
      const scan = await post("discovery-elements/scan", { url });
      const link = scan.elements.find((element: { type: string }) => element.type === "link");
      const saved = await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0,
        selected: [{ id: link.id, name: "Continue to visit " + (visit + 1) }] });
      catalogues.push(saved);
    }
    const switchClick = (visit: number) => ({ id: randomUUID(), elementId: catalogues[visit - 1].elements[0].id, action: "click" });
    const source = await post("manual-discovery-flows/save", {
      url: visitUrl(1), name: title, expectedRevision: 0, steps: [switchClick(1)],
    });
    const entry = { url: visitUrl(1), id: source.flows[0].id, expectedRevision: source.revision, expectedElementRevision: 1 };
    const pages = Array.from({ length: 9 }, (_, index) => {
      const visit = index + 2;
      const action = switchClick(visit);
      return { destination: visitUrl(visit), destinationRevision: 1, draftId: randomUUID(),
        steps: visit === 7 ? [findText("Completed 7 visits in order"), action] : [action], windowMs: 1000 };
    });
    const terminal = { destination: visitUrl(11), destinationRevision: 0, draftId: randomUUID() };
    const journey = { entry, title, preceding: pages, ...terminal, steps: [findText("Completed 11 visits in order")] };
    const boundary = { ...terminal, entry, preceding: pages, windowMs: 1000, confirmed: true, scan: false };
    f.longJourneyVisits.length = 0;
    const captured = await post("discovery-two-page/capture", boundary);
    expect(captured.report.status).toBe("passed");
    expect(f.longJourneyVisits).toEqual(expectedVisits(11));

    f.longJourneyVisits.length = 0;
    const wrong = await post("discovery-two-page/capture", { ...boundary, destination: visitUrl(12) });
    expect(wrong.report.status).not.toBe("passed");
    expect(f.longJourneyVisits).toEqual(expectedVisits(10));
    const tooLong = await f.post("discovery-two-page/saveDraft", { ...journey, expectedDraftRevision: 0,
      steps: Array.from({ length: 50 }, () => findText("Required output")) });
    expect(tooLong.status()).toBe(400);
    expect(await tooLong.json()).toMatchObject({ error: "Use at most 50 steps across the flow." });

    const reviewedSegments = [...pages.map(({ draftId }) => draftId), terminal.draftId];
    await post("discovery-two-page/saveDraft", { ...journey, expectedDraftRevision: 0, reviewedSegments, windowMs: 1000 });
    await f.restart();
    await page.goto(f.origin);
    await button("Discovery").click();
    await button("Flows").click();
    await label("Flow page URL").fill(visitUrl(1));
    await button("Create/Edit Flows").click();
    await label("Saved flow").selectOption({ label: title });
    await expect(page.getByRole("heading", { name: "Steps · 12 steps · 11 pages" })).toBeVisible();
    f.longJourneyVisits.length = 0;
    const verified = await post("discovery-two-page/verify", journey);
    expect(verified.steps).toHaveLength(12);
    expect(verified.steps.every((step: { status: string }) => step.status === "passed")).toBe(true);
    expect(f.longJourneyVisits).toEqual(expectedVisits(11));

    const approvedDraft = await post("discovery-two-page/draft", journey);
    expect(approvedDraft.flowSource.steps.flatMap((step: { destinationUrl?: string }) => step.destinationUrl ? [step.destinationUrl] : []))
      .toEqual(Array.from({ length: 10 }, (_, index) => visitUrl(index + 2)));
    const { id } = await post("saved-flow-tests/approve", {
      draftId: approvedDraft.draftId, testName: title,
      approvedStepIds: approvedDraft.definition.steps.map((step: { id: string }) => step.id),
    });
    f.longJourneyVisits.length = 0;
    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(f.app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(id);
    await button("Run selected test").click();
    await expect(page.locator("#run-summary")).toContainText(title, { timeout: 25_000 });
    expect(f.longJourneyVisits).toEqual(expectedVisits(11));
    await button("Test Execution History").click();
    const historic = page.getByRole("row", { name: /Approved eleven-page route.*PASSED/ });
    await historic.getByRole("button", { name: "Open results" }).click();
    await expect(page.locator("#run-steps").getByText("Step 12 · Find text", { exact: true })).toBeVisible();
  } finally {
    await f.close();
  }
});

test("search and save a late result in an 84-element rescan", async ({page, browser, request}) => {
  const root = await mkdtemp(join(tmpdir(), "rescan-inventory-"));
  const links = Array.from({length: 83}, (_,i) => '<a id="book-' + i + '" href="/genre/' + i + '">Book genre ' + i + '</a>').join(" ");
  const site = createServer((req,res) => {
    res.setHeader("Content-Type","text/html");
    res.end('<button id="show">Show books</button><main></main><script>document.querySelector("button").onclick=()=>document.querySelector("main").innerHTML=' +
      JSON.stringify(links + '<button disabled>Unavailable book</button>') + '</script>');
  });
  const review = await createReviewServer(root, browser);
  try {
    const url = await listen(site) + "/", base = await listen(review);
    const post = async (route:string,data:object) => {
      const response = await request.post(base + "/api/" + route,{data});
      expect(response.ok(),await response.text()).toBe(true);
      return response.json();
    };
    const scan = await post("discovery-elements/scan",{url});
    const catalog = await post("discovery-elements/save",{url,scanId:scan.scanId,expectedRevision:0,selected:[{id:scan.elements[0].id,name:"Show books"}]});
    const flows = await post("manual-discovery-flows/save",{url,expectedRevision:0,name:"Reveal books",steps:[{id:randomUUID(),elementId:catalog.elements[0].id,action:"click"}]});
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    await page.goto(base);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow",{exact:true}).selectOption(flows.flows[0].id);
    await button("Rescan after all steps").click();
    await button("Run and scan").click();
    const filter = page.getByRole("group",{name:"Filter rescan elements"});
    await expect(filter.getByRole("status")).toHaveText("84 of 84 elements");
    const table = page.getByRole("table",{name:"Discovered elements from Rescan"});
    await expect(table.locator("tbody tr")).toHaveCount(10);
    await button("Next Rescan page").click();
    await filter.getByLabel("Element type").selectOption("link");
    await filter.getByRole("searchbox").fill("Book genre 82");
    await expect(table.locator("tbody tr")).toHaveCount(1);
    await button("Add all on current page").click();
    await page.getByLabel("Name for Book genre 82",{exact:true}).fill("Last book");
    await filter.getByRole("button",{name:"Clear filters"}).click();
    await filter.getByLabel("Availability").selectOption({label:"Disabled"});
    await filter.getByLabel("Visibility").selectOption({label:"Visible"});
    await expect(table.locator("tbody tr")).toHaveCount(1);
    await expect(table).toContainText("Unavailable book");
    await page.getByLabel("I reviewed the selected controls",{exact:true}).check();
    const saved = page.waitForResponse(resp => resp.url().endsWith("/manual-discovery-flows/saveDiscovered"));
    await button("Save selected elements").click();
    expect((await saved).ok()).toBe(true);
    const records = await post("discovery-elements/recall",{url});
    expect(records.elements.map((e:{name:string})=>e.name).sort()).toEqual(["Last book","Show books"]);
  } finally {
    await Promise.all([close(site),close(review)]);
    await rm(root,{recursive:true,force:true});
  }
});
