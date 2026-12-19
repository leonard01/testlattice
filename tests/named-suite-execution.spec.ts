import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

// Suite execution captures its own per-member browser traces.
test.use({ trace: "off" });

for (const mixed of [false,true]) test((mixed ? "Mixed origins: " : "") + "runs exact ordinary and signed-flow suite members and retains their history after membership changes", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const data = await mkdtemp(join(tmpdir(), "named-suite-workflow-"));
  const visited: string[] = [];
  const fixture = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visited.push(req.url ?? "");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(req.url === "/details"
      ? '<main><h1>Details ready</h1><button id="record" onclick="this.outerHTML=\'<p>Details action complete</p>\'">Record action</button></main>'
      : "<main><h1>Start ready</h1></main>");
  });
  await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const website = "http://127.0.0.1:" + (fixture.address() as AddressInfo).port;
  const noModel = async () => { throw new Error("Unexpected model call"); };
  let server = await createReviewServer(data, browser, noModel);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  async function post(path: string, data: unknown) {
    return request.post(url + "/api/" + path, { data });
  }
  try {
    const added = await post("test-suites", { action: "create", expectedRevision: 0, name: "Journey smoke", origin: website });
    expect(added.ok()).toBe(true);
    const catalogue = await added.json();
    const suiteId = catalogue.suites[0].id as string;
    const title = "Start case";
    const definition = { schemaVersion: 1, title, id: "start", version: 1, steps: [
      { id: "open", description: "Navigate to Start", action: { kind: "navigate", url: "/start" } },
      { id: "heading", description: "Check the Start heading", action: {
        kind: "assert-text", target: { by: "role", role: "heading" }, expected: "Start ready", match: "exact", provenance: "requirements",
      } },
    ] };
    const choice = { id: suiteId, expectedRevision: catalogue.revision };
    const initial = await post("save", { definition, testName: title, baseURL: website + "/start", suiteChoice: choice });
    expect(initial.ok(), await initial.text()).toBe(true);
    const startId = (await initial.json()).id as string;
    const stale = await post("save", { definition, testName: "Stale suite case", baseURL: website + "/start", suiteChoice: choice });
    expect(stale.status()).toBe(409);
    expect((await (await request.get(url + "/api/tests")).json()).tests).toHaveLength(1);

    await page.goto(url);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const detailsUrl = (mixed ? website.replace("127.0.0.1","localhost") : website) + "/details";
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(detailsUrl);
    await button("Scan page").click();
    await page.getByRole("checkbox", { name: "Select button1", exact: true }).check();
    await button("Save selected elements").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(detailsUrl);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await page.getByRole("textbox", { name: "Flow name", exact: true }).fill("Details action");
    await button("Add step").click();
    await page.getByRole("combobox", { name: "Step 1 element", exact: true }).selectOption({ label: "button1 (Button)" });
    await page.getByRole("combobox", { name: "Step 1 interaction", exact: true }).selectOption({ label: "Click" });
    await button("Add step").click();
    await page.getByRole("combobox", { name: "Step 2 element", exact: true }).selectOption({ label: "Visible page text" });
    await page.getByRole("textbox", { name: "Step 2 expected text", exact: true }).fill("Details action complete");
    const flowSaved = page.waitForResponse(response => response.url().endsWith("/api/manual-discovery-flows/save"));
    await button("Save flow").click();
    expect((await flowSaved).ok()).toBe(true);
    await button("New Test").click();
    await page.getByRole("textbox", { name: "Test name (required)", exact: true }).fill("Details saved case");
    await page.getByRole("textbox", { name: "Application URL (required)", exact: true }).fill(detailsUrl);
    await expect(page.locator("#new-test-suite")).toHaveValue("");
    await page.getByLabel("Saved flow to reuse", { exact: true }).selectOption({ label: "Details action · 2 steps · 1 page" });
    await button("Generate draft").click();
    await page.locator("#approve-test-suite").selectOption(suiteId);
    await button("Approve all steps").click();
    const approval = page.waitForResponse(response => response.url().endsWith("/api/saved-flow-tests/approve"));
    await button("Save Test").click();
    const response = await approval;
    expect(response.ok(), await response.text()).toBe(true);
    const detailsId = (await response.json()).id as string;

    await button("Run Tests").click();
    await expect(page.locator("#suite-site")).toHaveValue(suiteId);
    await expect(page.locator("#suite-test-list input")).toHaveCount(2);
    await expect(page.locator("#suite-site option[value=" + JSON.stringify(website) + "]")).toHaveCount(0);
    const denied = await post("suites", { ids: [startId, detailsId], baseURL: website });
    expect(denied.status()).toBe(409);
    visited.length = 0;
    await button("Select first 10").click();
    const started = page.waitForResponse(result => result.request().method() === "POST" && result.url().endsWith("/api/suites"));
    await button("Run selected suite").click();
    const launch = await started;
    expect(launch.status()).toBe(202);
    const batchId = (await launch.json()).id as string;
    await expect(page.locator("#suite-status")).toContainText("Suite complete", { timeout: 30_000 });
    const run = await (await request.get(url + "/api/suites/" + batchId + "/report.json")).json();
    expect(run.testSuite).toEqual({ kind: "named", id: suiteId, name: "Journey smoke" });
    expect(run.tests.map((test: { baseURL: string }) => test.baseURL).sort()).toEqual([detailsUrl, website + "/start"].sort());
    for (const member of run.tests) {
      const execution = await (await request.get(url + "/api/runs/" + member.runId + "/report.json")).json();
      expect(execution.status, JSON.stringify({ member, visited, setupError: execution.error, steps: execution.steps })).toBe("passed");
      if (member.fileId === detailsId) expect(execution.executionKind).toBe("saved-flow");
    }

    await expect(page.locator("#suite-summary")).toContainText("2 passed");
    expect([...visited].sort()).toEqual(["/details", "/start"]);

    // Hash the actual approved cases, reports, saved controls, flow and metadata in this disposable workspace.
    async function workspaceHashes(directory: string): Promise<[string, string][]> {
      const hashes: [string, string][] = [];
      for (const entry of await readdir(directory, {withFileTypes:true})) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) hashes.push(...await workspaceHashes(path));
        else hashes.push([path, createHash("sha256").update(await readFile(path)).digest("hex")]);
      }
      return hashes.sort(([a], [b]) => a.localeCompare(b));
    }
    const originalHashes = await workspaceHashes(data);
    const memberPages = await request.get(url + "/api/test-suites/pages?suiteId=" + suiteId);
    expect(memberPages.ok()).toBe(true);
    // Test membership and a standalone scan do not attach pages to a suite.
    expect((await memberPages.json()).pages).toEqual([]);
    expect(await workspaceHashes(data)).toEqual(originalHashes);

    const beforeRename = await (await request.get(url + "/api/test-suites")).json();
    const draftChoice = { id: suiteId, expectedRevision: beforeRename.revision };
    const draft = await post("drafts/save", { definition, testName: "Working case", baseURL: website + "/start",
      workingInstructions: "Check the Start heading", approvedStepIds: ["open", "heading"], suiteChoice: draftChoice });
    expect(draft.ok(), await draft.text()).toBe(true);
    const draftId = (await draft.json()).id as string;
    const renamed = await post("test-suites", { action: "rename", suiteId, name: "Renamed", expectedRevision: beforeRename.revision });
    expect(renamed.ok()).toBe(true);
    const staleDraft = await post("save", { definition, testName: "Working case", baseURL: website + "/start", draftId });
    expect(staleDraft.status()).toBe(409);
    const retained = await (await request.get(url + "/api/drafts/" + draftId)).json();
    expect(retained.draft.suiteChoice).toEqual(draftChoice);
    expect(retained.draft.approvedStepIds).toEqual(["open", "heading"]);
    const moved = await post("test-suites", { action: "assign", suiteId: null, testId: startId, expectedRevision: (await renamed.json()).revision });
    expect(moved.ok()).toBe(true);
    await button("Test Execution History").click();
    await expect(page.locator("#history-site option").filter({ hasText: "Current · Renamed" })).toHaveCount(1);
    await expect(page.locator("#history-site option").filter({ hasText: "As run · Journey smoke" })).toHaveCount(1);
    const current = await (await request.get(url + "/api/history?" + new URLSearchParams({ siteUrl: "__all__", suite: "current:" + suiteId }))).json();
    expect(current.entries[0].currentMembers).toBe(1);
    expect(current.entries[0]).toMatchObject({verdict:"passed",summary:{passed:2,total:2}});
    const recorded = await (await request.get(url + "/api/suites/" + batchId + "/report.json")).json();
    expect(recorded.testSuite.name).toBe("Journey smoke");
    expect(recorded.summary.total).toBe(2);
    await button("Show graphs").click();
    await expect(page.locator("#history-trend-site option").filter({ hasText: "Current · Renamed" })).toHaveCount(1);
    await expect(page.locator("#history-trend-site option").filter({ hasText: "As run · Journey smoke" })).toHaveCount(1);

    const beforeDeletion = (await workspaceHashes(data)).filter(([path])=>!path.endsWith("test-suites.json"));
    const intent = {action:"delete",suiteId,expectedRevision:(await moved.json()).revision,expectedGroupRevision:0};
    const preview = await (await post("test-suites/lifecycle",intent)).json();
    expect(preview.summary.tests).toBe(1);
    const deletion = await post("test-suites/lifecycle",{...intent,confirmation:preview.confirmation});
    expect(deletion.ok()).toBe(true);
    const afterDelete = await (await request.get(url + "/api/test-suites")).json();
    expect(afterDelete.suites).toHaveLength(mixed ? 2 : 1);
    expect(afterDelete.suites.flatMap((s:{tests:{id:string}[]})=>s.tests.map(t=>t.id)).sort()).toEqual([startId,detailsId].sort());
    expect((await workspaceHashes(data)).filter(([path])=>!path.endsWith("test-suites.json"))).toEqual(beforeDeletion);

    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    server = await createReviewServer(data, browser, noModel);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const restarted = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const restored = await (await request.get(restarted + "/api/suites/" + batchId + "/report.json")).json();
    expect(restored.testSuite).toEqual(run.testSuite);
    expect(restored.tests).toEqual(recorded.tests);
    expect(restored.summary).toEqual(recorded.summary);
  } finally {
    server.closeAllConnections();
    fixture.closeAllConnections();
    await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => fixture.close(() => resolve()))]);
    await rm(data, { recursive: true, force: true });
  }
});
