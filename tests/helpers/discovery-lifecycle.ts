import { expect, type Browser, type Page } from "@playwright/test";
import type { Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../../src/review-server.js";

type Value = string | boolean | null;
type Effect = { selector: string; event: string; value: Value };
export type Step = { target: string; action: string; value?: string };
type Scenario = {
  id: string;
  url: string;
  controls: Record<string, string>;
  steps: Step[];
  state: Record<string, Value>;
  effects?: Effect[];
  failure?: number;
  assertionFailure?: boolean;
  failureReason?: string;
  area?: { name: string; sample: string; expected: string };
  discovery?: { after: number; target: string; label: string; alias: string; state: Record<string, Value>; windowMs?: number };
  restartBeforeHistory?: boolean;
  scanLimitations?: string[];
};

export async function listenOnLoopback(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const socket = server.address();
  if (!socket || typeof socket === "string") throw Error("Fixture did not open a TCP port");
  return `http://127.0.0.1:${socket.port}`;
}

export async function closeFixture(server: Server) {
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

// Read fixture state and real DOM events independently of the review server's verdict.
function observeBrowser(browser: Browser, selectors: string[]) {
  const results: unknown[] = [];
  let watching = false;
  const tracked = new Proxy(browser, {
    get(target, key, receiver) {
      if (key !== "newContext") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<Browser["newContext"]>) => {
        const context = await target.newContext(...args);
        if (!watching) return context;
        watching = false;
        await context.addInitScript(selectors => {
          function read(node: Element | null): Value {
            if (node instanceof HTMLInputElement && ["checkbox", "radio"].includes(node.type)) return node.checked;
            if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) return node.value;
            if (node instanceof HTMLDetailsElement) return node.open;
            if (!node?.getClientRects().length) return null;
            return node.textContent?.trim() ?? null;
          }
          const effects: Effect[] = [];
          for (const event of ["input", "change", "click", "toggle"]) {
            document.addEventListener(event, ({ target }) => {
              if (!(target instanceof Element)) return;
              for (const selector of selectors) {
                if (target.matches(selector)) effects.push({ selector, event, value: read(target) });
              }
            }, true);
          }
          (window as Window & { lifecycleOracle?: () => unknown }).lifecycleOracle = () => ({
            url: location.href, effects, state: Object.fromEntries(selectors.map(selector => [selector, read(document.querySelector(selector))])),
          });
        }, selectors);
        const close = context.close.bind(context);
        context.close = async options => {
          try {
            results.push(await context.pages()[0]?.evaluate(() => (window as Window & { lifecycleOracle?: () => unknown }).lifecycleOracle?.()));
          } finally { await close(options); }
        };
        return context;
      };
    },
  });
  return { tracked, watch: () => { watching = true; }, results };
}

