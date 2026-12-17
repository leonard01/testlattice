import { expect, test, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureVisibleFlowText } from "../src/discovery-visible-text.js";
import { createReviewServer } from "../src/review-server.js";
import { createDiscoveryAuthFixture } from "../src/demo/discovery-auth-fixture.js";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";
import { createCapabilityServer } from "../scripts/capability-site.mjs";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function scanFromWorkspace(page: Page, replaceDraft = false) {
  const response = page.waitForResponse(result => result.url() === new URL("/api/discovery-elements/scan", page.url()).href);
  await page.getByRole("button", { name: "Scan page" }).click();
  if (replaceDraft) await page.getByRole("dialog", {name:"Rescan page"}).getByRole("button", {name:"Rescan page"}).click();
  const result = await response;
  expect(result.ok()).toBe(true);
  return result;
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
      <input id="private-email-marker" type="email" value="private-field-marker"><textarea hidden disabled readonly>Private textarea marker</textarea>
      <label for="queue">Choose queue</label><select id="queue"><option>Private option marker</option></select>
      <label>Include archived<input type="checkbox"></label><input type="radio">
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
    expect(report.elements[1].description).toEqual({ text: "Repeated label", source: "Visible text", ambiguous: true });
    expect(report.elements[2].description).toEqual(report.elements[1].description);
    expect(report.elements[3].description).toBeUndefined();
    for (const text of ["Passive heading", "private-email-marker", "private-field-marker", "Private textarea marker", "Private option marker"]) expect(raw).not.toContain(text);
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
    const readOnly = report.elements.find((element: { name: string }) => element.name === "textbox2");
    expect(readOnly).toMatchObject({ visible: false, disabled: true, readOnly: true });
    expect(report.elements.find((element: { name: string }) => element.name === "button3")).toMatchObject({ visible: false });
    expect(report.elements.find((element: { name: string }) => element.name === "dropdown1")).toMatchObject({ actions: ["Select option"] });

    await page.goto(reviewURL);
    await expect(page.getByRole("button", { name: "Open guided browser" })).toBeHidden();
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    const url = page.getByLabel("Page URL", { exact: true });
    const table = page.getByRole("table", { name: "Discovered elements" });
    await url.fill(origin);
    await scanFromWorkspace(page);
    const names = table.getByRole("textbox");
    await expect(names).toHaveCount(10);
    await page.getByRole("button", { name: "Next found page" }).click();
    await expect(names).toHaveCount(expected.length - 10);
    await expect(names.last()).toHaveValue("textbox2");
    await expect(table.getByRole("textbox", { name: "Rename button4", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Previous found page" }).click();
    await expect(table.getByRole("textbox", { name: "Rename textbox2", exact: true })).toHaveCount(0);
    await page.getByLabel("Results per page").selectOption("25");
    const row = table.getByRole("row").nth(2);
    const firstButton = row.getByRole("textbox");
    const id = await row.getAttribute("data-element-id");
    expect(id).toBeTruthy();
    await firstButton.fill("Primary control");
    await expect(firstButton).toHaveValue("Primary control");
    await expect(row).toHaveAttribute("data-element-id", id!);
    await expect(row).toContainText("Click");
    await expect(row).toContainText("Repeated label");
    await expect(row).toContainText("Repeated description");
    await expect(table.getByRole("columnheader", { name: "On the page" })).toBeVisible();
    await expect(row.getByRole("cell", { name: "Visible Enabled", exact: true })).toBeVisible();
    const readOnlyRow = table.getByRole("row").filter({ has: page.getByRole("textbox", { name: "Rename textbox2", exact: true }) });
    await expect(readOnlyRow.getByRole("cell", { name: "Hidden Disabled Read-only", exact: true })).toBeVisible();
    const appearance = page.getByLabel("Appearance", { exact: true });
    for (const theme of ["light", "dark"]) {
      await appearance.selectOption(theme);
      const badges = readOnlyRow.locator(".discovery-state-badge");
      await expect(badges).toHaveText(["Hidden", "Disabled", "Read-only"]);
      const treatments = await badges.evaluateAll(nodes => nodes.map(badge => {
        const style = getComputedStyle(badge);
        const icon = badge.querySelector("[aria-hidden=true]")!;
        return { background: style.backgroundColor, icon: getComputedStyle(icon, "::before").content, height: badge.getBoundingClientRect().height };
      }));
      expect(new Set(treatments.map(item => item.background)).size).toBe(3);
      expect(treatments.every(item => item.icon !== "none" && item.height >= 26)).toBe(true);
    }
    for (const [alias, suggestion] of [["link1", "Follow"], ["dropdown1", "Choose queue"], ["checkbox1", "Include archived"]]) {
      const field = table.getByRole("textbox", { name: "Rename " + alias, exact: true });
      const control = table.getByRole("row").filter({ has: page.getByRole("textbox", { name: "Rename " + alias, exact: true }) });
      await control.getByRole("button", { name: "Use suggested name", exact: true }).click();
      await expect(field).toHaveValue(suggestion);
    }
    await expect(readOnlyRow.getByRole("button", { name: "Use suggested name", exact: true })).toHaveCount(0);
    await expect(firstButton).toHaveValue("Primary control");
    await expect(table).toContainText("Disabled");
    await expect(table).toContainText("Read-only");
    await expect(table).toContainText("Hidden");
    await expect(page.getByRole("button", { name: "Add flow" })).toBeHidden();

    await scanFromWorkspace(page, true);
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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

test("text observations exclude protected captions and referenced region names #343", async ({page}) => {
  await page.setContent(`
    <label for="pin"><strong>Restricted native label</strong></label>
    <input id="pin" autocomplete="one-time-code" aria-describedby="hint">
    <div id="outer"><span id="hint"><span role="status">Restricted help</span></span></div>
    <section aria-labelledby="outer"><output>Ordinary result</output></section>
    <label><input type="password"><span role="alert">Restricted nested label</span></label>`);
  for (const authoring of [false, true]) {
    const observed = await captureVisibleFlowText(page, {authoring, includeLocations:true, includeParagraphs:true});
    expect(observed.lines).toContain("Ordinary result");
    expect(JSON.stringify(observed)).not.toContain("Restricted");
    if (authoring) expect(observed.prominent).toContain("Ordinary result");
  }
});

test("password label status stays out of whole-page verification suggestions #343", async ({ page, browser }) => {
  const root = await mkdtemp(join(tmpdir(), "label-suggestion-"));
  const fixture = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, browser);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  try {
    const url = await listen(fixture) + "/element-identification";
    await page.goto(await listen(review));
    await button("Discovery").click();
    await button("Scan a single page").click();
    await page.getByLabel("Page URL", {exact:true}).fill(url);
    await button("Scan page").click();
    await button("Next found page").click();
    await expect(page.getByRole("table", {name:"Discovered elements"})).toContainText("Confirm password");
    await button("Flows").click();
    await page.getByLabel("Flow page URL", {exact:true}).fill(url);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await button("Add step").click();
    await page.getByLabel("Step 1 element", {exact:true}).selectOption({label:"Visible page text"});
    const options = page.getByLabel("Verification suggestion", {exact:true}).locator("option");
    await expect(options.filter({hasText:"Waiting for action"})).toHaveCount(1);
    await expect(options.filter({hasText:"Suppress live caption"})).toHaveCount(0);
    await expect(page.getByLabel("Step 1 expected text", {exact:true})).toHaveValue("");
    const history = await readFile(join(root, "discovery-scan-history.json"), "utf8");
    expect(history).toContain("/element-identification");
    expect(history).not.toContain("Suppress live caption");
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force:true, recursive:true });
  }
});

test("found descriptions separate observed labels from aliases and saved data @sanity", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "element-identification-"));
  const fixture = createDiscoveryElementsFixture();
  let providerCalls = 0;
  const review = await createReviewServer(root, browser, async () => { providerCalls++; throw Error("Unexpected model call"); });
  try {
    const url = await listen(fixture) + "/element-identification";
    const reviewURL = await listen(review);
    await page.goto(reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(url);
    const raw = await (await scanFromWorkspace(page)).text();
    const scan = JSON.parse(raw);
    const element = (name: string) => scan.elements.find((item: { name: string }) => item.name === name);
    expect(element("textbox1").description).toEqual({ text: "Task", source: "Field label" });
    expect(element("button1").description).toEqual({ text: "Save", context: "Shipping details", source: "Visible text" });
    expect(element("button2").description).toEqual({ text: "Save", context: "Billing details", source: "Visible text" });
    expect(element("button3").description).toEqual({ text: "Preview order", source: "Accessible name" });
    expect(element("button4").description).toBeUndefined();
    expect(element("textbox2").description).toEqual({ text: "Password", source: "Field label" });
    expect(element("textbox3").description).toBeUndefined();
    expect(element("textbox4").description).toEqual({ text: "Reference number", source: "Placeholder" });
    expect(element("button5").description).toEqual({ text: "<img src=x onerror=alert(1)>", source: "Visible text" });
    expect(element("button6").description.text).toHaveLength(120);
    expect(element("button6").description.text).toMatch(/…$/);
    expect(element("button7").description).toEqual({ text: "Linked caption", source: "Accessible name" });
    expect(element("button8").description).toBeUndefined();
    expect(element("dropdown1").description).toBeUndefined();
    expect(element("button9").description).toEqual({ text: "<img src=x onerror=alert(2)>", source: "Visible text" });
    expect(element("button10").description).toBeUndefined();
    expect(element("textbox6").description).toEqual({ text: "Account username", source: "Nearby text", context: "Account sign-in" });
    expect(scan.prominent).toContain("Waiting for action");
    expect(scan.prominent).not.toContain("Suppress live caption");
    expect(element("textbox7").description).toEqual({ text: "Confirm password", source: "Accessible name", context: "Account sign-in" });
    expect(element("textbox8").description).toBeUndefined();
    expect(element("textbox9").description).toBeUndefined();
    expect(element("textbox10").description).toBeUndefined();
    expect(element("textbox11").description).toBeUndefined();
    expect(element("textbox2").flowTextEntry).toBeUndefined();
    expect(element("textbox6").flowTextEntry).toBeUndefined();
    expect(raw).not.toMatch(/fixture-entered-|sample-copy|adjacent-opaque-value|Selected violet variant|Suppress (?:this|hidden|editable|marked|native|live)/);

    const table = page.getByRole("table", { name: "Discovered elements" });
    const billing = table.getByRole("row").filter({ hasText: "Save · Billing details" });
    await expect(table.getByRole("cell", { name: /^Password Field label/ })).toBeVisible();
    const appearance = page.getByLabel("Appearance", { exact: true });
    for (const theme of ["light", "dark"]) {
      await appearance.selectOption(theme);
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
      await expect(billing.getByRole("cell").filter({ hasText: "Save · Billing details" })).toBeVisible();
      const rightEdges = await table.locator(".discovery-suggested-name").evaluateAll(buttons =>
        buttons.map(button => Math.round(button.getBoundingClientRect().right)));
      expect(rightEdges.length).toBeGreaterThan(1);
      expect(new Set(rightEdges).size).toBe(1);
    }
    await page.setViewportSize({ width: 390, height: 900 });
    const region = page.getByRole("region", { name: "Found elements" });
    await region.focus();
    await expect(region).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(table.getByText("<img src=x onerror=alert(1)>", { exact: false })).toBeVisible();
    await expect(table.locator("img")).toHaveCount(0);
    await expect(table.getByText("No description available").first()).toBeVisible();

    for (const [alias, suggestion] of [["textbox1", "Task"], ["button3", "Preview order"], ["textbox4", "Reference number"],
      ["button5", "<img src=x onerror=alert(1)>"], ["button6", element("button6").description.text]]) {
      const field = table.getByRole("textbox", { name: "Rename " + alias, exact: true });
      const control = table.getByRole("row").filter({ has: page.getByRole("textbox", { name: "Rename " + alias, exact: true }) });
      await control.getByRole("button", { name: "Use suggested name", exact: true }).press("Enter");
      await expect(field).toHaveValue(suggestion);
      await expect(field).toBeFocused();
    }
    const billingName = billing.getByRole("textbox");
    const caption = billing.getByRole("cell", { name: /^Save · Billing details/ });
    const adoption = caption.getByRole("button", { name: "Use suggested name", exact: true });
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      // The single-page review stacks each suggestion below its description.
      const placement = await table.locator(".discovery-suggested-name").evaluateAll(buttons => buttons.map(button => {
        const content = button.closest(".discovery-description-content")!;
        const label = content.querySelector(".discovery-description-text")!.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        const cell = content.getBoundingClientRect();
        return {
          aligned: Math.abs(box.left - label.left) < 1 && Math.abs(box.left - cell.left) < 1,
          below: box.top >= label.bottom,
          contained: box.width > 0 && box.height > 0 && box.right <= cell.right + 1 && box.bottom <= cell.bottom + 1,
        };
      }));
      expect(placement.length).toBeGreaterThan(1);
      for (const layout of placement) expect(layout).toEqual({ aligned: true, below: true, contained: true });
    }
    await billing.getByRole("checkbox").check();
    await adoption.click();
    await expect(billingName).toHaveValue("Save");
    await expect(billing.getByRole("checkbox")).toBeChecked();
    await expect(table.getByRole("row").filter({ hasText: "Save · Shipping details" }).getByRole("textbox")).toHaveValue("button1");
    const unsaved = await request.post(reviewURL + "/api/discovery-elements/recall", { data: { url } });
    expect(await unsaved.json()).toMatchObject({ revision: 0, elements: [] });
    await billingName.fill("Billing approval");
    const [save] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/discovery-elements/save")),
      page.getByRole("button", { name: "Save selected elements", exact: true }).click(),
    ]);
    expect(save.ok(), await save.text()).toBe(true);
    const saved = await save.json();
    expect(saved.elements[0]).toMatchObject({
      name: "Billing approval", id: element("button2").id, locator: element("button2").locator,
      identityFingerprint: element("button2").identityFingerprint,
    });
    expect(saved.elements[0]).not.toHaveProperty("description");
    const recalled = await request.post(reviewURL + "/api/discovery-elements/recall", { data: { url } });
    expect(await recalled.json()).toEqual(saved);
    await scanFromWorkspace(page, true);
    await expect(billing).toContainText("Saved as Billing approval");
    await expect(billing).toContainText("Save · Billing details");
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("the login fixture displays its visible field labels without submitting the form @sanity", async ({ page, browser }) => {
  const root = await mkdtemp(join(tmpdir(), "element-description-login-"));
  const fixture = createDiscoveryAuthFixture();
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); });
  try {
    const url = await listen(fixture.server) + "/login";
    await page.goto(await listen(review));
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(url);
    const { elements } = await (await scanFromWorkspace(page)).json();
    expect(elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "textbox1", description: { text: "Email", source: "Field label" } }),
      expect.objectContaining({ name: "textbox2", description: { text: "Password", source: "Field label" } }),
    ]));
    const table = page.getByRole("table", { name: "Discovered elements" });
    await expect(table.getByRole("cell", { name: /^Email Field label/ })).toBeVisible();
    await expect(table.getByRole("cell", { name: /^Password Field label/ })).toBeVisible();
    expect(fixture.counters.loginSubmissions).toBe(0);
  } finally {
    await close(review);
    await close(fixture.server);
    await rm(root, { force: true, recursive: true });
  }
});

