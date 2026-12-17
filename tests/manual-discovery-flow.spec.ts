import { expect, test } from "@playwright/test";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";

async function listen(server: Server, port = 0) {
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test("Create/Edit Flows sits beside the URL and scanned pages open their own flow workspace @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "manual-flow-page-scope-"));
  const app = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); });
  try {
    const origin = await listen(app), reviewURL = await listen(review);
    const first = origin + "/flow", second = origin + "/headings", empty = origin + "/other";
    const post = async (path: string, data: object) => {
      const response = await request.post(reviewURL + "/api/" + path, { data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    for (const url of [first, second, empty]) await post("discovery-elements/scan", { url });
    const seed = async (url: string, name: string, value: string) =>
      (await post("manual-discovery-flows/save", { url, expectedRevision: 0, name, steps: [
        { id: randomUUID(), action: "find-text", value },
      ] })).flows[0];
    const firstFlow = await seed(first, "First page flow", "Flow authoring fixture");
    const secondFlow = await seed(second, "Second page flow", "Task list");
    await page.goto(reviewURL);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(first);
    await button("Back to suite pages").click();
    await expect(page.locator("#single-scan-dialog")).toBeHidden();
    await button("Flows").click();
    const history = page.getByLabel("Pages for flows", { exact: true }), picker = page.getByLabel("Saved flow", { exact: true });
    const flowUrl = page.getByLabel("Flow page URL", { exact: true });
    const openFlows = button("Create/Edit Flows");
    const workspace = page.getByRole("region", { name: "Create or edit a flow" });
    const name = page.locator("#manual-flow-name");
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(openFlows).toBeVisible();
    const addressBox = (await flowUrl.boundingBox())!;
    const openBox = (await openFlows.boundingBox())!;
    expect(openBox.x).toBeGreaterThanOrEqual(addressBox.x + addressBox.width);
    expect(openBox.y).toBeLessThan(addressBox.y + addressBox.height);
    expect(openBox.y + openBox.height).toBeGreaterThan(addressBox.y);
    await expect(flowUrl).toHaveValue("");
    await expect(workspace).toBeHidden();
    await history.selectOption(first);
    await expect(workspace).toBeVisible();
    await expect(flowUrl).toHaveValue(first);
    await expect(name).toBeHidden();
    await picker.selectOption(firstFlow.id);
    await expect(name).toHaveValue(firstFlow.name);
    const rowToggle = button("Expand step 1");
    await expect(rowToggle).toHaveAttribute("aria-expanded", "false");
    const openedRequests: string[] = [];
    const recordRequest = (request: { method(): string; url(): string }) => {
      if (request.method() === "POST") openedRequests.push(request.url());
    };
    page.on("request", recordRequest);
    await rowToggle.press("Enter");
    await expect(button("Collapse step 1")).toHaveAttribute("aria-expanded", "true");
    await button("Collapse all").click();
    await expect(page.getByLabel("Step 1 expected text")).toBeHidden();
    await expect(page.locator("#manual-flow-draft-state")).toHaveText("Saved");
    expect(openedRequests).toEqual([]);
    page.off("request", recordRequest);
    await button("Verify with test run").click();
    await expect(page.locator("#manual-flow-verdict")).toHaveText("Latest test run · Passed");

    await history.selectOption(second);
    await expect(workspace).toBeVisible();
    await expect(name).toBeHidden();
    await expect(picker.locator("option")).toHaveText(["Choose a saved flow", secondFlow.name]);
    await expect(picker).toHaveValue("");
    await expect(page.locator("#manual-flow-run")).toBeHidden();
    await picker.selectOption(secondFlow.id);
    await expect(name).toHaveValue(secondFlow.name);
    await button("Expand all").click();
    await expect(page.getByLabel("Step 1 expected text")).toHaveValue("Task list");

    await name.fill("Revised heading flow");
    await button("New Test").click();
    await button("Discovery").click();
    await expect(name).toHaveValue("Revised heading flow");
    await expect(page.locator("#manual-flow-draft-state")).toHaveText("Unsaved changes");
    await history.selectOption(first);
    const changes = page.getByRole("dialog", { name: "Unsaved flow changes" });
    await changes.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(history).toHaveValue(second);
    await expect(flowUrl).toHaveValue(second);
    await expect(picker).toHaveValue(secondFlow.id);
    await expect(name).toHaveValue("Revised heading flow");
    await history.selectOption(empty);
    await changes.getByRole("button", { name: "Replace original" }).click();

    await expect(page.locator("#manual-flow-status")).toHaveText("No saved flows for this page.");
    await expect(workspace).toBeVisible();
    await expect(picker).toBeDisabled();
    await expect(button("New Flow")).toBeEnabled();
    await expect(name).toBeHidden();
    expect((await post("manual-discovery-flows/recall", { url: second })).flows[0]).toEqual({ ...secondFlow, name: "Revised heading flow" });
    expect((await post("manual-discovery-flows/recall", { url: first })).flows).toEqual([firstFlow]);

    await page.setViewportSize({ width: 390, height: 900 });
    await expect(openFlows).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("New Flow starts a separate draft on the same URL without overwriting the selected flow @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "manual-new-flow-"));
  const app = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); }, undefined, false);
  try {
    const url = (await listen(app)) + "/flow", reviewURL = await listen(review);
    const post = (action: string, data: object) => request.post(reviewURL + "/api/manual-discovery-flows/" + action, { data });
    const initial = await post("save", { url, expectedRevision: 0, name: "Original flow", steps: [{
      id: randomUUID(), action: "find-text", value: "Original text",
    }] });
    expect(initial.ok()).toBe(true);
    const [first] = (await initial.json()).flows;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const flowName = page.getByRole("textbox", { name: "Flow name", exact: true });
    const savedFlow = page.getByLabel("Saved flow", { exact: true });
    const rows = page.getByRole("table", { name: "Flow steps" }).locator("tbody tr[data-step-id]");
    const expectedText = page.getByLabel("Step 1 expected text", { exact: true });
    async function openSavedFlows() {
      await page.goto(reviewURL);
      await button("Discovery").click();
      await button("Flows").click();
      await page.getByLabel("Flow page URL", { exact: true }).fill(url);
      await button("Create/Edit Flows").click();
    }

    await openSavedFlows();
    await savedFlow.selectOption(first.id);
    await expect(savedFlow).toHaveValue(first.id);
    await button("Expand all").click();
    await expect(expectedText).toHaveValue("Original text");
    const newFlow = button("New Flow");
    await expect(newFlow).toBeEnabled();

    await flowName.fill("Unsaved rename");
    await newFlow.click();
    await page.getByRole("dialog", { name: "Unsaved flow changes" }).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(flowName).toHaveValue("Unsaved rename");
    await expect(savedFlow).toHaveValue(first.id);
    await newFlow.click();
    await page.getByRole("dialog", { name: "Unsaved flow changes" }).getByRole("button", { name: "Discard changes" }).click();
    await expect(savedFlow).toHaveValue("");
    await expect(flowName).toBeFocused();
    await expect(flowName).toHaveValue("");
    await expect(rows).toHaveCount(0);
    await expect(button("Verify with test run")).toBeDisabled();
    await expect(button("Delete flow")).toBeHidden();
    expect((await (await post("recall", { url })).json()).flows).toEqual([first]);

    await flowName.fill("Second flow");
    await button("Add step").click();
    await page.getByLabel("Step 1 element", { exact: true }).selectOption({ label: "Visible heading" });
    await expectedText.fill("Second heading");
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url() === reviewURL + "/api/manual-discovery-flows/save"),
      button("Save flow").click(),
    ]);
    expect(response.ok()).toBe(true);
    const [original, second] = (await response.json()).flows;
    expect(original).toEqual(first);
    expect(second).toMatchObject({ name: "Second flow", steps: [{ action: "find-text", target: "heading", value: "Second heading" }] });
    expect(second.id).not.toBe(first.id);
    await expect(savedFlow).toHaveValue(second.id);

    await button("Create/Edit Flows").click();
    await savedFlow.selectOption(first.id);
    await expect(flowName).toHaveValue("Original flow");
    await button("Expand all").click();
    await expect(expectedText).toHaveValue("Original text");
    await savedFlow.selectOption(second.id);
    await expect(flowName).toHaveValue("Second flow");
    await button("Expand all").click();
    await expect(expectedText).toHaveValue("Second heading");
  } finally {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("flow switching keeps an incomplete or stale draft and ignores obsolete recall responses @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "manual-flow-switch-"));
  const app = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, browser);
  try {
    const origin = await listen(app), reviewURL = await listen(review);
    const first = origin + "/flow", second = origin + "/other";
    const path = "/api/manual-discovery-flows/";
    const post = async (action: string, data: object) => {
      const response = await request.post(reviewURL + path + action, { data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const steps = [{ id: randomUUID(), action: "find-text", value: "Flow authoring fixture" }];
    const [stored] = (await post("save", { url: first, expectedRevision: 0, name: "Stored flow", steps })).flows;
    await page.goto(reviewURL);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Discovery").click();
    await button("Flows").click();
    const address = page.getByLabel("Flow page URL", { exact: true });
    const picker = page.getByLabel("Saved flow", { exact: true });
    const name = page.locator("#manual-flow-name");
    const status = page.locator("#manual-flow-status");
    const dialog = page.getByRole("dialog", { name: "Unsaved flow changes" });
    const apply = async (url: string) => { await address.fill(url); await address.press("Enter"); };
    await apply(first);
    await button("New Flow").click();
    await expect(page.locator("#manual-flow-draft-state")).toHaveText("New unsaved flow");
    await name.fill("Incomplete flow");
    await picker.selectOption(stored.id);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(status).toContainText("at least one complete step");
    await expect(name).toHaveValue("Incomplete flow");
    await expect(picker).toHaveValue("");

    expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
    await expect(name).toHaveValue("Incomplete flow");
    await picker.selectOption(stored.id);
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(name).toHaveValue("Stored flow");
    expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
    await name.fill("My working edit");
    await post("save", { url: first, id: stored.id, expectedRevision: 1, name: "Updated elsewhere", steps });
    await apply(second);
    await dialog.getByRole("button", { name: "Replace original" }).click();
    await expect(status).toContainText("Saved flows changed");
    await expect(address).toHaveValue(first);
    await expect(picker).toHaveValue(stored.id);
    await expect(name).toHaveValue("My working edit");

    const distinct = first + "?query=1";
    await apply(distinct);
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(status).toHaveText("No saved flows for this page.");
    await expect(address).toHaveValue(distinct);
    await expect(picker).toBeDisabled();
    await expect(picker.locator("option")).toHaveText(["Choose a saved flow"]);
    const editor = page.getByRole("region", { name: "Create or edit a flow" });
    await expect(editor).toBeVisible();
    await expect(button("New Flow")).toBeEnabled();
    await expect(name).toBeHidden();
    await apply(first + "?token=blocked");
    await expect(status).toHaveText("Use an HTTP or HTTPS flow page URL without sign-in information, sensitive query parameters, or a fragment.");
    await expect(picker).toBeDisabled();
    await expect(editor).toBeHidden();
    await expect(name).toBeHidden();

    let releaseOld!: () => void;
    const holdOld = new Promise<void>(resolve => { releaseOld = resolve; });
    await page.route("**" + path + "recall", async route => {
      if (route.request().postDataJSON().url !== first) return route.continue();
      const response = await route.fetch();
      await holdOld;
      await route.fulfill({ response });
    });
    try {
      const pending = page.waitForRequest(req => req.url().endsWith(path + "recall") && req.postDataJSON().url === first);
      await apply(first);
      await pending;
      await expect(status).toHaveText("Loading saved flows…");
      await expect(picker).toBeDisabled();
      await apply(second);
      await expect(status).toHaveText("No saved flows for this page.");
      const response = page.waitForResponse(res => res.url().endsWith(path + "recall") && res.request().postDataJSON().url === first);
      releaseOld();
      await (await response).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      await expect(address).toHaveValue(second);
      await expect(picker.locator("option")).toHaveText(["Choose a saved flow"]);
      await expect(button("New Flow")).toBeEnabled();
    } finally { releaseOld(); }
    const result = await post("recall", { url: first });
    expect(result.flows).toEqual([{ ...stored, name: "Updated elsewhere" }]);
    expect((await post("recall", { url: second })).flows).toEqual([]);
  } finally {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("author and recall ordered single-page flow drafts and protect their saved elements @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const root = await mkdtemp(join(tmpdir(), "manual-flow-browser-"));
  const app = createDiscoveryElementsFixture();
  let targetRequests = 0, providerCalls = 0;
  app.on("request", () => { targetRequests++; });
  const makeReview = () => createReviewServer(root, browser, async () => { providerCalls++; throw Error("Unexpected model call"); }, undefined, false);
  let review = await makeReview();
  try {
    const origin = await listen(app), reviewURL = await listen(review);
    const url = origin + "/flow", otherURL = origin + "/other";
    const post = (path: string, data: object) => request.post(reviewURL + "/api/" + path, { data });
    async function saveElements(address: string) {
      const scanResponse = await post("discovery-elements/scan", { url: address });
      expect(scanResponse.ok()).toBe(true);
      const scan = await scanResponse.json();
      const selected = scan.elements.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
      const saveResponse = await post("discovery-elements/save", { url: address, scanId: scan.scanId, expectedRevision: 0, selected });
      expect(saveResponse.ok()).toBe(true);
      return saveResponse.json();
    }
    const saved = await saveElements(url);
    const alternate = await saveElements(otherURL);
    const elementId = (name: string) => saved.elements.find((element: { name: string }) => element.name === name).id;
    expect(await post("discovery-flows/read", { url }).then(response => response.status())).toBe(503);
    expect(await post("manual-discovery-flows/run", { url }).then(response => response.status())).toBe(404);
    const observedRequests = targetRequests;
    const targetAttempts: string[] = [];
    page.on("request", request => {
      if (new URL(request.url()).origin === origin) targetAttempts.push(request.url());
    });

    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const flowName = page.getByRole("textbox", { name: "Flow name", exact: true });
    const flowStatus = page.locator("#manual-flow-status");
    const rows = page.getByRole("table", { name: "Flow steps" }).locator("tbody tr[data-step-id]");
    const stepElement = (index: number) => label(`Step ${index} element`);
    const stepAction = (index: number) => label(`Step ${index} interaction`);
    const stepValue = (index: number) => label(`Step ${index} value`);
    async function openFlows() {
      await page.goto(reviewURL);
      await button("Discovery").click();
      await button("Flows").click();
    }
    async function load(address: string) {
      await label("Flow page URL").fill(address);
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === reviewURL + "/api/manual-discovery-flows/recall"),
        button("Create/Edit Flows").click(),
      ]);
      expect(response.ok()).toBe(true);
    }
    async function saveFlow(action: "Save flow" | "Replace original" = "Save flow") {
      await expect(button(action)).toBeEnabled();
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url() === reviewURL + "/api/manual-discovery-flows/save"),
        button(action).click(),
      ]);
      expect(response.ok()).toBe(true);
      await expect(flowStatus).toHaveText("Flow saved as an authored draft.");
    }
    const recall = async (address = url) => (await post("manual-discovery-flows/recall", { url: address })).json();
    await openFlows();
    await expect(label("Pages for flows").locator("option")).toHaveCount(3);
    await label("Pages for flows").selectOption(url);
    await expect(label("Flow page URL")).toHaveValue(url);
    await expect(flowStatus).toHaveText("No saved flows for this page.");
    await expect(label("Saved flow")).toBeDisabled();
    await button("New Flow").click();
    await flowName.fill("Add sample task");
    await button("Add step").click();
    await expect(stepElement(1).getByRole("option", { name: "textbox2 (Text field) (unavailable: Supported non-sensitive text entry not established)" })).toBeDisabled();
    await expect(stepElement(1).getByRole("option", { name: "textbox3 (Text field) (unavailable: Supported non-sensitive text entry not established)" })).toBeDisabled();
    await expect(stepElement(1).getByRole("option", { name: "textbox4 (Text field) (unavailable: Supported non-sensitive text entry not established)" })).toBeDisabled();
    await expect(stepElement(1).getByRole("option", { name: "dropdown1 (Dropdown)", exact: true })).toBeEnabled();
    await stepElement(1).selectOption(elementId("textbox1"));
    await expect(stepAction(1).locator("option")).toHaveText(["Choose an interaction", "Enter text", "Clear text"]);
    await stepAction(1).selectOption("fill");
    await button("Save flow").click();
    await expect(flowStatus).toContainText("Enter text requires a value.");
    await stepValue(1).fill("Discard this sample");
    await stepElement(1).selectOption(elementId("button1"));
    await expect(stepAction(1)).toHaveValue("");
    await expect(stepAction(1).locator("option")).toHaveText(["Choose an interaction", "Click"]);
    await expect(stepValue(1)).toHaveCount(0);
    await stepAction(1).selectOption("click");
    await button("Insert above step 1").click();
    await stepElement(1).selectOption(elementId("textbox1"));
    await stepAction(1).selectOption("fill");
    await expect(stepValue(1)).toHaveValue("");
    await stepValue(1).fill("Review report");
    await stepAction(1).selectOption("clear");
    await expect(stepValue(1)).toHaveCount(0);
    await stepAction(1).selectOption("fill");
    await expect(stepValue(1)).toHaveValue("");
    await stepValue(1).fill("Review report");
    await button("Elements").click();
    await button("Flows").click();
    await expect(stepValue(1)).toHaveValue("Review report");
    await expect(flowName).toHaveValue("Add sample task");
    await saveFlow();
    const first = (await recall()).flows[0];
    expect(first.steps).toEqual([
      { id: expect.any(String), elementId: elementId("textbox1"), action: "fill", value: "Review report" },
      { id: expect.any(String), elementId: elementId("button1"), action: "click" },
    ]);

    await expect(button("Move up step 1")).toBeDisabled();
    await expect(button("Move up step 2")).toHaveText("↑");
    await expect(button("Move down step 1")).toHaveText("↓");
    await button("Move down step 1").press("Enter");
    await button("Add step").click();
    await stepElement(3).selectOption(elementId("checkbox1"));
    await expect(stepAction(3).locator("option")).toHaveText(["Choose an interaction", "Check", "Uncheck"]);
    await stepAction(3).selectOption("check");
    await expect(button("Remove step 3").locator(".manual-flow-trash")).toBeVisible();
    await button("Remove step 3").press("Enter");
    await flowName.fill("Edited task flow");
    await button("New Flow").click();
    await page.getByRole("dialog", { name: "Unsaved flow changes" }).getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(label("Saved flow")).toHaveValue(first.id);
    await expect(rows.first()).toHaveAttribute("data-step-id", first.steps[1].id);
    await button("Expand step 2").click();
    await stepValue(2).fill("Review draft");
    await expect(button("Save as new flow")).toBeEnabled();
    await saveFlow("Replace original");
    const replaced = await recall();
    expect(replaced.flows).toHaveLength(1);
    const edited = replaced.flows[0];
    expect(edited).toEqual({
      ...first, name: "Edited task flow", steps: [first.steps[1], { ...first.steps[0], value: "Review draft" }],
    });
    await button("New Flow").click();
    await flowName.fill("Another draft");
    await button("Add step").click();
    await stepElement(1).selectOption(elementId("checkbox1"));
    await stepAction(1).selectOption("uncheck");
    await saveFlow();
    await expect(label("Saved flow").locator("option")).toHaveText(["Choose a saved flow", "Edited task flow", "Another draft"]);
    await load(otherURL);
    await expect(label("Saved flow").locator("option")).toHaveText(["Choose a saved flow"]);
    await button("New Flow").click();
    await flowName.fill("Edited task flow");
    await button("Add step").click();
    await expect(stepElement(1).locator("option")).toHaveText([
      "Choose a saved element", "Visible page text", "Visible heading", alternate.elements[0].name + " (Button)",
    ]);
    await expect(stepElement(1).getByRole("option", { name: "Visible page text" })).toBeEnabled();
    await expect(stepElement(1).getByRole("option", { name: "Visible heading" })).toBeEnabled();
    await stepElement(1).selectOption(alternate.elements[0].id);
    await stepAction(1).selectOption("click");
    await saveFlow();
    expect((await recall(otherURL)).flows[0].id).not.toBe(first.id);

    await close(app);
    await close(review);
    review = await makeReview();
    await listen(review, Number(new URL(reviewURL).port));
    await openFlows();
    await load(url);
    await label("Saved flow").selectOption(first.id);
    await button("Expand all").click();
    await expect(rows.first()).toHaveAttribute("data-step-id", first.steps[1].id);
    await expect(stepValue(2)).toHaveValue("Review draft");
    await button("Elements").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await label("Page URL").fill(url);
    await button("Recall saved elements").click();
    await button("Edit name of textbox1").click();
    await label("Saved element name").fill("Task entry");
    await button("Save name").click();
    await expect(page.locator("#element-saved-status")).toHaveText("Saved element name updated.");
    await button("Delete saved element Task entry").click();
    await page.getByRole("dialog", { name: "Delete element", exact: true }).getByRole("button", { name: "Delete element", exact: true }).click();
    await expect(page.locator("#element-saved-status")).toContainText("Edited task flow");
    await expect(page.getByRole("row").filter({ hasText: "Task entry" }).getByRole("alert")).toContainText("Edited task flow");
    await button("Flows").click();
    await expect(stepElement(2).locator("option:checked")).toHaveText("Task entry (Text field)");
    expect((await recall()).flows[0]).toEqual(edited);
    const footer = page.locator(".manual-flow-footer-actions");
    for (const theme of ["light","dark"]) {
      await page.getByLabel("Appearance",{exact:true}).selectOption(theme);
      for (const width of [1440,390]) {
        await page.setViewportSize({width,height:900});
        const remove = footer.getByRole("button",{name:"Delete flow"});
        await expect(remove).toBeVisible();
        const bounds = await remove.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        const buttons = footer.locator("button:visible");
        await buttons.nth((await buttons.count()) - 2).focus();
        await page.keyboard.press("Tab");
        await expect(remove).toBeFocused();
      }
    }
    await button("Delete flow").click();
    const deletion = page.getByRole("dialog", {name: "Delete flow", exact: true});
    await expect(deletion).toContainText(edited.name);
    await expect(deletion.getByRole("button", {name: "Cancel"})).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(deletion).toBeHidden();
    expect((await recall()).flows[0]).toEqual(edited);
    await expect(label("Saved flow")).toHaveValue(first.id);
    await button("Delete flow").click();
    await page.getByRole("dialog", { name: "Delete flow", exact: true }).getByRole("button", { name: "Delete flow", exact: true }).click();
    await expect(flowStatus).toHaveText("Saved flow deleted.");
    await expect(label("Saved flow").locator("option")).toHaveText(["Choose a saved flow", "Another draft"]);
    await button("Elements").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await label("Page URL").fill(url);
    await button("Recall saved elements").click();
    await button("Delete saved element Task entry").click();
    await page.getByRole("dialog", { name: "Delete element", exact: true }).getByRole("button", { name: "Delete element", exact: true }).click();
    await expect(page.locator("#element-saved-status")).toContainText("Saved element deleted.");
    expect((await recall()).flows.map(({ name }: { name: string }) => name)).toEqual(["Another draft"]);
    expect((await recall()).elements.map(({ id }: { id: string }) => id)).not.toContain(elementId("textbox1"));
    await page.route("**/api/manual-discovery-flows/recall", route =>
      route.fulfill({ status: 503, json: { error: "Temporary catalog failure" } }), { times: 1 });
    await button("Flows").click();
    await expect(flowStatus).toContainText("Could not refresh saved controls.");
    await expect(button("New Flow")).toBeDisabled();
    await button("Refresh saved controls").click();
    await button("New Flow").click();
    await button("Add step").click();
    await expect(stepElement(1).locator("option", { hasText: "Task entry" })).toHaveCount(0);
    await expect(stepElement(1).locator(`option[value="${elementId("textbox1")}"]`)).toHaveCount(0);
    await expect(stepElement(1).getByRole("option", { name: "checkbox1 (Checkbox)", exact: true })).toBeEnabled();
    expect(targetRequests).toBe(observedRequests);
    expect(targetAttempts).toEqual([]);
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("rediscover ordinary controls on the expanded flow fixture while restricted controls remain blocked @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const root = await mkdtemp(join(tmpdir(), "manual-flow-expanded-"));
  let expanded = false;
  const app = createDiscoveryElementsFixture(() => "original", false, () => expanded);
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); }, undefined, false);
  try {
    const url = (await listen(app)) + "/flow", reviewURL = await listen(review);
    const post = async (path: string, data: object) => {
      const response = await request.post(reviewURL + "/api/" + path, { data });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    const scan = await post("discovery-elements/scan", { url });
    const selected = scan.elements.filter((element: { name: string }) => ["textbox1", "button1", "checkbox1"].includes(element.name));
    const initial = await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0,
      selected: selected.map(({ id, name }: { id: string; name: string }) => ({ id, name })) });
    const { randomUUID } = await import("node:crypto");
    await post("manual-discovery-flows/save", { url, name: "Existing flow", expectedRevision: 0,
      steps: [{ id: randomUUID(), elementId: initial.elements.find((element: { name: string }) => element.name === "button1").id, action: "click" }] });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL").fill(url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Existing flow" });
    expanded = true;
    await button("Elements").click();
    const next = await post("discovery-elements/scan", { url });
    const additions = next.elements.filter((element: { locator: { selector: string } }) =>
      !initial.elements.some((saved: { locator: { selector: string } }) => saved.locator.selector === element.locator.selector));
    expect(additions.map((element: { name: string }) => element.name)).toEqual(["textbox2", "textbox3", "textbox4", "dropdown1", "textbox5", "textbox6", "textbox7", "checkbox2"]);
    await post("discovery-elements/save", { url, scanId: next.scanId, expectedRevision: 1, confirmNew: true,
      selected: additions.map(({ id, name }: { id: string; name: string }) => ({ id, name })) });
    await button("Flows").click();
    const choices = page.getByLabel("Step 1 element", { exact: true });
    for (const element of additions) {
      const option = choices.locator('option[value="' + element.id + '"]');
      if (["dropdown1", "textbox5", "textbox6", "textbox7", "checkbox2"].includes(element.name)) await expect(option).toBeEnabled();
      else await expect(option).toBeDisabled();
    }
    await button("Add step").click();
    const element = additions.find((item: { name: string }) => item.name === "textbox5");
    await page.getByLabel("Step 2 element", { exact: true }).selectOption(element.id);
    await page.getByLabel("Step 2 interaction", { exact: true }).selectOption("fill");
    await page.getByLabel("Step 2 value", { exact: true }).fill("Sample title");
    await button("Save flow").click();
    await expect(page.locator("#manual-flow-status")).toHaveText("Flow saved as an authored draft.");
    const verification = page.waitForResponse(response =>
      response.url() === reviewURL + "/api/manual-discovery-flows/verify" && response.status() === 200);
    await Promise.all([verification, button("Verify with test run").click()]);
    await expect(page.locator("#manual-flow-run-counts")).toContainText("2 passed · 0 failed · 0 not executed");
  } finally {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  }
});