export async function exerciseDiscoveryLifecycle(page: Page, browser: Browser, scenario: Scenario) {
  const { id, url, controls, steps, failure, assertionFailure = true, state, effects = [], area, discovery } = scenario;
  const root = await mkdtemp(join(tmpdir(), "discovery-lifecycle-"));
  const observer = observeBrowser(browser, [...new Set([...Object.keys(state), ...Object.keys(discovery?.state ?? {}), ...effects.map(effect => effect.selector)])]);
  const openReview = () => createReviewServer(root, observer.tracked, async () => {
    throw Error("Unexpected provider call in deterministic Discovery lifecycle");
  });
  let review = await openReview();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  let modelRequests = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/generate") modelRequests++; });
  async function submit(name: string, endpoint: string) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === `/api/${endpoint}`), button(name).click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  function checkEffects(index: number) {
    const actual = observer.results[index] as { url: string; state: Record<string, Value>; effects: Effect[] };
    expect(actual).toBeDefined();
    expect(actual.url).toBe(url);
    expect(actual.state).toMatchObject(state);
    let position = 0;
    for (const effect of effects) {
      const found = actual.effects.findIndex((item, i) => i >= position && item.selector === effect.selector &&
        item.event === effect.event && item.value === effect.value);
      expect(found, `Missing ordered fixture effect ${JSON.stringify(effect)}`).toBeGreaterThanOrEqual(position);
      position = found + 1;
    }
  }
  try {
    await page.goto(await listenOnLoopback(review));
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await field("Page URL").fill(url);
    const scan = await submit("Scan page", "discovery-elements/scan");
    expect(scan.status).toBe(scenario.scanLimitations ? "partial" : "observed");
    if (scenario.scanLimitations) expect(scan.limitations).toEqual(expect.arrayContaining(scenario.scanLimitations));
    const source = await page.context().newPage();
    const discovered: { id: string; name: string; selector: string }[] = scan.elements.map(
      ({ id, name, locator }: { id: string; name: string; locator: { selector: string } }) => ({ id, name, selector: locator.selector }));
    const targets = await (async () => {
      try {
        await source.goto(url);
        return await source.evaluate(({ controls, discovered }) => Object.entries(controls).map(([selector, alias]) => {
          const control = document.querySelector(selector);
          const element = control && discovered.find(item => document.querySelector(item.selector) === control);
          return { selector, alias, element };
        }), { controls, discovered });
      } finally { await source.close(); }
    })();
    const ids = new Map<string, string>();
    for (const target of targets) {
      expect(target.element, `Missing scanned control ${target.selector}`).toBeTruthy();
      ids.set(target.selector, target.element!.id);
    }
    if (targets.length) {
      const table = page.getByRole("table", { name: "Discovered elements" });
      for (let start = 0; start < discovered.length; start += 10) {
        const current = new Set(discovered.slice(start, start + 10).map(item => item.id));
        for (const { alias, element } of targets) {
          if (!element || !current.has(element.id)) continue;
          const row = table.locator(`tr[data-element-id="${element.id}"]`);
          await row.getByRole("checkbox").check();
          await row.getByRole("textbox").fill(alias);
        }
        if (start + 10 < discovered.length) await button("Next found page").click();
      }
      const saved = await submit("Save selected elements", "discovery-elements/save");
      expect(saved.elements.map(({ id, name }: { id: string; name: string }) => ({ id, name }))).toEqual(
        expect.arrayContaining(targets.map(({ alias, element }) => ({ id: element!.id, name: alias }))));
      expect(saved.elements).toHaveLength(targets.length);
    }
    await button("Flows").click();
    await field("Flow page URL").fill(url);
    await submit("Create/Edit Flows", "manual-discovery-flows/recall");
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill(id);
    let elementRevision = targets.length ? 1 : 0;
    for (const [index, step] of steps.entries()) {
      await button("Add step").click();
      const targetId = ids.get(step.target);
      await field(`Step ${index + 1} element`).selectOption(targetId ?? { label: step.target });
      await field(`Step ${index + 1} interaction`).selectOption(step.action);
      if (step.value) await field(`Step ${index + 1} ${step.action === "find-text" ? "expected text" : "value"}`).fill(step.value);
      if (discovery && index === discovery.after) {
        let discoveryRequests = 0, saveRequests = 0;
        page.on("request", request => {
          if (request.url().endsWith("/manual-discovery-flows/discover")) discoveryRequests++;
          if (request.url().endsWith("/manual-discovery-flows/saveDiscovered")) saveRequests++;
        });
        const rescan = button(`Rescan after step ${index}`);
        const help = button(`About Rescan after step ${index}`);
        await expect(rescan).toBeVisible();
        await help.press("Enter");
        await expect(help).toHaveAttribute("aria-expanded", "true");
        await expect(page.getByText(`Rescan replays through step ${index}`, { exact: false })).toBeVisible();
        await help.press("Enter");
        await expect(help).toHaveAttribute("aria-expanded", "false");

        const rescanAll = button("Rescan after all steps");
        await rescanAll.click();
        const allSteps = page.getByRole("dialog", { name: `Run steps 1–${index + 1} and scan for elements` });
        await expect(allSteps.getByRole("listitem")).toHaveText(["Click · Reveal fields", "Click · Continue editing"]);
        await allSteps.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(rescanAll).toBeFocused();

        await rescan.click();
        const preview = page.getByRole("dialog", { name: "Run step 1 and scan for elements" });
        await expect(preview.getByRole("listitem")).toHaveText(["Click · Reveal fields"]);
        await expect(preview).toContainText("can repeat changes to test data");
        expect(discoveryRequests).toBe(0);
        expect(observer.results).toHaveLength(0);
        const catalogURL = new URL("/api/discovery-elements/recall", page.url()).href;
        const recallCatalog = async () => (await page.request.post(catalogURL, { data: { url } })).json();
        const renamed = await page.request.post(new URL("/api/discovery-elements/rename", page.url()).href, {
          data: { url, id: ids.get("#existing-detail"), expectedRevision: elementRevision, name: "Refreshed detail" },
        });
        expect(renamed.ok()).toBe(true);
        const originalCatalog = await recallCatalog();
        expect(originalCatalog).toMatchObject({ revision: ++elementRevision, elements: Array.from(ids.values(), id => expect.objectContaining({ id })) });
        const [conflict] = await Promise.all([
          page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/discover")), button("Run and scan").click(),
        ]);
        expect(conflict.status()).toBe(409);
        expect(await recallCatalog()).toEqual(originalCatalog);
        const refresh = button("Refresh saved items");
        await expect(refresh).toBeVisible();
        await refresh.click();
        await expect(rescan).toBeFocused();
        await expect(page.locator("#manual-flow-name")).toHaveValue(id);
        await expect(field("Step 2 element").locator("option:checked")).toHaveText("Continue editing (Button)");
        expect(discoveryRequests).toBe(1);

        await rescan.click();
        await expect(preview.getByRole("listitem")).toHaveText(["Click · Reveal fields"]);
        if (discovery.windowMs) {
          const short = await submit("Run and scan", "manual-discovery-flows/discover");
          expect(short).toMatchObject({ status: "observed", windowMs: 1000 });
          expect(JSON.stringify(short.elements)).not.toContain(discovery.label);
          expect(short.elements).toContainEqual(expect.objectContaining({ savedAs: "Refreshed detail", visible: false, disabled: true, changes: [] }));
          expect(await recallCatalog()).toEqual(originalCatalog);
          await button("Close observation").click();
          await rescan.click();
          const window = preview.getByLabel("Rescan observation window", { exact: true });
          await expect(window).toHaveValue("1000");
          await window.selectOption(String(discovery.windowMs));
        }
        const inspection = page.waitForRequest(request => request.url().endsWith("/manual-discovery-flows/discover"));
        observer.watch();
        const observation = await submit("Run and scan", "manual-discovery-flows/discover");
        expect(discoveryRequests).toBe(discovery.windowMs ? 3 : 2);
        expect(saveRequests).toBe(0);
        expect(await recallCatalog()).toEqual(originalCatalog);
        const { confirmed, windowMs, collectPageSuggestions, previewReviewId, ...prefix } = (await inspection).postDataJSON();
        expect(collectPageSuggestions).toBe(false);
        expect(previewReviewId).toBeUndefined();
        expect(confirmed).toBe(true);
        expect(windowMs).toBe(discovery.windowMs ?? 1000);
        expect(prefix.steps).toHaveLength(discovery.after);
        expect(observation).toMatchObject({ status: "observed", stable: true, windowMs: discovery.windowMs ?? 1000 });
        expect(observer.results[0]).toMatchObject({ url, state: discovery.state, effects: [effects[index - 1]] });
        const panel = page.getByRole("region", { name: "Elements observed after step 1" });
        if (discovery.windowMs) await expect(panel).toContainText(/Observed for [\d.]+ s \(5 s window\)/);
        const table = panel.getByRole("table", { name: "Discovered elements from Rescan" });
        await expect(table.getByRole("columnheader")).toHaveText(["Select / status", "Name", "On the page", "Type", "Observed state", "Potential interactions", "Preview"]);
        const rows = table.locator("tbody").getByRole("row");
        await expect(rows).toHaveCount(3);
        await expect(panel.getByText("Reveal fields", { exact: true })).toHaveCount(0);
        await expect(panel.getByText("Continue editing", { exact: true })).toHaveCount(0);
        const savedDetail = rows.filter({ has: page.getByRole("cell", { name: /^Existing detail/ }) });
        await expect(savedDetail).toContainText("Already saved as Refreshed detail. Choose that name in Flows.");
        await expect(savedDetail.getByRole("checkbox")).toHaveCount(0);
        const archive = rows.filter({ has: page.getByRole("cell", { name: /^Archive draft/ }) });
        await expect(archive).toContainText("Previously saved here as Review draft.");
        await expect(archive).toContainText("Existing flows keep their original target.");
        const observed = observation.elements.find((item: { description?: { text: string } }) => item.description?.text === discovery.label);
        expect(observed).toMatchObject({ canSave: true, changes: ["Newly observed"] });
        expect(observation.elements).toEqual(expect.arrayContaining([
          expect.objectContaining({ description: expect.objectContaining({ text: "Existing detail" }), savedAs: "Refreshed detail",
            canSave: false, changes: ["Became visible", "Became enabled", "Became editable"] }),
        ]));
        const changed = observation.elements.find((item: { description?: { text: string } }) => item.description?.text === "Archive draft");
        expect(changed).toMatchObject({ canSave: false, canReviewTarget: true, changedFrom: "Review draft", changes: ["Target changed"] });
        const savePath = new URL("/api/manual-discovery-flows/saveDiscovered", page.url()).href;
        const stale = await page.request.post(savePath, { data: { observation: { ...prefix, stepId: "00000000-0000-4000-8000-000000000001" },
          scanId: observation.scanId, confirmNew: true, selected: [{ id: observed.id, name: discovery.alias }] } });
        expect(stale.status()).toBe(409);
        await expect(archive.getByText("Name for Archive draft", { exact: true })).toBeVisible();
        const reusedName = await page.request.post(savePath, { data: { observation: prefix, scanId: observation.scanId,
          confirmNew: true, selected: [{ id: observed.id, name: " review draft " }] } });
        expect(reusedName.status()).toBe(409);
        const mixed = { observation: prefix, scanId: observation.scanId, confirmNew: true,
          selected: [{ id: observed.id, name: discovery.alias }, { id: changed.id, name: "Archive action" }] };
        expect((await page.request.post(savePath, { data: mixed })).status()).toBe(409);
        expect(await recallCatalog()).toEqual(originalCatalog);
        await panel.getByRole("button", { name: "Add all on current page", exact: true }).click();
        await expect(panel.getByRole("checkbox", { name: `Select ${discovery.label}`, exact: true })).toBeChecked();
        await expect(archive.getByRole("checkbox", { name: "Save Archive draft as a new target", exact: true })).not.toBeChecked();
        const newName = panel.getByRole("textbox", { name: `Name for ${discovery.label}`, exact: true });
        const newRow = rows.filter({ has: page.getByRole("textbox", { name: `Name for ${discovery.label}`, exact: true }) });
        await newRow.getByRole("cell", { name: /^Additional note/ }).getByRole("button", { name: "Use suggested name", exact: true }).press("Enter");
        await expect(newName).toHaveValue(discovery.label);
        await expect(newName).toBeFocused();
        await newName.fill(discovery.alias);
        await archive.getByRole("checkbox", { name: "Save Archive draft as a new target", exact: true }).check();
        const alias = archive.getByRole("textbox", { name: "Name for Archive draft", exact: true });
        await expect(alias).toHaveValue("Archive draft");
        await alias.fill("Review draft");
        await panel.getByRole("checkbox", { name: "I reviewed the selected controls", exact: true }).check();
        await expect(archive.getByText("That name is already used for this page. Enter a different name.", { exact: true })).toBeVisible();
        await expect(panel.getByRole("button", { name: "Save selected elements", exact: true })).toBeDisabled();
        await alias.fill("Archive action");
        await panel.getByRole("checkbox", { name: "I reviewed the selected controls", exact: true }).check();
        await expect(panel.locator("#manual-element-observation-selected-count")).toHaveText("2 selected across all pages");
        expect(saveRequests).toBe(0);
        expect(await recallCatalog()).toEqual(originalCatalog);
        const updated = await submit("Save selected elements", "manual-discovery-flows/saveDiscovered");
        expect(saveRequests).toBe(1);
        expect(updated.elementRevision).toBe(++elementRevision);
        const saved = updated.elements.find((item: { name: string }) => item.name === discovery.alias);
        expect(saved.id).toBe(observed.id);
        expect(updated.elements).toContainEqual(expect.objectContaining({ id: changed.id, name: "Archive action" }));
        const currentCatalog = await recallCatalog();
        expect(currentCatalog.elements).toContainEqual(originalCatalog.elements.find((item: { name: string }) => item.name === "Review draft"));
        await expect(field("Step 2 element").locator("option", { hasText: "Review draft" })).toHaveCount(1);
        await expect(field("Step 2 element").locator("option", { hasText: "Archive action" })).toHaveCount(1);
        await expect(page.locator("#manual-flow-name")).toHaveValue(id);
        ids.set(discovery.target, saved.id);
      }
    }
    if (area) {
      const expected = field(`Step ${steps.length} expected text`);
      await expected.fill(area.expected);
      const observation = await submit("Refine search", "manual-discovery-flows/refine");
      expect(observation.status).toBe("observed");
      expect(observation.steps.at(-1).status).toBe("observed");
      expect(observation.textObservation.entries).toContainEqual(expect.objectContaining({ text: area.sample,
        areas: expect.arrayContaining([expect.objectContaining({ region: expect.objectContaining({ alias: area.name }) })]) }));
      if (area.expected === area.sample) {
        await page.getByRole("radio", {name:`${area.expected} · ${area.name} · List`,exact:true}).check();
        await button("Apply selected area").click();
      } else {
        await page.getByText("Choose a search area", { exact: true }).click();
        await page.getByRole("radio", {name:`${area.name} · List`,exact:true}).check();
        await button("Apply selected area").click();
      }
      await expect(expected).toHaveValue(area.expected);
    }
    const saved = await submit("Save flow", "manual-discovery-flows/save");
    if (area) expect(saved.flows[0].steps.at(-1)).toMatchObject({ value: area.expected, region: { alias: area.name } });
    const flow = saved.flows.find((flow: { name: string }) => flow.name === id);
    expect(flow.steps.map(({ action }: Step) => action)).toEqual(steps.map(({ action }) => action));
    observer.watch();
    const verified = await submit("Verify with test run", "manual-discovery-flows/verify");
    const expectedStatuses = steps.map((_, index) => failure === undefined || index < failure ? "passed" : index === failure ? "failed" : "not-executed");
    expect(verified).toMatchObject({ flowId: flow.id, flowRevision: saved.revision,
      status: failure === undefined ? "passed" : "failed" });
    expect(verified.steps.map(({ id }: { id: string }) => id)).toEqual(flow.steps.map(({ id }: { id: string }) => id));
    expect(verified.steps.map(({ status }: { status: string }) => status)).toEqual(expectedStatuses);
    if (scenario.failureReason) expect(verified.steps[failure!].reason).toBe(scenario.failureReason);
    const firstExecution = discovery ? 1 : 0;
    checkEffects(firstExecution);

    const testName = `Approved ${id}`;
    await button("New Test").click();
    await expect(field("Generate with")).toHaveValue("saved-flow");
    await page.locator("#test-name").fill(testName);
    await page.locator("#base-url").fill(url);
    await field("Saved flow to reuse").selectOption(flow.id);
    const draft = await submit("Generate draft", "saved-flow-tests/draft");
    expect(draft.flowSource).toMatchObject({ id: flow.id, revision: saved.revision, elementRevision });
    expect(draft.definition.steps.slice(1).map(({ id }: { id: string }) => id)).toEqual(flow.steps.map(({ id }: { id: string }) => id));
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      const value = area && index === steps.length - 1 ? area.expected : step.value;
      if (step.action === "find-text") expect(draft.definition.steps[index + 1].action).toMatchObject({ match: "exact", expected: value });
      else {
        expect(draft.flowSource.steps[index].elementId).toBe(ids.get(step.target));
        if (value !== undefined || step.action === "clear") expect(draft.definition.steps[index + 1].action.value).toBe(value ?? "");
      }
    }
    await button("Approve all steps").click();
    const approved = await submit("Save Test", "saved-flow-tests/approve");
    await button("Run Tests").click();
    const run = page.getByRole("region", { name: "Run Tests", exact: true });
    await run.getByLabel("Test suite (website URL)", { exact: true }).selectOption(new URL(url).origin);
    await run.getByLabel("Test", { exact: true }).selectOption(approved.id);
    observer.watch();
    const job = await submit("Run selected test", "run");
    const reportURL = new URL(`/api/runs/${job.id}`, page.url()).href;
    const terminal = await page.waitForResponse(async response =>
      response.url() === reportURL && (await response.json()).state !== "running");
    const report = await terminal.json();
    expect(report.state, report.error).toBe("finished");
    const verdict = failure === undefined ? "PASSED" : "FAILED";
    await expect(page.locator("#run-summary")).toContainText(verdict);
    await expect(page.locator("#run-report-meta")).toContainText(job.id);
    expect(report.report.status).toBe(failure === undefined ? "passed" : assertionFailure ? "assertion-failed" : "execution-error");
    expect(report.report.steps.map(({ id }: { id: string }) => id)).toEqual(flow.steps.map(({ id }: { id: string }) => id));
    expect(report.report.steps.map(({ status }: { status: string }) => status)).toEqual(expectedStatuses.map(status =>
      status === "failed" ? (assertionFailure ? "assertion-failed" : "execution-error") : status === "not-executed" ? "skipped" : status));
    if (scenario.failureReason) expect(report.report.steps[failure!].error).toBe(scenario.failureReason);
    checkEffects(firstExecution + 1);
    expect(observer.results).toHaveLength(firstExecution + 2);
    if (scenario.restartBeforeHistory) {
      await closeFixture(review);
      review = await openReview();
      await page.goto(await listenOnLoopback(review));
    }
    await button("Test Execution History").click();
    const row = page.locator(".history-entry").filter({ has: page.getByText(testName, { exact: true }) });
    await expect(row).toContainText(verdict);
    await row.getByRole("button", { name: "Open results", exact: true }).click();
    await expect(page.locator("#run-report-meta")).toContainText(job.id);
    await expect(page.locator("#run-summary")).toContainText(verdict);
    expect(modelRequests).toBe(0);
  } finally {
    await closeFixture(review);
    await rm(root, { recursive: true, force: true });
  }
}
