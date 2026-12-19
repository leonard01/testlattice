import {builderCommand, openAdvanced} from "./graphical-controls.js";
import { test, expect, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createReviewServer } from "../src/review-server.js";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing loopback port");
  return "http://127.0.0.1:" + address.port;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("author a graphical path without saved assets and preserve editing boundaries", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "visual-authoring-"));
  const site = createMultiPageFixture(), review = await createReviewServer(root, browser);
  const builder = page.locator("#visual-builder");
  const click = (name: string) => builderCommand(builder,name);
  const nodes = builder.locator(".vb-node");
  const captions = nodes.locator("strong");
  const countEdges = (n: number) => expect(builder.locator("#vb-edges path")).toHaveCount(n);
  const name = builder.getByLabel("Node name", { exact: true });
  const settings = builder.getByRole("dialog");
  const activity: string[] = [];
  const visits: string[] = [];
  site.on("request", req => visits.push(req.url!));
  try {
    const home = await listen(site) + "/";
    await page.setViewportSize({ width: 1560, height: 1040 });
    await page.goto(await listen(review));
    await button(page, "Discovery").click();
    await button(page, "New suite").click();
    await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Projects");
    await page.getByLabel("Page 1 URL", { exact: true }).fill(home);
    await button(page, "Create suite").click();
    const active = page.locator("#workspace-suite");
    await expect(active).not.toHaveValue("");
    const suite = await active.inputValue();
    await button(page, "Visual Test Builder (Experimental)").click();
    await expect(builder.locator("#vb-prompt")).toContainText("no compatible saved items");
    const newTest = builder.locator(".vb-bar").getByRole("button",{name:"New Test",exact:true});
    async function checkHeader() {
      await expect(newTest).toBeVisible();
      await expect(newTest).toHaveText("+ New Test");
      await expect(builder.locator("#vb-actions #vb-new")).toHaveCount(0);
      await expect(builder.locator("#vb-new")).toHaveCount(1);
    }
    await checkHeader();
    visits.length = 0;
    page.on("request", req => {
      if (req.method() === "POST" && !req.url().endsWith("/suite-choices")) activity.push(new URL(req.url()).pathname);
    });

    await test.step("Start with the exact suite page and protected terminals", async () => {
      await click("New Test");
      await settings.getByLabel("Test name").fill("Browse packages");
      await settings.getByLabel("Description").fill("Review project settings");
      await click("Create test");
      await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
      await expect(builder.locator("#vb-title")).toHaveText("Browse packages");
      await expect(builder.locator("#vb-summary")).toContainText("Review project settings");
      await expect(captions).toHaveText(["Begin test", "Complete test"]);
      await expect(nodes.first()).toContainText(home);
      await nodes.first().press("Delete");
      await nodes.last().press("Control+c");
      await click("View");
      await expect(builder.getByRole("button", { name: "Paste", exact: true })).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(nodes).toHaveCount(2);
      await countEdges(1);
    });

    await test.step("Add four types and insert between connected nodes", async () => {
      await click("Add action");
      await openAdvanced(builder);
      await name.fill("Enter project name");
      await click("Add verification");
      await openAdvanced(builder);
      await name.fill("Check heading");
      await click("Insert before node 2");
      await click("Add reusable flow");
      await openAdvanced(builder);
      await name.fill("Choose environment");
      await click("Add page transition");
      await openAdvanced(builder);
      await name.fill("Open catalog");
      await expect(captions).toHaveText(["Begin test", "Enter project name", "Choose environment", "Check heading", "Open catalog", "Complete test"]);
      await countEdges(5);
      await click("Move earlier");
      await expect(captions.nth(3)).toHaveText("Open catalog");
      await click("Duplicate");
      await expect(captions.nth(4)).toHaveText("Open catalog");
      await openAdvanced(builder);
      await name.fill("Second transition");
      await expect(captions.nth(3)).toHaveText("Open catalog");
      await click("Undo");
      await expect(captions.nth(4)).toHaveText("Open catalog");
      await click("Undo");
      await expect(nodes).toHaveCount(6);
      await click("Redo");
      await expect(nodes).toHaveCount(7);
      page.once("dialog", dialog => dialog.accept());
      await click("Delete node");
      await countEdges(5);
    });

    await test.step("Shortcuts do not intercept text editing or share mutable copies", async () => {
      await nodes.nth(1).click();
      await openAdvanced(builder);
      await name.selectText();
      await name.press("Delete");
      await expect(name).toHaveValue("");
      await expect(nodes).toHaveCount(6);
      await name.press("Control+z");
      await expect(name).toHaveValue("Enter project name");
      await nodes.nth(1).press("Control+c");
      await page.keyboard.press("Control+v");
      await expect(nodes).toHaveCount(7);
      await expect(captions.nth(2)).toHaveText("Enter project name");
      await page.keyboard.press("Control+z");
      await expect(nodes).toHaveCount(6);
      await page.keyboard.press("Control+Shift+z");
      await expect(nodes).toHaveCount(7);
      page.once("dialog", dialog => dialog.dismiss());
      await nodes.nth(2).press("Delete");
      await expect(nodes).toHaveCount(7);
      page.once("dialog", dialog => dialog.accept());
      await nodes.nth(2).press("Delete");
      await expect(nodes).toHaveCount(6);
      await countEdges(5);
    });

    await test.step("Undo connection and layout edits independently from order", async () => {
      await nodes.nth(2).click();
      await click("Disconnect incoming arrow");
      await countEdges(4);
      await click("Undo");
      await countEdges(5);
      await click("Redo");
      await countEdges(4);
      await click("Reconnect");
      await countEdges(5);
      const card = nodes.nth(2);
      const initial = await card.evaluate(el => el.style.transform);
      await card.press("ArrowRight");
      const moved = await card.evaluate(el => el.style.transform);
      expect(moved).not.toBe(initial);
      await click("Auto layout");
      expect(await card.evaluate(el => el.style.transform)).toBe(initial);
      await click("Undo");
      expect(await card.evaluate(el => el.style.transform)).toBe(moved);
      await click("Undo");
      expect(await card.evaluate(el => el.style.transform)).toBe(initial);
      await expect(captions).toHaveText(["Begin test", "Enter project name", "Choose environment", "Open catalog", "Check heading", "Complete test"]);
    });

    await test.step("Cancel destructive changes, then start with fresh history", async () => {
      await click("Test details");
      await settings.getByLabel("Test name").fill("Renamed draft");
      await click("Apply changes");
      await expect(builder.locator("#vb-title")).toHaveText("Renamed draft");
      await click("Undo");
      await expect(builder.locator("#vb-title")).toHaveText("Browse packages");
      page.once("dialog", dialog => dialog.dismiss());
      await active.selectOption("");
      await expect(active).toHaveValue(suite);
      page.once("dialog", dialog => dialog.dismiss());
      await click("Clear canvas");
      await expect(nodes).toHaveCount(6);
      for (const [theme,width] of [["light",1280],["dark",1560]] as const) {
        await page.setViewportSize({width,height:1040});
        await page.locator("#appearance").selectOption(theme);
        await checkHeader();
        await expect(builder.locator("#vb-dirty")).toContainText("Unsaved");
        await builder.scrollIntoViewIfNeeded();
        if (process.env.GRAPHICAL_EVIDENCE) await page.screenshot({
          path:join(process.env.GRAPHICAL_EVIDENCE,"new-test-"+theme+".png")});
      }
      await newTest.click();
      await expect(settings.getByLabel("Test suite")).toHaveValue(suite);
      await settings.getByLabel("Test name").fill("Fresh test");
      page.once("dialog", dialog => dialog.dismiss());
      await click("Create test");
      await expect(settings).toBeVisible();
      await expect(builder.locator("#vb-title")).toHaveText("Browse packages");
      await expect(nodes).toHaveCount(6);
      await expect(active).toHaveValue(suite);
      page.once("dialog", dialog => dialog.accept());
      await click("Create test");
      await expect(nodes).toHaveCount(2);
      await checkHeader();
      await expect(active).toHaveValue(suite);
      await expect(builder.locator("#vb-title")).toHaveText("Fresh test");
      await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
      for (const key of ["undo", "redo", "paste"]) await expect(builder.locator("#vb-" + key)).toBeDisabled();
      expect(activity).toEqual([]);
      expect(visits).toEqual([]);
    });
  } finally {
    for (const server of [review, site]) {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
    await rm(root, { recursive: true, force: true });
  }
});
