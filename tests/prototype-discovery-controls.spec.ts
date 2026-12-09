import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Browser } from "playwright";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";
import { createReviewServer } from "../src/review-server.js";
import { runDiscoveryFlow } from "../src/runner.js";

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function setup(browser: Browser, request: APIRequestContext) {
  const root = await mkdtemp(join(tmpdir(), "prototype-flow-"));
  const fixture = createDiscoveryElementsFixture();
  const url = await listen(fixture) + "/prototype-controls";
  const review = await createReviewServer(root, browser, async () => { throw new Error("Unexpected model call"); });
  const reviewURL = await listen(review);
  const post = (path: string, data: object) => request.post(reviewURL + "/api/" + path, { data });
  const scanResponse = await post("discovery-elements/scan", { url });
  expect(scanResponse.ok()).toBe(true);
  const scan = await scanResponse.json();
  const selected: {id: string; name: string}[] = scan.elements.map(({id, name}: {id: string; name: string}) => ({ id, name }));
  const saved = await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0, selected });
  expect(saved.ok()).toBe(true);
  return {
    post, url, reviewURL, selected,
    async close() {
      await Promise.all([fixture, review].map(server => new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      })));
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function authorFlow(page: Page, f: Awaited<ReturnType<typeof setup>>, name: string, inputs: string[][]) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto(f.reviewURL);
  await button("Discovery").click();
  await button("Flows").click();
  await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
  await button("Create/Edit Flows").click();
  await button("New Flow").click();
  await page.getByRole("textbox", { name: "Flow name", exact: true }).fill(name);
  for (const [index, [element, interaction, value]] of inputs.entries()) {
    await button("Add step").click();
    const number = index + 1;
    await page.getByLabel(`Step ${number} element`, { exact: true }).selectOption({ label: element });
    await page.getByLabel(`Step ${number} interaction`, { exact: true }).selectOption({ label: interaction });
    if (value) await page.getByLabel(`Step ${number} ${interaction === "Find text" ? "expected text" : "value"}`, { exact: true }).fill(value);
  }
  const savedResponse = page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save"));
  await button("Save flow").click();
  const saved = await (await savedResponse).json();
  expect(saved.flows[0].name).toBe(name);
  await button("Verify with test run").click();
  await expect(page.locator("#manual-flow-verdict")).toContainText("Passed", { timeout: 15_000 });
  await expect(page.locator("#manual-flow-run-counts")).toContainText(`${inputs.length} passed`);
  return saved;
}

async function approveAndRun(page: Page, request: APIRequestContext, f: Awaited<ReturnType<typeof setup>>, flowId: string,
  name: string, review: () => Promise<void>) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("New Test").click();
  await page.locator("#base-url").fill(f.url);
  await page.locator("#test-name").fill(name);
  await page.getByLabel("Generate with").selectOption("saved-flow");
  await page.getByLabel("Saved flow to reuse", { exact: true }).selectOption(flowId);
  await button("Generate draft").click();
  await review();
  await button("Approve all steps").click();
  const approval = page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve"));
  await button("Save Test").click();
  const { id } = await (await approval).json();
  const started = await f.post("run", { id, baseURL: f.url });
  expect(started.status()).toBe(202);
  const job = await started.json();
  await expect.poll(async () => (await request.get(f.reviewURL + "/api/runs/" + job.id).then(r => r.json())).report?.status,
    { timeout: 15_000 }).toBe("passed");
}

