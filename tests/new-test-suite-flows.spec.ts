import {openDiscoverySuite} from "./open-discovery-suite.js";
import { expect, test } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
    await openDiscoverySuite(page, groupId);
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

test("Pages for flows separates exact suite URLs from standalone history and clears a stale selection", async ({ browser, page, request }) => {
  const root = await mkdtemp(join(tmpdir(), "membership-picker-"));
  const server = await createReviewServer(root, browser);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Missing port");
  const base = "http://127.0.0.1:" + addr.port;
  const origin = "https://books.example.test", paper = origin + "/books?edition=paper", digital = origin + "/books?edition=digital";
  try {
    const save = async (data: object) => {
      const response = await request.post(base + "/api/discovery-url-groups/save", {data});
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const first = await save({expectedRevision:0,name:"Books",pages:[{url:paper}]});
    const books = first.groups[0].id;
    await save({expectedRevision:1,name:"Editions",initialSuiteId:books,pages:[{url:paper},{url:digital}]});
    const last = await save({expectedRevision:2,name:"Music",pages:[{url:origin + "/music"}]});
    const music = last.groups.find((group: {name:string}) => group.name === "Music").id;
    // Standalone scan history is an independent persisted catalogue.
    const standalone = origin + "/standalone";
    await writeFile(join(root, "discovery-scan-history.json"), JSON.stringify({schemaVersion:1,urls:[standalone,paper]}));
    await page.goto(base);
    await page.getByRole("button", {name:"Discovery",exact:true}).click();
    const suite = page.locator("#workspace-suite"), history = page.locator("#manual-flow-history");
    await openDiscoverySuite(page, books);
    await page.locator("#show-manual-flows").click();
    const members = history.locator('optgroup[label="Active suite pages"] option');
    await expect(members).toHaveText([paper,digital]);
    await expect(history.locator('optgroup[label="Other previously scanned pages"] option')).toHaveText([standalone]);
    await history.selectOption(digital);
    await expect(page.locator("#manual-flow-url")).toHaveValue(digital);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/test-suites/pages?suiteId=" + music, async route => {
      await held;
      await route.fulfill({status:503, json:{error:"Fixture read failure"}});
    });
    try {
      await suite.selectOption(music);
      await expect(members).toHaveCount(0);
    } finally { release(); }
    await expect(page.locator("#manual-flow-history-warning")).toBeVisible();
    await expect(history.locator('optgroup[label="Previously scanned pages"] option')).toHaveText([standalone,paper]);
    await history.selectOption(standalone);
    await expect(page.locator("#manual-flow-url")).toHaveValue(standalone);
    await suite.selectOption(books);
    await expect(members).toHaveText([paper,digital]);
    await expect(page.locator("#manual-flow-history-warning")).toBeHidden();
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, {recursive:true,force:true});
  }
});
