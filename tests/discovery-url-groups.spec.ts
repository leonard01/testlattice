import {openDiscoverySuite} from "./open-discovery-suite.js";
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
    const suitePanel = page.getByRole("region", { name: "Test suite pages", exact: true });
    const notice = page.locator("#element-group-poc-notice");
    await expect(suitePanel).toBeVisible();
    await expect(btn("Scan a single page")).toBeVisible();
    await expect(btn("Back to suite pages")).toBeHidden();
    await page.getByText("Help with scanning and saving elements", {exact:true}).click();
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Experimental proof of concept. Element previews may be intermittent.");
    await expect(field("Page URL")).toBeHidden();
  }
  const selectPage = (name: string, path: string) => btn("Review " + name + " · " + target + path).click();
  const post = (api: string, data: object) => request.post(home + "/api/" + api, { data });
  try {
    await openGroups();
    await btn("Scan a single page").press("Enter");
    await expect(field("Page URL")).toBeFocused();
    await field("Page URL").fill(target + "/draft");
    await btn("Back to suite pages").click();
    await btn("Flows").click();
    await btn("Elements").click();
    await expect(page.getByRole("heading", { name: "Test suite pages", exact: true })).toBeVisible();
    await expect(field("Page URL")).toBeHidden();
    await btn("Scan a single page").click();
    await expect(field("Page URL")).toHaveValue(target + "/draft");
    await btn("Back to suite pages").press("Enter");
    await expect(page.locator("#discovery-open-suite")).toBeFocused();
    expect(reached).toEqual([]);
    await expect(page.locator(".discovery-scan-tools").getByLabel("Capture previews for this public or synthetic page")).toBeVisible();
    await btn("New suite").press("Enter");
    await expect(page.getByRole("dialog", { name: "New suite" })).toBeVisible();
    await expect(page.getByRole("dialog").getByLabel("Suite name",{exact:true})).toBeFocused();
    await page.getByRole("dialog").getByLabel("Suite name",{exact:true}).fill("Practice pages");
    await field("Page 1 label (optional)").fill("First");
    await field("Page 1 URL").fill(target + "/first");
    await btn("Add URL").click();
    const starts = page.getByRole("dialog").getByLabel("Starting page", { exact: true });
    await expect(starts.nth(0)).toBeChecked();
    await expect(starts.nth(1)).not.toBeChecked();
    await starts.nth(1).check();
    await field("Page 2 label (optional)").fill("Broken");
    await field("Page 2 URL").fill(home + "/broken#fragment");
    await btn("Create suite").click();
    await expect(page.getByRole("alert").filter({ hasText: "or a fragment." })).toBeVisible();
    await field("Page 2 URL").fill(target + "/broken");
    await page.getByText("Paste URLs", { exact: true }).click();
    await field("One URL per line").fill(target + "/last\n" + target + "/remove-me");
    await btn("Add pasted URLs").click();
    await expect(starts.nth(2)).not.toBeChecked();
    await expect(starts.nth(3)).not.toBeChecked();
    await btn("Remove page 4").click();
    await field("Page 3 label (optional)").fill("Last");
    await btn("Create suite").click();
    await expect(page.getByText("Suite pages saved.", { exact: true })).toBeVisible();
    const list = await (await post("discovery-url-groups/list", {})).json();
    const { id: groupId } = list.groups[0];
    expect((await post("discovery-url-groups/save", { expectedRevision: 0, name: "Stale", pages: [{ url: target + "/first" }] })).status()).toBe(409);
    expect((await post("discovery-url-groups/scan", { groupId, url: target + "/unlisted" })).status()).toBe(400);
    expect((await post("discovery-url-groups/save", { expectedRevision: list.revision, name: "Invalid",
      pages: [{ url: target + "/first" }, { url: home + "/" }] })).status()).toBe(400);

    await btn("Scan pages").click();
    await expect(page.getByText("2 of 3 scanned · 1 failed", { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(reached).toEqual(["/first", "/broken", "/last"]);
    await expect(page.locator("#element-group-results tr").filter({hasText:"Blocked"}).getByText("0",{exact:true}).first()).toBeVisible();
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
    await btn("Scan a single page").click();
    await expect(field("Page URL")).toBeVisible();
    await expect(btn("Scan pages")).toBeHidden();
    await btn("Back to suite pages").click();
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

    await btn("Manage pages").click();
    await field("Page 1 label (optional)").fill("First updated");
    await btn("Save pages").click();
    await expect(page.locator("#workspace-suite").locator("option:checked")).toContainText("Practice pages");
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/last");
    await page.setViewportSize({ width: 390, height: 844 });
    await field("Appearance").selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(btn("Rescan page")).toBeVisible();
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
    await openDiscoverySuite(page, groupId);
    await selectPage("Last", "/last");
    await expect(found.getByRole("row", { name: /Save item Visible text/ })).toBeVisible();
    await expect(page.getByText(/This observation is read-only/)).toBeVisible();
    expect(reached).toEqual(["/first", "/broken", "/last"]);
    await btn("Rescan page").click();
    await expect(found.getByRole("checkbox", { name: "Select button4", exact: true })).toBeEnabled({ timeout: 15_000 });
    expect(reached).toEqual(["/first", "/broken", "/last", "/last"]);

    const firstStarted = new Promise<void>(resolve => { enter = resolve; });
    const finalScan = page.waitForResponse(response => response.url().endsWith("/api/discovery-url-groups/scan") &&
      response.request().postDataJSON().url === target + "/first");
    await btn("Scan pages").click();
    await firstStarted;
    await expect(page.getByText(/Scanning 1 of 3 · First/)).toBeVisible();
    await btn("Cancel remaining scans").click();
    release?.();
    expect((await finalScan).ok()).toBe(true);
    await expect(page.getByText("Remaining scans cancelled.", { exact: true })).toBeVisible();
    expect(reached).toEqual(["/first", "/broken", "/last", "/last", "/first"]);

    await btn("Manage pages").click();
    await expect(btn("Delete group")).toHaveCount(0);
    expect((await recall("/first")).elements).toHaveLength(4);
  } finally { release?.(); await Promise.all([close(review), close(fixture)]); await rm(root, { recursive: true, force: true }); }
});

test("URL membership edits preserve active reviews, release removed scan slots and scan only added URLs", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const visits: string[] = [];
  const fixture = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    res.end('<!doctype html><a href="/register">Register</a><button id="save">Save item</button>');
  });
  const target = await listen(fixture);
  const root = await mkdtemp(join(tmpdir(), "url-group-membership-"));
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected AI call"); });
  const home = await listen(review);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const reviewPage = (path: string) => button("Review " + target + path);
  const scanResponse = (path: string) => page.waitForResponse(response =>
    response.url().endsWith("/api/discovery-url-groups/scan") && response.request().postDataJSON().url === target + path);
  const confirmNew = field("I confirm each selected control is new");
  const add = () => button("Add page").click();
  const remove = async (position: number) => {
    await button("Manage pages").click();
    await expect(button("Remove page " + position)).toBeDisabled();
    await button("Cancel").click();
    const catalogue = await (await request.post(home + "/api/discovery-url-groups/list", {data:{}})).json();
    const record = catalogue.groups[0];
    const result = await request.post(home + "/api/discovery-url-groups/save", {data:{expectedRevision:catalogue.revision, groupId:record.id, name:record.name, pages:record.pages.filter((_:unknown,i:number)=>i!==position-1).map(({url}:{url:string})=>({url}))}});
    expect(result.status()).toBe(409);
    const before = await page.locator("#element-group-results button").count();
    await page.locator("#element-group-results button").nth(position-1).click();
    await page.locator("#detach-page").click();
    await page.locator("#delete-dialog-confirm").click();
    await expect(page.locator("#element-group-results button")).toHaveCount(before - 1);
    await reviewPage("/second").click();
  };
  try {
    const originalPages = ["/first", "/second", "/third", "/fourth"];
    const seeded = await request.post(home + "/api/discovery-url-groups/save", { data: {
      name: "Existing group", expectedRevision: 0, pages: originalPages.map(path => ({ url: target + path })),
    } });
    expect(seeded.ok()).toBe(true);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.goto(home);
    await button("Discovery").click();
    await openDiscoverySuite(page, (await seeded.json()).savedGroupId);
    const groupScans = originalPages.map(scanResponse);
    await button("Scan pages").click();
    expect((await Promise.all(groupScans)).every(response => response.ok())).toBe(true);
    await expect(page.getByText("4 of 4 scanned")).toBeVisible();
    await reviewPage("/first").click();
    const description = page.getByRole("row", { name: /Register/ }).locator(".discovery-description-text");
    await expect(description).toBeVisible();
    expect(await description.evaluate(node => {
      const range = document.createRange();
      range.selectNode(node.firstChild!);
      return range.getClientRects().length;
    })).toBe(1);
    const suggestion = page.getByRole("row", { name: /Register/ }).getByRole("button", { name: "Use suggested name", exact: true });
    expect.soft((await suggestion.boundingBox())!.y).toBeGreaterThanOrEqual((await description.boundingBox())!.y + (await description.boundingBox())!.height);
    await suggestion.press("Enter");
    await expect(field("Rename link1")).toHaveValue("Register");
    await field("Select Register").check();
    await button("Save selected elements").click();
    await expect(page.getByText("Saved as Register", { exact: true })).toBeVisible();

    await add();
    const dialog = page.getByRole("dialog", { name: "Add suite pages" });
    await expect(field("Page 1 URL")).toBeFocused();
    await expect(field("Scan newly added URLs immediately")).not.toBeChecked();
    await field("Page 1 URL").fill(target + "/first");
    await button("Add to suite").click();
    await expect(dialog.getByRole("alert")).toContainText("This URL is already in the suite");
    await expect(field("Page 1 URL")).toHaveValue(target + "/first");
    await field("Page 1 URL").fill("not an HTTP URL");
    await button("Add to suite").click();
    await expect(dialog.getByRole("alert")).toContainText("Enter an HTTP or HTTPS page URL");
    await button("Cancel").click();
    await expect(page.getByRole("heading", { name: "Suite pages",exact:true })).toBeVisible();
    expect(visits).toEqual(originalPages);

    await add();
    await dialog.getByText("Paste URLs", { exact: true }).click();
    await field("One URL per line").fill(target + "/cart");
    await button("Add pasted URLs").click();
    await button("Add to suite").click();
    await expect(reviewPage("/cart").locator("xpath=ancestor::tr")).toContainText("Not scanned");
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/cart");
    expect(visits).toEqual(originalPages);
    await reviewPage("/cart").click();
    const cartScan = scanResponse("/cart");
    await button("Scan selected URL").click();
    expect((await cartScan).ok()).toBe(true);
    await expect(field("Select button1")).toBeEnabled();
    expect(visits).toEqual([...originalPages, "/cart"]);

    await reviewPage("/second").click();
    await field("Rename button1").fill("Second page draft");
    await field("Rename button1").press("Tab");
    await field("Select Second page draft").check();
    await remove(1);
    await add();
    await field("Page 1 URL").fill(target + "/new");
    await field("Scan newly added URLs immediately").check();
    const newScan = scanResponse("/new");
    await button("Add and scan").click();
    expect((await newScan).ok()).toBe(true);
    await expect(page.getByText("Pages added to this suite.", {exact:true})).toBeVisible();
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/second");
    await expect(field("Select Second page draft")).toBeChecked();
    await button("Save selected elements").click();
    await expect(page.getByText("Saved as Second page draft", { exact: true })).toBeVisible();
    expect(visits).toEqual([...originalPages, "/cart", "/new"]);
    await reviewPage("/new").click();
    await expect(field("Select button1")).toBeEnabled();
    await remove(5);
    await expect(page.locator("#element-group-page-url")).toHaveText(target + "/second");

    await page.locator("#retained-pages").click();
    await page.locator("#retained-list p").filter({hasText:"/first"}).getByText("Restore page").click();
    await page.locator("#delete-dialog-confirm").click();
    await expect(reviewPage("/first").locator("xpath=ancestor::tr")).toContainText("Scanned");
    await reviewPage("/first").click();
    await page.locator("#inventory-saved").click();
    await expect(page.getByRole("table", { name: "Saved elements" })).toContainText("Register");
    await page.locator("#inventory-found").click();
    await expect(field("Select button1")).toBeDisabled();
    expect(visits).toEqual([...originalPages, "/cart", "/new"]);
    const firstScan = scanResponse("/first");
    await button("Rescan page").click();
    expect((await firstScan).ok()).toBe(true);
    await field("Select button1").check();
    await confirmNew.check();
    await button("Save selected elements").click();
    await expect(page.getByText("Saved as button1", { exact: true })).toBeVisible();
    expect(visits).toEqual([...originalPages, "/cart", "/new", "/first"]);
  } finally { await Promise.all([close(review), close(fixture)]); await rm(root, { recursive: true, force: true }); }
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
    await button("Filters").click();
    await field("Element type").selectOption("button");
    await field("Visibility").selectOption("true");
    await field("Availability").selectOption("true");
    await field("Saved status").selectOption("available");
    await button("Done").click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Archive note");
    await field("Rename button53").fill("Reviewed archive");
    await field("Search found elements").fill("Reviewed archive");
    await field("Select Reviewed archive").check();
    await page.locator("#element-filter-toggle").click();
    await field("Visibility").selectOption("false");
    await button("Done").click();
    await expect(page.getByText("No found elements match these filters.", { exact: true })).toBeVisible();
    await expect(page.getByText(/1 selected across all pages.*1 outside this view/)).toBeVisible();
    await expect(button("Save selected elements")).toBeEnabled();
    await button("Clear filters").press("Enter");
    await expect(field("Search found elements")).toBeFocused();
    await page.locator("#element-filter-toggle").click();
    await field("Visibility").selectOption("false");
    await field("Availability").selectOption("false");
    await button("Done").click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Hidden");
    await button("Clear filters").click();
    await field("Search found elements").fill("control 25");
    await button("Add all on current page").click();
    await button("Save selected elements").click();
    await expect(page.getByText("Saved 2 elements.", { exact: true })).toBeVisible();
    await button("Clear filters").click();
    await page.locator("#element-filter-toggle").click();
    await field("Saved status").selectOption("saved");
    await button("Done").click();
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
