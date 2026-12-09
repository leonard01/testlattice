import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected a loopback server address");
  return `http://127.0.0.1:${address.port}`;
}

async function openEditor(browser: Browser, page: Page, flowName: string, paths: string[], observe: (page: Page) => Promise<void>,
  sourceControls = ["Project name", "Open catalog"]) {
  const root = await mkdtemp(join(tmpdir(), "multi-page-discovery-"));
  const tracked = new Proxy(browser, { get(target, property) {
    if (property !== "newContext") return Reflect.get(target, property, target);
    return async (...args: Parameters<Browser["newContext"]>) => {
      const context = await target.newContext(...args);
      const close = context.close.bind(context);
      context.close = async options => {
        try {
          const live = context.pages()[0];
          if (live) await observe(live);
        } finally { await close(options); }
      };
      return context;
    };
  } });
  const fixture = createMultiPageFixture();
  const review = await createReviewServer(root, tracked, async () => { throw Error("Unexpected provider call"); });
  const close = async () => {
    await Promise.all([fixture, review].map(async server => {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }));
    await rm(root, { recursive: true, force: true });
  };
  try {
    const app = await listen(fixture);
    const origin = await listen(review);
    const url = app + "/";
    const expectedDestinations = paths.map(path => app + path);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const finish = async (endpoint: string, click: () => Promise<void>) => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === `${origin}/api/${endpoint}`), click(),
      ]);
      if (!response.ok()) throw Error(`${endpoint}: ${await response.text()}`);
      return response.json();
    };
    const step = (name: string, endpoint: string) => finish(endpoint, () => button(name).click());
    const addAction = async (n: number, target: string, action: string, value?: string) => {
      await button("Add step").click();
      const picker = label(`Step ${n} element`);
      const option = await picker.evaluate((select, name) => Array.from((select as HTMLSelectElement).options)
        .find(item => item.label === name || item.label.startsWith(name + " ("))?.value, target);
      expect(option, `Missing saved control ${target}`).toBeTruthy();
      await picker.selectOption(option!);
      await label(`Step ${n} interaction`).selectOption(action);
      if (value !== undefined) await label(`Step ${n} value`).fill(value);
    };
    const addSwitch = async (index: number, controls?: [string, string?][]) => {
      await button("Switch page").click();
      await label("Expected destination URL").last().fill(expectedDestinations[index]);
      await label("Destination observation window").last().selectOption("3000");
      await step("Save flow", "discovery-two-page/saveDraft");
      await button(controls ? "Review and discover destination elements" : "Review destination").last().click();
      const captured = await step(controls ? "Run and scan" : "Run and review", "discovery-two-page/capture");
      expect(captured.report.status).toBe("passed");
      expect(captured.report.steps.at(-1).transition.actualUrl).toBe(expectedDestinations[index]);
      if (!controls) {
        expect(captured.scanId).toBeUndefined();
        expect(captured.elements).toEqual([]);
        return;
      }
      for (const [name, alias] of controls) {
        await label("Select " + name).check();
        if (alias) await label("Name for " + name).fill(alias);
        else await page.getByRole("table", { name: "Discovered destination elements" }).getByRole("row")
          .filter({ has: label("Select " + name) }).getByRole("button", { name: "Use suggested name" }).click();
      }
      await label("I reviewed the selected destination controls").check();
      await step("Save selected destination controls", "discovery-two-page/saveElements");
    };

    await page.goto(origin);
    await button("Discovery").click();
    await label("Page URL").fill(url);
    await step("Scan page", "discovery-elements/scan");
    for (const caption of sourceControls) {
      const row = page.getByRole("region", { name: "Found elements" }).getByRole("row").filter({ hasText: caption });
      await row.getByRole("button", { name: "Use suggested name" }).click();
      await row.getByRole("checkbox").check();
    }
    await step("Save selected elements", "discovery-elements/save");
    await button("Flows").click();
    await label("Flow page URL").fill(url);
    await step("Create/Edit Flows", "manual-discovery-flows/recall");
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill(flowName);
    return { app, origin, url, expectedDestinations, button, label, step, addAction, addSwitch, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test("four-page-stateful-journey", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const expected = "Confirmed Four page rehearsal · QA-210";
  const flowName = "Four page UI rehearsal";
  const effects: { confirmation: string; items: number }[] = [];
  const { app, origin, url, expectedDestinations, button, label, step, addAction, addSwitch, close } =
    await openEditor(browser, page, flowName, ["/catalog", "/details", "/review"], async live => {
      if (live.url().endsWith("/review")) effects.push(await live.evaluate(() => ({
        confirmation: document.querySelector("#confirmation")!.textContent!,
        items: document.querySelectorAll("#review-items li").length,
      })));
    });
  try {
    await addAction(1, "Project name", "fill", "Four page rehearsal");
    await addAction(2, "Open catalog", "click");
    await expect(button("Expand step 1")).toHaveAttribute("aria-expanded", "false");
    await addSwitch(0, [["Open package details"]]);
    await addAction(3, "Open package details", "click");
    await addSwitch(1, [["Add item"], ["link1", "Open review"]]);
    await addAction(4, "Add item", "click");
    await addAction(5, "Open review", "click");
    await addSwitch(2, [["Confirmation reference"], ["I reviewed the setup"], ["Confirm setup"]]);
    await addAction(6, "Confirmation reference", "fill", "QA-210");
    await addAction(7, "I reviewed the setup", "check");
    await addAction(8, "Confirm setup", "click");
    await button("Rescan after all steps").click();
    await label("Rescan observation window").selectOption("3000");
    const rescanned = await step("Run and scan", "discovery-two-page/discover");
    expect(rescanned.url).toBe(expectedDestinations[2]);
    expect(effects.at(-1)).toEqual({ confirmation: expected, items: 1 });
    await button("Add step").click();
    await label("Step 9 element").selectOption({ label: "Visible page text" });
    await label("Step 9 expected text").fill(expected);
    page.once("dialog", dialog => dialog.accept());
    const refined = await step("Run preceding steps and find text", "discovery-two-page/refine");
    expect(refined.destinationUrl).toBe(expectedDestinations[2]);
    expect(refined.textObservation.entries).toEqual(expect.arrayContaining([expect.objectContaining({ text: expected })]));
    await step("Save flow", "discovery-two-page/saveDraft");
    await button("Collapse all").click();
    await page.setViewportSize({ width: 1280, height: 900 });
    const summaries = page.locator(".flow-compact-toggle");
    await expect(summaries).toHaveCount(12);
    await expect(summaries.last().locator(".flow-compact-action")).toHaveText("Find text");
    await expect(summaries.last().locator(".flow-compact-target")).toHaveText(expected);
    await expect(summaries.last().locator(".flow-compact-value")).toHaveText("Whole page");
    const alignment = await summaries.evaluateAll(rows => rows.map(row =>
      [row.getBoundingClientRect().height, ...["action", "target", "value", "chevron"].map(part =>
        row.querySelector(".flow-compact-" + part)!.getBoundingClientRect().x)]));
    expect(alignment).toEqual(Array.from({ length: 12 }, () => alignment[0]));
    await expect(page.getByText("Page D · " + expectedDestinations[2], { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 900 });
    for (const theme of ["dark", "light"]) {
      await label("Appearance").selectOption(theme);
      expect(await page.locator(".manual-flow-step-scroll").evaluate(list => list.scrollWidth <= list.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    page.once("dialog", dialog => dialog.accept());
    const verified = await step("Verify with test run", "discovery-two-page/verify");
    expect(verified.status).toBe("passed");
    expect(verified.steps.flatMap((result: { transition?: { actualUrl?: string } }) => result.transition?.actualUrl ?? [])).toEqual(expectedDestinations);
    expect(effects.at(-1)).toEqual({ confirmation: expected, items: 1 });

    await button("New Test").click();
    await page.locator("#test-name").fill("Four page approved test");
    await page.locator("#base-url").fill(url);
    await label("Saved flow to reuse").selectOption({ label: flowName + " · 4 pages" });
    const authored = await step("Generate draft", "saved-flow-tests/draft");
    expect(authored.flowSource.steps).toHaveLength(9);
    expect(authored.flowSource.steps.flatMap((item: { destinationUrl?: string }) => item.destinationUrl ?? [])).toEqual(expectedDestinations);
    expect(authored.definition.steps.at(-1).action).toMatchObject({ kind: "assert-text", expected });
    await expect(page.locator("#draft-title")).toHaveText("Four page approved test · Experimental multi-page test");
    await button("Approve all steps").click();
    const saved = await step("Save Test", "saved-flow-tests/approve");

    await button("Discovery").click();
    await button("Flows").click();
    await label("Flow page URL").fill(url);
    await step("Create/Edit Flows", "manual-discovery-flows/recall");
    await label("Saved flow").selectOption({ label: flowName });
    await expect(button("Verify with test run")).toBeEnabled();
    await button("Expand step 1").click();
    await label("Step 1 value").fill("Changed after approval");
    await step("Save flow", "discovery-two-page/saveDraft");
    await expect(button("Verify with test run")).toBeDisabled();
    await expect(page.locator("#manual-flow-verify-help")).toContainText("Page B · Review the destination before verifying");
    await button("Open switch to Page B").click();
    await expect(button("Collapse Switch page").first()).toHaveAttribute("aria-expanded", "true");
    await expect(button("Review destination").first()).toBeFocused();

    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(saved.id);
    const [completed, launched] = await Promise.all([
      page.waitForResponse(async response => response.url().startsWith(origin + "/api/runs/") &&
        (await response.json()).state === "finished"),
      step("Run selected test", "run"),
    ]);
    expect(completed.url()).toBe(`${origin}/api/runs/${launched.id}`);
    expect((await completed.json()).report.status).toBe("passed");
    expect(effects.at(-1)).toEqual({ confirmation: expected, items: 1 });
    await button("Test Execution History").click();
    await page.getByRole("row", { name: /Four page approved test/ }).getByRole("button", { name: "Open results" }).click();
    for (const destination of expectedDestinations) {
      const reached = page.getByText("Reached · " + destination, { exact: true });
      await page.locator("#run-steps .run-step").filter({ has: reached }).locator("summary").click();
      await expect(reached).toBeVisible();
    }
  } finally {
    await close();
  }
});

test("saved controls stay pinned to their catalog while steps run on the selected page", async ({ browser, page }) => {
  test.setTimeout(120_000);
  const flowName = "Unscanned catalog picker";
  const effects: { url: string; value: string }[] = [];
  const { app, origin, url, expectedDestinations, button, label, step, addAction, addSwitch, close } =
    await openEditor(browser, page, flowName, ["/catalog", "/"], async live => {
      effects.push({ url: live.url(), value: (await live.locator("#current-page-status").textContent()) ?? "" });
    }, ["Open catalog", "Reset demo", "Show current page"]);
  const [catalog] = expectedDestinations;
  const verify = () => {
    page.once("dialog", dialog => dialog.accept());
    return step("Verify with test run", "discovery-two-page/verify");
  };
  try {
    await addAction(1, "Open catalog", "click");
    await addSwitch(0);
    await button("Add step").click();
    const source = label("Step 2 saved controls from");
    const target = label("Step 2 element");
    await expect(source).toHaveValue(catalog);
    await expect(page.getByText("Runs on " + catalog, { exact: true })).toBeVisible();
    const interaction = label("Step 2 interaction");
    await expect(interaction).toBeVisible();
    expect((await target.boundingBox())?.y).toBe((await interaction.boundingBox())?.y);
    await source.selectOption(url);
    await target.selectOption({ label: "Show current page (Button)" });
    const sourceTarget = await target.inputValue();
    await label("Step 2 interaction").selectOption("click");
    if (!await label("Step 1 element").isVisible()) await button("Expand step 1").click();
    await expect(page.getByText("Saved controls from " + url, { exact: true })).toBeVisible();
    await expect(label("Step 1 element").locator("option:checked")).toHaveText("Open catalog (Link)");
    await button("Collapse step 1").click();
    await page.setViewportSize({ width: 390, height: 900 });
    await source.focus();
    await expect(source).toBeFocused();
    expect(await source.evaluate(element => element.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 900 });

    await step("Save flow", "discovery-two-page/saveDraft");
    expect((await verify()).status).toBe("passed");
    expect(effects.at(-1)).toEqual({ url: catalog, value: "Current page: Package catalog" });
    await step("Review test", "discovery-two-page/draft");
    await button("Approve all steps").click();
    const saved = await step("Save Test", "saved-flow-tests/approve");

    await button("Discovery").click();
    await button("Flows").click();
    if (!await target.isVisible()) await button("Expand step 2").click();
    await target.selectOption({ label: "Reset demo (Button)" });
    await label("Step 2 interaction").selectOption("click");
    await step("Save flow", "discovery-two-page/saveDraft");
    const wrong = await verify();
    expect(wrong.steps[0]).toMatchObject({ status: "passed", transition: { actualUrl: catalog } });
    expect(wrong.steps[1]).toMatchObject({ status: "execution-error", description: "Click — Reset demo",
      error: expect.stringMatching(/not found|identity could not be confirmed/) });
    expect(effects.at(-1)).toEqual({ url: catalog, value: "" });

    if (!await button("Review and discover destination elements").isVisible()) await button("Expand Switch page").click();
    await button("Review and discover destination elements").click();
    const capture = await step("Run and scan", "discovery-two-page/capture");
    expect(capture.scanId).toBeTruthy();
    for (const name of ["Show current page", "Back to setup"]) {
      await label("Select " + name).check();
      await page.getByRole("table", { name: "Discovered destination elements" }).getByRole("row")
        .filter({ has: label("Select " + name) }).getByRole("button", { name: "Use suggested name" }).click();
    }
    await label("I reviewed the selected destination controls").check();
    await step("Save selected destination controls", "discovery-two-page/saveElements");
    await source.selectOption(catalog);
    await target.selectOption({ label: "Show current page (Button)" });
    expect(await target.inputValue()).not.toBe(sourceTarget);
    await label("Step 2 interaction").selectOption("click");
    await addAction(3, "Back to setup", "click");
    await addSwitch(1);
    await addAction(4, "Show current page", "click");
    await expect(label("Step 4 saved controls from")).toHaveValue(url);
    await step("Save flow", "discovery-two-page/saveDraft");
    const returned = await verify();
    expect(returned.status).toBe("passed");
    expect(returned.steps.flatMap((item: { transition?: { actualUrl?: string } }) => item.transition?.actualUrl ?? [])).toEqual(expectedDestinations);
    expect(effects.at(-1)).toEqual({ url, value: "Current page: Project setup" });

    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(saved.id);
    const [completed, launched] = await Promise.all([
      page.waitForResponse(async response => response.url().startsWith(origin + "/api/runs/") && (await response.json()).state === "finished"),
      step("Run selected test", "run"),
    ]);
    expect(completed.url()).toBe(`${origin}/api/runs/${launched.id}`);
    expect((await completed.json()).report.status).toBe("passed");
    expect(effects.at(-1)).toEqual({ url: catalog, value: "Current page: Package catalog" });
    await button("Test Execution History").click();
    await page.getByRole("row", { name: new RegExp(flowName) }).getByRole("button", { name: "Open results" }).click();
    await expect(page.getByText("Reached · " + catalog, { exact: true })).toBeAttached();
  } finally {
    await close();
  }
});

test("return-visits-share-controls-and-preserve-ordered-steps", async ({ browser, page, request }) => {
  test.setTimeout(90_000);
  const flowName = "Return to setup and catalog";
  const effects: { project: string; analytics: boolean; diagnostics: boolean }[] = [];
  const { app, origin, url, expectedDestinations, button, label, step, addAction, addSwitch, close } =
    await openEditor(browser, page, flowName, ["/catalog", "/", "/catalog"], async live => {
      if (live.url().endsWith("/catalog")) effects.push(await live.evaluate(() => ({
        project: document.querySelector("#catalog-project")!.textContent!,
        analytics: document.querySelector<HTMLInputElement>("#analytics")!.checked,
        diagnostics: JSON.parse(sessionStorage.getItem("testlattice-multi-page:setup") || "{}").diagnostics,
      })));
    });
  const expected = { project: "Project: Returned project · Sandbox", analytics: true, diagnostics: true };
  try {
    await addAction(1, "Project name", "fill", "First visit");
    await addAction(2, "Open catalog", "click");
    await addSwitch(0, [["Back to setup"]]);
    await addAction(3, "Back to setup", "click");
    await addSwitch(1, [["Include diagnostics"]]);
    await addAction(4, "Include diagnostics", "check");
    await addAction(5, "Project name", "fill", "Returned project");
    await addAction(6, "Open catalog", "click");
    await addSwitch(2, [["Analytics"]]);
    await addAction(7, "Analytics", "select-radio");
    await step("Save flow", "discovery-two-page/saveDraft");
    page.once("dialog", dialog => dialog.accept());
    const verified = await step("Verify with test run", "discovery-two-page/verify");
    expect(verified.steps.map((item: { status: string }) => item.status)).toEqual(Array(7).fill("passed"));
    expect(verified.steps.flatMap((item: { transition?: { actualUrl?: string } }) => item.transition?.actualUrl ?? [])).toEqual(expectedDestinations);
    expect(effects.at(-1)).toEqual(expected);

    const journey = await request.post(origin + "/api/discovery-two-page/recallDraft", {
      data: { url, id: await label("Saved flow").inputValue() },
    }).then(res => res.json());
    const { entry, draftId, destinationRevision, title, steps, preceding } = journey.draft;
    const samePage = await request.post(origin + "/api/discovery-two-page/verify", {
      data: { entry, draftId, destinationRevision, title, steps, preceding, destination: url },
    });
    expect(samePage.status()).toBe(400);
    expect(await samePage.json()).toMatchObject({ error: expect.stringContaining("different from the preceding page") });

    await button("New Test").click();
    await page.locator("#test-name").fill("Approved return visits");
    await page.locator("#base-url").fill(url);
    await label("Saved flow to reuse").selectOption({ label: flowName + " · 4 pages" });
    const authored = await step("Generate draft", "saved-flow-tests/draft");
    expect(authored.flowSource.steps).toHaveLength(7);
    expect(authored.flowSource.steps.flatMap((item: { destinationUrl?: string }) => item.destinationUrl ?? [])).toEqual(expectedDestinations);
    await button("Approve all steps").click();
    const saved = await step("Save Test", "saved-flow-tests/approve");
    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(saved.id);
    const [completed, launched] = await Promise.all([
      page.waitForResponse(async response => response.url().startsWith(origin + "/api/runs/") &&
        (await response.json()).state === "finished"),
      step("Run selected test", "run"),
    ]);
    expect(completed.url()).toBe(`${origin}/api/runs/${launched.id}`);
    expect((await completed.json()).report.status).toBe("passed");
    expect(effects.at(-1)).toEqual(expected);
    await button("Test Execution History").click();
    await page.getByRole("row", { name: /Approved return visits/ }).getByRole("button", { name: "Open results" }).click();
    const reached = page.locator("#run-steps .run-step p").filter({ hasText: /^Reached · / });
    await expect(reached).toHaveText(expectedDestinations.map(destination => "Reached · " + destination));
  } finally {
    await close();
  }
});
