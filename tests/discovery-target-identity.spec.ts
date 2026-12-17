import { expect, test as base, type APIRequestContext, type Browser } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";
import { websiteDirectory } from "../src/site-storage.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function startScenario(browser: Browser, request: APIRequestContext, elementTargetReview: boolean) {
  const root = await mkdtemp(join(tmpdir(), "flow-target-identity-"));
  const effects: string[] = [];
  let rendering = "original";
  let onContextClosed: (() => void) | undefined;
  const trackedBrowser = new Proxy(browser, {
    get(target, key, receiver) {
      if (key !== "newContext") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<typeof browser.newContext>) => {
        const context = await target.newContext(...args);
        if (onContextClosed) {
          context.once("close", onContextClosed);
          onContextClosed = undefined;
        }
        return context;
      };
    },
  });
  const app = createServer((req, res) => {
    const address = new URL(req.url!, "http://fixture.local");
    if (address.pathname === "/effect") {
      effects.push(address.searchParams.get("kind")!);
      res.writeHead(204).end();
      return;
    }
    // The replacement deliberately reuses the original DOM id and position.
    const intended = '<button id="primary" onclick="act(\'intent\')">Save draft</button>';
    const replacement = '<button id="primary" onclick="act(\'replacement\')">Archive draft</button>';
    const controls = rendering === "moved" ? replacement + intended : rendering === "duplicate" ? intended + intended :
      rendering === "replacement" ? replacement : rendering === "pair-original" ? intended + '<button id="secondary">Open draft</button>' :
      rendering === "pair-replacement" ? replacement + '<button id="secondary">Preview draft</button>' : intended;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><main><section>${controls}</section></main><script>
      function act(kind) {
        const req = new XMLHttpRequest();
        req.open('GET', '/effect?kind=' + kind, false);
        req.send();
      }
    </script>`);
  });
  const review = await createReviewServer(root, trackedBrowser, async () => { throw Error("Unexpected model call"); },
    undefined, false, { elementTargetReview });
  const dispose = async () => {
    await close(review);
    await close(app);
    await rm(root, { recursive: true, force: true });
  };
  try {
    const url = await listen(app) + "/fixture";
    const reviewURL = await listen(review);
    const post = async (action: string, data: object, status = 200) => {
      const response = await request.post(reviewURL + "/api/" + action, { data });
      expect(response.status(), await response.text()).toBe(status);
      return response.json();
    };
    const scan = await post("discovery-elements/scan", { url });
    const [element] = scan.elements;
    const saved = await post("discovery-elements/save", {
      url, scanId: scan.scanId, expectedRevision: 0, selected: [{ id: element.id, name: "Save draft control" }],
    });
    const renamed = await post("discovery-elements/rename", {
      url, id: element.id, expectedRevision: saved.revision, name: "Reviewed save control",
    });
    expect(renamed.elements[0]).toEqual({ ...saved.elements[0], name: "Reviewed save control" });
    const step = { id: randomUUID(), elementId: element.id, action: "click" };
    const flows = await post("manual-discovery-flows/save", { url, expectedRevision: 0, name: "Reviewed draft flow", steps: [step] });
    const selection = { url, id: flows.flows[0].id, expectedRevision: flows.revision, expectedElementRevision: renamed.revision };
    const approve = async (flowSelection: typeof selection, testName: string) => {
      const draft = await post("saved-flow-tests/draft", { ...flowSelection, testName });
      return post("saved-flow-tests/approve", { draftId: draft.draftId, testName, approvedStepIds: ["initial-navigation", step.id] });
    };
    const approved = await approve(selection, "Approved draft flow");
    const verify = (flowSelection = selection) => post("manual-discovery-flows/verify", flowSelection);
    const run = async (id: string) => {
      const contextClosed = new Promise<void>(resolve => { onContextClosed = resolve; });
      const job = await post("run", { id, baseURL: url }, 202);
      await contextClosed;
      let finished;
      await expect.poll(async () => {
        finished = await request.get(`${reviewURL}/api/runs/${job.id}`).then(response => response.json());
        return finished.state;
      }).toBe("finished");
      return finished!;
    };
    return {
      url, reviewURL, root, element, renamed, step, flows, selection, approved, effects, post, verify, approve, run, dispose,
      render(variant: string) { rendering = variant; },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

const test = base.extend<{ scenario: Awaited<ReturnType<typeof startScenario>>; elementTargetReview: boolean }>({
  elementTargetReview: [false, { option: true }],
  scenario: async ({ browser, request, elementTargetReview }, use) => {
    const fixture = await startScenario(browser, request, elementTargetReview);
    try { await use(fixture); }
    finally { await fixture.dispose(); }
  },
});
test.describe.configure({ timeout: 90_000 });

test("normal Elements reviews leave an occupied position unavailable to save", async ({ scenario, page }) => {
  const { url, reviewURL, renamed, post, render } = scenario;
  render("replacement");
  await page.goto(reviewURL);
  await page.getByRole("button", { name: "Discovery", exact: true }).click();
  await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
  await page.getByLabel("Page URL", { exact: true }).fill(url);
  const pendingScan = page.waitForResponse(response => response.url().endsWith("/discovery-elements/scan"));
  await page.getByRole("button", { name: "Scan page", exact: true }).click();
  const scan = await (await pendingScan).json();
  const found = page.getByRole("table", { name: "Discovered elements" });
  await expect(found.getByText("Position in use", { exact: true })).toBeVisible();
  await expect(found.getByRole("button", { name: "Review as new target", exact: true })).toHaveCount(0);
  await expect(found.getByText("Target changed", { exact: true })).toHaveCount(0);
  const observed = { url, scanId: scan.scanId, expectedRevision: renamed.revision };
  await post("discovery-elements/reviewTarget", { ...observed, observedId: scan.elements[0].id,
    name: "Archive draft control", confirmed: true }, 404);
  await post("discovery-elements/save", { ...observed, confirmNew: true,
    selected: [{ id: scan.elements[0].id, name: "Archive draft control" }] }, 409);
  expect(await post("discovery-elements/recall", { url })).toEqual(renamed);
});

test("saved flow and approved test reject a replacement at the saved position @sanity", async ({ scenario }) => {
    const { approved, effects, verify, run, render } = scenario;
    expect(await verify()).toMatchObject({ status: "passed" });
    expect((await run(approved.id)).report.status).toBe("passed");
    expect(effects.splice(0)).toEqual(["intent", "intent"]);

    for (const variant of ["replacement", "moved", "duplicate"]) {
      render(variant);
      const failed = await verify();
      expect(failed).toMatchObject({ status: "failed", steps: [{ status: "failed", reason: expect.stringContaining("identity") }] });
      if (variant === "replacement") expect((await run(approved.id)).report).toMatchObject({ status: "execution-error",
        steps: [{ status: "execution-error", error: expect.stringContaining("identity") }] });
      expect(effects).toEqual([]);
    }
});

const reviewEnabledTest = test.extend({ elementTargetReview: true });

reviewEnabledTest("a reviewed target requires explicit reselection and a fresh approval @sanity", async ({ scenario, page }) => {
    const { url, reviewURL, root, element, renamed, step, flows, selection, approved, effects, post, verify, approve, run, render } = scenario;
    render("replacement");
    await page.goto(reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(url);
    const scanPage = page.getByRole("button", { name: "Scan page", exact: true });
    const found = page.getByRole("table", { name: "Discovered elements" });
    const savedTable = page.getByRole("table", { name: "Saved elements" });
    const previous = savedTable.getByRole("row").filter({ hasText: "Reviewed save control" });
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/discovery-elements/scan")),
      scanPage.click()
    ]);
    await expect(found.getByText("Target changed", { exact: true })).toBeVisible();
    await page.locator("#inventory-saved").click();
    await expect(previous.getByText("Target changed", { exact: true })).toBeVisible();
    await page.locator("#inventory-found").click();
    await page.getByRole("button", { name: "Review as new target", exact: true }).click();
    await page.getByLabel("Name for new target", { exact: true }).fill("Archive draft control");
    await expect(page.getByRole("button", { name: "Save new target", exact: true })).toBeDisabled();
    await page.getByLabel("I reviewed this control on the page", { exact: true }).check();
    const [reviewResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/discovery-elements/reviewTarget")),
      page.getByRole("button", { name: "Save new target", exact: true }).click(),
    ]);
    expect(reviewResponse.ok(), await reviewResponse.text()).toBe(true);
    const newName = savedTable.getByText("Archive draft control", { exact: true });
    await page.locator("#inventory-saved").click();
    await expect(newName).toBeVisible();
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/discovery-elements/scan")),
      scanPage.click()
    ]);
    await expect(found.getByText("Saved as Archive draft control", { exact: true })).toBeVisible();
    await expect(found.getByText("Target changed", { exact: true })).toBeVisible();
    await expect(found).toContainText("Reviewed save control");
    await expect(found).toContainText("Select Archive draft control in Flows and save the updated flow.");
    await expect(found.getByRole("button", { name: "Review as new target", exact: true })).toHaveCount(0);
    await page.locator("#inventory-saved").click();
    await expect(previous.getByText("Target changed", { exact: true })).toBeVisible();
    await previous.getByRole("button", { name: "Delete saved element Reviewed save control", exact: true }).click();
    const [deleteResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/discovery-elements/remove")),
      page.getByRole("dialog", { name: "Delete element", exact: true }).getByRole("button", { name: "Delete element", exact: true }).click(),
    ]);
    expect(deleteResponse.status()).toBe(409);
    await expect(previous).toContainText("Reselect the intended target in those flows and save them before deleting this element.");
    const updated = await post("discovery-elements/recall", { url });
    expect(updated.elements[0]).toEqual(renamed.elements[0]);
    const reviewed = updated.elements.find((item: { name: string }) => item.name === "Archive draft control");
    expect(reviewed.id).not.toBe(element.id);
    expect(reviewed.locator.selector).toBe(element.locator.selector);
    await page.getByRole("button", { name: "Flows", exact: true }).click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(url);
    await page.getByRole("button", { name: "Create/Edit Flows", exact: true }).click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selection.id);
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await page.getByLabel("Step 1 element", { exact: true }).selectOption(reviewed.id);
    await page.getByLabel("Step 1 interaction", { exact: true }).selectOption("click");
    const [flowResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")),
      page.getByRole("button", { name: "Save flow", exact: true }).click(),
    ]);
    expect(flowResponse.ok(), await flowResponse.text()).toBe(true);
    const corrected = await flowResponse.json();
    expect(corrected.flows[0]).toMatchObject({ id: flows.flows[0].id, steps: [{ ...step, elementId: reviewed.id }] });
    const current = { ...selection, expectedRevision: corrected.revision, expectedElementRevision: updated.revision };
    expect(await verify(current)).toMatchObject({ status: "passed" });
    expect((await run(approved.id)).report.status).toBe("execution-error");
    const fresh = await approve(current, "Newly approved draft flow");
    expect((await run(fresh.id)).report.status).toBe("passed");
    expect(effects.splice(0)).toEqual(["replacement", "replacement"]);

    // A valid older signed snapshot and a position-only element still load, but cannot trigger an action.
    const elementFolder = join(root, "discovery-elements");
    const elementFile = join(elementFolder, (await readdir(elementFolder))[0]);
    const legacy = await post("discovery-elements/recall", { url });
    delete reviewed.identityFingerprint;
    legacy.elements = legacy.elements.map((item: { id: string }) => item.id === reviewed.id ? reviewed : item);
    await writeFile(elementFile, JSON.stringify(legacy));
    expect(await verify(current)).toMatchObject({ status: "failed", steps: [{ reason: expect.stringContaining("identity") }] });
    await post("saved-flow-tests/draft", { ...current, testName: "Legacy target draft" }, 409);
    const snapshotFile = join(websiteDirectory(root, url), fresh.id);
    const envelope = JSON.parse(await readFile(snapshotFile, "utf8"));
    expect(envelope.payload.flow.steps[0].element.identityFingerprint).toMatch(/^[a-f0-9]{64}$/);
    delete envelope.payload.flow.steps[0].element.identityFingerprint;
    const key = await readFile(join(root, ".saved-flow-test.key"));
    envelope.signature = createHmac("sha256", key).update("saved-flow-test/v1\0").update(JSON.stringify(envelope.payload)).digest("hex");
    await writeFile(snapshotFile, JSON.stringify(envelope));
    expect((await run(fresh.id)).report).toMatchObject({ status: "execution-error",
      steps: [{ error: expect.stringContaining("identity") }] });
    expect(effects).toEqual([]);
});

reviewEnabledTest("review multiple changed targets from a single scan @sanity", async ({ scenario, page }) => {
  const { url, reviewURL, renamed, post, render } = scenario;
  render("pair-original");
  const initialScan = await post("discovery-elements/scan", { url });
  const originals = await post("discovery-elements/save", {
    url, scanId: initialScan.scanId, expectedRevision: renamed.revision, confirmNew: true,
    selected: [{ id: initialScan.elements[1].id, name: "Open draft control" }],
  });
  render("pair-replacement");
  await page.goto(reviewURL);
  await page.getByRole("button", { name: "Discovery", exact: true }).click();
  await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
  await page.getByLabel("Page URL", { exact: true }).fill(url);
  const [scanResponse] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/discovery-elements/scan")),
    page.getByRole("button", { name: "Scan page", exact: true }).click(),
  ]);
  expect(scanResponse.ok()).toBe(true);
  const scan = await scanResponse.json();
  const found = page.getByRole("table", { name: "Discovered elements" });
  const saved = page.getByRole("table", { name: "Saved elements" });
  await expect(found.getByText("Target changed", { exact: true })).toHaveCount(2);

  async function reviewTarget(previousName: string, newName: string) {
    const row = found.getByRole("row").filter({ hasText: `Previously saved here as ${previousName}` });
    const review = row.getByRole("button", { name: "Review as new target", exact: true });
    await expect(review).toBeVisible();
    await review.click();
    const dialog = page.getByRole("dialog", {name:"Review as new target"});
    await dialog.getByLabel("Name for new target", { exact: true }).fill(newName);
    const save = dialog.getByRole("button", { name: "Save new target", exact: true });
    await expect(save).toBeDisabled();
    await dialog.getByLabel("I reviewed this control on the page", { exact: true }).check();
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/discovery-elements/reviewTarget")), save.click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    expect(response.request().postDataJSON().scanId).toBe(scan.scanId);
    await expect(found.getByText(`Saved as ${newName}`, { exact: true })).toBeVisible();
    await page.locator("#inventory-saved").click();
    await expect(saved.getByText(newName, { exact: true })).toBeVisible();
    await page.locator("#inventory-found").click();
    return response.request().postDataJSON();
  }

  const first = await reviewTarget("Reviewed save control", "Archive draft control");
  await reviewTarget("Open draft control", "Preview draft control");
  await expect(found.getByRole("button", { name: "Review as new target", exact: true })).toHaveCount(0);

  const updated = await post("discovery-elements/recall", { url });
  expect(updated.revision).toBe(originals.revision + 2);
  expect(updated.elements.slice(0, 2)).toEqual(originals.elements);
  expect(updated.elements.slice(2).map((item: { id: string }) => item.id)).toEqual(scan.elements.map((item: { id: string }) => item.id));
  await post("discovery-elements/reviewTarget", { ...first, expectedRevision: updated.revision }, 409);
  expect(await post("discovery-elements/recall", { url })).toEqual(updated);
});
