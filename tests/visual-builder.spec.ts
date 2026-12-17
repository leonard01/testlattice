import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing fixture address");
  return "http://127.0.0.1:" + address.port;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const builder = "Visual Test Builder (Experimental)";

async function authorJourney(page: Page, home: string) {
  const click = (name: string) => button(page, name).click();
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const save = async () => {
    const done = page.waitForResponse(r => r.url().endsWith("/discovery-two-page/saveDraft"));
    await click("Save flow");
    expect((await done).ok()).toBeTruthy();
  };
  await click("Elements");
  await click("New suite");
  await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Package selection");
  await field("Page 1 URL").fill(home);
  await click("Create suite");
  await click("Add page");
  await field("Page 1 URL").fill(home + "catalog");
  await click("Add to suite");
  await click("Scan a single page");
  await field("Page URL").fill(home);
  await click("Scan page");
  for (const caption of ["Project name", "Open catalog"]) {
    const row = page.getByRole("region", { name: "Found elements" }).getByRole("row").filter({ hasText: caption });
    await row.getByRole("button", { name: "Use suggested name" }).click();
    await row.getByRole("checkbox").check();
  }
  const saved = page.waitForResponse(r => r.url().endsWith("/discovery-elements/save"));
  await click("Save selected elements");
  expect((await saved).ok()).toBeTruthy();
  await click("Flows");
  await field("Pages for flows").selectOption(home);
  await click("New Flow");
  await page.locator("#manual-flow-name").fill("Browse packages");
  await click("Add step");
  await field("Step 1 element").selectOption({ label: "Project name (Text field)" });
  await field("Step 1 interaction").selectOption("fill");
  await field("Step 1 value").fill("Sandbox project");
  await click("Add step");
  await field("Step 2 element").selectOption({ label: "Open catalog (Link)" });
  await field("Step 2 interaction").selectOption("click");
  await click("Expand step 1");
  await click("Wait for next step after step 1");
  await field("Step 1 timeout").selectOption("5000");
  await field("Maximum wait after step 1").selectOption("3000");
  await click("Switch page");
  await field("Expected destination URL").fill(home + "catalog");
  await field("Destination observation window").selectOption("3000");
  await save();
  await click("Review destination");
  const captured = page.waitForResponse(r => r.url().endsWith("/discovery-two-page/capture"));
  await click("Run and review");
  const { report } = await (await captured).json();
  expect(report.steps.at(-1).transition.actualUrl).toBe(home + "catalog");
  await click("Add step");
  await field("Step 3 element").selectOption({ label: "Visible heading" });
  await field("Step 3 expected text").fill("Package catalog");
  await save();
}

