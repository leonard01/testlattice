import { expect, test, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalDiscoveryPageURL, matchesDiscoveryDocument } from "../src/discovery-page-address.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing listener");
  return "http://127.0.0.1:" + address.port;
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function operation(page: Page, api: string, click: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/" + api) && r.request().method() === "POST"),
    click(),
  ]);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test("reviewed query identities keep ordered functional values and reject private destinations", () => {
  const catalogue = "https://example.test/search";
  for (const query of ["q=Health+Book", "page=2", "sort=price%3Aasc", "filter=hardback&filter=used"]) {
    expect(canonicalDiscoveryPageURL(catalogue + "?" + query)).toBe(catalogue + "?" + query);
  }
  expect(matchesDiscoveryDocument(catalogue, catalogue + "?q=Health+Book")).toBe(true);
  expect(matchesDiscoveryDocument(catalogue + "?q=Health+Book", catalogue + "?q=Other")).toBe(false);
  expect(matchesDiscoveryDocument(catalogue + "?page=2", catalogue + "?page=3")).toBe(false);
  for (const query of ["access_token=secret", "email=example%40test.com", "q=12345678901234", "filter=one#part"]) {
    expect(canonicalDiscoveryPageURL(catalogue + "?" + query)).toBeUndefined();
  }
  expect(canonicalDiscoveryPageURL("https://user:pass@example.test/?q=book")).toBeUndefined();
});

