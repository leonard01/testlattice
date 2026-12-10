import { expect, test } from "@playwright/test";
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

test("URL Groups integrate page review and preserve per-page drafts across repeated saves", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const reached: string[] = [];
  let enter: (() => void) | undefined, release: (() => void) | undefined;
  const fixture = createServer(async (req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    reached.push(req.url!);
    if (enter) { enter(); enter = undefined; await new Promise<void>(resolve => { release = resolve; }); }
    if (req.url === "/broken") { res.writeHead(503).end("Unavailable"); return; }
    res.end("<button id=save>Save item</button><label>Notes<input id=notes></label>" +
      Array.from({ length: 10 }, (_, index) => "<button id=control-" + index + ">Control " + (index + 1) + "</button>").join(""));
  });
  const target = await listen(fixture);
  const root = await mkdtemp(join(tmpdir(), "url-groups-"));
  const serve = () => createReviewServer(root, browser, async () => { throw Error("Unexpected AI call"); });
  let review = await serve();
  let home = await listen(review);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  async function openGroups() {
    await page.goto(home);
    await btn("Discovery").click();
    await btn("URL Groups").click();
    await expect(btn("URL Groups")).toHaveAttribute("aria-pressed", "true");
    await expect(field("Page URL")).toBeHidden();
  }
  const selectPage = (name: string, path: string) => btn("Review " + name + " · " + target + path).click();
  const post = (api: string, data: object) => request.post(home + "/api/" + api, { data });
  try {
    await openGroups();
    await btn("New group").press("Enter");
    await expect(page.getByRole("dialog", { name: "New URL group" })).toBeVisible();
    await expect(field("Group name")).toBeFocused();
    await field("Group name").fill("Practice pages");
    await field("Page 1 label (optional)").fill("First");
    await field("Page 1 URL").fill(target + "/first");
    await btn("Add URL").click();
    await field("Page 2 label (optional)").fill("Broken");
    await field("Page 2 URL").fill(home + "/broken");
    await btn("Save group").click();
    await expect(page.getByRole("alert").filter({ hasText: "five distinct HTTP" })).toBeVisible();
    await field("Page 2 URL").fill(target + "/broken");
    await page.getByText("Paste URLs", { exact: true }).click();
    await field("One URL per line").fill(target + "/last\n" + target + "/remove-me");
    await btn("Add pasted URLs").click();
    await btn("Remove page 4").click();
    await field("Page 3 label (optional)").fill("Last");
    await btn("Save group").click();
    await expect(page.getByText("URL group saved.", { exact: true })).toBeVisible();
    const list = await (await post("discovery-url-groups/list", {})).json();
    const { id: groupId } = list.groups[0];
    expect((await post("discovery-url-groups/save", { expectedRevision: 0, name: "Stale", pages: [{ url: target + "/first" }] })).status()).toBe(409);
    expect((await post("discovery-url-groups/scan", { groupId, url: target + "/unlisted" })).status()).toBe(400);
    expect((await post("discovery-url-groups/save", { expectedRevision: list.revision, name: "Invalid",
      pages: [{ url: target + "/first" }, { url: home + "/" }] })).status()).toBe(400);

    await btn("Scan all pages").click();
    await expect(page.getByText("Scan complete. Choose a page to review its elements.", { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(reached).toEqual(["/first", "/broken", "/last"]);
    await expect(page.getByText(/Blocked · 0 found/)).toBeVisible();
    await selectPage("First", "/first");
    const found = page.getByRole("table", { name: "Discovered elements", exact: true });
    await found.getByRole("checkbox", { name: "Select button1", exact: true }).check();
    await field("Rename button1").fill("Save from First");
    await field("Search found elements").fill("Save from First");
    await expect(page.getByText("Showing 1 of 12 elements", { exact: true })).toBeVisible();
    await field("Results per page").selectOption("25");
    await selectPage("Last", "/last");
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/last");
    await expect(page.getByRole("heading", { name: "Last", exact: true })).toBeFocused();
    await expect(field("Search found elements")).toHaveValue("");
    await expect(field("Results per page")).toHaveValue("10");
    await expect(found.getByRole("checkbox", { name: "Select button1", exact: true })).not.toBeChecked();
    await selectPage("First", "/first");
    await expect(field("Rename Save from First")).toHaveValue("Save from First");
    await expect(field("Search found elements")).toHaveValue("Save from First");
    await expect(field("Results per page")).toHaveValue("25");
    await btn("Clear filters").click();
    await field("Results per page").selectOption("10");
    await expect(found.getByRole("checkbox", { name: "Select Save from First", exact: true })).toBeChecked();
    await btn("Single page").click();
    await expect(field("Page URL")).toBeVisible();
    await expect(btn("Scan all pages")).toBeHidden();
    await btn("URL Groups").click();
    await expect(found.getByRole("checkbox", { name: "Select Save from First", exact: true })).toBeChecked();
    await expect(page.getByText("1 selected on First", { exact: true })).toBeVisible();
    await btn("Save selected elements").click();
    await expect(page.getByText("Saved 1 element.", { exact: true })).toBeVisible();
    const recall = (path: string) => post("discovery-elements/recall", { url: target + path }).then(res => res.json());
    expect((await recall("/first")).elements.map((item: { name: string }) => item.name)).toEqual(["Save from First"]);
    expect((await recall("/last")).elements).toEqual([]);
    const confirmNew = field("I confirm each selected control is new");
    async function saveBatch(selection: string, confirm: boolean) {
      await found.getByRole("checkbox", { name: "Select " + selection, exact: true }).check();
      if (confirm) {
        await expect(btn("Save selected elements")).toBeDisabled();
        await confirmNew.check();
      }
      await btn("Save selected elements").click();
      await expect(found.getByText("Saved as " + selection, { exact: true })).toBeVisible();
    }
    await saveBatch("textbox1", true);
    const now = Date.now;
    Date.now = () => now() + 16 * 60_000;
    try {
      await selectPage("Last", "/last");
      await selectPage("First", "/first");
      await btn("Next found page").click();
      await saveBatch("button10", true);
    } finally { Date.now = now; }
    await selectPage("Last", "/last");
    await saveBatch("button1", false);
    await selectPage("First", "/first");
    await saveBatch("button2", true);
    await selectPage("Last", "/last");
    await saveBatch("textbox1", true);
    expect((await recall("/first")).elements.map((item: { name: string }) => item.name).sort()).toEqual(["Save from First", "button10", "button2", "textbox1"]);
    expect((await recall("/last")).elements.map((item: { name: string }) => item.name).sort()).toEqual(["button1", "textbox1"]);
    expect(reached).toEqual(["/first", "/broken", "/last"]);

    const lastCatalogue = await recall("/last");
    const external = await post("discovery-elements/rename", { url: target + "/last",
      id: lastCatalogue.elements.find((element: { name: string }) => element.name === "button1").id,
      expectedRevision: lastCatalogue.revision, name: "Changed outside this page" });
    expect(external.ok()).toBe(true);
    await found.getByRole("checkbox", { name: "Select button2", exact: true }).check();
    await confirmNew.check();
    await btn("Save selected elements").click();
    await expect(page.getByText("Saved elements changed. Recall them before trying again.", { exact: true })).toBeVisible();
    expect((await recall("/last")).elements).toHaveLength(2);
    await btn("Recall saved elements for this page").click();
    await expect(page.getByText("Saved elements recalled. Review the selected controls before saving again.", { exact: true })).toBeVisible();
    await expect(confirmNew).not.toBeChecked();
    await expect(found.getByRole("checkbox", { name: "Select button2", exact: true })).toBeChecked();
    await expect(found.getByText("Saved as Changed outside this page", { exact: true })).toBeVisible();
    await confirmNew.check();
    await btn("Save selected elements").click();
    await expect(found.getByText("Saved as button2", { exact: true })).toBeVisible();
    const updatedCatalogue = await recall("/last");
    const removed = await post("discovery-elements/remove", { url: target + "/last",
      id: lastCatalogue.elements.find((element: { name: string }) => element.name === "button1").id,
      expectedRevision: updatedCatalogue.revision, confirmed: true });
    expect(removed.ok()).toBe(true);
    const draftName = found.getByRole("textbox", { name: "Rename button3", exact: true });
    await draftName.fill("Keep this draft");
    await draftName.press("Tab");
    await found.getByRole("checkbox", { name: "Select Keep this draft", exact: true }).check();
    await confirmNew.check();
    await btn("Save selected elements").click();
    await expect(page.getByText("Saved elements changed. Recall them before trying again.", { exact: true })).toBeVisible();
    await btn("Recall saved elements for this page").click();
    await selectPage("First", "/first");
    await selectPage("Last", "/last");
    const draft = found.getByRole("checkbox", { name: "Select Keep this draft", exact: true });
    await expect(draft).toBeEnabled();
    await expect(draft).toBeChecked();
    await confirmNew.check();
    await btn("Save selected elements").click();
    await expect(found.getByText("Saved as Keep this draft", { exact: true })).toBeVisible();
    expect((await recall("/last")).elements.map((element: {name: string}) => element.name).sort()).toEqual(["Keep this draft", "button2", "textbox1"]);
    expect(reached).toEqual(["/first", "/broken", "/last"]);

    await btn("Edit group").click();
    await field("Group name").fill("Renamed practice pages");
    await btn("Save group").click();
    await expect(field("Saved URL group").locator("option:checked")).toHaveText("Renamed practice pages");
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/last");
    await page.setViewportSize({ width: 390, height: 844 });
    await field("Appearance").selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(btn("Rescan selected page")).toBeVisible();
    await btn("Flows").click();
    await btn("Elements").click();
    await expect(btn("Save selected elements")).toBeHidden();
    await selectPage("Last", "/last");
    await expect(page.getByText(/This observation is read-only/)).toBeVisible();
    expect(reached).toEqual(["/first", "/broken", "/last"]);

    await close(review);
    review = await serve();
    home = await listen(review);
    await openGroups();
    await field("Saved URL group").selectOption({ label: "Renamed practice pages" });
    await selectPage("Last", "/last");
    await expect(found.getByRole("row", { name: /Save item Visible text/ })).toBeVisible();
    await expect(page.getByText(/This observation is read-only/)).toBeVisible();
    expect(reached).toEqual(["/first", "/broken", "/last"]);
    await btn("Rescan selected page").click();
    await expect(found.getByRole("checkbox", { name: "Select button4", exact: true })).toBeEnabled({ timeout: 15_000 });
    expect(reached).toEqual(["/first", "/broken", "/last", "/last"]);

    const firstStarted = new Promise<void>(resolve => { enter = resolve; });
    await btn("Scan all pages").click();
    await firstStarted;
    await expect(page.getByText("Scanning 1 of 3 · First", { exact: true })).toBeVisible();
    await btn("Cancel remaining scans").click();
    release?.();
    await expect(page.getByText("Remaining scans cancelled.", { exact: true })).toBeVisible();
    expect(reached).toEqual(["/first", "/broken", "/last", "/last", "/first"]);

    await btn("Edit group").click();
    page.once("dialog", dialog => dialog.accept());
    await btn("Delete group").click();
    await expect(page.getByText("URL group deleted.", { exact: true })).toBeVisible();
    expect((await recall("/first")).elements).toHaveLength(4);
  } finally { release?.(); await Promise.all([close(review), close(fixture)]); await rm(root, { recursive: true, force: true }); }
});

test("Found elements filters the entire inventory and saves only the selected identities", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const reached: string[] = [];
  const fixture = createServer((req, res) => {
    reached.push(req.url!);
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html>" + Array.from({ length: 52 }, (_, index) =>
      '<button id="control-' + index + '">Control ' + (index + 1) + "</button>").join("") +
      '<button id="archive" disabled>Archive note</button><button id="away" hidden>Hidden control</button><label>Notes<input id="note"></label>');
  });
  const target = await listen(fixture), root = await mkdtemp(join(tmpdir(), "found-filters-"));
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); });
  const home = await listen(review);
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const found = page.getByRole("table", { name: "Discovered elements", exact: true });
  const rows = found.locator("tbody tr");
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(home);
    await button("Discovery").click();
    await field("Page URL").fill(target);
    const scan = page.waitForResponse(response => response.url().endsWith("/api/discovery-elements/scan"));
    await button("Scan page").click();
    const observed = await (await scan).json();
    expect(observed.elements).toHaveLength(55);
    await expect(page.getByText("Showing 55 of 55 elements", { exact: true })).toBeVisible();
    for (const size of [10, 25, 50, 100]) {
      await field("Results per page").selectOption(String(size));
      await expect(rows).toHaveCount(Math.min(size, 55));
    }
    await field("Results per page").selectOption("10");
    await button("Next found page").click();
    await expect(found.getByRole("row").filter({ hasText: "Control 11" })).toBeVisible();
    await button("Previous found page").click();
    await expect(rows.first()).toContainText("Control 1");
    await field("Search found elements").fill("ARCHIVE");
    await field("Element type").selectOption("button");
    await field("Visibility").selectOption("true");
    await field("Availability").selectOption("true");
    await field("Saved status").selectOption("available");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Archive note");
    await field("Rename button53").fill("Reviewed archive");
    await field("Search found elements").fill("Reviewed archive");
    await field("Select Reviewed archive").check();
    await field("Visibility").selectOption("false");
    await expect(page.getByText("No found elements match these filters.", { exact: true })).toBeVisible();
    await expect(page.getByText(/1 selected across all pages.*1 outside this view/)).toBeVisible();
    await expect(button("Save selected elements")).toBeEnabled();
    await button("Clear filters").press("Enter");
    await expect(field("Search found elements")).toBeFocused();
    await field("Visibility").selectOption("false");
    await field("Availability").selectOption("false");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Hidden");
    await button("Clear filters").click();
    await field("Search found elements").fill("control 25");
    await button("Add all on current page").click();
    await button("Save selected elements").click();
    await expect(page.getByText("Saved 2 elements.", { exact: true })).toBeVisible();
    await button("Clear filters").click();
    await field("Saved status").selectOption("saved");
    await expect(rows).toHaveCount(2);
    const response = await request.post(home + "/api/discovery-elements/recall", { data: { url: target } });
    expect((await response.json()).elements.map((element: { name: string }) => element.name).sort()).toEqual(["Reviewed archive", "button25"]);
    expect(reached).toEqual(["/"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await Promise.all([close(fixture), close(review)]);
    await rm(root, { recursive: true, force: true });
  }
});
