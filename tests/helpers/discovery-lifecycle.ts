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
  const { id, url, controls, steps, failure, assertionFailure = true, state, effects = [], area } = scenario;
  const root = await mkdtemp(join(tmpdir(), "discovery-lifecycle-"));
  const observer = observeBrowser(browser, [...new Set([...Object.keys(state), ...effects.map(effect => effect.selector)])]);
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
    for (const [index, step] of steps.entries()) {
      await button("Add step").click();
      const id = ids.get(step.target);
      await field(`Step ${index + 1} element`).selectOption(id ?? { label: step.target });
      await field(`Step ${index + 1} interaction`).selectOption(step.action);
      if (step.value) await field(`Step ${index + 1} ${step.action === "find-text" ? "expected text" : "value"}`).fill(step.value);
    }
    if (area) {
      const expected = field(`Step ${steps.length} expected text`);
      await expected.fill(area.expected);
      const observation = await submit("Run preceding steps and find text", "manual-discovery-flows/refine");
      expect(observation.status).toBe("observed");
      expect(observation.steps.at(-1).status).toBe("observed");
      expect(observation.textObservation.entries).toContainEqual(expect.objectContaining({ text: area.sample,
        areas: expect.arrayContaining([expect.objectContaining({ region: expect.objectContaining({ alias: area.name }) })]) }));
      if (area.expected === area.sample) {
        await button(`Use text + area · ${area.expected} · ${area.name} · List`).click();
      } else {
        await page.getByText("Choose a search area", { exact: true }).click();
        await button(`Choose area · ${area.name} · List`).click();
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
    checkEffects(0);

    const testName = `Approved ${id}`;
    await button("New Test").click();
    await expect(field("Generate with")).toHaveValue("saved-flow");
    await page.locator("#test-name").fill(testName);
    await page.locator("#base-url").fill(url);
    await field("Saved flow to reuse").selectOption(flow.id);
    const draft = await submit("Generate draft", "saved-flow-tests/draft");
    expect(draft.flowSource).toMatchObject({ id: flow.id, revision: saved.revision, elementRevision: targets.length ? 1 : 0 });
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
    checkEffects(1);
    expect(observer.results).toHaveLength(2);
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