test("capability lab descriptions use local item captions and native button captions @sanity", async ({ browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "element-description-capability-"));
  const lab = createCapabilityServer();
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected model call"); });
  try {
    const origin = await listen(lab), reviewURL = await listen(review);
    async function scan(path: string) {
      const response = await request.post(reviewURL + "/api/discovery-elements/scan", { data: { url: origin + path } });
      expect(response.ok(), await response.text()).toBe(true);
      return (await response.json()).elements as { description?: { text: string; source: string; context?: string; ambiguous?: boolean } }[];
    }
    const scope = await scan("/");
    for (const [text, contexts] of [
      ["Archive", ["Project Alpha", "Project Beta"]], ["Complete project", ["Project Alpha", "Project Beta"]],
      ["Inspect", ["Order Alpha", "Order Beta"]], ["Activate", ["Group Alpha", "Group Beta"]],
    ] as const) {
      const descriptions = scope.filter(element => element.description?.text === text).map(element => element.description);
      expect.soft(descriptions.map(description => description?.context), text).toEqual(contexts);
      expect.soft(descriptions.every(description => !description?.ambiguous), text).toBe(true);
    }
    for (const text of ["Duplicate action", "Remove item"]) {
      const descriptions = scope.filter(element => element.description?.text === text).map(element => element.description);
      expect.soft(descriptions, text).toHaveLength(2);
      expect.soft(descriptions.every(description => description?.ambiguous === true), text).toBe(true);
    }
    const native = await scan("/native");
    expect.soft(native.map(element => element.description?.text)).toEqual(expect.arrayContaining([
      "Submit native form", "Reset native form", "Native input button",
    ]));
  } finally {
    await close(review);
    await close(lab);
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
      await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
    await expect(page.locator("#element-selected-count")).toHaveText("12 selected across all pages · 11 outside this view");
    await save.click();
    await expect(saveStatus).toHaveText("Saved 12 elements.");
    await page.locator("#inventory-saved").click();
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
    await expect(savedStatus).toContainText("without sign-in information, sensitive query values, or a fragment");
    expect(siteRequests).toBe(requestsBeforeRecall);
    await url.fill(address);
    await scanFromWorkspace(page);
    const summary = page.locator("#element-scan-summary");
    await expect(summary).toHaveText("23 found · 12 at saved positions · 11 available to add");
    await expect(firstRow.getByText("Already saved", { exact: true })).toBeVisible();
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
    await page.locator("#inventory-found").click();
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
    await expect(summary).toHaveText("24 found · 13 at saved positions · 11 available to add");
    const secondSave = await readSaved();
    expect(secondSave.elements.slice(0, 12)).toEqual(firstSave.elements);
    expect(secondSave.elements.at(-1)).toMatchObject({ name: "button24", type: "button", actions: ["Click"] });
    const requestsBeforeNextSave = siteRequests;
    await found.getByRole("checkbox", { name: "Select button22", exact: true }).check();
    await expect(save).toBeDisabled();
    await page.getByRole("checkbox", { name: "I confirm each selected control is new" }).check();
    await save.click();
    await expect(summary).toHaveText("24 found · 14 at saved positions · 10 available to add");
    expect(siteRequests).toBe(requestsBeforeNextSave);
    const thirdSave = await readSaved();
    expect(thirdSave.elements.slice(0, 13)).toEqual(secondSave.elements);
    expect(thirdSave.elements.at(-1)).toMatchObject({ name: "button22", type: "button", actions: ["Click"] });

    variant = "remove";
    await scanFromWorkspace(page);
    await expect(scanRange).toHaveText("1–10 of 22");
    expect(await readSaved()).toEqual(thirdSave);
    variant = "failed";
    await scanFromWorkspace(page);
    await expect(page.locator("#element-scan-status")).toContainText("HTTP error");
    await page.locator("#inventory-saved").click();
    await expect(savedRows.first()).toHaveAttribute("data-element-id", firstId!);
    await expect(found).toBeHidden();
    expect(await readSaved()).toEqual(thirdSave);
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
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(address);
    await scanFromWorkspace(page);
    const found = page.getByRole("table", { name: "Discovered elements" });
    const save = page.getByRole("button", { name: "Save selected elements", exact: true });
    const addPage = page.getByRole("button", { name: "Add all on current page", exact: true });
    await addPage.click();
    await save.click();
    await expect(page.locator("#element-save-status")).toHaveText("Saved 2 elements.");
    await page.locator("#inventory-saved").click();
    await page.getByRole("button", { name: "Edit name of button1", exact: true }).click();
    await page.getByRole("textbox", { name: "Saved element name", exact: true }).fill("Task submission");
    await page.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(page.locator("#element-saved-status")).toHaveText("Saved element name updated.");
    const beforeRescan = await recall();

    firstLabel = "Different action";
    await scanFromWorkspace(page);
    await expect(page.locator("#element-scan-summary")).toHaveText("2 found · 2 at saved positions · 0 available to add");
    await expect(found.getByText("Already saved", { exact: true })).toHaveCount(1);
    await expect(found.getByText("Position in use", { exact: true })).toHaveCount(1);
    await expect(found.getByText("Saved entry at this position · Task submission", { exact: true })).toBeVisible();
    await expect(found.getByText("Identity needs review", { exact: true })).toHaveCount(0);
    await expect(found.getByRole("button", { name: "Review as new target", exact: true })).toHaveCount(0);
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
    const counter = page.locator("#element-selected-count");
    let reviewURL: string;
    const open = async () => {
      reviewURL = await listen(review);
      await page.goto(reviewURL);
      await page.getByRole("button", { name: "Discovery", exact: true }).click();
      await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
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
    await expect(counter).toHaveText("11 selected across all pages · 1 outside this view");
    expect((await readSaved()).elements).toEqual([]);
    await next.click();
    await expect(found.locator('input[type="checkbox"]:checked')).toHaveCount(1);
    await page.getByRole("button", { name: "Save selected elements" }).click();
    await expect(page.locator("#element-save-status")).toHaveText("Saved 11 elements.");
    const initial = await readSaved();
    expect(initial.elements).toHaveLength(11);
    await scanFromWorkspace(page);
    await expect(found.getByText("Already saved", { exact: true })).toHaveCount(10);
    await expect(found.getByRole("checkbox")).toHaveCount(0);
    await expect(addAll).toBeDisabled();
    await next.click();
    await addAll.click();
    await expect(counter).toHaveText("9 selected across all pages");
    const blocked = found.getByRole("row").filter({ hasText: "Saved as button11" });
    await expect(blocked.getByText("Already saved", { exact: true })).toBeVisible();
    await expect(blocked.getByRole("checkbox")).toHaveCount(0);
    await pageURL.fill(address + "other");
    await page.getByRole("button", {name:"Scan page", exact:true}).click();
    await page.getByRole("dialog", {name:"Rescan page"}).getByRole("button", {name:"Cancel"}).click();
    await expect(counter).toHaveText("9 selected across all pages");
    await scanFromWorkspace(page, true);
    await expect(history.locator("option").filter({ hasText: address + "other" })).toHaveCount(1);
    const beforeReturning = requests;
    await history.selectOption(address);
    const firstSavedRow = saved.getByRole("row").filter({ has: page.getByText("button1", { exact: true }) });
    await expect(firstSavedRow).toHaveAttribute("data-element-id", initial.elements[0].id);
    await expect(found).toBeHidden();
    expect(requests).toBe(beforeReturning);

    await close(review);
    review = await makeReview();
    const beforeRecall = requests;
    await open();
    await history.selectOption(address + "other");
    await expect(pageURL).toHaveValue(address + "other");
    await expect(page.locator("#element-saved-status")).toContainText("No saved elements");
    await history.selectOption(address);
    await saved.getByRole("button", { name: "Edit name of button1", exact: true }).click();
    await saved.getByRole("textbox", { name: "Saved element name" }).fill("Retained primary control");
    await saved.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(saved.getByText("Retained primary control", { exact: true })).toBeVisible();
    const renamed = await readSaved();
    expect(renamed.elements).toEqual([{ ...initial.elements[0], name: "Retained primary control" }, ...initial.elements.slice(1)]);

    await page.getByRole("button", {name:"Select shown", exact:true}).click();
    await expect(page.getByRole("button", {name:"Delete selected (10)", exact:true})).toBeEnabled();
    await page.getByRole("button", {name:"Next saved page"}).click();
    const last = saved.getByRole("checkbox", {name:"Select saved element button11"});
    await expect(last).not.toBeChecked();
    await last.check();
    await expect(page.getByRole("button", {name:"Delete selected (11)", exact:true})).toBeEnabled();
    await page.getByRole("button", {name:"Clear selection", exact:true}).click();
    await page.getByRole("button", {name:"Previous saved page"}).click();
    await expect(saved.locator("input:checked")).toHaveCount(0);
    const remove = saved.getByRole("button", { name: "Delete saved element button2", exact: true });
    await remove.click();
    await page.getByRole("dialog", { name: "Delete element", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await readSaved()).toEqual(renamed);
    await remove.click();
    await page.getByRole("dialog", { name: "Delete element", exact: true }).getByRole("button", { name: "Delete element", exact: true }).click();
    await expect(page.locator("#element-saved-status")).toContainText("Saved element deleted");
    expect((await readSaved()).elements).toEqual(renamed.elements.filter((element: {name: string}) => element.name !== "button2"));
    await saved.getByRole("checkbox", {name:"Select saved element button3", exact:true}).check();
    await saved.getByRole("checkbox", {name:"Select saved element button4", exact:true}).check();
    await page.getByRole("button", {name:"Delete selected (2)", exact:true}).click();
    const bulk = page.getByRole("dialog", {name:"Delete selected elements"});
    await expect(bulk).toContainText("button3\nbutton4");
    await bulk.getByRole("button", {name:"Cancel"}).click();
    const beforeBulk = await readSaved();
    let removals = 0;
    await page.route("**/api/discovery-elements/remove", async route => {
      if (++removals === 2) {
        const current = await readSaved();
        const response = await request.post(reviewURL + "/api/discovery-elements/rename", {data:{
          url:address, id:current.elements[0].id, name:"Concurrent edit", expectedRevision:current.revision
        }});
        expect(response.ok()).toBe(true);
      }
      await route.continue();
    });
    await page.getByRole("button", {name:"Delete selected (2)", exact:true}).click();
    await bulk.getByRole("button", {name:"Delete selected elements", exact:true}).click();
    await expect(page.locator("#element-saved-status")).toContainText("Confirmed deletions: 1 of 2");
    await page.locator("#saved-reload").click();
    const afterBulk = await readSaved();
    expect(afterBulk.elements.map((item:{id:string}) => item.id)).toEqual(beforeBulk.elements
      .filter((item:{name:string}) => item.name !== "button3").map((item:{id:string}) => item.id));
    await expect(saved.getByText("Concurrent edit", {exact:true})).toBeVisible();
    expect(requests).toBe(beforeRecall);
    expect(providerCalls).toBe(0);
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { force: true, recursive: true });
  }
});