test("visual builder keeps a reviewed two-page flow and its approved snapshot intact", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "visual-builder-"));
  const fixture = createMultiPageFixture();
  const review = await createReviewServer(root, browser);
  const click = (name: string) => button(page, name).click();
  const canvas = page.locator("#vb-canvas"), panel = page.locator("#vb-properties");
  const cards = canvas.locator(".vb-node");
  const edges = canvas.locator("#vb-edges path");
  const kinds = () => cards.evaluateAll(items => items.map(item => item.getAttribute("data-kind")));
  const rect = async (index: number) => (await cards.nth(index).boundingBox())!;
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  };
  try {
    const home = await listen(fixture) + "/", app = await listen(review);
    await page.setViewportSize({ width: 1560, height: 1040 });
    await page.goto(app);
    await test.step("Open an empty canvas from Discovery", async () => {
      await click("Discovery");
      await click(builder);
      await expect(canvas).toContainText("Choose an active test suite");
      await expect(cards).toHaveCount(0);
    });
    await authorJourney(page, home);
    const suite = await page.locator("#workspace-suite").inputValue();
    const id = await page.locator("#manual-flow-selection").inputValue();
    const read = async (path: string, data: object) => {
      const response = await request.post(app + "/api/" + path, { data });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    const source = async () => Promise.all([
      read("manual-discovery-flows/recall", { url: home }), read("discovery-two-page/recallDraft", { url: home, id }),
    ]);
    const original = await source();
    await page.locator("#nav-new").click();
    await page.locator("#new-test-suite").selectOption(suite);
    await page.locator("#new-test-saved-flow").selectOption(id);
    await page.locator("#test-name").fill("Package approval");
    await page.locator("#generate").click();
    await page.locator("#review-add-all").click();
    const approval = page.waitForResponse(r => r.url().endsWith("/saved-flow-tests/approve"));
    await page.locator("#save").click();
    const stored = await (await approval).json();
    const snapshot = async () => {
      const response = await request.get(app + "/api/tests/" + stored.id);
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    const approved = await snapshot();
    await click("Discovery");
    await click(builder);
    await page.getByLabel("Active test suite", { exact: true }).selectOption(suite);
    await page.locator("#vb-options button").filter({ hasText: "Browse packages" }).click();
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(1)).toContainText("3 steps · 2 pages · rev");
    await click("Expand flow");
    const order = ["Start", "Reusable flow", "Action", "Action", "Page transition", "Verification", "End"];
    expect(await kinds()).toEqual(order);
    await expect(edges).toHaveCount(6);
    await cards.nth(2).click();
    for (const text of ["Project name", "Sandbox project", "5 s timeout", "Up to 3 s for next step"])
      await expect(panel).toContainText(text);
    await cards.nth(4).click();
    await expect(panel).toContainText(home + "catalog");
    await expect(panel).toContainText("3 s during destination review only");
    await cards.nth(5).click();
    await expect(panel).toContainText("Package catalog");
    await expect(panel).toContainText("Visible heading");
    await test.step("Move a card, restore layout, pan, zoom and fit", async () => {
      await canvas.scrollIntoViewIfNeeded();
      const before = await rect(2), path = await edges.nth(1).getAttribute("d");
      await drag(before.x + 40, before.y + 25, 56, -12);
      expect((await rect(2)).x - before.x).toBeCloseTo(56, 0);
      expect(await edges.nth(1).getAttribute("d")).not.toBe(path);
      expect(await kinds()).toEqual(order);
      await click("Auto layout");
      expect((await rect(2)).x).toBeCloseTo(before.x, 0);
      await cards.nth(2).press("ArrowRight");
      expect((await rect(2)).x - before.x).toBeCloseTo(12, 0);
      await click("Auto layout");
      const box = (await canvas.boundingBox())!;
      await drag(box.x + 10, box.y + 20, 40, 22);
      expect((await rect(2)).x - before.x).toBeCloseTo(40, 0);
      await click("Zoom in");
      expect((await rect(2)).width).toBeGreaterThan(before.width);
      await click("Fit view");
      expect((await rect(2)).x).toBeCloseTo(before.x, 0);
    });
    await cards.last().click();
    await click("Disconnect incoming arrow");
    await expect(page.locator("#vb-path")).toContainText("Disconnected");
    await expect(edges).toHaveCount(5);
    await click("Reconnect");
    await expect(edges).toHaveCount(6);
    await cards.nth(1).click();
    await click("Collapse flow");
    await expect(cards).toHaveCount(3);
    await page.locator("#vb-options button").filter({ hasText: "Browse packages" }).click();
    await expect(page.locator("#vb-path")).toContainText("Disconnected pages");
    await expect(cards.nth(2)).toHaveAttribute("aria-invalid", "true");
    await click("Remove flow");
    await expect(page.locator("#vb-path")).toContainText("Connected preview");
    await click("Clear canvas");
    await page.locator("#vb-options button").filter({ hasText: "Package approval" }).click();
    await expect(cards).toHaveCount(7);
    expect(await kinds()).toEqual(order);
    await cards.nth(5).click();
    await expect(panel).toContainText("Package catalog");
    await page.route("**/saved-flow-tests/suite-choices", route => route.fulfill({
      status: 503, json: { error: "Suite unavailable" },
    }), { times: 1 });
    await click("Refresh library");
    await expect(page.locator("#vb-status")).toContainText("Suite unavailable");
    await expect(cards).toHaveCount(7);
    await click("Refresh library");
    await expect(page.locator("#vb-options")).toContainText("Browse packages");
    await page.setViewportSize({ width: 390, height: 860 });
    await click("Fit view");
    expect(await page.locator("#visual-builder").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1560, height: 1040 });
    await click("Flows");
    await click("Expand all");
    await expect(page.getByLabel("Step 3 expected text", { exact: true })).toHaveValue("Package catalog");
    expect(await source()).toEqual(original);
    expect(await snapshot()).toEqual(approved);
  } finally {
    for (const server of [review, fixture]) {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("a suite composition expands the pinned subset and keeps its effective value", async ({ page, browser }) => {
  const root = await mkdtemp(join(tmpdir(), "visual-composition-"));
  const fixture = createMultiPageFixture();
  const review = await createReviewServer(root, browser);
  const click = (name: string) => button(page, name).click();
  const field = (name: string) => page.getByLabel(name, { exact: true });
  try {
    const home = await listen(fixture) + "/";
    await page.goto(await listen(review));
    await click("Discovery");
    await click("New suite");
    await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Setup");
    await field("Page 1 URL").fill(home);
    await click("Create suite");
    await click("Flows");
    await field("Pages for flows").selectOption(home);
    await click("New Flow");
    await page.locator("#manual-flow-name").fill("Project heading");
    await click("Add step");
    await field("Step 1 element").selectOption({ label: "Visible heading" });
    await field("Step 1 expected text").fill("Project setup");
    await click("Save flow");
    await expect(page.locator("#manual-flow-save-status")).toContainText(/saved/i);
    await click("Saved suite flows");
    await click("Add Flow");
    await field("Saved flow to insert").selectOption({ label: "Project heading · " + home + " (page flow) · Compatible" });
    await page.locator("#gf-name").fill("Project overview");
    await click("Save flow");
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    await click(builder);
    await page.locator("#vb-search").fill("overview");
    await page.locator("#vb-options button").click();
    await click("Expand flow");
    await page.locator('#vb-cards [data-kind="Verification"]').click();
    const details = page.locator("#vb-properties");
    await expect(details).toContainText("Project setup");
    await expect(details).toContainText("Project heading · rev 1");
    await expect(details).toContainText("Project overview · rev 1");
  } finally {
    for (const server of [review, fixture]) {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
    await rm(root, { recursive: true, force: true });
  }
});
