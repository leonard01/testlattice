import { expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

test("New Test finds saved page and reusable flows by suite and keeps the selected start page and membership", async ({ browser, page, request }) => {
  const root = await mkdtemp(join(tmpdir(), "new-test-suite-"));
  const server = await createReviewServer(root, browser);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Missing port");
  const base = "http://127.0.0.1:" + addr.port;
  const shop = "https://shop.example.test", books = shop + "/books", music = shop + "/music";
  const post = async (path: string, data: object) => {
    const response = await request.post(base + "/api/" + path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const step = () => ({ id: crypto.randomUUID(), action: "find-text", value: "Catalogue" });
  try {
    const group = await post("discovery-url-groups/save", { expectedRevision: 0, name: "Books", pages: [{url: shop + "/"}, {url: books}] });
    const groupId = group.groups[0].id;
    await post("discovery-url-groups/save", { expectedRevision: 1, name: "Music", pages: [{url: music}] });
    await post("manual-discovery-flows/save", { expectedRevision: 0, url: music, name: "Browse music", steps: [step()] });
    const component = await post("components/change", { groupId, suiteId: null, expectedRevision: 0, mode: "save",
      name: "Check catalogue", nodes: [{kind: "step", url: books, step: step()}] });
    await page.goto(base);
    await page.getByRole("button", {name: "Discovery", exact: true}).click();
    await page.locator("#element-group-select").selectOption(groupId);
    await page.getByRole("button", {name: "Flows", exact: true}).click();
    await page.getByLabel("Flow page URL").fill(books);
    await page.getByRole("button", {name: "Create/Edit Flows"}).click();
    await page.getByRole("button", {name: "New Flow", exact: true}).click();
    await page.locator("#manual-flow-name").fill("Browse books");
    await page.getByRole("button", {name: "Add step", exact: true}).click();
    await page.getByLabel("Step 1 element", {exact: true}).selectOption({label: "Visible page text"});
    await page.getByLabel("Step 1 expected text").fill("Catalogue");
    await page.locator("#manual-flow-save").click();
    await expect(page.locator("#manual-flow-save-status")).toContainText("Available in New Test under Books.");
    const pageFlowId = await page.locator("#manual-flow-selection").inputValue();
    await page.locator("#nav-new").click();
    const suite = page.locator("#new-test-suite"), flow = page.locator("#new-test-saved-flow");
    await expect(suite.locator("option", {hasText: "Books"})).toHaveCount(1);
    await page.locator("#base-url").fill(books);
    await expect(flow.locator("option", {hasText: "Browse books"})).toHaveCount(1);
    await expect(flow.locator("option", {hasText: "Check catalogue"})).toHaveCount(0);
    await page.locator("#base-url").fill("");
    await suite.selectOption({label: "Music"});
    await expect(flow.locator("option", {hasText: "Browse music"})).toHaveCount(1);
    await suite.selectOption(groupId);
    await expect(flow.locator("option")).toHaveCount(3);
    await expect(flow.locator("option", {hasText: "Browse music"})).toHaveCount(0);
    await expect(flow.locator("option",{hasText:"Check catalogue"})).toHaveText("Check catalogue · 1 step · 1 page · /books");
    for (const [id, name] of [[pageFlowId, "Book browsing"], [component.id, "Catalogue check"]]) {
      if (name === "Catalogue check") {
        await page.reload();
        await page.getByRole("button", {name: "New Test", exact: true}).first().click();
        await suite.selectOption(groupId);
      }
      await flow.selectOption(id);
      await expect(page.locator("#base-url")).toHaveValue(books);
      await page.locator("#test-name").fill(name);
      await page.locator("#generate").click();
      await expect(page.locator("#draft-title")).toContainText(name);
      await expect(page.locator("#approve-test-suite")).toHaveValue(groupId);
      await page.locator("#review-add-all").click();
      await page.locator("#save").click();
      const lookup = async () => (await (await request.get(base + "/api/test-suites")).json()).suites
        .find((item: {id:string}) => item.id === groupId).tests.length;
      await expect.poll(lookup).toBe(name === "Book browsing" ? 1 : 2);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
