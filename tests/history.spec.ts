import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createReviewServer } from "../src/review-server.js";
import { mkdtemp, readFile, readdir, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright";
import type { RunReport, TestDefinition } from "../src/domain.js";

test.use({ trace: "off" });

async function start(dir: string, browser: Browser) {
  const server = await createReviewServer(dir, browser);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    server,
    url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
  };
}
async function stop(server: Server) {
  await new Promise<void>((done, reject) => {
    server.close((error) => error ? reject(error) : done());
    server.closeAllConnections();
  });
}
async function post(url: string, path: string, body: unknown) {
  const response = await fetch(url + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
async function completion(url: string, path: string) {
  let latest: any;
  await expect.poll(async () => {
    const response = await fetch(url + path);
    latest = await response.json();
    return latest.state;
  }, { timeout: 20000 }).toBe("finished");
  return latest;
}
async function seed(dir: string) {
  const fixture = JSON.parse(await readFile("examples/add-task.json", "utf8")) as TestDefinition;
  const ids: string[] = [];
  for (const index of [0, 1]) {
    const definition = structuredClone(fixture);
    definition.id = "history-case-" + index;
    definition.title = index ? "Known failing history case" : "Passing history case";
    if (index) {
      const step = definition.steps.find((item) => item.id === "empty")!;
      if (step.action.kind !== "assert-text") throw new Error("Expected text assertion");
      step.action.expected = "999 tasks, 0 completed";
    }
    const id = "reviewed-" + String(Date.now() + index) + "-" +
      String(index + 10).padStart(8, "0") + ".json";
    await writeFile(join(dir, id), JSON.stringify(definition));
    ids.push(id);
  }
  return ids;
}

test("run/suite reports and failure evidence survive a full review-server restart", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ui-history-"));
  const ids = await seed(dir);
  let current: Server | undefined;
  try {
    let session = await start(dir, browser);
    current = session.server;
    const url = session.url;
    const single = await post(url, "/api/run", {
      id: ids[0], baseURL: "http://127.0.0.1:3000",
    });
    expect(single.status).toBe(202);
    const passed = await completion(url, "/api/runs/" + single.data.id);
    expect(passed.report.status).toBe("passed");

    const failure = await post(url, "/api/run", {
      id: ids[1], baseURL: "http://127.0.0.1:3000", timeoutMs: 500,
    });
    expect(failure.status).toBe(202);
    const failed = await completion(url, "/api/runs/" + failure.data.id);
    expect(failed.report.status).toBe("assertion-failed");
    expect(failed.artifacts.trace).toMatch(/trace.zip$/);

    const suiteStarted = await post(url, "/api/suites", {
      ids, baseURL: "http://127.0.0.1:3000", timeoutMs: 500,
    });
    expect(suiteStarted.status).toBe(202);
    const suite = await completion(url, "/api/suites/" + suiteStarted.data.id);
    const passingReport = suite.tests[0].verdict === "passed" ? undefined :
      await (await fetch(url + "/api/runs/" + suite.tests[0].runId)).json();
    expect(suite.summary, JSON.stringify(passingReport?.report?.steps.find((step: { status: string }) => step.status === "execution-error") ??
      passingReport?.report?.error ?? suite.tests)).toMatchObject({
      total: 2, completed: 2, passed: 1, failed: 1,
    });

    const before = await (await fetch(url + "/api/history")).json();
    // One website suite, three executions (two single runs and one batch).
    // Four individual member reports are NOT displayed separately.
    expect(before.sites).toEqual([{
      siteUrl: "http://127.0.0.1:3000", label: "http://127.0.0.1:3000", executions: 3,
    }]);
    expect(before.entries).toHaveLength(3);
    expect(before.entries.filter((entry: any) => entry.kind === "single")).toHaveLength(2);
    expect(before.entries.filter((entry: any) => entry.kind === "batch")).toHaveLength(1);
    expect(before.entries.every((entry: any) =>
      entry.siteUrl === "http://127.0.0.1:3000")).toBe(true);

    const metadata = JSON.parse(await readFile(join(
      dir, "run-results", failed.id, "run-metadata.json"), "utf8"));
    expect(metadata).toMatchObject({
      schemaVersion: 1, fileId: ids[1], state: "finished",
    });

    await stop(session.server);
    current = undefined;
    session = await start(dir, browser);
    current = session.server;
    const restored = await (await fetch(session.url + "/api/history")).json();
    expect(restored.entries).toHaveLength(3);
    expect(restored.sites).toEqual(before.sites);
    expect(restored.entries.map((entry: any) => entry.id)).toEqual(
      before.entries.map((entry: any) => entry.id));

    const restoredRun = await (await fetch(
      session.url + "/api/runs/" + failed.id)).json();
    expect(restoredRun.state).toBe("finished");
    expect(restoredRun.report.status).toBe("assertion-failed");
    expect(restoredRun.report.steps.find((step: any) => step.id === "empty")?.expected)
      .toBe("999 tasks, 0 completed");
    expect(restoredRun.diagnosis.kind).toBe("assertion-mismatch");
    const screenshot = await fetch(session.url + restoredRun.artifacts.screenshot);
    expect(screenshot.status).toBe(200);
    expect(screenshot.headers.get("content-type")).toContain("image/png");
    expect((await screenshot.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const trace = await fetch(session.url + restoredRun.artifacts.trace);
    expect(trace.status).toBe(200);
    expect(trace.headers.get("content-type")).toContain("application/zip");
    expect((await trace.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const restoredSuite = await (await fetch(
      session.url + "/api/suites/" + suite.id)).json();
    expect(restoredSuite.verdict).toBe("failed");
    expect(restoredSuite.summary).toMatchObject({
      passed: 1, failed: 1, completed: 2,
    });
    expect(restoredSuite.tests.every((entry: any) => entry.detailAvailable)).toBe(true);
    const report = await (await fetch(
      session.url + restoredSuite.report)).json();
    expect(report.summary.failed).toBe(1);

    // History is collapsed, last on the page, and combines single/batch
    // executions under the same named website without duplicating members.
    await page.goto(session.url);
    await expect(page.locator("#history-panel")).toBeHidden();
    await expect(page.locator("#nav-diagnostics")).toBeVisible();
    await expect(page.locator("#diagnostics-panel").locator("section").last()).toHaveAttribute("id", "history-panel");
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-site")).toHaveValue("__all__");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(3);
    await page.locator("#history-site").selectOption("http://127.0.0.1:3000");
    await expect(page.locator("#history-site")).toHaveValue("http://127.0.0.1:3000");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(3);
    await expect(page.locator("#history-run-list")).toHaveCount(0);
    await expect(page.locator("#history-page-info")).toContainText("Page 1 of 1");
    await page.locator("#history-suite-list").getByRole("button", {
      name: "Open results",
    }).first().click();
    await expect(page.locator("#suite-results .run-step")).toHaveCount(2);
    await page.getByRole("button", { name: "View details for Known failing history case", exact: true }).click();
    await expect(page.locator("#run-failure")).toContainText("Assertion failed");
    await expect(page.locator("#run-artifacts")).toContainText("Open failure screenshot");
    await expect(page.locator("#run-artifacts")).toContainText("Download Playwright trace");
    await page.getByRole("button", { name: "Back to suite results", exact: true }).click();
    await expect(page.locator("#suite-results .run-step")).toHaveCount(2);
    await page.getByRole("button", { name: "Back to history", exact: true }).click();
    await expect(page.locator("#history-site")).toHaveValue("http://127.0.0.1:3000");
    await page.locator("#history-suite-list").getByRole("button", {
      name: "Open results",
    }).nth(1).click();
    await expect(page.locator("#run-results")).toBeVisible();
    await expect(page.locator("#run-report-meta")).toContainText(failed.id);
    await expect(page.locator("#run-failure")).toContainText("999 tasks, 0 completed");
    await expect(page.locator("#run-failure")).toContainText("0 tasks, 0 completed");
    await expect(page.locator("#run-status")).toContainText("No test was rerun");
    await page.locator("#nav-run").click();
    await expect(page.locator("#history-panel")).toBeHidden();
  } finally {
    if (current) await stop(current);
    await rm(dir, { recursive: true, force: true });
  }
});

test("failure summaries review only shareable evidence and return to the filtered history page @sanity", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ui-report-share-"));
  const baseURL = "http://127.0.0.1:3000";
  const failedId = randomUUID(), setupId = randomUUID(), restrictedId = randomUUID();
  const fixture: RunReport = {
    schemaVersion: 1, testId: "reporting-case", title: "Reporting comparison",
    status: "assertion-failed", startedAt: "2026-11-21T01:00:00.000Z", durationMs: 760,
    artifacts: {}, evidenceErrors: [],
    steps: [
      { id: "click", description: "Open details", status: "passed", durationMs: 10 },
      { id: "check", description: "Check displayed details", status: "assertion-failed", durationMs: 700, actionKind: "assert-text",
        expected: "Ready <details>", observed: "Loading <review>", error: "Runner detail C:\\synthetic\\private.txt with entered value dummy-input" },
      { id: "later", description: "Continue", status: "skipped", durationMs: 0 },
    ],
  };
  async function saveResult(id: string, report?: RunReport, error?: string) {
    const folder = join(dir, "run-results", id);
    await mkdir(folder, { recursive: true });
    if (report) await writeFile(join(folder, "report.json"), JSON.stringify(report));
    await writeFile(join(folder, "run-metadata.json"), JSON.stringify({
      startedAt: report?.startedAt ?? "2026-11-21T02:00:00.000Z", baseURL,
      state: error ? "error" : "finished", error,
    }));
  }
  let server: Server | undefined;
  try {
    await Promise.all([
      saveResult(failedId, fixture),
      saveResult(setupId, undefined, "Runner stopped before any step was recorded"),
      saveResult(restrictedId, { ...fixture, title: "Reporting restricted comparison", startedAt: "2026-11-21T03:00:00.000Z",
        steps: [{ ...fixture.steps[1], expected: "Password: synthetic-only", observed: "Sensitive diagnostic",
          observedIsDiagnostic: true, error: undefined }] }),
      ...Array.from({ length: 10 }, (_, index) => saveResult(randomUUID(), {
        ...fixture, title: "Reporting case " + index, startedAt: new Date(Date.UTC(2026, 10, 22, index)).toISOString(),
      })),
    ]);
    const session = await start(dir, browser);
    server = session.server;
    const writes: string[] = [];
    await page.exposeFunction("recordReportCopy", (value: string) => { writes.push(value); });
    await page.addInitScript(() => {
      const record = (window as Window & { recordReportCopy?: (value: string) => Promise<void> }).recordReportCopy;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: record }, configurable: true });
    });
    const requests: string[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname !== "/api/discovery-elements/history") requests.push(request.url());
    });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const open = (name: string) => page.getByRole("row").filter({ hasText: name }).getByRole("button", { name: "Open results", exact: true });

    const failure = page.locator("#run-failure");
    await test.step("Open the original failure on the second History page", async () => {
      await page.goto(session.url);
      await button("Test Execution History").click();
      await page.locator("#history-site").selectOption(baseURL);
      await page.getByRole("radio", { name: "Failed", exact: true }).check();
      await page.locator("#history-search").fill("Reporting");
      await expect(page.locator("#history-status")).toContainText("12 of 13");
      await button("Next").click();
      await expect(page.locator("#history-page-info")).toContainText("Page 2 of 2");
      await open("Reporting comparison").click();
      await expect(failure).toContainText("Step 2 · Check displayed details");
      await expect(failure.getByText("Ready <details>", { exact: true })).toBeVisible();
      await expect(failure.getByText("Loading <review>", { exact: true })).toBeVisible();
      await expect(failure.locator("details, review")).toHaveCount(0);
      await expect(page.locator("#run-steps .run-step[data-status=skipped]")).toContainText("Continue");
    });

    const summary = page.getByRole("textbox", { name: "Shareable Markdown summary" });
    const optIn = page.getByRole("checkbox", { name: /Include available report details/ });
    await test.step("Review Markdown and verify clipboard success and fallback", async () => {
      await button("Copy failure summary").click();
      await expect(summary).toHaveValue(new RegExp(failedId));
      expect(await summary.inputValue()).not.toMatch(/Ready|Loading|dummy-input|private\.txt|127\.0\.0\.1/);
      await optIn.check();
      await expect(summary).toHaveValue(/Test: Reporting comparison/);
      await expect(summary).toHaveValue(/Expected: Ready \\<details\\>/);
      await expect(summary).toHaveValue(/Observed: Loading \\<review\\>/);
      expect(await summary.inputValue()).not.toMatch(/dummy-input|private\.txt|127\.0\.0\.1/);
      await button("Copy Markdown").click();
      await expect(page.getByText("Summary copied.", { exact: true })).toBeVisible();
      expect(writes).toEqual([await summary.inputValue()]);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: async () => { throw new Error("Clipboard unavailable"); } }, configurable: true,
        });
      });
      await button("Copy Markdown").click();
      await expect(page.getByText("Text selected. Use your keyboard to copy it.", { exact: true })).toBeVisible();
      await expect(summary).toBeFocused();
      await button("Close preview").click();
    });
    await test.step("Return to the filtered page and open the restricted and reportless failures", async () => {
      await button("Back to history").click();
      await expect(page.locator("#history-page-info")).toContainText("Page 2 of 2");
      await expect(page.locator("#history-search")).toHaveValue("Reporting");
      await expect(page.locator("#history-site")).toHaveValue(baseURL);
      await expect(page.getByRole("radio", { name: "Failed", exact: true })).toBeChecked();
      await open("Reporting restricted comparison").click();
      await expect(failure).toContainText("No observed value recorded");
      await expect(failure).toContainText("Sensitive diagnostic");
      await button("Copy failure summary").click();
      await optIn.check();
      expect(await summary.inputValue()).not.toMatch(/synthetic-only|Sensitive diagnostic/);

      await button("Back to history").click();
      await page.locator("#history-search").fill("");
      await expect(page.locator("#history-status")).toContainText("13 of 13");
      await button("Next").click();
      await expect(page.locator("#history-page-info")).toContainText("Page 2 of 2");
      await open("One test script").click();
      await expect(failure.getByRole("heading", { name: "Run error", exact: true })).toBeVisible();
      await expect(failure).toContainText("Runner stopped before any step was recorded");
      await expect(page.locator("#run-report-meta")).toContainText(setupId);
      await expect(page.locator("#run-steps .run-step")).toHaveCount(0);
      await expect(page.locator("#run-artifacts a")).toHaveCount(0);
      await expect(button("Download report")).toBeHidden();
      expect(requests).toEqual([]);
    });
  } finally {
    await test.step("Close the History fixture and remove its synthetic reports", async () => {
      if (server) await stop(server);
      await rm(dir, { recursive: true, force: true });
    });
  }
});

