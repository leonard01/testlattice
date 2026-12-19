import {builderCommand, openAdvanced} from "./graphical-controls.js";
import { expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing loopback address");
  return "http://127.0.0.1:" + address.port;
}

test("configure local draft nodes without writing sources or contacting the application", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "visual-configuration-"));
  const site = createMultiPageFixture(), review = await createReviewServer(root, browser);
  const builder = page.locator("#visual-builder"), panel = builder.locator("#vb-properties");
  const cards = builder.locator(".vb-node"), warning = panel.locator("#vb-problem");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const press = (name: string) => builderCommand(builder,name);
  const field = (name: string) => panel.getByLabel(name, { exact: true });
  const choose = (name: string, value: string) => field(name).selectOption(value);
  const accept = () => page.once("dialog", dialog => dialog.accept());
  const visits: string[] = [], unexpected: string[] = [];
  site.on("request", req => visits.push(req.url!));
  try {
    const home = await listen(site) + "/", app = await listen(review);
    await page.setViewportSize({ width: 1560, height: 1040 });
    await page.goto(app);
    await click("Discovery");
    await click("New suite");
    await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Package selection");
    await page.getByLabel("Page 1 URL", { exact: true }).fill(home);
    await click("Create suite");
    await click("Add page");
    await page.getByLabel("Page 1 URL", { exact: true }).fill(home + "catalog");
    await click("Add to suite");
    await click("Scan a single page");
    await page.getByLabel("Page URL", { exact: true }).fill(home);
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
    await page.getByLabel("Pages for flows", { exact: true }).selectOption(home);
    for (const title of ["First heading", "Second heading"]) {
      await click("New Flow");
      await page.locator("#manual-flow-name").fill(title);
      await click("Add step");
      await page.getByLabel("Step 1 element", { exact: true }).selectOption({ label: "Visible heading" });
      await page.getByLabel("Step 1 expected text", { exact: true }).fill("Project setup");
      const done = page.waitForResponse(r => r.url().endsWith("/manual-discovery-flows/save"));
      await click("Save flow");
      expect((await done).ok()).toBeTruthy();
    }
    const source = async () => (await request.post(app + "/api/manual-discovery-flows/recall", { data: { url: home } })).json();
    const original = await source();
    const suiteId = await page.locator("#workspace-suite").inputValue();
    const targets = (url: string) => request.get(app + "/api/test-suites/targets", { params: { suiteId, url } });
    expect((await targets(home + "other")).status()).toBe(400);
    const catalogue = await (await targets(home)).json();
    expect(catalogue.elements).toHaveLength(2);
    expect(JSON.stringify(catalogue)).not.toMatch(/credential|password|account|flowField|First heading/i);
    const project = catalogue.elements.find((item: {name: string}) => item.name === "Project name");
    const link = catalogue.elements.find((item: {name: string}) => item.name === "Open catalog");
    await click("Visual Test Builder (Experimental)");
    await expect(builder.locator("#vb-options button")).toHaveCount(2);
    visits.length = 0;
    page.on("request", req => {
      const url = new URL(req.url());
      if (url.origin !== app || !["GET /api/test-suites/targets", "POST /api/saved-flow-tests/inspect",
        "POST /api/saved-flow-tests/suite-choices"].includes(req.method() + " " + url.pathname) ||
        req.postData()?.includes("local input")) unexpected.push(url.pathname);
    });
    await press("New Test");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Test name").fill("Review project settings");
    await press("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    await test.step("Exact saved target, compatible interaction, fallback and reversible invalidation", async () => {
      await press("Add action");
      await choose("Saved element", project.id);
      await expect(cards.nth(1)).toContainText("Project name");
      await expect(field("Interaction").locator("option")).toHaveText(["Choose interaction", "Enter text", "Clear text"]);
      await expect(panel).toContainText("Preview unavailable");
      await choose("Interaction", "fill");
      await expect(warning).toContainText("nonblank");
      await field("Input value").fill("  local input  ");
      await openAdvanced(builder);
      await field("Node name").fill("Type name");
      accept();
      await choose("Interaction", "clear");
      await expect(field("Input value")).toHaveCount(0);
      await press("Undo");
      await expect(field("Input value")).toHaveValue("  local input  ");
      accept();
      await choose("Saved element", link.id);
      await expect(field("Node name")).toHaveValue("Type name");
      await expect(field("Interaction").locator("option")).toHaveText(["Choose interaction", "Click"]);
      await press("Undo");
      page.once("dialog", dialog => dialog.dismiss());
      await choose("Associated page", home + "catalog");
      await expect(field("Saved element")).toHaveValue(project.id);
      accept();
      await choose("Associated page", home + "catalog");
      await expect(field("Saved element")).toContainText("Save elements in Discovery");
      await expect(field("Interaction")).toHaveCount(0);
      await press("Undo");
      await expect(field("Saved element")).toHaveValue(project.id);
    });
    await test.step("Explicit expectations, visibility, scoped text, zero and URL validation", async () => {
      await press("Add verification");
      await builder.getByText("Advanced options",{exact:true}).click();
      await choose("Assertion", "assert-visible");
      await choose("Target by", "saved");
      await choose("Saved element", project.id);
      await expect(warning).toBeHidden();
      accept();
      await choose("Assertion", "assert-text");
      await choose("Target by", "role");
      await choose("Role", "listitem");
      await choose("Scope", "search-results");
      await choose("Matching", "contains");
      await expect(warning).toContainText("expected text");
      await field("Expect empty string").check();
      await expect(warning).toBeHidden();
      await press("Undo");
      await field("Expected text").fill("  exact  0  ");
      await press("Auto layout");
      await expect(field("Expected text")).toHaveValue("  exact  0  ");
      await expect(field("Scope")).toHaveValue("search-results");
      await expect(field("Matching")).toHaveValue("contains");
      await press("Add verification");
      await builder.getByText("Advanced options",{exact:true}).click();
      await choose("Assertion", "assert-count");
      await choose("Target by", "role");
      await choose("Role", "button");
      await field("Expected count").fill("-1");
      await expect(warning).toContainText("whole number");
      await field("Expected count").fill("0");
      await expect(cards.nth(3)).toContainText("0 matches");
      await press("Add verification");
      await builder.getByText("Advanced options",{exact:true}).click();
      await choose("Assertion", "assert-url");
      await field("Expected URL").fill("https://example.invalid");
      await expect(warning).toContainText("origin");
      await field("Expected URL").fill("/catalog?q=a+b");
      await expect(warning).toBeHidden();
    });
    await test.step("Timing boundaries, undo and independent copies", async () => {
      await cards.nth(1).click();
      await openAdvanced(builder);
      await press("Wait for next step after step 1");
      await expect(field("Step 1 timeout")).toHaveValue("");
      await expect(field("Maximum wait after step 1").locator("option")).toHaveText(
        ["Default", "1 second", "3 seconds", "5 seconds", "10 seconds", "15 seconds"]);
      await choose("Step 1 timeout", "15000");
      await choose("Maximum wait after step 1", "1000");
      await expect(panel).toContainText("no fixed delay");
      await press("Undo");
      await expect(panel).not.toContainText("Up to 1 s");
      await press("Redo");
      await expect(panel).toContainText("Up to 1 s");
      await press("Copy");
      await press("Paste");
      await field("Input value").fill("copy");
      await press("Move later");
      await press("Auto layout");
      await expect(field("Input value")).toHaveValue("copy");
      await cards.nth(1).click();
      await expect(field("Input value")).toHaveValue("  local input  ");
      await expect(panel).toContainText("15 s timeout");
      await cards.nth(4).click();
      await expect(field("Expected count")).toHaveValue("0");
    });
    await test.step("Independent flow instances, explicit replacement and immutable source", async () => {
      await press("Add reusable flow");
      await field("Saved flow").selectOption({ label: "First heading · " + home });
      await expect(panel).toContainText("1 step · 1 page · rev");
      await expect(panel).toContainText("Dependencies");
      await expect(panel).toContainText("Credential-backed flows are excluded");
      await press("Expand flow");
      await expect(cards).toContainText(["Find text · Visible heading"]);
      await press("Collapse flow");
      await press("Duplicate");
      const instances = builder.locator('[data-kind="Reusable flow"]');
      expect(await instances.first().getAttribute("data-id")).not.toEqual(await instances.last().getAttribute("data-id"));
      accept();
      await field("Replace saved flow").selectOption({ label: "Second heading · " + home });
      await expect(instances).toContainText(["First heading", "Second heading"]);
      await press("Undo");
      await expect(instances).toContainText(["First heading", "First heading"]);
      await press("Redo");
      await expect(instances).toContainText(["First heading", "Second heading"]);
      await page.route("**/saved-flow-tests/suite-choices", route => route.fulfill({
        status: 503, json: { error: "Suite unavailable" },
      }), { times: 1 });
      await page.route("**/test-suites/targets?*", route => route.fulfill({
        status: 503, json: { error: "Targets unavailable" },
      }), { times: 1 });
      await press("Refresh library");
      await expect(panel).toContainText("Pinned source changed or unavailable");
      await expect(instances).toContainText(["First heading", "Second heading"]);
      await cards.nth(1).click();
      await expect(warning).toContainText("Saved target unavailable or changed");
      await expect(field("Input value")).toHaveValue("  local input  ");
      await press("Refresh library");
      await expect(field("Saved element")).toHaveValue(project.id);
      await expect(warning).toBeHidden();
      await instances.last().click();
      await expect(panel).toContainText("Second heading · rev");
      await expect(panel.locator("#vb-pin")).toBeEmpty();
      expect(await source()).toEqual(original);
      expect(unexpected).toEqual([]);
      expect(visits).toEqual([]);
    });
  } finally {
    await page.close();
    for (const server of [review, site]) {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
    await rm(root, { recursive: true, force: true });
  }
});
