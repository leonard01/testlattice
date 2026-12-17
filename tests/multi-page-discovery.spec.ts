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
  const visits: string[] = [];
  fixture.on("request", req => { if (req.url && req.url !== "/favicon.ico") visits.push(req.url); });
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
    return { app, origin, url, expectedDestinations, button, label, step, addAction, addSwitch, visits, close };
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
    await addSwitch(0, [["Open package details"], ["Back to setup"]]);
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
    const confirmation = page.waitForEvent("dialog");
    page.once("dialog", dialog => dialog.accept());
    const refined = await step("Refine search", "discovery-two-page/refine");
    const replay = (await confirmation).message();
    for (const destination of expectedDestinations) expect(replay).toContain("Switch to " + destination);
    expect(replay).toContain("8. Click");
    expect(replay).not.toContain("QA-210");
    expect(refined.destinationUrl).toBe(expectedDestinations[2]);
    expect(refined.textObservation.entries).toEqual(expect.arrayContaining([expect.objectContaining({ text: expected })]));
    const suggestions = refined.textObservation.suggestions.map((candidate:{text:string}) => candidate.text);
    expect(suggestions).toContain("Review setup");
    expect(suggestions).not.toContain("Project setup");
    await expect(label("Step 9 expected text")).toHaveValue(expected);
    await step("Save flow", "discovery-two-page/saveDraft");
    await button("Collapse all").click();
    await page.setViewportSize({ width: 1280, height: 900 });
    // Reviewed boundaries have their own disclosure beside the departing step.
    const summaries = page.locator(".flow-compact-toggle:not(.transition-details)");
    const transitions = page.locator(".flow-compact-toggle.transition-details");
    await expect(summaries).toHaveCount(9);
    await expect(transitions).toHaveCount(3);
    for (const [index, departure] of [2, 3, 5].entries()) {
      const cell = summaries.nth(departure - 1).locator("..");
      const details = cell.locator(".transition-details");
      await expect(details).toBeVisible();
      await expect(details).toHaveAttribute("aria-expanded", "false");
      const route = [url, ...expectedDestinations][index] + " → " + expectedDestinations[index];
      const leaving = cell.getByText("Switches page after this step · Reviewed · " + route, { exact: true });
      const arriving = summaries.nth(departure).locator("..").getByText("First step after page switch · Reviewed · " + route, { exact: true });
      for (const band of [leaving, arriving]) {
        await expect(band).toBeVisible();
        await expect(band).toHaveAttribute("data-state", "Reviewed");
      }
    }
    await expect(summaries.last().locator(".flow-compact-action")).toHaveText("Find text");
    await expect(summaries.last().locator(".flow-compact-target")).toHaveText(expected);
    await expect(summaries.last().locator(".flow-compact-value")).toHaveText("Whole page");
    const alignment = await summaries.evaluateAll(rows => rows.map(row =>
      [row.getBoundingClientRect().height, ...["action", "target", "value", "chevron"].map(part =>
        row.querySelector(".flow-compact-" + part)!.getBoundingClientRect().x)]));
    expect(alignment).toEqual(Array.from({ length: 9 }, () => alignment[0]));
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
    await label("Saved flow to reuse").selectOption({ label: flowName + " · 9 steps · 4 pages" });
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
    const replayRequests: string[] = [];
    page.on("request", req => {
      const action = new URL(req.url()).pathname.split("/").pop()!;
      if (["verify", "capture", "scan", "discover"].includes(action)) replayRequests.push(action);
    });
    await label("Step 1 value").fill("Changed after approval");
    await button("Expand step 9").click();
    const revised = "Confirmed Changed after approval · QA-210";
    await label("Step 9 expected text").fill(revised);
    await step("Save flow", "discovery-two-page/saveDraft");
    await expect(button("Verify with test run")).toBeEnabled();
    page.once("dialog", dialog => dialog.accept());
    const reverified = await step("Verify with test run", "discovery-two-page/verify");
    expect(reverified.status).toBe("passed");
    expect(reverified.steps.flatMap((s: {transition?: {actualUrl?: string}}) => s.transition?.actualUrl ?? [])).toEqual(expectedDestinations);
    expect(effects.at(-1)).toEqual({confirmation: revised, items: 1});
    expect(replayRequests).toEqual(["verify"]);
    await expect(page.locator("#manual-flow-draft-state")).toHaveText("Saved");
    await expect(page.locator("#manual-flow-review-journey")).toBeEnabled();
    const recalled = await page.request.post(origin + "/api/discovery-two-page/recallDraft", {
      data: {url, id: authored.flowSource.id},
    });
    const verifiedDraft = (await recalled.json()).draft;
    expect(verifiedDraft.needsReview).toBe(false);
    expect(verifiedDraft.reviewedSegments).toHaveLength(3);
    await page.reload();
    await button("Discovery").click();
    await button("Flows").click();
    await label("Flow page URL").fill(url);
    await step("Create/Edit Flows", "manual-discovery-flows/recall");
    await label("Saved flow").selectOption({label: flowName});
    await expect(button("Review test")).toBeEnabled();
    await button("Expand step 3").click();
    await label("Step 3 element").selectOption({label: "Back to setup (Link)"});
    await step("Save flow", "discovery-two-page/saveDraft");
    page.once("dialog", dialog => dialog.accept());
    const mismatch = await step("Verify with test run", "discovery-two-page/verify");
    expect(mismatch.status).not.toBe("passed");
    expect(mismatch.steps[2]).toMatchObject({status: "execution-error", transition: {
      expectedUrl: expectedDestinations[1], actualUrl: expectedDestinations[0],
    }});
    expect(mismatch.steps.slice(3).map((s: {status: string}) => s.status)).toEqual(Array(6).fill("skipped"));
    await expect(button("Review test")).toBeDisabled();
    expect(replayRequests).toEqual(["verify", "verify"]);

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
    await source.selectOption(url);
    await target.selectOption({ label: "Show current page (Button)" });
    await expect(interaction).toBeVisible();
    expect((await target.boundingBox())?.y).toBe((await interaction.boundingBox())?.y);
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
    await label("Saved flow to reuse").selectOption({ label: flowName + " · 7 steps · 4 pages" });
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