test("prototype native values are verified on the fixture and retained in an approved test @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await setup(browser, request);
  try {
    const inputs = [
      ["slider1 (Slider)", "Set slider value", "6"], ["date1 (Date input)", "Set date", "2026-08-12"],
      ["time1 (Time input)", "Set time", "12:30"], ["color1 (Color input)", "Set colour", "#336699"], ["button1 (Button)", "Click"],
      ["Visible page text", "Find text", "6 / 2026-08-12 / 12:30 / #336699"],
    ];
    const saved = await authorFlow(page, f, "Prototype values", inputs);
    await approveAndRun(page, request, f, saved.flows[0].id, "Approved prototype values", async () => {
      const cards = page.locator("#step-list .step");
      for (const [index, [, action, value]] of inputs.slice(0, 4).entries()) {
        await expect(cards.nth(index + 1)).toContainText(action);
        await expect(cards.nth(index + 1)).toContainText(value!);
      }
    });

    let revision = saved.revision;
    const source = saved.flows[0];
    for (const [index, value] of [[0, "7"], [1, "2027-01-01"], [2, "12:31"]] as const) {
      const steps = source.steps.map((step: {value?: string}, current: number) => current === index ? { ...step, value } : step);
      const updated = await f.post("manual-discovery-flows/save", { url: f.url, id: source.id, name: source.name, expectedRevision: revision, steps });
      expect(updated.ok()).toBe(true);
      revision = (await updated.json()).revision;
      const verified = await f.post("manual-discovery-flows/verify", { url: f.url, id: source.id, expectedRevision: revision, expectedElementRevision: 1 });
      const result = await verified.json();
      expect(result).toMatchObject({ status: "failed", passed: index, failed: 1, notExecuted: inputs.length - index - 1 });
      expect(result.steps[index].reason).toContain("value is invalid");
    }
    const color = f.selected.find(element => element.name === "color1")!;
    const invalid = await f.post("manual-discovery-flows/save", { url: f.url, id: source.id, name: source.name, expectedRevision: revision,
      steps: [{ id: randomUUID(), elementId: color.id, action: "set-color", value: "blue" }] });
    expect(invalid.status()).toBe(400);
  } finally { await f.close(); }
});

test("native disclosure and switch keep the requested state across repeated actions @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await setup(browser, request);
  try {
    const saved = await authorFlow(page, f, "Prototype states", [
      ["disclosure1 (Disclosure)", "Expand"], ["switch1 (Switch)", "Turn on"], ["disclosure1 (Disclosure)", "Expand"], ["switch1 (Switch)", "Turn on"],
      ["button2 (Button)", "Click"], ["Visible page text", "Find text", "Expanded / On"],
      ["disclosure1 (Disclosure)", "Collapse"], ["switch1 (Switch)", "Turn off"], ["disclosure1 (Disclosure)", "Collapse"], ["switch1 (Switch)", "Turn off"],
      ["button2 (Button)", "Click"], ["Visible page text", "Find text", "Collapsed / Off"],
    ]);
    await approveAndRun(page, request, f, saved.flows[0].id, "Approved prototype states", async () => {
      const cards = page.locator("#step-list .step");
      await expect(cards.nth(1)).toContainText("Expand");
      await expect(cards.nth(2)).toContainText("Turn on");
      await expect(cards.nth(7)).toContainText("Collapse");
      await expect(cards.nth(8)).toContainText("Turn off");
    });
  } finally { await f.close(); }
});

test("bundled file attachment is approved and replayed without a user-supplied path @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await setup(browser, request);
  try {
    const saved = await authorFlow(page, f, "Prototype attachment", [
      ["file1 (File input)", "Attach demo file"], ["Visible page text", "Find text", "discovery-demo.txt / Discovery demo sample"],
    ]);
    const source = saved.flows[0];
    expect(source.steps[0]).not.toHaveProperty("value");
    await approveAndRun(page, request, f, source.id, "Approved prototype attachment", async () => {
      await expect(page.locator("#step-list .step").nth(1)).toContainText("Attach demo file");
    });
    const forged = await f.post("manual-discovery-flows/save", { url: f.url, id: source.id, name: source.name,
      expectedRevision: saved.revision, steps: [{ ...source.steps[0], value: "synthetic-path.txt" }] });
    expect(forged.status()).toBe(400);
  } finally { await f.close(); }
});

test("demo attachment rejects another page and a multiple-file input", async ({ browser }) => {
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><input id="demo-attachment" type="file" ${req.url === "/prototype-controls" ? "multiple" : ""}>`);
  });
  const origin = await listen(server);
  try {
    for (const [path, message] of [["/another-page", "only on the local prototype fixture"], ["/prototype-controls", "target has changed"]]) {
      const url = origin + path;
      const report = await runDiscoveryFlow({ schemaVersion: 1, id: randomUUID(), title: "Unsupported attachment", version: 1, sourceUrl: url,
        steps: [
          { id: "navigate", description: "Open fixture", action: { kind: "navigate", url } },
          { id: "attach", description: "Attach demo file", action: { kind: "click", target: { by: "css", value: "#demo-attachment" } } },
        ] }, url, new Map([["attach", { type: "file" }]]), browser);
      expect(report.status).toBe("execution-error");
      expect(report.steps[0].status).toBe("passed");
      expect(report.steps[1].error).toContain(message);
    }
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});