test("an active Elements review supports late saves on a large scan and closes on replacement or navigation", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "active-element-review-"));
  const visited: string[] = [];
  const fixture = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visited.push(req.url!);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end("<main>" + Array.from({ length: 42 }, (_, index) =>
      "<button id=control-" + index + ">Control " + (index + 1) + "</button>").join("") + "</main>");
  });
  const review = await createReviewServer(root, browser, async () => { throw Error("Unexpected AI call"); });
  const now = Date.now;
  try {
    const site = await listen(fixture);
    const home = await listen(review);
    const post = (action: string, data: object) => request.post(home + "/api/discovery-elements/" + action, { data });
    await page.setViewportSize({ width: 1000, height: 730 });
    await page.goto(home);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const select = (name: string) => page.getByRole("checkbox", { name: "Select " + name, exact: true });
    const url = page.getByLabel("Page URL", { exact: true });
    const save = button("Save selected elements");
    const confirm = page.getByLabel("I confirm each selected control is new");
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await url.fill(site + "/many");
    const first = await (await scanFromWorkspace(page)).json();
    await select("button1").check();
    await save.click();
    await expect(page.getByText("Saved as button1", { exact: true })).toBeVisible();
    for (let index = 0; index < 3; index++) await button("Next found page").click();
    await expect(page.locator("#element-scan-range")).toHaveText("31–40 of 42");
    await select("button40").check();
    await expect(save).toBeInViewport();
    await expect(save).toBeDisabled();
    Date.now = () => now() + 16 * 60_000;
    await confirm.check();
    await save.click();
    await expect(page.getByText("Saved as button40", { exact: true })).toBeVisible();
    Date.now = now;
    const saved = await (await post("recall", { url: site + "/many" })).json();
    expect(saved.elements.map((element: { name: string }) => element.name)).toEqual(["button1", "button40"]);
    expect(visited).toEqual(["/many"]);

    await url.fill(site + "/another");
    await expect(page.locator("#element-found-url")).toHaveText("Scanned page · " + site + "/many");
    await expect(select("button31")).toBeEnabled();
    const next = await (await scanFromWorkspace(page)).json();
    await expect(select("button1")).toBeEnabled();
    const retired = await post("save", { url: site + "/many", scanId: first.scanId, expectedRevision: saved.revision,
      confirmNew: true, selected: [{ id: first.elements[1].id, name: "Retired scope" }] });
    expect(retired.status()).toBe(409);

    const released = page.waitForResponse(result => result.url().endsWith("/api/discovery-elements/releaseReview"));
    await button("Flows").click();
    expect((await released).ok()).toBe(true);
    await button("Elements").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await button("View current review").click();
    await expect(save).toBeHidden();
    await expect(select("button1")).toBeDisabled();
    const closed = await post("save", { url: site + "/another", scanId: next.scanId, expectedRevision: 0,
      selected: [{ id: next.elements[0].id, name: "Closed review" }] });
    expect(closed.status()).toBe(409);
    expect(visited).toEqual(["/many", "/another"]);
  } finally {
    Date.now = now;
    await Promise.all([close(review), close(fixture)]);
    await rm(root, { force: true, recursive: true });
  }
});
