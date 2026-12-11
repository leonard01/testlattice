import { test, expect } from "@playwright/test";
import { createReviewServer } from "../src/review-server.js";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Browser } from "playwright";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

test.use({ trace: "off" });

async function start(dir: string, browser: Browser) {
  const server = await createReviewServer(dir, browser);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: "http://127.0.0.1:" + (server.address() as AddressInfo).port };
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
}
async function request(url: string, body: unknown) {
  const response = await fetch(url + "/api/history/delete-all", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function seedHistoricalRun(dir: string, url: string | null, time: string, options: {
  title?: string;
  verdict?: "passed" | "assertion-failed" | "execution-error";
  state?: "finished" | "error" | "running";
  suiteId?: string;
} = {}) {
  const id = randomUUID();
  const folder = join(dir, "run-results", id);
  await mkdir(folder, { recursive: true });
  const report = {
    schemaVersion: 1, testId: id, title: options.title ?? "Historical case " + id.slice(0, 8),
    status: options.verdict ?? "passed", startedAt: time, durationMs: 120,
    steps: [], artifacts: {}, evidenceErrors: [],
  };
  const state = options.state ?? "finished";
  if (state === "finished") await writeFile(join(folder, "report.json"), JSON.stringify(report));
  await writeFile(join(folder, "run-metadata.json"), JSON.stringify({
    schemaVersion: 1, fileId: "reviewed-1700000000000-deadbeef.json",
    startedAt: time, state, suiteId: options.suiteId, ...(url ? { baseURL: url } : {}),
    ...(state === "error" ? { error: "Synthetic runner error for the original report only" } : {}),
  }));
  return id;
}

test.describe("Run trends", () => {
  test.use({ timezoneId: "Europe/London" });

  test("switches heatmap outcomes and charts, opens the recorded run and preserves day and scope", async ({ browser, page }) => {
    const dir = await mkdtemp(join(tmpdir(), "history-trends-"));
    let server: Server | undefined;
    const site = "https://tasks.example.test";
    const otherSite = "https://catalogue.example.test";
    const suiteId = randomUUID();
    const fileId = "reviewed-1700000000000-deadbeef.json";
    const instant = "2026-07-10T23:20:00.000Z";
    const earlier = "2026-07-10T22:59:00.000Z";
    try {
      const single = await seedHistoricalRun(dir, site + "/tasks?private=unused", instant, { title: "Standalone pass" });
      const suitePass = await seedHistoricalRun(dir, site, instant, { title: "Suite pass", suiteId });
      const failure = await seedHistoricalRun(dir, site, "2026-07-10T23:25:00.000Z", { title: "Wrong task count", verdict: "assertion-failed", suiteId });
      const error = await seedHistoricalRun(dir, site, "2026-07-10T23:29:00.000Z", { state: "error", suiteId });
      const reportError = await seedHistoricalRun(dir, site, "2026-07-09T23:29:00.000Z", { title: "Navigation error", verdict: "execution-error" });
      await seedHistoricalRun(dir, site, earlier, { title: "Earlier pass" });
      await seedHistoricalRun(dir, site, "2026-07-09T21:00:00.000Z", { title: "Passing day" });
      await seedHistoricalRun(dir, site, instant, { state: "running" });
      await seedHistoricalRun(dir, otherSite, instant, { title: "Catalogue pass" });
      const suite = join(dir, "run-results", "suites", suiteId);
      await mkdir(suite, { recursive: true });
      await writeFile(join(suite, "report.json"), JSON.stringify({
        id: suiteId, state: "finished", startedAt: instant, finishedAt: "2026-07-10T23:30:00.000Z", baseURL: site,
        tests: [
          { fileId, title: "Suite pass", state: "finished", verdict: "passed", runId: suitePass },
          { fileId, title: "Wrong task count", state: "finished", verdict: "assertion-failed", runId: failure },
          { fileId, title: "Could not run", state: "error", runId: error },
        ],
      }));

      let app = await start(dir, browser);
      server = app.server;
      const params = new URLSearchParams({ siteUrl: site, through: "2026-07-12", days: "7", timeZone: "Europe/London" });
      const readTrends = async () => (await (await fetch(app.url + "/api/history/trends?" + params)).json());
      const initial = await readTrends();
      expect(initial).toMatchObject({ available: { first: "2026-07-09", last: "2026-07-11" }, sites: [otherSite, site] });
      expect(initial.days).toHaveLength(7);
      expect(initial.days.find((day: { date: string }) => day.date === "2026-07-11")).toMatchObject({
        counts: { passed: 2, "assertion-failed": 1, "execution-error": 1 },
        runs: [
          { id: error, verdict: "execution-error" }, { id: failure, verdict: "assertion-failed" },
          ...[single, suitePass].sort().reverse().map(id => ({ id, verdict: "passed" })),
        ],
      });
      expect(initial.days.find((day: { date: string }) => day.date === "2026-07-10")).toMatchObject({
        counts: { passed: 1, "assertion-failed": 0, "execution-error": 1 },
        runs: [expect.objectContaining({ verdict: "passed" }), expect.objectContaining({ id: reportError })],
      });
      expect(JSON.stringify(initial)).not.toMatch(/private=unused|Synthetic runner error|\bsteps\b|\bartifacts\b/);
      for (const query of ["days=31", "through=2026-02-30", "timeZone=Unknown%2FZone"]) {
        expect((await fetch(app.url + "/api/history/trends?" + query)).status).toBe(400);
      }

      await page.goto(app.url);
      await page.getByRole("button", { name: "Test Execution History", exact: true }).click();
      await page.getByRole("button", { name: "Show graphs", exact: true }).click();
      const trends = page.getByRole("region", { name: "Run trends" });
      const chart = trends.locator("#history-trend-chart");
      const through = trends.getByLabel("Through");
      await through.fill("2026-07-12");
      const dayCell = chart.locator('button[data-date="2026-07-11"]');
      await expect(dayCell).toHaveAttribute("data-count", "3");
      await trends.getByLabel("Test suite or website", { exact: true }).selectOption(site);
      await expect(dayCell).toHaveAttribute("data-count", "2");
      await dayCell.click();
      await expect(dayCell).toHaveAttribute("aria-pressed", "true");
      await expect(dayCell).toHaveCSS("background-color", "rgb(107, 197, 144)");
      const rows = trends.getByRole("table").getByRole("row");
      await expect(rows.nth(1)).toContainText(/Standalone pass|Suite pass/);
      await expect(rows).toHaveCount(3);
      await trends.getByRole("radio", { name: "Failed", exact: true }).check();
      await expect(dayCell).toHaveAttribute("data-count", "2");
      await expect(dayCell).toHaveCSS("background-color", "rgb(239, 156, 166)");
      await expect(rows.nth(1)).toContainText("Execution error");
      await expect(rows.nth(2)).toContainText("Wrong task count");
      await rows.nth(2).getByRole("button", { name: "Open run" }).click();
      await expect(page.locator("#run-report-meta")).toContainText(failure);
      await page.getByRole("button", { name: "Back to history", exact: true }).click();
      await expect(dayCell).toHaveAttribute("aria-pressed", "true");
      await expect(trends.getByRole("radio", { name: "Failed", exact: true })).toBeChecked();
      await expect(trends.getByLabel("Inspect day")).toHaveValue("2026-07-11");
      await expect(through).toHaveValue("2026-07-12");
      await expect(trends.getByLabel("Test suite or website", { exact: true })).toHaveValue(site);

      const chartType = trends.getByLabel("Chart type");
      await chartType.selectOption("bars");
      await expect(chart.getByRole("img", { name: /^Stacked bars/ })).toBeVisible();
      await expect(rows).toHaveCount(5);
      await chartType.selectOption("line");
      await expect(chart.getByRole("img", { name: /^Line chart/ })).toBeVisible();
      await expect(rows).toHaveCount(5);
      await expect(trends.locator("#history-trend-status")).toHaveText("2 passed · 1 assertion failed · 1 execution error");
      await chartType.selectOption("heatmap");
      await expect(dayCell).toHaveCSS("background-color", "rgb(239, 156, 166)");
      await chart.locator('button[data-date="2026-07-12"]').click();
      await expect(trends.locator("#history-trend-status")).toHaveText("No retained runs on this day.");
      const passingDay = chart.locator('button[data-date="2026-07-09"]');
      await passingDay.click();
      await expect(passingDay.locator("strong")).toHaveText("0");
      await expect(trends.locator("#history-trend-status")).toHaveText("No failed runs on this day.");
      await trends.getByLabel("Inspect day").selectOption("2026-07-10");
      await expect(trends.locator("#history-trend-status")).toHaveText("0 assertion failed · 1 execution error");
      await trends.getByLabel("Date range").selectOption("30");
      await expect(chart.locator("button[data-date]")).toHaveCount(30);
      await expect(trends.getByLabel("Inspect day")).toHaveValue("2026-07-10");

      await stop(server);
      server = undefined;
      app = await start(dir, browser);
      server = app.server;
      expect(await readTrends()).toEqual(initial);
    } finally {
      if (server) await stop(server);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
async function seedMany(dir: string) {
  const websiteA = "https://www.saucedemo.com";
  const websiteB = "https://demo.playwright.dev";
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    ids.push(await seedHistoricalRun(dir, websiteA + "/inventory.html",
      new Date(Date.UTC(2026, 10, 21, 12, i, 0)).toISOString()));
  }
  for (let i = 0; i < 3; i++) {
    await seedHistoricalRun(dir, websiteB + "/todomvc/#/",
      new Date(Date.UTC(2026, 10, 21, 11, i, 0)).toISOString());
  }
  await seedHistoricalRun(dir, null, "2026-11-21T10:00:00.000Z");
  return { websiteA, websiteB, ids };
}

test("website suite dropdown paginates 10 executions and includes singles without duplicate run list", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "history-pages-"));
  let server: Server | undefined;
  try {
    const { websiteA, websiteB, ids } = await seedMany(dir);
    const app = await start(dir, browser);
    server = app.server;
    const query = "?siteUrl=" + encodeURIComponent(websiteA);
    const first = await (await fetch(app.url + "/api/history" + query + "&page=1")).json();
    expect(first).toMatchObject({
      selectedSiteUrl: websiteA, page: 1, pages: 2, pageSize: 10, total: 12,
    });
    expect(first.entries).toHaveLength(10);
    expect(first.entries[0].id).toBe(ids[11]);
    expect(first.entries.every((entry: any) => entry.siteUrl === websiteA)).toBe(true);
    const second = await (await fetch(app.url + "/api/history" + query + "&page=2")).json();
    expect(second).toMatchObject({ page: 2, pages: 2, total: 12 });
    expect(second.entries).toHaveLength(2);
    expect(second.entries[1].id).toBe(ids[0]);
    const other = await (await fetch(app.url + "/api/history?siteUrl=" +
      encodeURIComponent(websiteB))).json();
    expect(other.total).toBe(3);
    expect(other.entries).toHaveLength(3);
    const legacy = await (await fetch(app.url + "/api/history?siteUrl=__legacy__")).json();
    expect(legacy.total).toBe(1);
    const invalid = await fetch(app.url + "/api/history?page=-2");
    expect(invalid.status).toBe(400);

    await page.goto(app.url);
    await expect(page.locator("#history-panel")).toBeHidden();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(0);
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-site")).toHaveValue("__all__");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(10);
    await expect(page.locator("#history-page-info")).toContainText("Page 1 of 2");
    await page.locator("#history-site").selectOption(websiteA);
    await expect(page.locator("#history-site")).toHaveValue(websiteA);
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(10);
    await expect(page.locator("#history-suite-list .history-entry").first())
      .toContainText(websiteA);
    await expect(page.locator("#history-page-info")).toContainText("Page 1 of 2");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(2);
    await expect(page.locator("#history-page-info")).toContainText("Page 2 of 2");
    await expect(page.getByRole("button", { name: "Next", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(10);
    await page.locator("#history-site").selectOption(websiteB);
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(3);
    await expect(page.locator("#history-page-info")).toContainText("Page 1 of 1");
    await page.locator("#nav-run").click();
    await expect(page.locator("#history-panel")).toBeHidden();
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-site")).toHaveValue(websiteB);
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(3);
  } finally {
    if (server) await stop(server);
    await rm(dir, { recursive: true, force: true });
  }
});

test("Delete All History requires confirmation, removes reports globally but keeps approved scripts and unrelated files", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "history-delete-"));
  let server: Server | undefined;
  try {
    const seeded = await seedMany(dir);
    const approved = "reviewed-1700000000000-deadbeef.json";
    await writeFile(join(dir, approved),
      await readFile("examples/add-task.json", "utf8"));
    const resultsDir = join(dir, "run-results");
    await writeFile(join(resultsDir, "keep.txt"), "not a run");
    await mkdir(join(resultsDir, "unrelated"), { recursive: true });
    await writeFile(join(resultsDir, "unrelated", "keep.txt"), "not a run");
    const app = await start(dir, browser);
    server = app.server;

    expect((await request(app.url, { confirmed: false })).status).toBe(400);
    expect((await request(app.url, {
      confirmed: true, confirmationText: "WRONG",
    })).status).toBe(400);

    await page.goto(app.url);
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(10);
    await page.getByRole("button", { name: "Show graphs", exact: true }).click();
    await page.getByLabel("Through").fill("2026-11-21");
    await expect(page.locator('#history-trend-chart button[data-date="2026-11-21"]')).toHaveAttribute("data-count", "16");
    await page.getByRole("button", { name: "Delete All History" }).click();
    await page.getByRole("dialog", { name: "Delete all history", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
    const stillThere = await (await fetch(app.url + "/api/history")).json();
    expect(stillThere.sites).toHaveLength(3);
    await page.getByRole("button", { name: "Delete All History" }).click();
    await page.getByRole("dialog", { name: "Delete all history", exact: true }).getByRole("button", { name: "Delete all history", exact: true }).click();
    await expect(page.locator("#history-status")).toContainText("0 of 0 saved executions");
    await expect(page.locator("#history-trend-coverage")).toContainText("No retained runs for this website");
    await expect(page.locator('#history-trend-chart button[data-date="2026-11-21"]')).toHaveAttribute("data-empty", "true");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(0);
    expect((await (await fetch(app.url + "/api/history")).json()).sites).toHaveLength(0);
    expect((await fetch(app.url + "/api/runs/" + seeded.ids[0])).status).toBe(404);
    expect((await readdir(dir))).toContain(approved);
    expect((await readdir(resultsDir))).toContain("keep.txt");
    expect((await readdir(join(resultsDir, "unrelated")))).toContain("keep.txt");

    await stop(app.server);
    server = undefined;
    const restarted = await start(dir, browser);
    server = restarted.server;
    expect((await (await fetch(restarted.url + "/api/history")).json()).entries).toHaveLength(0);
    expect((await (await fetch(restarted.url + "/api/tests")).json()).tests
      .some((entry: {id: string}) => entry.id === approved)).toBe(true);
  } finally {
    if (server) await stop(server);
    await rm(dir, { recursive: true, force: true });
  }
});

test("Delete All History rejects deletion while a script is running", async ({ browser }) => {
  const dir = await mkdtemp(join(tmpdir(), "history-busy-"));
  let server: Server | undefined;
  try {
    const definition = JSON.parse(await readFile("examples/add-task.json", "utf8"));
    const incorrect = definition.steps.find((entry: any) => entry.id === "empty");
    incorrect.action.expected = "1000 tasks, 0 completed";
    const id = "reviewed-1700000000000-deadbeef.json";
    await writeFile(join(dir, id), JSON.stringify(definition));
    const app = await start(dir, browser);
    server = app.server;
    const started = await fetch(app.url + "/api/run", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, baseURL: "http://127.0.0.1:3000", timeoutMs: 3000 }),
    });
    expect(started.status).toBe(202);
    expect((await request(app.url, {
      confirmed: true, confirmationText: "DELETE ALL HISTORY",
    })).status).toBe(409);
    const job = await started.json();
    await expect.poll(async () =>
      (await (await fetch(app.url + "/api/runs/" + job.id)).json()).state,
    { timeout: 15_000 }).toBe("finished");
    const deleted = await request(app.url, {
      confirmed: true, confirmationText: "DELETE ALL HISTORY",
    });
    expect(deleted.status).toBe(200);
    expect((await (await fetch(app.url + "/api/history")).json()).entries).toHaveLength(0);
  } finally {
    if (server) await stop(server);
    await rm(dir, { recursive: true, force: true });
  }
});
