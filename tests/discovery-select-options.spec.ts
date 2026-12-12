import { expect, test, type Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test("observed dropdown options are reviewed metadata and the approved run uses the exact authored label", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  let includeApple = true;
  const fixture = createServer((_req, res) => res.end(
    '<h1>Choose fruit</h1><label for="fruit">Fruit</label><select id="fruit">' +
    '<option disabled selected value="">Choose one</option>' +
    (includeApple ? '<option value="0">Apple</option>' : '') +
    '<optgroup label="Unavailable" disabled><option value="9">Pear</option></optgroup>' +
    '<optgroup label="Hidden" hidden><option value="7">Lemon</option></optgroup>' +
    '<option value="1">Banana</option><option value="2">Banana</option>' +
    '<option value="configured-private-value">Orange</option></select>' +
    '<button id="reveal">Reveal more fruit</button>' +
    '<label for="empty">Empty</label><select id="empty"></select>' +
    '<label for="long">Long list</label><select id="long">' +
    Array.from({ length: 41 }, (_, index) => '<option>Choice ' + index + '</option>').join("") + '</select>' +
    '<form><input type="password"><select id="protected-choice"><option>Private fixture label</option></select></form>' +
    '<p id="result">Awaiting choice</p><script>fruit.onchange=()=>result.textContent="Native value selected: "+fruit.value;' +
    'reveal.onclick=()=>fruit.add(new Option("Peach","3"));</script>'));
  const url = await listen(fixture);
  const root = await mkdtemp(join(tmpdir(), "observed-dropdowns-"));
  let onRunContextClosed: (() => void) | undefined;
  const trackedBrowser = new Proxy(browser, {
    get(target, key, receiver) {
      if (key !== "newContext") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<Browser["newContext"]>) => {
        const context = await target.newContext(...args);
        if (onRunContextClosed) {
          context.once("close", onRunContextClosed);
          onRunContextClosed = undefined;
        }
        return context;
      };
    },
  });
  const serve = () => createReviewServer(root, trackedBrowser, async () => { throw Error("Unexpected AI call"); });
  let review = await serve();
  let home = await listen(review);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const post = (path: string, data: object) => request.post(home + "/api/" + path, { data });
  const clickAndRead = async (name: string, endpoint: string) => {
    const [response] = await Promise.all([page.waitForResponse(response => response.url().endsWith(endpoint)), button(name).click()]);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  try {
    await page.goto(home);
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await field("Page URL").fill(url);
    const scan = await clickAndRead("Scan page", "/discovery-elements/scan");
    const fruit = scan.elements.find((element: { description?: { text: string } }) => element.description?.text === "Fruit");
    expect(fruit.selectOptions).toMatchObject({ count: 7, partial: false, entries: [
      { label: "Choose one", selected: true, disabled: true }, { label: "Apple", disabled: false, ambiguous: false },
      { label: "Pear", disabled: true }, { label: "Lemon", hidden: true },
      { label: "Banana", ambiguous: true }, { label: "Banana", ambiguous: true }, { label: "Orange" },
    ] });
    expect(scan.elements.find((element: { name: string }) => element.name === "dropdown2").selectOptions)
      .toMatchObject({ count: 0, partial: false, entries: [] });
    expect(scan.elements.find((element: { name: string }) => element.name === "dropdown3").selectOptions)
      .toMatchObject({ count: 41, partial: true });
    expect(JSON.stringify(scan)).not.toMatch(/configured-private-value|Private fixture label/);
    await field("Select " + fruit.name).check();
    await field("Rename " + fruit.name).fill("Fruit");
    await field("Select button1").check();
    await field("Rename button1").fill("Reveal more fruit");
    await clickAndRead("Save selected elements", "/discovery-elements/save");

    await close(review);
    review = await serve();
    home = await listen(review);
    await page.goto(home);
    await button("Discovery").click();
    await button("Flows").click();
    await field("Flow page URL").fill(url);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await page.getByRole("textbox", { name: "Flow name", exact: true }).fill("Native choice regression");
    await button("Add step").click();
    await field("Step 1 element").selectOption({ label: "Reveal more fruit (Button)" });
    await field("Step 1 interaction").selectOption({ label: "Click" });
    await button("Add step").click();
    await field("Step 2 element").selectOption({ label: "Fruit (Dropdown)" });
    await field("Step 2 interaction").selectOption({ label: "Select option" });
    await page.getByText("Choose observed option", { exact: true }).click();
    await expect(field("Step 2 value")).toHaveValue("");
    for (const choice of ["Choose one", "Pear", "Lemon", "Banana"])
      await expect(button(choice).first()).toBeDisabled();
    await expect(button("Banana").last()).toBeDisabled();
    await expect(button("Banana")).toHaveCount(2);
    await page.getByRole("searchbox", { name: "Search observed options" }).fill("app");
    await expect(button("Orange")).toBeHidden();
    await button("Apple").click();
    await expect(field("Step 2 value")).toHaveValue("Apple");
    await button("Timing for step 2").click();
    await field("Step 2 timeout").selectOption("3000");
    await button("Add step").click();
    await field("Step 3 element").selectOption({ label: "Visible page text" });
    await field("Step 3 expected text").fill("Native value selected: 0");
    await clickAndRead("Save flow", "/manual-discovery-flows/save");
    const verification = await clickAndRead("Verify with test run", "/manual-discovery-flows/verify");
    expect(verification.status).toBe("passed");
    expect(verification.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed", "passed"]);

    await button("New Test").click();
    await page.locator("#base-url").fill(url);
    await page.locator("#test-name").fill("Approved native choice");
    await field("Saved flow to reuse").selectOption({ label: "Native choice regression · 3 steps · 1 page" });
    await button("Generate draft").click();
    await button("Approve all steps").click();
    const { id } = await clickAndRead("Save Test", "/saved-flow-tests/approve");
    async function runApproved() {
      const contextClosed = new Promise<void>(resolve => { onRunContextClosed = resolve; });
      const launched = await post("run", { id, baseURL: url });
      expect(launched.status()).toBe(202);
      const job = await launched.json();
      await contextClosed;
      let result;
      await expect.poll(async () => {
        result = await request.get(home + "/api/runs/" + job.id).then(response => response.json());
        return result.state;
      }).toBe("finished");
      return result!.report;
    }
    expect((await runApproved()).status).toBe("passed");

    includeApple = false;
    const stale = await runApproved();
    expect(stale.steps).toEqual([
      expect.objectContaining({ actionKind: "click", status: "passed" }),
      expect.objectContaining({ actionKind: "select-option", status: "execution-error", error: "No option matches the saved label." }),
      expect.objectContaining({ status: "skipped" }),
    ]);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { recursive: true, force: true });
  }
});