test("suite triage keeps execution order and reviews a safe summary from restored History @sanity", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ui-suite-triage-"));
  const id = randomUUID();
  const startedAt = "2026-11-21T01:00:00.000Z";
  const names = ["Open task list", "Verify <completed> count", "Open blocked page", "Password: synthetic-only", "Legacy check"];
  const verdicts = ["passed", "assertion-failed", "execution-error", undefined, "passed"] as const;
  const tests = names.map((title, index) => ({
    title, fileId: "reviewed-1795222800000-" + String(index).padStart(8, "0") + ".json",
    state: index === 3 ? "error" : "finished", verdict: verdicts[index], runId: randomUUID(),
    ...(index === 3 && { error: "Synthetic local runner diagnostic" }),
  }));
  let server: Server | undefined;
  try {
    const batchDir = join(dir, "run-results", "suites", id);
    await mkdir(batchDir, { recursive: true });
    const savedBatch = JSON.stringify({
      id, state: "finished", startedAt, finishedAt: "2026-11-21T01:00:05.000Z", baseURL: "http://127.0.0.1:3000", tests,
    });
    await writeFile(join(batchDir, "report.json"), savedBatch);
    for (const item of tests.slice(0, 4)) {
      const runDir = join(dir, "run-results", item.runId);
      await mkdir(runDir, { recursive: true });
      await writeFile(join(runDir, "run-metadata.json"), JSON.stringify({ ...item, startedAt, suiteId: id }));
      if (item.verdict) {
        const report: RunReport = {
          schemaVersion: 1, testId: item.fileId, title: item.title, status: item.verdict,
          startedAt, durationMs: 10, artifacts: {}, evidenceErrors: [],
          steps: item.verdict === "assertion-failed" ? [{
            id: "check", description: "Check completed count", actionKind: "assert-text", status: "assertion-failed",
            durationMs: 10, expected: "1 completed", observed: "0 completed",
          }] : [],
        };
        await writeFile(join(runDir, "report.json"), JSON.stringify(report));
      }
    }
    const session = await start(dir, browser);
    server = session.server;
    await page.goto(session.url);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Test Execution History").click();
    await button("Open results").click();
    const titles = page.locator("#suite-results .run-step:visible strong");
    const title = (index: number) => "#" + (index + 1) + " · " + names[index];
    await test.step("Filter in place and drill into reports with original execution numbers", async () => {
      await expect(page.locator("#suite-summary")).toHaveText("2 passed, 1 assertion failed, 2 execution errors; 5 of 5 completed");
      await expect(titles).toHaveText(names.map((_, index) => title(index)));
      await expect(page.locator("#suite-results .run-step").last()).toContainText("Report unavailable for this test.");
      await page.getByRole("radio", { name: "Failures only", exact: true }).check();
      await expect(titles).toHaveText([title(1), title(2), title(3)]);
      await button("View details for " + names[1]).click();
      await expect(page.locator("#run-failure")).toContainText("1 completed");
      await button("View details for " + names[2]).click();
      await expect(page.locator("#run-summary")).toContainText(names[2]);
      await button("Back to suite results").click();
      await expect(titles).toHaveText([title(1), title(2), title(3)]);
      await expect(page.getByRole("radio", { name: "Failures only", exact: true })).toBeChecked();
      await button("View details for " + names[3]).click();
      await expect(page.locator("#run-failure")).toContainText("Synthetic local runner diagnostic");
      await button("Back to suite results").click();
      await page.getByRole("radio", { name: "All tests", exact: true }).check();
      await expect(titles).toHaveText(names.map((_, index) => title(index)));
    });
    await test.step("Share recorded outcomes and safe opt-in names without rewriting the suite", async () => {
      await button("Copy suite summary").click();
      const preview = page.getByRole("textbox", { name: "Suite summary Markdown" });
      await expect(preview).toHaveValue(new RegExp(id));
      await expect(preview).toHaveValue(/Execution errors: 2/);
      await expect(preview).toHaveValue(new RegExp(tests[3].runId));
      expect(await preview.inputValue()).not.toMatch(/Verify|synthetic-only|127\.0\.0\.1|local runner diagnostic/);
      await page.getByRole("checkbox", { name: /Include available test names/ }).check();
      await expect(preview).toHaveValue(/Verify \\<completed\\> count/);
      expect(await preview.inputValue()).not.toMatch(/synthetic-only|127\.0\.0\.1|local runner diagnostic/);
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async () => { throw new Error("Clipboard unavailable"); } }, configurable: true,
      }));
      await button("Copy Markdown").click();
      await expect(page.getByText("Text selected. Use your keyboard to copy it.", { exact: true })).toBeVisible();
      expect(await readFile(join(batchDir, "report.json"), "utf8")).toBe(savedBatch);
    });
  } finally {
    if (server) await stop(server);
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloads the reviewed report for passing and failing historical runs and opens it offline @sanity", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ui-portable-report-"));
  const passingId = randomUUID(), failingId = randomUUID();
  const startedAt = "2026-11-21T01:00:00.000Z";
  const pass: RunReport = {
    schemaVersion: 1, testId: "portable-pass", title: "Review tasks", status: "passed",
    startedAt, durationMs: 100, artifacts: {}, evidenceErrors: [],
    steps: [{ id: "click", description: "Open task list", actionKind: "click", status: "passed", durationMs: 100 }],
  };
  const fail: RunReport = {
    ...pass, testId: "portable-fail", title: "Check task outcome", status: "assertion-failed", durationMs: 510,
    steps: [
      { id: "fill", description: "Enter synthetic input value", actionKind: "fill", status: "passed", durationMs: 15 },
      { id: "check", description: "Verify completed count", actionKind: "assert-text", status: "assertion-failed",
        expected: "1 <completed>", observed: "0 <completed>", durationMs: 495,
        error: "Raw diagnostic at C:\\synthetic\\private.txt" },
      { id: "later", description: "Clear task list", actionKind: "click", status: "skipped", durationMs: 0 },
    ],
  };
  let server: Server | undefined;
  try {
    for (const [id, report] of [[passingId, pass], [failingId, fail]] as const) {
      const folder = join(dir, "run-results", id);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "report.json"), JSON.stringify(report));
      await writeFile(join(folder, "run-metadata.json"), JSON.stringify({
        state: "finished", startedAt, baseURL: "http://127.0.0.1:3000/",
      }));
    }
    const session = await start(dir, browser);
    server = session.server;
    const invalid = await page.request.get(session.url + "/api/runs/" + failingId + "/export.html?names=0");
    expect(invalid.status()).toBe(400);
    const portable = await page.request.get(session.url + "/api/runs/" + failingId + "/export.html");
    expect(portable.ok()).toBe(true);
    expect(portable.headers()["content-security-policy"]).toContain("default-src 'none'");
    expect(portable.headers()["cache-control"]).toBe("no-store");
    await page.goto(session.url);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const frame = page.frameLocator("#run-export-frame");
    const names = page.getByRole("checkbox", { name: "Include test and step names", exact: true });
    const failure = page.getByRole("checkbox", { name: "Include failure details", exact: true });
    const exportButton = button("Download HTML");
    async function openPreview(title: string) {
      await button("Test Execution History").click();
      await page.getByRole("row").filter({ hasText: title }).getByRole("button", { name: "Open results", exact: true }).click();
      await button("Download report").click();
      await expect(names).not.toBeChecked();
      await expect(frame.getByRole("heading", { name: "Test run", exact: true })).toBeVisible();
    }
    async function downloadReport(id: string, file: string) {
      const htmlInPreview = await page.locator("#run-export-frame").getAttribute("srcdoc");
      expect(htmlInPreview).toContain(id);
      const [download] = await Promise.all([page.waitForEvent("download"), exportButton.click()]);
      expect(download.suggestedFilename()).toBe("run-report-" + id + ".html");
      await download.saveAs(file);
      expect(await readFile(file, "utf8")).toBe(htmlInPreview);
    }

    const passFile = join(dir, "passed.html"), failFile = join(dir, "failed.html");
    await test.step("Preview default passing output and verify the downloaded bytes", async () => {
      await openPreview(pass.title!);
      await expect(failure).toBeHidden();
      await expect(frame.getByRole("cell", { name: "Passed", exact: true })).toBeVisible();
      expect(await page.locator("#run-export-frame").getAttribute("srcdoc")).not.toMatch(/Review tasks|Open task list/);
      await downloadReport(passingId, passFile);
    });
    await test.step("Review failure details and names independently before downloading", async () => {
      await openPreview(fail.title!);
      await expect(failure).not.toBeChecked();
      await failure.check();
      await expect(frame.getByText("0 <completed>", { exact: true })).toBeVisible();
      await expect(frame.getByRole("heading", { name: "Test run", exact: true })).toBeVisible();
      await names.check();
      await expect(frame.getByRole("heading", { name: fail.title!, exact: true })).toBeVisible();
      await expect(frame.locator("tbody th")).toHaveText(["Step 1", "Step 2 · Verify completed count", "Step 3 · Clear task list"]);
      await expect(frame.locator("tbody tr").last()).toContainText("Not executed");
      const body = await page.locator("#run-export-frame").getAttribute("srcdoc");
      expect(body).toContain("0 &lt;completed&gt;");
      expect(body).not.toMatch(/<script|synthetic input value|private\.txt|127\.0\.0\.1/);
      await downloadReport(failingId, failFile);
    });
    await test.step("Open both reports as local HTML with the review server stopped", async () => {
      await stop(server!);
      server = undefined;
      await page.context().setOffline(true);
      await page.goto(pathToFileURL(passFile).href);
      await expect(page.getByRole("heading", { name: "Test run", exact: true })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Passed", exact: true })).toBeVisible();
      await page.goto(pathToFileURL(failFile).href);
      await expect(page.getByRole("heading", { name: fail.title!, exact: true })).toBeVisible();
      await expect(page.getByText("0 <completed>", { exact: true })).toBeVisible();
      await expect(page.locator("tbody tr")).toHaveCount(3);
    });
  } finally {
    if (server) await stop(server);
    await rm(dir, { recursive: true, force: true });
  }
});

