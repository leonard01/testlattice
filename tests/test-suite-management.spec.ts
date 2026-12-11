import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createReviewServer } from "../src/review-server.js";
import { findSavedFile } from "../src/site-storage.js";

const origin = "http://127.0.0.1:3201";
const start = origin + "/two-page/start";
const details = origin + "/two-page/details";

async function openManagement(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Test Management", exact: true }).click();
  await expect(page.getByRole("button", { name: "New suite", exact: true })).toBeEnabled();
}

async function enterNewSuite(page: Page, name: string, website: string) {
  await page.getByRole("button", { name: "New suite", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New suite" });
  await dialog.getByLabel("Website URL").fill(website);
  await dialog.getByLabel("Suite name").fill(name);
  return dialog;
}

test("Test Management groups approved tests by named suite and preserves the saved definitions", async ({ page, browser, request }) => {
  const data = await mkdtemp(join(tmpdir(), "named-suite-management-"));
  const server = await createReviewServer(data, browser, async () => { throw new Error("Unexpected model call"); });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    const template = JSON.parse(await readFile("examples/add-task.json", "utf8"));
    const ids: string[] = [];
    for (const [title, baseURL] of [["Start case", start], ["Details case", details], ["Another website", "http://127.0.0.1:3203/"]]) {
      const saved = await request.post(url + "/api/save", { data: {
        definition: { ...template, title, id: title.toLowerCase().replaceAll(" ", "-") }, baseURL, testName: title,
      } });
      expect(saved.ok(), await saved.text()).toBe(true);
      ids.push((await saved.json()).id);
    }
    const files = await Promise.all(ids.map(id => findSavedFile(data, id)));
    const approved = await Promise.all(files.map(file => readFile(file, "utf8")));
    await openManagement(page, url);
    const selection = page.getByRole("listbox", { name: "Test suite", exact: true });
    const rows = page.getByRole("table", { name: "Saved tests and working drafts" }).locator("tbody tr");
    const create = await enterNewSuite(page, start, start);
    await create.getByRole("button", { name: "Create suite", exact: true }).click();
    await expect(create).toBeHidden();
    await expect(page.getByRole("heading", { name: start, exact: true })).toBeVisible();
    const namedId = await selection.inputValue();
    await expect(rows).toHaveCount(0);
    for (const title of ["Details case", "Start case"]) {
      await page.getByRole("button", { name: "Add existing test", exact: true }).click();
      const add = page.getByRole("dialog", { name: "Add existing test" });
      const candidates = add.getByLabel("Approved test", { exact: true });
      await expect(candidates.locator("option").filter({ hasText: "Another website" })).toHaveCount(0);
      const value = await candidates.locator("option").filter({ hasText: title }).getAttribute("value");
      await candidates.selectOption(value!);
      await add.getByRole("button", { name: "Add to suite", exact: true }).click();
      await expect(add).toBeHidden();
    }
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "Details case" })).toContainText(details);
    await expect(rows.filter({ hasText: "Start case" })).toContainText(start);
    await expect(selection.locator('option[value="default:' + origin + '"]')).toHaveCount(0);
    const blocked = await request.post(url + "/api/delete-site", { data: { siteUrl: origin, confirmed: true } });
    expect(blocked.status()).toBe(409);
    expect(await Promise.all(files.map(file => readFile(file, "utf8")))).toEqual(approved);

    await page.getByRole("button", { name: "Rename suite", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename suite" });
    await rename.getByLabel("Suite name").fill("Journey smoke");
    await rename.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Journey smoke", exact: true })).toBeVisible();
    await expect(selection).toHaveValue(namedId);
    await page.setViewportSize({ width: 390, height: 850 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByRole("button", { name: "Move Details case", exact: true }).click();
    const move = page.getByRole("dialog", { name: "Move test" });
    await move.getByLabel("Destination suite").selectOption("default");
    await move.getByRole("button", { name: "Move test", exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Start case");
    await selection.selectOption("default:" + origin);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Details case");

    await selection.selectOption(namedId);
    const deleteButton = page.getByRole("button", { name: "Delete suite", exact: true });
    await deleteButton.click();
    const deletion = page.getByRole("dialog", { name: "Delete suite" });
    await expect(deletion).toContainText("1 approved test will return");
    await expect(deletion.getByRole("button", {name: "Cancel", exact: true})).toBeFocused();
    await deletion.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(deletion).toBeHidden();
    await expect(selection).toHaveValue(namedId);
    await deleteButton.click();
    await deletion.getByRole("button", { name: "Delete suite", exact: true }).click();
    await expect(deletion).toBeHidden();
    await expect(selection.locator("option").filter({ hasText: "Journey smoke" })).toHaveCount(0);
    await selection.selectOption("default:" + origin);
    await expect(rows).toHaveCount(2);
    expect(await Promise.all(files.map(file => readFile(file, "utf8")))).toEqual(approved);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(data, { recursive: true, force: true });
  }
});

test("a suite edit uses the revision from when its dialog opened and requires explicit retry", async ({ page, context, browser, request }) => {
  const data = await mkdtemp(join(tmpdir(), "named-suite-revision-"));
  const server = await createReviewServer(data, browser, async () => { throw new Error("Unexpected model call"); });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const other = await context.newPage();
  try {
    await Promise.all([openManagement(page, url), openManagement(other, url)]);
    const original = await enterNewSuite(page, "First tab", origin);
    const competing = await enterNewSuite(other, "Second tab", origin);
    await competing.getByRole("button", { name: "Create suite", exact: true }).click();
    await expect(competing).toBeHidden();
    await original.getByRole("button", { name: "Create suite", exact: true }).click();
    await expect(original.getByRole("alert")).toHaveText("Suites changed. Review the updated details and submit again.");
    await expect(original.getByLabel("Suite name")).toHaveValue("First tab");
    const list = async () => (await (await request.get(url + "/api/test-suites")).json()).suites
      .map((suite: { name: string }) => suite.name);
    expect(await list()).toEqual(["Second tab"]);
    await original.getByRole("button", { name: "Create suite", exact: true }).click();
    await expect(original).toBeHidden();
    expect(await list()).toEqual(["First tab", "Second tab"]);
    await openManagement(other, url);
    await expect(other.getByRole("listbox", { name: "Test suite", exact: true }).locator("option").filter({ hasText: "First tab" })).toHaveCount(1);
  } finally {
    await other.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(data, { recursive: true, force: true });
  }
});


test("a pending Run Tests refresh preserves the suite and test chosen while it loads", async ({ page, browser, request }) => {
  const data = await mkdtemp(join(tmpdir(), "suite-pending-refresh-"));
  const server = await createReviewServer(data, browser, async () => { throw new Error("Unexpected model call"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const fixture = JSON.parse(await readFile("examples/add-task.json", "utf8"));
    const saved = await request.post(url + "/api/save", { data: { definition: fixture, baseURL: start, testName: "Pending refresh" } });
    expect(saved.ok()).toBe(true);
    const id = (await saved.json()).id as string;
    await page.goto(url);
    const selector = page.locator("#suite-site");
    await expect(selector.locator("option[value=" + JSON.stringify(origin) + "]")).toHaveCount(1);
    let requested!: () => void;
    const entered = new Promise<void>(resolve => { requested = resolve; });
    await page.route("**/api/tests", async route => {
      requested();
      await held;
      await route.continue();
    }, { times: 1 });
    await page.getByRole("button", { name: "Run Tests", exact: true }).click();
    await entered;
    await selector.selectOption(origin);
    const tests = page.locator("#approved-tests");
    await tests.selectOption(id);
    const original = await tests.locator("option[value=" + JSON.stringify(id) + "]").elementHandle();
    release();
    await expect.poll(() => original!.evaluate(option => option.isConnected)).toBe(false);
    await expect(selector).toHaveValue(origin);
    await expect(tests).toHaveValue(id);
    await expect(page.getByLabel("Execution URL", { exact: true })).toHaveValue(start);
  } finally {
    release();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(data, { recursive: true, force: true });
  }
});