const lengthRoute = ["/", "/catalog", "/details", "/review", "/details", "/catalog", "/", "/catalog", "/details", "/review"];
const lengthControls: Record<string, [string, string?][]> = {
  "/catalog": [["Filter packages"], ["Analytics"], ["Open package details"], ["Back to setup"], ["Show current page"]],
  "/details": [["Seats per item"], ["Package notes"], ["Add item"], ["link1", "Open review"], ["Back to catalog"]],
  "/review": [["Confirmation reference"], ["I reviewed the setup"], ["Confirm setup"], ["Back to package details"], ["Show current page"]],
};

for (const length of [10, 20, 30, 40, 50]) {
  test(`verify and execute a ${length}-step saved suite flow`, async ({ page, browser }, testInfo) => {
    test.setTimeout(240_000);
    const flowName = `Project workflow (${length} steps)`;
    const testName = `Approved project workflow (${length} steps)`;
    const route = lengthRoute.slice(0, length / 5);
    const finalPath = route[route.length - 1];
    const terminalStates: string[] = [];
    const rig = await openEditor(browser, page, flowName, route.slice(1), async live => {
      if (new URL(live.url()).pathname !== finalPath) return;
      terminalStates.push(await live.evaluate(() => JSON.stringify({
        project: document.querySelector("#review-project, #catalog-project")?.textContent,
        outcome: document.querySelector("#confirmation")?.textContent || document.querySelector<HTMLInputElement>("#search")?.value,
        item: document.querySelector("#review-items")?.textContent || document.querySelector<HTMLInputElement>("#analytics")?.checked,
        notes: document.querySelector("#review-notes")?.textContent,
        page: document.querySelector("#current-page-status")?.textContent,
      })));
    }, ["Project name", "Include diagnostics", "Show current page", "Open catalog"]);
    const { app, url, origin, button, label, step, addAction, addSwitch, visits } = rig;
    try {
      const group = await page.request.post(origin + "/api/discovery-url-groups/save", {
        data: { name: "Project flows", expectedRevision: 0, pages: [...new Set(route)].map(path => ({ url: app + path })) },
      });
      expect(group.ok(), await group.text()).toBe(true);
      const suiteId = (await group.json()).savedGroupId;
      let project = "", item = "", notes = "", reference = "";
      let n = 0;
      const act = (target: string, action: string, value?: string) => addAction(++n, target, action, value);
      const find = async (text: string) => {
        await button("Add step").click();
        await label(`Step ${++n} element`).selectOption({ label: "Visible page text" });
        await label(`Step ${n} expected text`).fill(text);
      };
      const known = new Set(["/"]);
      for (const [index, path] of route.entries()) {
        const next = route[index + 1];
        if (path === "/") {
          project = `Project ${length}, visit ${index + 1}`;
          await act("Project name", "fill", project);
          await act("Include diagnostics", index ? "uncheck" : "check");
          await act("Show current page", "click");
          await find("Current page: Project setup");
          await act("Open catalog", "click");
        } else if (path === "/catalog") {
          await find("Project: " + project + " · Sandbox");
          await act("Filter packages", "fill", "Analytics");
          await act("Analytics", "select-radio");
          await find("1 packages shown");
          await act(next === "/details" ? "Open package details" : next === "/" ? "Back to setup" : "Show current page", "click");
        } else if (path === "/details") {
          const seats = String(index + 1);
          notes = "Notes from visit " + (index + 1);
          item = "Item 1 · " + seats + " seats · Stable";
          await act("Seats per item", "enter-number", seats);
          await act("Package notes", "fill", notes);
          await act("Add item", "click");
          await find(item);
          await act(next === "/review" ? "Open review" : "Back to catalog", "click");
        } else {
          reference = "QA-" + length + "-" + (index + 1);
          await act("Confirmation reference", "fill", reference);
          await act("I reviewed the setup", "check");
          await act("Confirm setup", "click");
          await find("Confirmed " + project + " · " + reference);
          await act(next ? "Back to package details" : "Show current page", "click");
        }
        if (next) {
          await addSwitch(index, known.has(next) ? undefined : lengthControls[next]);
          known.add(next);
        }
      }
      expect(n).toBe(length);
      await step("Save flow", "discovery-two-page/saveDraft");
      await page.reload();
      await button("Discovery").click();
      await button("Flows").click();
      await label("Flow page URL").fill(url);
      await step("Create/Edit Flows", "manual-discovery-flows/recall");
      await label("Saved flow").selectOption({ label: flowName });
      await expect(page.getByRole("heading", { name: `Steps · ${length} steps · ${route.length} pages` })).toBeVisible();
      if (length === 50) await expect(button("Add step")).toBeDisabled();
      const expected = {
        project: "Project: " + project + " · Sandbox",
        outcome: finalPath === "/review" ? "Confirmed " + project + " · " + reference : "Analytics",
        item: finalPath === "/review" ? item : true,
        ...(finalPath === "/review" && { notes: "Notes: " + notes }),
        page: "Current page: " + (finalPath === "/review" ? "Review setup" : "Package catalog"),
      };
      const destinations = route.slice(1).map(path => app + path);
      const assertReplay = (results: { status: string; transition?: { actualUrl?: string } }[]) => {
        expect(results.map(result => result.status)).toEqual(Array(length).fill("passed"));
        expect(results.flatMap(result => result.transition?.actualUrl ?? [])).toEqual(destinations);
        expect(visits).toEqual(route);
        expect(JSON.parse(terminalStates.at(-1)!)).toEqual(expected);
      };
      visits.length = terminalStates.length = 0;
      page.once("dialog", dialog => dialog.accept());
      const verified = await step("Verify with test run", "discovery-two-page/verify");
      expect(verified.status).toBe("passed");
      assertReplay(verified.steps);

      await button("New Test").click();
      await page.locator("#new-test-suite").selectOption(suiteId);
      await label("Saved flow to reuse").selectOption({ label: flowName + " · " + length + " steps · " + route.length + " pages · /" });
      await page.locator("#test-name").fill(testName);
      const draft = await step("Generate draft", "saved-flow-tests/draft");
      expect(draft.flowSource.steps).toHaveLength(length);
      await button("Approve all steps").click();
      const saved = await step("Save Test", "saved-flow-tests/approve");

      await button("Run Tests").click();
      await page.locator("#suite-site").selectOption(suiteId);
      await button("Select first 10").click();
      visits.length = terminalStates.length = 0;
      const batch = await step("Run selected suite", "suites");
      await expect(page.locator("#suite-status")).toContainText("Suite complete", { timeout: 60_000 });
      const report = await (await page.request.get(origin + "/api/suites/" + batch.id + "/report.json")).json();
      expect(report.testSuite.id).toBe(suiteId);
      expect(report.tests).toHaveLength(1);
      expect(report.tests[0].fileId).toBe(saved.id);
      const run = await (await page.request.get(origin + "/api/runs/" + report.tests[0].runId + "/report.json")).json();
      expect(run.status).toBe("passed");
      assertReplay(run.steps);
      await page.reload();
      await button("Test Execution History").click();
      await page.locator("#history-site").selectOption("current:" + suiteId);
      await button("Open results").click();
      await button("View details for " + testName).click();
      await expect(page.locator("#run-steps .run-step")).toHaveCount(length);
      await testInfo.attach("verified-execution", { contentType: "application/json",
        body: JSON.stringify({ length, route, batchId: batch.id, runId: report.tests[0].runId, status: run.status, finalState: expected }) });
    } finally {
      await rig.close();
    }
  });
}
