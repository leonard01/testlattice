import { expect, test, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot open test server");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

const button = (page: Page, label: string) => page.getByRole("button", { name: label, exact: true });

async function operation(page: Page, route: string, action: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/api/" + route) && response.request().method() === "POST"),
    action(),
  ]);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test("ordinary Add Flow finds exact page URLs without choosing a suite or group #338", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "ordinary-suite-reuse-"));
  const events: string[] = [];
  const results = "/search?q=Health+Book";
  const product = "/health";
  const fixture = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    events.push(req.method + " " + req.url);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/") {
      res.end('<form method="get" action="/search"><label for="q">Find books</label><input name="q" id="q"><input type="submit" value="Search"></form>');
    } else if (req.url === results) {
      res.end('<h1>Search results</h1><a id="product" href="/health">Health Book</a>');
    } else if (req.url === product) {
      res.end('<h1>Health Book</h1><button id="basket">Add to cart</button><output></output><script>' +
        'document.querySelector("button").onclick = async () => {' +
        'const response = await fetch("/add-to-basket",{method:"POST"});' +
        'if (response.ok) document.querySelector("output").textContent = await response.text();' +
        '};</script>');
    } else if (req.url === "/add-to-basket" && req.method === "POST") {
      res.end("Basket contains Health Book × 1");
    } else {
      res.end("<h1>Other catalogue</h1>");
    }
  });
  const origin = await listen(fixture);
  const home = origin + "/";
  const search = origin + results;
  const book = origin + product;
  const outside = origin + "/search?q=Other";
  let server = await createReviewServer(root, browser);
  let app = await listen(server);
  const gf = (id: string) => page.locator("#gf-" + id);
  const rows = gf("steps").locator(":scope > li");

  async function createSuite(name: string, urls: string[]) {
    await button(page, "New suite").click();
    const editor = page.locator("#element-group-editor");
    await editor.getByLabel("Suite name", { exact: true }).fill(name);
    for (const [index, url] of urls.entries()) {
      if (index) await button(page, "Add URL").click();
      await editor.getByLabel("Page " + (index + 1) + " URL", { exact: true }).fill(url);
    }
    await button(page, "Create suite").click();
    await expect(editor).toBeHidden();
    return page.locator("#workspace-suite").inputValue();
  }

  async function scan(url: string, names: string[]) {
    await button(page, "Elements").click();
    await button(page, "Scan a single page").click();
    await page.getByLabel("Page URL", { exact: true }).fill(url);
    const found = await operation(page, "discovery-elements/scan", () => button(page, "Scan page").click());
    for (const label of names) {
      const item = found.elements.find((item: { description?: { text: string } }) => item.description?.text === label);
      const row = page.locator("tr[data-element-id=" + JSON.stringify(item.id) + "]");
      await row.getByRole("checkbox").check();
      await row.getByRole("textbox").fill(label);
    }
    await operation(page, "discovery-elements/save", () => button(page, "Save selected elements").click());
  }

  async function pageFlow(url: string) {
    const input = page.getByLabel("Flow page URL", { exact: true });
    await input.fill(url);
    await button(page, "Create/Edit Flows").click();
    await expect(page.getByLabel("Saved flow", { exact: true })).toBeVisible();
  }

  async function ordinary(url: string, title: string, steps: { label: string; action?: string; value?: string }[]) {
    await pageFlow(url);
    await button(page, "New Flow").click();
    const name = page.locator("#manual-flow-name");
    await name.fill(title);
    for (const [index, step] of steps.entries()) {
      await button(page, "Add step").click();
      const number = index + 1;
      const field = page.getByLabel("Step " + number + " element", { exact: true });
      const option = field.locator("option").filter({ hasText: step.label }).first();
      await field.selectOption((await option.getAttribute("value"))!);
      if (step.action)
        await page.getByLabel("Step " + number + " interaction", { exact: true }).selectOption({ label: step.action });
      if (step.value)
        await page.getByLabel("Step " + number + " value", { exact: true })
          .or(page.getByLabel("Step " + number + " expected text", { exact: true })).first().fill(step.value);
    }
    await operation(page, "manual-discovery-flows/save", () => button(page, "Save flow").click());
    await expect(page.locator("#manual-flow-save-status")).toContainText("Flow saved");
    await pageFlow(url);
    await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: title });
    await expect(name).toHaveValue(title);
  }

  try {
    await page.goto(app);
    await button(page, "Discovery").click();
    await createSuite("First Home suite", [home]);
    await createSuite("Second Home suite", [home]);
    await button(page, "Flows").click();
    await ordinary(outside, "Another suite flow", [{ label: "Visible page text", value: "Other catalogue" }]);
    await scan(home, ["Find books", "Search"]);
    await scan(search, ["Health Book"]);
    await scan(book, ["Add to cart"]);

    await button(page, "Flows").click();
    await ordinary(home, "Book action", [{ label: "Find books", action: "Enter text", value: "Health Book" }, { label: "Search", action: "Click" }]);
    await ordinary(search, "Book action", [{ label: "Health Book", action: "Click" }]);
    await ordinary(book, "Add book to basket", [{ label: "Add to cart", action: "Click" }]);
    await page.reload();
    await button(page, "Discovery").click();
    await button(page, "Flows").click();
    await pageFlow(home);
    await expect(page.getByLabel("Saved flow", { exact: true }).locator("option")).toContainText(["Choose a saved flow", "Book action"]);
    await button(page, "New Flow").click();
    await page.locator("#manual-flow-name").fill("Complete Book Journey");
    await page.locator("#flow-page-canvas").getByRole("button", { name: "Add Flow", exact: true }).click();
    await expect(gf("picker"), "Add Flow should open from ordinary authoring without group selection").toBeVisible();
    await expect(gf("source").locator("option")).toHaveCount(2);
    for (const [index, url] of [home, search, book].entries()) {
      if (index) await gf("add-flow").click();
      if (url === search) {
        await gf("scanned-source").selectOption(search);
        await expect(gf("source-url")).toHaveValue(search);
        await gf("load-page").click();
      } else if (url === book) {
        await gf("source-url").fill("https://other.example/");
        await gf("load-page").click();
        await expect(gf("status")).toContainText("same website");
        await gf("source-url").fill(book);
        await gf("load-page").click();
      }
      await expect(gf("source").locator("option").filter({ hasText: "Another suite flow" })).toHaveCount(0);
      const name = index === 2 ? "Add book to basket" : "Book action";
      const item = gf("source").locator("option").filter({ hasText: name + " · " + url + " (page flow)" });
      await expect(item).toHaveCount(1);
      await gf("source").selectOption((await item.getAttribute("value"))!);
      await expect(rows).toHaveCount(index + 1);
    }
    await gf("step-editor").locator("summary").click();
    await gf("page").selectOption(book);
    await gf("element").selectOption("find-text");
    await gf("value").fill("Basket contains Health Book × 1");
    await gf("add-step").click();
    await operation(page, "components/change", () => gf("save").click());
    await expect(gf("status")).toContainText("Flow saved");
    await gf("close").click();
    await pageFlow(home);
    await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Book action" });
    await expect(page.locator("#manual-flow-name")).toHaveValue("Book action");
    const expand = button(page, "Expand all");
    if (await expand.isEnabled()) await expand.click();
    await page.locator("#flow-page-canvas").getByLabel("Step 1 value", { exact: true }).fill("Changed after insertion");
    await operation(page, "manual-discovery-flows/save", () => button(page, "Save flow").click());
    await close(server);
    server = await createReviewServer(root, browser);
    app = await listen(server);
    await page.goto(app);
    await button(page, "Discovery").click();
    await button(page, "Flows").click();
    await pageFlow(home);
    await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Complete Book Journey (page composition)" });
    await expect(rows).toHaveCount(4);
    const expected = ["GET /", "GET " + results, "GET " + product, "POST /add-to-basket"];
    events.length = 0;
    const verified = await operation(page, "components/verify", () => gf("verify").click());
    expect(verified).toMatchObject({ status: "passed", passed: 5, failed: 0 });
    expect(events).toEqual(expected);
    await operation(page, "components/draft", () => gf("review").click());
    await button(page, "Approve all steps").click();
    const approved = await operation(page, "saved-flow-tests/approve", () => button(page, "Save Test").click());
    await button(page, "Run Tests").click();
    await page.locator("#suite-site").selectOption(origin);
    await page.locator("#approved-tests").selectOption(approved.id);
    events.length = 0;
    const finished = page.waitForResponse(async response => response.url().startsWith(app+"/api/runs/") &&
      response.ok() && (await response.json()).state !== "running");
    const launched = await operation(page, "run", () => button(page, "Run selected test").click());
    const report = await finished;
    expect(report.url()).toBe(app+"/api/runs/"+launched.id);
    expect((await report.json()).report.status).toBe("passed");
    await expect(page.locator("#run-status")).toContainText(/passed/i);
    expect(events).toEqual(expected);
    await button(page, "Test Execution History").click();
    await expect(page.getByRole("row").filter({ hasText: "Complete Book Journey" }).first()).toContainText(/passed/i);
  } finally {
    await Promise.all([close(server), close(fixture)]);
    await rm(root, { recursive: true, force: true });
  }
});