test("a saved terminal link works without a Switch page through Verify and approved replay", async ({ page, browser }) => {
  const requests: string[] = [];
  const sourcePath = "/catalogue?q=paper";
  const itemPath = "/items/paper-notebook";
  let changedLink = false;
  let redirect = false;
  const site = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    requests.push(req.method + " " + req.url);
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === sourcePath) {
      res.end('<h1>Catalogue</h1><a id="notebook" href="' +
        (changedLink ? "/items/other" : itemPath) + '">Paper Notebook</a>');
    } else if (req.url === itemPath && redirect) {
      res.writeHead(302, { location: "/elsewhere" }).end();
    } else if (req.url === itemPath) {
      res.end("<h1>Paper Notebook product</h1>");
    } else {
      res.writeHead(404).end();
    }
  });
  const origin = await listen(site);
  const source = origin + sourcePath;
  const root = await mkdtemp(join(tmpdir(), "terminal-link-"));
  const server = await createReviewServer(root, browser);
  const app = await listen(server);
  const verify = () => operation(page, "manual-discovery-flows/verify",
    () => button(page, "Verify with test run").click());
  try {
    await page.goto(app);
    await button(page, "Discovery").click();
    await button(page, "Scan a single page").click();
    await page.getByLabel("Page URL", { exact: true }).fill(source);
    const scan = await operation(page, "discovery-elements/scan", () => button(page, "Scan page").click());
    const notebook = scan.elements.find((item: { description?: { text: string } }) => item.description?.text === "Paper Notebook");
    const row = page.locator("tr[data-element-id=" + JSON.stringify(notebook.id) + "]");
    await row.getByRole("checkbox").check();
    await row.getByRole("textbox").fill("Paper Notebook");
    await operation(page, "discovery-elements/save", () => button(page, "Save selected elements").click());

    await button(page, "Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(source);
    await button(page, "Create/Edit Flows").click();
    await button(page, "New Flow").click();
    await page.locator("#manual-flow-name").fill("Open notebook");
    await button(page, "Add step").click();
    const target = page.getByLabel("Step 1 element", { exact: true });
    const choice = target.locator("option").filter({ hasText: "Paper Notebook" }).first();
    await target.selectOption((await choice.getAttribute("value"))!);
    await page.getByLabel("Step 1 interaction", { exact: true }).selectOption({ label: "Click" });
    await button(page, "Save flow").click();
    await expect(page.locator("#manual-flow-save-status")).toContainText("Flow saved");
    await expect(page.locator("#flow-destination-url")).toHaveCount(0);
    requests.length = 0;
    const positive = await verify();
    expect(positive).toMatchObject({
      status: "passed", passed: 1, failed: 0,
      steps: [{ transition: { expectedUrl: origin + itemPath, actualUrl: origin + itemPath } }],
    });
    expect(requests).toEqual(["GET " + sourcePath, "GET " + itemPath]);

    changedLink = true;
    requests.length = 0;
    expect((await verify()).status).toBe("failed");
    expect(requests).toEqual(["GET " + sourcePath]);
    changedLink = false;
    redirect = true;
    requests.length = 0;
    expect((await verify()).status).toBe("failed");
    expect(requests).toEqual(["GET " + sourcePath, "GET " + itemPath]);
    redirect = false;

    await button(page, "New Test").click();
    await page.locator("#base-url").fill(source);
    await page.locator("#test-name").fill("Open notebook");
    await button(page, "Refresh saved flows").click();
    const flows = page.locator("#new-test-saved-flow");
    const option = flows.locator("option").filter({ hasText: "Open notebook" }).first();
    await expect(option).toBeAttached();
    await flows.selectOption((await option.getAttribute("value"))!);
    await button(page, "Generate draft").click();
    await button(page, "Approve all steps").click();
    const approved = await operation(page, "saved-flow-tests/approve", () => button(page, "Save Test").click());
    await button(page, "Run Tests").click();
    await page.locator("#suite-site").selectOption(origin);
    await page.locator("#approved-tests").selectOption(approved.id);
    requests.length = 0;
    const finished = page.waitForResponse(async r => r.url().includes("/api/runs/") &&
      r.ok() && (await r.json()).state === "finished");
    const launched = await operation(page, "run", () => button(page, "Run selected test").click());
    const response = await finished;
    expect(response.url()).toMatch(new RegExp("/api/runs/" + launched.id + "$"));
    expect((await response.json()).report.status).toBe("passed");
    await expect(page.locator("#run-status")).toContainText(/passed/i);
    expect(requests).toEqual(["GET " + sourcePath, "GET " + itemPath]);
    await button(page, "Test Execution History").click();
    await expect(page.getByRole("row").filter({ hasText: "Open notebook" }).first()).toContainText(/passed/i);
  } finally {
    for (const instance of [server, site]) {
      instance.closeAllConnections();
      await new Promise<void>(resolve => instance.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
});

for (const route of ["progressive", "reviewed results page", "explicit query", "remove switch", "pending page script", "existing submitter"] as const) {
  test(`native navigation from an empty workspace through ${route} authoring #323 #325 #326`, async ({ page, browser }) => {
    test.setTimeout(65_000);
    const effects: string[] = [];
    let actionPath = route === "existing submitter" ? "/" : "/search";
    let missingButton = false;
    const listing = "/?page=2&sort=price%3Aasc&filter=hardback&filter=used";
    const site = createServer((req, res) => {
      if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
      effects.push(req.method + " " + req.url);
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (req.url === "/search?q=Health+Book") {
        const pendingScript = route === "pending page script" ? '<script src="/pending.js"></script>' : "";
        res.end('<h1>Results</h1><a href="/health">Health Book</a>' + pendingScript);
      } else if (req.url === "/pending.js") {
        // Deliberately keep DOMContentLoaded blocked until the browser context closes.
        return;
      } else if (req.url === "/health")
        res.end(`<h1>Health Book</h1><button id="basket" onclick="fetch('/basket-event',{method:'POST'}).then(()=>document.querySelector('output').textContent='Book added')">Add to cart</button><output></output>`);
      else if (req.method === "POST" && req.url === "/basket-event") res.writeHead(204).end();
      else if (req.url === listing) res.end("<h1>Second page of sorted used hardbacks</h1>");
      else res.end('<form action="' + actionPath + '" method="get"><label for="q">Search store</label><input id="q" name="q">' +
        (missingButton ? '' : '<input type="submit" value="Search">') + '</form>' +
        '<a href="' + listing.replace(/&/g, "&amp;") + '">Browse listing</a>');
    });
    const source = (await listen(site)) + "/";
    const root = await mkdtemp(join(tmpdir(), "progressive-discovery-"));
    let server = await createReviewServer(root, browser);
    let app = await listen(server);
    const verify = async (journey = false) => {
      if (journey) page.once("dialog", dialog => dialog.accept());
      return operation(page, journey ? "discovery-two-page/verify" : "manual-discovery-flows/verify",
        () => button(page, "Verify with test run").click());
    };
    const choose = async (index: number, name: string, action?: string, value?: string) => {
      await button(page, "Add step").click();
      const field = page.getByLabel(`Step ${index} element`, { exact: true });
      const option = field.locator("option").filter({ hasText: new RegExp("^" + name + "(?: \\(|$)") }).first();
      await field.selectOption((await option.getAttribute("value"))!);
      if (action) await page.getByLabel(`Step ${index} interaction`, { exact: true }).selectOption({ label: action });
      if (value) await page.getByLabel(`Step ${index} expected text`, { exact: true })
        .or(page.getByLabel(`Step ${index} value`, { exact: true })).first().fill(value);
    };
    const save = async () => {
      await button(page, "Save flow").click();
      await expect(page.locator("#manual-flow-save-status")).toContainText(/Flow (and destination steps )?saved/i);
    };
    const reloadFlow = async () => {
      await page.goto(app);
      await button(page, "Discovery").click();
      await button(page, "Flows").click();
      await page.getByLabel("Flow page URL", { exact: true }).fill(source);
      await button(page, "Create/Edit Flows").click();
    };
    const rescan = async (name: string, continuation: boolean) => {
      effects.length = 0;
      const expand = button(page, "Expand all");
      if (await expand.isEnabled()) await expand.click();
      await page.getByRole("button", { name: "Rescan after all steps", exact: true }).first().click();
      const path = continuation ? "discovery-two-page" : "manual-discovery-flows";
      const found = await operation(page, path + "/discover", () => button(page, "Run and scan").click());
      expect(found.status).toMatch(/observed|partial/);
      expect(found.elements).toEqual(expect.arrayContaining([expect.objectContaining({ description: expect.objectContaining({ text: name }), canSave: true })]));
      await page.locator("#rescan-filter-bar input[type=search]").fill(name);
      await page.getByRole("checkbox", { name: "Select " + name, exact: true }).first().check();
      await page.getByLabel("Name for " + name, { exact: true }).first().fill(name);
      await page.locator("#manual-element-observation-confirm").check();
      await operation(page, path + "/saveDiscovered", () => page.locator("#manual-element-observation-save").click());
      expect(effects.filter(item => item.startsWith("GET /search"))).toEqual(["GET /search?q=Health+Book"]);
      return found;
    };

    try {
      await page.goto(app);
      await button(page, "Discovery").click();
      await button(page, "Scan a single page").click();
      await page.getByLabel("Page URL", { exact: true }).fill(source);
      const scan = await operation(page, "discovery-elements/scan", () => button(page, "Scan page").click());
      for (const name of ["Search store", "Search", ...(route === "explicit query" ? ["Browse listing"] : [])]) {
        const observed = scan.elements.find((item: { description?: { text: string } }) => item.description?.text === name);
        const row = page.locator("tr[data-element-id=" + JSON.stringify(observed.id) + "]");
        await row.getByRole("checkbox").check();
        await row.getByRole("textbox").fill(name);
      }
      await operation(page, "discovery-elements/save", () => button(page, "Save selected elements").click());
      await reloadFlow();
      await button(page, "New Flow").click();
      await page.locator("#manual-flow-name").fill("Fixture Book Search");
      await choose(1, "Search store", "Enter text", "Health Book");
      await choose(2, "Search", "Click");
      await save();
      if (route === "existing submitter") {
        const savedFlow = page.getByLabel("Saved flow", {exact:true});
        const id = await savedFlow.inputValue();
        actionPath = "/search";
        effects.length = 0;
        const failed = await verify();
        expect(failed.status).toBe("failed");
        expect(failed.steps[1].reason).toContain("no reviewed navigation");
        expect(effects).toEqual(["GET /"]);
        const review = button(page, "Rescan and review Search");
        await expect(review).toBeVisible();
        missingButton = true;
        await operation(page,"discovery-elements/scan",() => review.click());
        await expect(page.locator("#manual-flow-run")).toContainText("No matching submit button");
        missingButton = false;
        page.once("dialog", d => d.dismiss());
        await operation(page,"discovery-elements/scan",() => review.click());
        await expect(page.locator("#manual-flow-run")).toContainText("Review cancelled");
        const dialog = page.waitForEvent("dialog");
        page.once("dialog", d => d.accept());
        const changed = await operation(page, "discovery-elements/reviewClick", () => review.click());
        expect((await dialog).message()).toContain("GET " + source + "search");
        const prior = scan.elements.find((e:{type:string}) => e.type === "button");
        expect(changed.elements.find((e:{id:string}) => e.id === prior.id))
          .toMatchObject({identityFingerprint:prior.identityFingerprint,nativeGetActionFingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(effects.filter(e=>e.includes("/search"))).toEqual([]);
        await expect(savedFlow).toHaveValue(id);
        await expect(page.locator("#manual-flow-status")).toContainText("Click eligibility updated");
        effects.length = 0;
        expect((await verify()).status).toBe("passed");
        expect(effects).toEqual(["GET /","GET /search?q=Health+Book"]);
        await save();
        server.closeAllConnections();
        await new Promise<void>(done => server.close(() => done()));
        server = await createReviewServer(root,browser);
        app = await listen(server);
        await reloadFlow();
        await savedFlow.selectOption(id);
        effects.length = 0;
        expect((await verify()).status).toBe("passed");
        expect(effects).toEqual(["GET /","GET /search?q=Health+Book"]);
        return;
      }
      effects.length = 0;
      expect((await verify()).status).toBe("passed");

      if (route === "pending page script") {
        expect(effects.filter(item => item.startsWith("GET /search"))).toEqual(["GET /search?q=Health+Book"]);
        expect(effects).toContain("GET /pending.js");
        return;
      }

      if (route === "remove switch") {
        await button(page, "Switch page").click();
        await page.getByLabel("Expected destination URL", { exact: true }).fill("https://unreviewed.invalid/");
        await expect(page.locator("#manual-flow-verify-help")).toContainText("same origin");
        await button(page, "Remove Switch page").click();
        await expect(page.locator("#manual-flow-verify-help")).not.toContainText("same origin");
        expect((await verify()).status).toBe("passed");
        await button(page, "Restore Switch page").click();
        await expect(page.locator("#manual-flow-verify-help")).toContainText("same origin");
        await button(page, "Remove Switch page").click();
        await save();
        await reloadFlow();
        await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Fixture Book Search" });
        await expect(page.locator("#flow-destination-url")).toHaveCount(0);
        expect((await verify()).status).toBe("passed");
        return;
      }

      if (route === "explicit query") {
        await button(page, "Switch page").click();
        const address = page.getByLabel("Expected destination URL", { exact: true });
        await address.fill(source + "search?q=Other");
        await button(page, "Review destination").click();
        effects.length = 0;
        const wrong = await operation(page, "discovery-two-page/capture", () => button(page, "Run and review").click());
        expect(wrong.report.status).toBe("execution-error");
        expect(effects).toEqual(["GET /"]);
        await address.fill(source + "search?q=Health+Book");
        await button(page, "Review destination").click();
        const matching = await operation(page, "discovery-two-page/capture", () => button(page, "Run and review").click());
        expect(matching.report.status).toBe("passed");
        expect(matching.report.steps.at(-1).transition.actualUrl).toBe(source + "search?q=Health+Book");

        await save();
        await button(page, "New Flow").click();
        await page.locator("#manual-flow-name").fill("Fixture listing");
        await choose(1, "Browse listing", "Click");
        await save();
        await button(page, "Switch page").click();
        await page.getByLabel("Expected destination URL", { exact: true }).fill(new URL(listing, source).href);
        await button(page, "Review destination").click();
        effects.length = 0;
        const paginated = await operation(page, "discovery-two-page/capture", () => button(page, "Run and review").click());
        expect(paginated.report.status).toBe("passed");
        expect(paginated.report.steps.at(-1).transition.actualUrl).toBe(new URL(listing, source).href);
        expect(effects).toEqual(["GET /", "GET " + listing]);
        return;
      }

      const exactResults = source + "search?q=Health+Book";
      if (route === "reviewed results page") {
        const membership = await page.request.post(app + "/api/discovery-url-groups/save", { data: {
          name: "Books", expectedRevision: 0, pages: [{url: source}, {url: exactResults}]
        } });
        expect(membership.ok()).toBe(true);
      }
      const resultsScan = await rescan("Health Book", false);
      expect(resultsScan.observedUrl).toBe(exactResults);
      expect(resultsScan.url).toBe(route === "reviewed results page" ? exactResults : source + "search");
      await choose(3, "Health Book", "Click");
      await save();
      effects.length = 0;
      const terminal = await verify(true);
      expect(terminal.steps.at(-1)).toMatchObject({ status: "passed", transition: { actualUrl: source + "health" } });
      expect(effects).toEqual(["GET /", "GET /search?q=Health+Book", "GET /health"]);
      expect((await rescan("Add to cart", true)).observedUrl).toBe(source + "health");
      await choose(4, "Add to cart", "Click");
      await choose(5, "Visible page text", undefined, "Book added");
      await save();
      effects.length = 0;
      expect((await verify(true)).status).toBe("passed");
      expect(effects).toEqual(["GET /", "GET /search?q=Health+Book", "GET /health", "POST /basket-event"]);

      await reloadFlow();
      await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Fixture Book Search" });
      await expect(page.locator("#manual-flow-step-count")).toContainText("5 steps");
      await button(page, "Review test").click();
      await button(page, "Approve all steps").click();
      const approved = await operation(page, "saved-flow-tests/approve", () => button(page, "Save Test").click());
      await button(page, "Run Tests").click();
      await page.locator("#suite-site").selectOption(new URL(source).origin);
      await page.locator("#approved-tests").selectOption(approved.id);
      effects.length = 0;
      const finished = page.waitForResponse(async response =>
        response.url().includes("/api/runs/") && response.ok() && (await response.json()).state === "finished");
      await operation(page, "run", () => button(page, "Run selected test").click());
      await finished;
      await expect(page.locator("#run-status")).toContainText(/passed/i);
      expect(effects).toEqual(["GET /", "GET /search?q=Health+Book", "GET /health", "POST /basket-event"]);
      await button(page, "Test Execution History").click();
      await expect(page.getByRole("row").filter({ hasText: "Fixture Book Search" }).first()).toContainText(/passed/i);
    } finally {
      for (const instance of [server, site]) {
        instance.closeAllConnections();
        await new Promise<void>(resolve => instance.close(() => resolve()));
      }
      await rm(root, { recursive: true, force: true });
    }
  });
}