test("a reviewed prefix refreshes a saved dropdown without rewriting its authored value", async ({ page, browser, request }) => {
  test.setTimeout(45_000);
  const fixture = createServer((_req, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
    '<!doctype html><label for="fruit">Fruit</label><select id="fruit"><option value="0">Apple</option></select>' +
    '<button id="reveal">Reveal more fruit</button><script>reveal.onclick=()=>fruit.add(new Option("Peach","3"));</script>'));
  const url = await listen(fixture);
  const root = await mkdtemp(join(tmpdir(), "dynamic-options-"));
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected AI call"); });
  const home = await listen(review);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  async function post(path: string, data: object) {
    const response = await request.post(home + "/api/" + path, { data });
    expect(response.ok(), path + ": " + await response.text()).toBe(true);
    return response.json();
  }
  try {
    const scan = await post("discovery-elements/scan", { url });
    const selected = scan.elements.map(({ id, type }: { id: string; type: string }) => ({ id, name: type === "dropdown" ? "Fruit" : "Reveal more fruit" }));
    const saved = await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0, selected });
    const fruit = saved.elements.find((element: { name: string }) => element.name === "Fruit");
    await post("manual-discovery-flows/save", { url, name: "Dynamic options", expectedRevision: 0, steps: [
      { id: randomUUID(), elementId: saved.elements.find((element: { type: string }) => element.type === "button").id, action: "click" },
      { id: randomUUID(), elementId: fruit.id, action: "select-option", value: "Apple" },
    ] });
    await page.goto(home);
    await button("Discovery").click();
    await button("Flows").click();
    await field("Flow page URL").fill(url);
    await button("Create/Edit Flows").click();
    await field("Saved flow").selectOption({ label: "Dynamic options" });
    await button("Expand step 2").click();
    await button("Rescan after step 1").click();
    const [observation] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/discover")),
      button("Run and scan").click(),
    ]);
    expect(observation.ok(), await observation.text()).toBe(true);
    expect(await observation.json()).toMatchObject({ elements: expect.arrayContaining([
      expect.objectContaining({ savedAs: "Fruit", canRefreshOptions: true }),
    ]) });
    await expect(page.getByText("Observed options changed", { exact: true })).toBeVisible();
    await field("Update options for Fruit").check();
    await field("I reviewed the selected controls").check();
    const [savedOptions] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/saveDiscovered")),
      button("Save selected elements").click(),
    ]);
    expect(savedOptions.ok()).toBe(true);
    const catalog = await post("discovery-elements/recall", { url });
    const savedFruit = catalog.elements.find((element: { id: string }) => element.id === fruit.id);
    expect(savedFruit.selectOptions.entries).toContainEqual(expect.objectContaining({ label: "Peach" }));
    if (await button("Expand step 2").isVisible()) await button("Expand step 2").click();
    await expect(field("Step 2 value")).toHaveValue("Apple");
    await page.getByText("Choose observed option", { exact: true }).click();
    await expect(button("Peach")).toBeEnabled();
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { recursive: true, force: true });
  }
});
