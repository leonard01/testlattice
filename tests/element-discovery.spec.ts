import { expect, test, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function scanFromWorkspace(page: Page) {
  const response = page.waitForResponse(result => result.url() === new URL("/api/discovery-elements/scan", page.url()).href);
  await page.getByRole("button", { name: "Scan page" }).click();
  expect((await response).ok()).toBe(true);
}

test("scan one rendered page for editable sequential element names and transient locators @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "element-discovery-"));
  const visited: string[] = [];
  const app = createServer((req, res) => {
    visited.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><h1>Passive heading</h1><p tabindex="0">Passive paragraph</p><output>Passive status</output>
      <details><summary>Toggle</summary><p>Hidden paragraph</p></details>
      <button onclick="fetch('/clicked')">Repeated label</button><button disabled>Repeated label</button>
      <p role="button" hidden>Interactive semantics</p><a href="/linked">Follow</a>
      <input id="private-email-marker" type="email" value="private-field-marker"><textarea readonly>Private textarea marker</textarea>
      <select><option>Private option marker</option></select><input type="checkbox"><input type="radio">
      <input type="file"><input type="range"><input type="date"><input type="hidden">
      <script>document.body.append(document.createElement('button'));</script>`);
  });
  let providerCalls = 0;
  const review = await createReviewServer(root, browser, async () => { providerCalls++; throw Error("Unexpected model call"); }, undefined, false);
  try {
    const origin = await listen(app);
    const reviewURL = await listen(review);
    const scan = (url: string) => request.post(`${reviewURL}/api/discovery-elements/scan`, { data: { url } });
    const response = await scan(origin);
    expect(response.status()).toBe(200);
    const raw = await response.text();
    const report = JSON.parse(raw);
    const expected = ["disclosure1", "button1", "button2", "button3", "link1", "textbox1", "textbox2", "dropdown1", "checkbox1", "radio1", "file1", "slider1", "date1", "button4"];
    expect(report.elements.map((element: { name: string }) => element.name)).toEqual(expected);
    expect(report.status).toBe("observed");
    const ids = report.elements.map((element: { id: string }) => element.id);
    expect(new Set(ids).size).toBe(expected.length);
    for (const text of ["Passive heading", "Repeated label", "private-email-marker", "private-field-marker", "Private textarea marker", "Private option marker"]) expect(raw).not.toContain(text);
    expect(visited).not.toContain("GET /linked");
    expect(visited).not.toContain("GET /clicked");

    await page.goto(origin);
    for (const element of report.elements) {
      expect(element.locator).toMatchObject({ strategy: "css", matches: 1 });
    }
    const selectors: string[] = report.elements.map((element: { locator: { selector: string } }) => element.locator.selector);
    const counts = await page.evaluate(locators => locators.map(selector => document.querySelectorAll(selector).length), selectors);
    expect(counts).toEqual(expected.map(() => 1));
    await expect(page.locator(report.elements[1].locator.selector)).toHaveText("Repeated label");
    await expect(page.locator(report.elements[2].locator.selector)).toBeDisabled();
    await expect(page.locator(report.elements.at(-1).locator.selector)).toHaveText("");
    expect(report.elements.find((element: { name: string }) => element.name === "textbox2")).toMatchObject({ readOnly: true });
    expect(report.elements.find((element: { name: string }) => element.name === "button3")).toMatchObject({ visible: false });
    expect(report.elements.find((element: { name: string }) => element.name === "dropdown1")).toMatchObject({ actions: ["Select option"] });

    await page.goto(reviewURL);
    await expect(page.getByRole("button", { name: "Open guided browser" })).toBeHidden();
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    const url = page.getByLabel("Page URL", { exact: true });
    const table = page.getByRole("table", { name: "Discovered elements" });
    await url.fill(origin);
    await scanFromWorkspace(page);
    const names = table.getByRole("textbox");
    await expect(names).toHaveCount(10);
    await page.getByRole("button", { name: "Next found page" }).click();
    await expect(names).toHaveCount(expected.length - 10);
    await expect(names.last()).toHaveValue("button4");
    await page.getByRole("button", { name: "Previous found page" }).click();
    const row = table.getByRole("row").nth(2);
    const firstButton = row.getByRole("textbox");
    const id = await row.getAttribute("data-element-id");
    expect(id).toBeTruthy();
    await firstButton.fill("Primary control");
    await expect(firstButton).toHaveValue("Primary control");
    await expect(row).toHaveAttribute("data-element-id", id!);
    await expect(row).toContainText("Click");
    await expect(table).toContainText("Disabled");
    await expect(table).toContainText("Read-only");
    await expect(table).toContainText("Hidden");
    await expect(page.getByRole("button", { name: "Add flow" })).toBeHidden();

    await scanFromWorkspace(page);
    await expect(firstButton).toHaveValue("button1");
    await expect(row).not.toHaveAttribute("data-element-id", id!);
    for (const path of ["/api/discovery-flows/read", "/api/discovery-credentials/status", "/api/discovery-auth/prepare", "/api/discover-application",
      "/api/discover-pages", "/api/guided-discovery/start", "/api/discovery-knowledge", "/api/discovery-knowledge/names"]) {
      expect((await request.post(reviewURL + path, { data: {} })).status(), path).toBe(503);
    }
    expect((await scan("file:///etc/passwd")).status()).toBe(400);
    expect(await readdir(root)).toEqual(["discovery-scan-history.json"]);
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(app);
    await rm(root, { force: true, recursive: true });
  }
});

test("the scanner reports partial coverage and clears found results after an HTTP error @sanity", async ({ page, browser }) => {
  const root = await mkdtemp(join(tmpdir(), "element-discovery-scan-errors-"));
  const fixture = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/partial") return response.end('<button>Local</button><iframe srcdoc="<button>Frame</button>"></iframe>');
    return response.writeHead(404).end("<button>Not a result</button>");
  });
  const review = await createReviewServer(root, browser);
  try {
    const origin = await listen(fixture), reviewURL = await listen(review);
    await page.goto(reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    const scan = async (path: string) => {
      await page.getByLabel("Page URL", { exact: true }).fill(origin + path);
      await scanFromWorkspace(page);
    };
    const table = page.getByRole("table", { name: "Discovered elements" });
    const status = page.locator("#element-scan-status");
    await scan("/partial");
    await expect(status).toContainText("Child frames are not traversed");
    await expect(table.getByRole("textbox")).toHaveCount(1);
    await scan("/missing");
    await expect(status).toContainText("HTTP error");
    await expect(status).not.toContainText("No standard interactive elements found");
    await expect(table).toBeHidden();
    expect(await readdir(root)).toEqual(["discovery-scan-history.json"]);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("23 discovered controls paginate 10, 10 and 3 and retain a rename @sanity", async ({ page, browser }) => {
  const root = await mkdtemp(join(tmpdir(), "element-discovery-pages-"));
  const fixture = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, browser);
  try {
    const origin = await listen(fixture);
    await page.goto(await listen(review));
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(origin);
    await scanFromWorkspace(page);
    const names = page.getByRole("table", { name: "Discovered elements" }).getByRole("textbox");
    const next = page.getByRole("button", { name: "Next found page" });
    const previous = page.getByRole("button", { name: "Previous found page" });
    await expect(page.locator("#element-scan-range")).toHaveText("1–10 of 23");
    await expect(names).toHaveCount(10);
    await expect(previous).toBeDisabled();
    await names.first().fill("Renamed first control");
    await next.click();
    await expect(page.locator("#element-scan-range")).toHaveText("11–20 of 23");
    await expect(names).toHaveCount(10);
    await expect(names.first()).toHaveValue("button11");
    await next.click();
    await expect(page.locator("#element-scan-range")).toHaveText("21–23 of 23");
    await expect(names).toHaveCount(3);
    await expect(next).toBeDisabled();
    await previous.click();
    await previous.click();
    await expect(names.first()).toHaveValue("Renamed first control");
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("save across found pages, recall offline after restart, and review additions on rediscovery @sanity", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const root = await mkdtemp(join(tmpdir(), "element-discovery-saved-"));
  let variant: "original" | "append" | "remove" | "failed" = "original";
  const fixture = createDiscoveryElementsFixture(() => variant);
  let siteRequests = 0, providerCalls = 0;
  fixture.on("request", () => { siteRequests++; });
  const createReview = () => createReviewServer(root, browser, async () => { providerCalls++; throw Error("Unexpected model call"); });
  let review = await createReview();
  try {
    const address = (await listen(fixture)) + "/";
    const url = page.getByLabel("Page URL", { exact: true });
    const recall = page.getByRole("button", { name: "Recall saved elements" });
    const save = page.getByRole("button", { name: "Save selected elements" });
    const nextFound = page.getByRole("button", { name: "Next found page" });
    const previousFound = page.getByRole("button", { name: "Previous found page" });
    const nextSaved = page.getByRole("button", { name: "Next saved page" });
    const previousSaved = page.getByRole("button", { name: "Previous saved page" });
    const found = page.getByRole("table", { name: "Discovered elements" });
    const saved = page.getByRole("table", { name: "Saved elements" });
    const savedRows = saved.locator("tbody tr");
    const scanRange = page.locator("#element-scan-range");
    const savedRange = page.locator("#element-saved-range");
    const savedStatus = page.locator("#element-saved-status");
    const saveStatus = page.locator("#element-save-status");
    let reviewURL: string;
    const openDiscovery = async () => {
      reviewURL = await listen(review);
      await page.goto(reviewURL);
      await page.getByRole("button", { name: "Discovery", exact: true }).click();
      await url.fill(address);
    };
    const readSaved = async () => {
      const response = await request.post(reviewURL + "/api/discovery-elements/recall", { data: { url: address } });
      expect(response.status()).toBe(200);
      return response.json();
    };
    await openDiscovery();
    await recall.click();
    await expect(savedStatus).toHaveText("No saved elements for this page.");
    expect(siteRequests).toBe(0);
    await scanFromWorkspace(page);
    await expect(scanRange).toHaveText("1–10 of 23");
    expect(await readdir(root)).toEqual(["discovery-scan-history.json"]);
    const firstRow = found.locator("tbody tr").first();
    await firstRow.getByRole("textbox").fill("Primary test control");
    await firstRow.getByRole("checkbox").check();
    const firstId = await firstRow.getAttribute("data-element-id");
    await nextFound.click();
    await expect(scanRange).toHaveText("11–20 of 23");
    for (const checkbox of await found.getByRole("checkbox").all()) await checkbox.check();
    await nextFound.click();
    await expect(scanRange).toHaveText("21–23 of 23");
    await found.getByRole("checkbox", { name: "Select button23", exact: true }).check();
    await previousFound.click();
    await previousFound.click();
    await expect(firstRow.getByRole("textbox")).toHaveValue("Primary test control");
    await expect(firstRow.getByRole("checkbox")).toBeChecked();
    await expect(page.locator("#element-selected-count")).toHaveText("12 selected across all pages");
    await save.click();
    await expect(saveStatus).toHaveText("Saved 12 elements.");
    await expect(savedRows.first()).toHaveAttribute("data-element-id", firstId!);
    await expect(savedRange).toHaveText("1–10 of 12");
    await nextSaved.click();
    await expect(savedRange).toHaveText("11–12 of 12");
    await expect(savedRows).toHaveCount(2);
    await previousSaved.click();
    await expect(savedRows.first()).toContainText("Primary test control");
    const firstSave = await readSaved();
    expect(firstSave.elements.map((element: {name: string}) => element.name)).toEqual([
      "Primary test control", ...Array.from({ length: 10 }, (_, i) => `button${i + 11}`), "button23",
    ]);

    const requestsBeforeRecall = siteRequests;
    await page.reload();
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await url.fill(address);
    await recall.click();
    await expect(savedRows.first()).toHaveAttribute("data-element-id", firstId!);
    await close(review);
    review = await createReview();
    await openDiscovery();
    await recall.click();
    await expect(savedRows.first()).toHaveAttribute("data-element-id", firstId!);
    await expect(found).toBeHidden();
    expect(await readSaved()).toEqual(firstSave);
    await url.fill(address + "other");
    await recall.click();
    await expect(savedStatus).toHaveText("No saved elements for this page.");
    await url.fill(address + "#fragment");
    await recall.click();
    await expect(savedStatus).toContainText("without sign-in information, a query, or a fragment");
    expect(siteRequests).toBe(requestsBeforeRecall);
    await url.fill(address);
    await scanFromWorkspace(page);
    const summary = page.locator("#element-scan-summary");
    await expect(summary).toHaveText("23 found · 12 at saved positions · 11 available to add");
    await expect(firstRow.getByText("Saved position", { exact: true })).toBeVisible();
    await expect(firstRow.getByText("Saved as Primary test control", { exact: true })).toBeVisible();
    await expect(firstRow.getByRole("checkbox")).toHaveCount(0);
    await expect(firstRow.getByRole("textbox")).toHaveCount(0);
    expect(await readSaved()).toEqual(firstSave);

    variant = "append";
    await scanFromWorkspace(page);
    await expect(scanRange).toHaveText("1–10 of 24");
    await expect(summary).toHaveText("24 found · 12 at saved positions · 12 available to add");
    await nextFound.click();
    await nextFound.click();
    await found.getByRole("checkbox", { name: "Select button24", exact: true }).check();
    const viewSaved = page.getByRole("button", { name: "View saved elements", exact: true });
    const requestsBeforeView = siteRequests;
    await viewSaved.focus();
    await viewSaved.press("Enter");
    await expect(page.getByRole("heading", { name: "Saved elements", exact: true })).toBeFocused();
    await expect(found.getByRole("checkbox", { name: "Select button24", exact: true })).toBeChecked();
    await expect(summary).toHaveText("24 found · 12 at saved positions · 12 available to add");
    expect(siteRequests).toBe(requestsBeforeView);
    await expect(save).toBeDisabled();
    await page.getByRole("checkbox", { name: "I confirm each selected control is new" }).check();
    await page.route("**/api/discovery-elements/save", route => route.fulfill({ status: 500, json: { error: "Synthetic save failure" } }), { times: 1 });
    await save.click();
    await expect(saveStatus).toHaveText("Synthetic save failure");
    await expect(found.getByRole("checkbox", { name: "Select button24", exact: true })).toBeChecked();
    expect(await readSaved()).toEqual(firstSave);
    await save.click();
    await expect(saveStatus).toHaveText("Saved 1 element.");
    await expect(summary).toHaveText("24 found · 13 at saved positions · Scan again to add more");
    const secondSave = await readSaved();
    expect(secondSave.elements.slice(0, 12)).toEqual(firstSave.elements);
    expect(secondSave.elements.at(-1)).toMatchObject({ name: "button24", type: "button", actions: ["Click"] });

    variant = "remove";
    await scanFromWorkspace(page);
    await expect(scanRange).toHaveText("1–10 of 22");
    expect(await readSaved()).toEqual(secondSave);
    variant = "failed";
    await scanFromWorkspace(page);
    await expect(page.locator("#element-scan-status")).toContainText("HTTP error");
    await expect(savedRows.first()).toHaveAttribute("data-element-id", firstId!);
    await expect(found).toBeHidden();
    expect(await readSaved()).toEqual(secondSave);
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("an all-saved rescan shows overlapping positions without adding or replacing saved records @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "element-discovery-overlap-"));
  let firstLabel = "Add task";
  const fixture = createServer((_, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><button>${firstLabel}</button><button>Notify only</button>`);
  });
  const review = await createReviewServer(root, browser);
  try {
    const address = (await listen(fixture)) + "/", reviewURL = await listen(review);
    const recall = async () => (await request.post(reviewURL + "/api/discovery-elements/recall", { data: { url: address } })).json();
    await page.goto(reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(address);
    await scanFromWorkspace(page);
    const found = page.getByRole("table", { name: "Discovered elements" });
    const save = page.getByRole("button", { name: "Save selected elements", exact: true });
    const addPage = page.getByRole("button", { name: "Add all on current page", exact: true });
    await addPage.click();
    await save.click();
    await expect(page.locator("#element-save-status")).toHaveText("Saved 2 elements.");
    await page.getByRole("button", { name: "Edit name of button1", exact: true }).click();
    await page.getByRole("textbox", { name: "Saved element name", exact: true }).fill("Task submission");
    await page.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(page.locator("#element-saved-status")).toHaveText("Saved element name updated.");
    const beforeRescan = await recall();

    firstLabel = "Different action";
    await scanFromWorkspace(page);
    await expect(page.locator("#element-scan-summary")).toHaveText("2 found · 2 at saved positions · 0 available to add");
    await expect(found.getByText("Saved position", { exact: true })).toHaveCount(2);
    await expect(found.getByText("Previously saved here as Task submission", { exact: true })).toBeVisible();
    await expect(page.getByText("A saved position can overlap a different control after the page changes.")).toBeVisible();
    await expect(found.getByRole("checkbox")).toHaveCount(0);
    await expect(save).toBeHidden();
    await expect(addPage).toBeHidden();
    expect(await recall()).toEqual(beforeRescan);

    await page.route("**/api/discovery-elements/recall", route => route.fulfill({ status: 500, json: { error: "Saved list unavailable" } }), { times: 1 });
    await scanFromWorkspace(page);
    await expect(page.locator("#element-saved-status")).toHaveText("Saved list unavailable");
    await expect(page.locator("#element-scan-summary")).toHaveText("2 found");
    await expect(page.getByRole("button", { name: "View saved elements", exact: true })).toBeHidden();
    await expect(save).toBeHidden();
    expect(await recall()).toEqual(beforeRescan);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("bulk selection is page-local and saved element management works after restart @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const root = await mkdtemp(join(tmpdir(), "element-management-"));
  const fixture = createDiscoveryElementsFixture();
  let requests = 0, providerCalls = 0;
  fixture.on("request", () => { requests++; });
  const makeReview = () => createReviewServer(root, browser, async () => { providerCalls++; throw Error("Unexpected model call"); });
  let review = await makeReview();
  try {
    const address = (await listen(fixture)) + "/";
    const pageURL = page.getByLabel("Page URL", { exact: true });
    const history = page.getByLabel("Previously scanned pages");
    const found = page.getByRole("table", { name: "Discovered elements" });
    const saved = page.getByRole("table", { name: "Saved elements" });
    const next = page.getByRole("button", { name: "Next found page" });
    const previous = page.getByRole("button", { name: "Previous found page" });
    const addAll = page.getByRole("button", { name: "Add all on current page" });
    const recall = page.getByRole("button", { name: "Recall saved elements" });
    const counter = page.locator("#element-selected-count");
    let reviewURL: string;
    const open = async () => {
      reviewURL = await listen(review);
      await page.goto(reviewURL);
      await page.getByRole("button", { name: "Discovery", exact: true }).click();
    };
    const readSaved = async () => {
      const response = await request.post(reviewURL + "/api/discovery-elements/recall", { data: { url: address } });
      expect(response.status()).toBe(200);
      return response.json();
    };
    await open();
    await pageURL.fill(address);
    await scanFromWorkspace(page);
    await next.click();
    await found.getByRole("checkbox", { name: "Select button11", exact: true }).check();
    await previous.click();
    await addAll.click();
    await expect(counter).toHaveText("11 selected across all pages");
    expect((await readSaved()).elements).toEqual([]);
    await next.click();
    await expect(found.locator('input[type="checkbox"]:checked')).toHaveCount(1);
    await page.getByRole("button", { name: "Save selected elements" }).click();
    await expect(page.locator("#element-save-status")).toHaveText("Saved 11 elements.");
    const initial = await readSaved();
    expect(initial.elements).toHaveLength(11);
    await scanFromWorkspace(page);
    await expect(found.getByText("Saved position", { exact: true })).toHaveCount(10);
    await expect(found.getByRole("checkbox")).toHaveCount(0);
    await expect(addAll).toBeDisabled();
    await next.click();
    await addAll.click();
    await expect(counter).toHaveText("9 selected across all pages");
    const blocked = found.getByRole("row").filter({ hasText: "Saved as button11" });
    await expect(blocked.getByText("Saved position", { exact: true })).toBeVisible();
    await expect(blocked.getByRole("checkbox")).toHaveCount(0);
    await pageURL.fill(address + "other");
    await scanFromWorkspace(page);
    await expect(history.locator("option").filter({ hasText: address + "other" })).toHaveCount(1);

    await close(review);
    review = await makeReview();
    const beforeRecall = requests;
    await open();
    await history.selectOption(address + "other");
    await expect(pageURL).toHaveValue(address + "other");
    await recall.click();
    await expect(page.locator("#element-saved-status")).toContainText("No saved elements");
    await history.selectOption(address);
    await recall.click();
    await saved.getByRole("button", { name: "Edit name of button1", exact: true }).click();
    await saved.getByRole("textbox", { name: "Saved element name" }).fill("Retained primary control");
    await saved.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(saved.getByText("Retained primary control", { exact: true })).toBeVisible();
    const renamed = await readSaved();
    expect(renamed.elements).toEqual([{ ...initial.elements[0], name: "Retained primary control" }, ...initial.elements.slice(1)]);

    const remove = saved.getByRole("button", { name: "Delete saved element button2", exact: true });
    page.once("dialog", dialog => dialog.dismiss());
    await remove.click();
    expect(await readSaved()).toEqual(renamed);
    page.once("dialog", dialog => dialog.accept());
    await remove.click();
    await expect(page.locator("#element-saved-status")).toContainText("Saved element deleted");
    expect((await readSaved()).elements).toEqual(renamed.elements.filter((element: {name: string}) => element.name !== "button2"));
    expect(requests).toBe(beforeRecall);
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});