test("restoration ignores incomplete, corrupt and unrecognized directories", async ({ browser, page }) => {
  const dir = await mkdtemp(join(tmpdir(), "ui-history-bad-"));
  const ignored = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const legacy = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  let current: Server | undefined;
  try {
    await mkdir(join(dir, "run-results", ignored), { recursive: true });
    await writeFile(join(dir, "run-results", ignored, "report.json"),
      '{"partial":true}');
    await mkdir(join(dir, "run-results", legacy), { recursive: true });
    await writeFile(join(dir, "run-results", legacy, "report.json"),
      JSON.stringify({
        schemaVersion: 1, testId: "legacy", title: "Pre-history valid report",
        status: "passed", startedAt: "2026-11-21T00:00:00.000Z",
        durationMs: 37, steps: [], artifacts: {}, evidenceErrors: [],
      }));
    await mkdir(join(dir, "run-results", "suites", ignored), { recursive: true });
    await writeFile(join(dir, "run-results", "suites", ignored, "report.json"),
      '{"state":"running"}');
    await mkdir(join(dir, "run-results", "not-a-run"), { recursive: true });
    await writeFile(join(dir, "run-results", "not-a-run", "report.json"),
      '{"state":"finished"}');

    const instance = await start(dir, browser);
    current = instance.server;
    const payload = await (await fetch(instance.url + "/api/history")).json();
    expect(payload.entries).toHaveLength(1);
    expect(payload.entries[0]).toMatchObject({
      id: legacy, kind: "single", verdict: "passed",
      siteUrl: "__legacy__", title: "Pre-history valid report",
    });
    expect(payload.sites).toEqual([{
      siteUrl: "__legacy__", label: "Older / unknown website", executions: 1,
    }]);
    const unavailable = await fetch(instance.url + "/api/runs/" + ignored);
    expect(unavailable.status).toBe(404);
    const legacyResponse = await fetch(instance.url + "/api/runs/" + legacy);
    expect(legacyResponse.status).toBe(200);
    await page.goto(instance.url);
    await page.getByRole("button", { name: "Test Execution History", exact: true }).click();
    await page.getByRole("button", { name: "Open results", exact: true }).click();
    await expect(page.locator("#run-summary")).toContainText("PASSED");
    await expect(page.locator("#run-report-meta")).toContainText("Unknown application");
    await expect(page.locator("#run-failure")).toBeHidden();
  } finally {
    if (current) await stop(current);
    await rm(dir, { recursive: true, force: true });
  }
});


test("history rejects invalid pagination without changing saved tests", async ({ browser }) => {
  const dir = await mkdtemp(join(tmpdir(), "history-pagination-boundaries-"));
  let server: Server | undefined;
  try {
    const ids = await seed(dir);
    const instance = await start(dir, browser);
    server = instance.server;
    for (const query of ["page=0", "page=-1", "page=1.5", "page=NaN", "page=100001", "siteUrl=" + "x".repeat(2049)]) {
      const response = await fetch(instance.url + "/api/history?" + query);
      expect(response.status, query.slice(0, 60)).toBe(400);
      expect((await response.json()).error).toContain("Invalid history page or website filter");
    }
    const valid = await fetch(instance.url + "/api/history?page=1");
    expect(valid.status).toBe(200);
    expect((await valid.json()).entries).toEqual([]);
    expect((await (await fetch(instance.url + "/api/tests")).json()).tests).toHaveLength(ids.length);
  } finally {
    if (server) { server.closeAllConnections(); await stop(server); }
    await rm(dir, { recursive: true, force: true });
  }
});

test("passing run has a report but does not expose nonexistent failure screenshot", async ({ browser }) => {
  const dir = await mkdtemp(join(tmpdir(), "history-artifact-boundaries-"));
  let server: Server | undefined;
  try {
    const ids = await seed(dir);
    const instance = await start(dir, browser);
    server = instance.server;
    const started = await post(instance.url, "/api/run", { id: ids[0], baseURL: "http://127.0.0.1:3000" });
    expect(started.status).toBe(202);
    const completed = await completion(instance.url, "/api/runs/" + started.data.id);
    expect(completed.report.status).toBe("passed");
    const path = instance.url + "/api/runs/" + completed.id;
    expect((await fetch(path + "/report.json")).status).toBe(200);
    expect((await fetch(path + "/failure.png")).status).toBe(404);
    expect((await fetch(instance.url + "/api/runs/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/report.json")).status).toBe(404);
    expect((await (await fetch(instance.url + "/api/history")).json()).entries).toHaveLength(1);
  } finally {
    if (server) { server.closeAllConnections(); await stop(server); }
    await rm(dir, { recursive: true, force: true });
  }
});
