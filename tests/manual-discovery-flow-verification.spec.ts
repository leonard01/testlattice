import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { createReviewServer } from "../src/review-server.js";
import { runDiscoveryFlow } from "../src/runner.js";
import type { SavedTextRegion } from "../src/discovery-text-region.js";

async function listen(server: Server, port = 0) {
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

type Variant = "original" | "missing" | "delayed-replacement" | "disabled" | "password" | "credential-form" | "navigation" | "history" | "popup" | "redirect" | "external" | "unavailable" | "deferred" | "toast-only" | "missing-area" | "duplicate-area" | "partial-area" | "non-heading" | "with-frame" | "timed-absent" | "timed-late" | "timed-never" | "timed-replacement" | "timed-duplicate" | "activation-replacement" | "activation-duplicate" | "activation-changed" | "option-duplicate" | "option-changed";

type NativeVariant = "original" | "duplicate-option" | "multiple-select" | "disabled-radio" | "tight-range";
type FlowStepInput = { id: string; action: string; elementId?: string; afterStepId?: string; value?: string; region?: SavedTextRegion; timeoutMs?: number; waitForNextMs?: number };

async function fixture(browser: Browser, request: APIRequestContext, { nativeControls = false, visibleText = false, regionalText = false,
  headingText = false, plainTextOutcome = false, navigationLink = false, privateAreas = false, slowTarget = false, largePage = false, activation = false, listbox = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "manual-flow-verification-"));
  const events: string[] = [], visits: string[] = [];
  let variant: Variant = "original", providerCalls = 0, redirectedRequests = 0;
  let nativeVariant: NativeVariant = "original";
  let contextsOpened = 0, nextContextClosed: (() => void) | undefined;
  const trackedBrowser = new Proxy(browser, {
    get(target, key, receiver) {
      if (key !== "newContext") return Reflect.get(target, key, receiver);
      return async (...args: Parameters<Browser["newContext"]>) => {
        const context = await target.newContext(...args);
        contextsOpened++;
        if (nextContextClosed) {
          context.once("close", nextContextClosed);
          nextContextClosed = undefined;
        }
        return context;
      };
    },
  });
  let pause: Promise<void> | undefined, pageStarted: (() => void) | undefined, resume: (() => void) | undefined;
  const outside = createServer((_req, res) => { redirectedRequests++; res.end("<button>Outside</button>"); });
  const outsideURL = await listen(outside);
  const app = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://fixture.local");
    if (url.pathname === "/effect") {
      events.push(url.searchParams.get("event")!);
      res.writeHead(204).end();
      return;
    }
    visits.push(url.pathname);
    if (url.pathname !== "/flow") { res.end("<button>Unapproved page</button>"); return; }
    if (pause) { pageStarted?.(); await pause; }
    if (variant === "redirect" || variant === "external") {
      res.writeHead(302, { Location: variant === "redirect" ? "/outside" : outsideURL }).end();
      return;
    }
    if (variant === "unavailable") { res.writeHead(503).end("diagnostic-content-must-not-escape"); return; }
    const action = variant === "navigation" ? "location.assign('/outside')" :
      variant === "history" ? "history.pushState({}, '', '#away')" :
      variant === "popup" ? "window.open('/outside')" :
      variant === "deferred" ? "document.querySelectorAll('[data-deferred]').forEach(e => { e.disabled = false; e.readOnly = false; }); record('enabled')" :
      activation ? "activateButton()" : slowTarget ? "scheduleField()" : headingText ? "showDetails()" :
      visibleText || regionalText ? "addVisibleText(document.getElementById('field').value)" : "record('middle:' + document.getElementById('field').value)";
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><main>
      <form onsubmit="return false"><input id="field" type="${variant === "password" ? "password" : "text"}"
        ${slowTarget ? "disabled readonly" : ""}
        oninput="record('input:' + this.value)${variant === "delayed-replacement" ? "; setTimeout(replaceMiddle, 120)" : ""}">
        ${variant === "credential-form" ? '<input type="text" autocomplete="one-time-code">' : ""}
      </form>
      <section>${variant === "missing" || variant === "delayed-replacement" ? "<p>Removed</p>" : `<button ${variant === "disabled" ? "disabled" : ""} onclick="${action}">Middle</button>`}</section>
      <input id="complete-task" type="checkbox" onchange="record('check:' + this.checked)">
      <aside><button onclick="record('alternative:' + document.getElementById('field').value)">Alternative</button></aside>
      ${activation ? '<button id="delayed-action" data-testid="reviewed-action" disabled onclick="record(\'activated:\' + event.isTrusted)">Enables shortly</button>' : ""}
      ${listbox ? `<section>
        <button type="button" id="browser-trigger" role="combobox" aria-label="Browser" aria-expanded="false" aria-controls="browser-options" onclick="openOptions()">Choose browser</button>
        <ul id="browser-options" role="listbox" hidden aria-label="Browser">
          <li role="option" onclick="selectBrowser(event)">${variant === "option-changed" ? "Nightly" : "Firefox"}</li>
          <li role="option" aria-disabled="true" onclick="selectBrowser(event)">Disabled browser</li>
          <li role="option" hidden onclick="selectBrowser(event)">${variant === "option-duplicate" ? "Firefox" : "Hidden browser"}</li>
        </ul>
        <p id="browser-result">Browser: none</p>
      </section>` : ""}
      ${navigationLink ? `<a href="/outside" onclick="record('navigation link clicked')">Open another page</a>` : ""}
      ${variant === "with-frame" ? '<iframe srcdoc="<button>Uninspected frame control</button>"></iframe>' : ""}
      ${slowTarget ? '<output id="delayed-status" role="status" aria-label="Readiness">Preparing</output>' : ""}
      ${nativeControls ? `<section>
        <select id="delivery" ${nativeVariant === "multiple-select" ? "multiple" : ""} onchange="record('delivery:' + this.value)">
          <option value="regular">Standard</option><option value="quick">Express</option>
          <optgroup label="Disabled group" disabled><option>Unavailable</option></optgroup>
          ${nativeVariant === "duplicate-option" ? '<option value="duplicate">Express</option>' : ""}
        </select>
        <input type="radio" name="packing" value="box" checked>
        <input type="radio" name="packing" value="bag" ${nativeVariant === "disabled-radio" ? "disabled" : ""}
          onchange="record('packing:' + this.value + ':' + this.checked)">
        <input id="quantity" type="number" min="-5" max="${nativeVariant === "tight-range" ? "2" : "10"}" step="0.5" value="1"
          oninput="record('quantity:' + this.value)">
        <div role="combobox" aria-label="Custom delivery" aria-expanded="false" tabindex="0"></div>
        <select multiple><option>Multiple</option></select>
      </section>` : ""}
      ${visibleText ? `<h2>Current tasks</h2><ul id="tasks">${variant === "deferred" ? "" : "<li>Buy milk</li>"}</ul>
        <p hidden>Hidden item</p><p style="opacity:0">Transparent item</p>
        <div contenteditable="true">Editable value</div>
        <form><input type="password"><output>Synthetic protected form text</output></form>` : ""}
      ${largePage ? "<p>Practice page content</p>".repeat(270) : ""}
      ${regionalText ? '<h2 id="tasks-title">Tasks</h2><div id="task-area"></div><div role="status" id="notification" aria-label="Notifications"></div>' : ""}
      ${privateAreas ? `<section aria-label="Suppressed section" data-private><p>Do not capture this sample</p></section>
        <section aria-label="Hidden section" hidden><p>Not visible</p></section>
        <table id="unsupported-table"><tr><td>Ordinary table text</td></tr></table>` : ""}
      ${headingText ? `<h1>Task list</h1><h3>Project task details</h3>
        <form><div role="dialog" ${plainTextOutcome ? 'id="results-dialog" aria-label="Task detail dialog"' : ""}><h2 id="details" hidden>Task <strong>details</strong></h2>
          <h3 data-private>Private dialog heading</h3></div></form>
        <form><input type="password"><div role="dialog"><h3>Protected dialog heading</h3></div></form>
        <h4 style="opacity:0">Transparent heading</h4>
        <p hidden id="paragraph">Task details</p><div hidden role="status" id="toast">Task details</div>
        ${plainTextOutcome ? "" : `<div role="heading" aria-level="2">Task details</div>`}` : ""}
      ${plainTextOutcome ? `<p>Unchanged paragraph</p>
        <p hidden id="plain-outcome">Mission accomplished</p>
        <p hidden id="plain-private" data-private>Unlisted feedback</p>
        <input value="Field echo sample">
        <p hidden id="plain-echo">Echoed: Field echo sample</p>` : ""}
      ${variant === "deferred" ? `<div>
        <input id="deferred-first" data-deferred disabled oninput="record('new1:' + this.value)">
        <input id="deferred-second" data-deferred readonly oninput="record('new2:' + this.value)">
        <textarea id="deferred-notes" data-deferred disabled oninput="record('new3:' + this.value)"></textarea>
        <input id="deferred-check" data-deferred type="checkbox" disabled onchange="record('newcheck:' + this.checked)">
      </div>` : ""}
      </main><script>
        ${slowTarget ? `
        const field = document.getElementById('field');
        const form = field.form;
        const variant = ${JSON.stringify(variant)};
        if (variant === 'timed-absent') field.remove();
        function scheduleField() {
          record('scheduled');
          if (variant === 'timed-never') return;
          if (variant === 'timed-replacement') {
            setTimeout(() => {
              const replacement = field.cloneNode();
              replacement.disabled = replacement.readOnly = false;
              field.replaceWith(replacement);
              record('replaced');
            }, 500);
            return;
          }
          if (variant === 'timed-duplicate') {
            setTimeout(() => {
              form.append(field.cloneNode());
              record('duplicated');
            }, 500);
            return;
          }
          setTimeout(() => {
            field.disabled = field.readOnly = false;
            if (!field.isConnected) form.append(field);
            document.getElementById('delayed-status').textContent = 'Delayed control ready';
            record('ready');
          }, variant === 'timed-late' ? 6000 : 2600);
        }
        ` : ""}
        ${activation ? `
        function activateButton() {
          record("scheduled");
          setTimeout(() => {
            let control = document.getElementById("delayed-action");
            if (${variant === "activation-replacement"}) {
              const replacement = control.cloneNode(true);
              control.replaceWith(replacement);
              control = replacement;
            }
            if (${variant === "activation-duplicate"}) {
              const duplicate = control.cloneNode(true);
              duplicate.id = "other-action";
              control.after(duplicate);
            }
            if (${variant === "activation-changed"}) control.dataset.testid = "different-action";
            control.disabled = false;
            control.textContent = "Now enabled";
            record("ready");
          }, 420);
        }
        ` : ""}
        ${listbox ? `
        function openOptions() {
          document.getElementById("browser-options").hidden = false;
          document.getElementById("browser-trigger").setAttribute("aria-expanded", "true");
          record("opened");
        }
        function selectBrowser(event) {
          const value = event.currentTarget.textContent;
          document.getElementById("browser-result").textContent = "Browser: " + value;
          document.getElementById("browser-options").hidden = true;
          record("selected:" + value + ":" + event.isTrusted);
        }
        ` : ""}
        function replaceMiddle() {
          const replacement = document.createElement('button');
          replacement.textContent = 'Different action';
          replacement.onclick = () => record('replacement clicked');
          document.querySelector('main > section').replaceChildren(replacement);
        }
        function showDetails() {
          setTimeout(() => {
            for (const id of ${JSON.stringify(variant === "non-heading" ? ["paragraph", "toast"] : ["details"])})
              document.getElementById(id).hidden = false;
            for (const id of ${JSON.stringify(plainTextOutcome ? ["plain-outcome","plain-private","plain-echo"] : [])})
              document.getElementById(id).hidden = false;
            record('details shown');
          }, 90);
        }
        function addVisibleText(text) {
          setTimeout(() => {
            const item = document.createElement('li');
            item.textContent = text;
            ${regionalText ? `
            document.getElementById('notification').textContent = text;
            if (${variant !== "missing-area"}) {
              const list = document.createElement('ul');
              list.setAttribute('aria-labelledby', 'tasks-title');
              if (${variant === "partial-area"}) for (let index = 0; index < 270; index++) {
                const sample = document.createElement('li');
                sample.textContent = 'Existing item ' + index;
                list.append(sample);
              }
              if (${variant !== "toast-only"}) list.append(item);
              document.getElementById('task-area').append(list);
              if (${variant === "duplicate-area"}) document.getElementById('task-area').append(list.cloneNode(true));
            }` : "document.getElementById('tasks').append(item);"}
            record('added:' + text);
          }, 90);
        }
        function record(event) {
          const request = new XMLHttpRequest();
          request.open('GET', '/effect?event=' + encodeURIComponent(event), false);
          request.send();
        }
      </script>`);
  });
  const url = await listen(app) + "/flow";
  const makeReview = () => createReviewServer(root, trackedBrowser, async () => { providerCalls++; throw Error("Unexpected model call"); }, undefined, false);
  let review = await makeReview();
  const reviewURL = await listen(review);
  const post = (path: string, data: object) => request.post(reviewURL + "/api/" + path, { data });
  const scanResponse = await post("discovery-elements/scan", { url });
  expect(scanResponse.ok()).toBe(true);
  const scan = await scanResponse.json();
  const selected = scan.elements.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
  const saveResponse = await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0, selected });
  expect(saveResponse.ok()).toBe(true);
  expect(events).toEqual([]);
  visits.length = 0;
  const element = (name: string) => selected.find((item: { name: string }) => item.name === name).id;
  const step = (name: string, action: string, value?: string) => ({
    id: randomUUID(), elementId: element(name), action, ...(value === undefined ? {} : { value }),
  });
  const save = async (steps: FlowStepInput[], fields = {}) => {
    const response = await post("manual-discovery-flows/save", { url, name: "Synthetic flow", expectedRevision: 0, steps, ...fields });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  return {
    root, url, reviewURL, events, visits, post, step, save, counts: () => ({ providerCalls, redirectedRequests }),
    contexts: () => contextsOpened,
    awaitContextClose: () => new Promise<void>(resolve => { nextContextClosed = resolve; }),
    variant: (value: Variant) => { variant = value; events.length = visits.length = 0; },
    nativeVariant: (value: NativeVariant) => { nativeVariant = value; events.length = visits.length = 0; },
    pauseNextPage() {
      pause = new Promise(resolve => { resume = resolve; });
      return new Promise<void>(resolve => { pageStarted = resolve; });
    },
    resumePage() { pause = undefined; resume?.(); },
    async restart() {
      await close(review);
      review = await makeReview();
      await listen(review, Number(new URL(reviewURL).port));
    },
    async close() {
      resume?.();
      await Promise.all([close(review), close(app), close(outside)]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("an explicit step timeout is reviewed and pinned through verification and approved execution", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { slowTarget: true });
  try {
    const click = f.step("button1", "click");
    const fill = f.step("textbox1", "fill", "Timed note");
    const saved = await f.save([click, fill]);
    const flow = saved.flows[0];
    const selection = { url: f.url, id: flow.id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    const verify = () => f.post("manual-discovery-flows/verify", selection).then(response => response.json());
    f.variant("timed-never");
    const baseline = await verify();
    expect(baseline.steps[1]).toMatchObject({ status: "failed" });
    expect(f.events).toEqual(["scheduled"]);

    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(flow.id);
    await button("Expand all").click();
    const help = button("About Rescan after step 1");
    await expect(help.locator("..").getByRole("button", { name: "Rescan after step 1", exact: true })).toBeVisible();
    await help.press("Enter");
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("dialog", { name: "Run step 1 and scan for elements" })).toBeHidden();
    expect(f.events).toEqual(["scheduled"]);
    await help.press("Enter");
    await expect(button("Timing for step 2")).toBeVisible();
    const stepRows = page.getByRole("table", { name: "Flow steps" }).locator("tbody tr:is([data-step-id], [id^='manual-flow-timing-'])");
    await expect(stepRows).toHaveCount(2);
    await button("Timing for step 2").click();
    await expect(stepRows).toHaveCount(3);
    const timeout = page.getByLabel("Step 2 timeout", { exact: true });
    await expect(timeout).toHaveValue("");
    await expect(timeout).toBeFocused();
    await timeout.selectOption("5000");
    await expect(page.getByText("5 s timeout", { exact: true })).toBeVisible();
    await timeout.press("Escape");
    await expect(button("Timing for step 2")).toBeFocused();
    await expect(stepRows).toHaveCount(2);
    const [written] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(written.ok()).toBe(true);
    const timed = await written.json();
    expect(timed.flows[0].steps[1]).toMatchObject({ timeoutMs: 5000 });
    selection.expectedRevision = timed.revision;
    f.variant("original");
    expect((await verify()).steps[1]).toMatchObject({ status: "passed" });
    expect(f.events).toEqual(["scheduled", "ready", "input:Timed note"]);

    const testName = "Approved timed interaction";
    await button("New Test").click();
    await page.locator("#test-name").fill(testName);
    await page.locator("#base-url").fill(f.url);
    await page.getByLabel("Saved flow to reuse").selectOption(flow.id);
    const [draftResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/draft")), button("Generate draft").click(),
    ]);
    const draft = await draftResponse.json();
    expect(draft.flowSource.steps[1]).toMatchObject({ id: fill.id, timeoutMs: 5000 });
    await expect(page.locator("#step-list").getByText("5 s timeout", { exact: true })).toBeVisible();
    await button("Approve all steps").click();
    const [savedTest] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve")), button("Save Test").click(),
    ]);
    expect(savedTest.ok()).toBe(true);
    const approved = await savedTest.json();

    const edited = await f.save([click, { ...fill, timeoutMs: 1000 }], { id: flow.id, expectedRevision: timed.revision });
    selection.expectedRevision = edited.revision;
    f.variant("original");
    expect((await verify()).steps[1]).toMatchObject({ status: "failed", reason: expect.stringMatching(/still disabled after 1 second/) });
    expect(f.events).toEqual(["scheduled"]);

    await f.restart();
    f.variant("timed-absent");
    const closed = f.awaitContextClose();
    const response = await f.post("run", { id: approved.id, baseURL: f.url, timeoutMs: 1000 });
    expect(response.ok()).toBe(true);
    const job = await response.json();
    await closed;
    const resultURL = f.reviewURL + "/api/runs/" + job.id;
    await expect.poll(async () => (await request.get(resultURL).then(result => result.json())).report?.status).toBe("passed");
    expect(f.events).toEqual(["scheduled", "ready", "input:Timed note"]);
  } finally { await f.close(); }
});

test("Wait for next step is reviewed and pinned in an approved test", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { slowTarget: true });
  try {
    const click = f.step("button1", "click");
    const fill = f.step("textbox1", "fill", "Reviewed next-step wait");
    const baseline = await f.save([click, fill]);
    const flowId = baseline.flows[0].id;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(flowId);
    await button("Expand all").click();
    const picker = page.getByLabel("Step 2 element", { exact: true });
    await expect(picker.locator("option:checked")).toHaveText("textbox1 (Text field) (Disabled when scanned; must be enabled during execution)");
    await expect(picker).toHaveAccessibleDescription(/Text field · Disabled when scanned/);
    const toggle = button("Wait for next step after step 1");
    const help = button("About Wait for next step after step 1");
    await expect(help.locator("..").getByRole("button", { name: "Wait for next step after step 1", exact: true })).toBeVisible();
    await help.press("Enter");
    await expect(help).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText(/Continue as soon as it is ready/)).toBeVisible();
    await help.press("Enter");
    expect(f.events).toEqual([]);
    await toggle.click();
    const wait = page.getByLabel("Maximum wait after step 1", { exact: true });
    await expect(wait).toBeFocused();
    await wait.selectOption("5000");
    await wait.press("Escape");
    await expect(toggle).toBeFocused();
    const [written] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(written.ok()).toBe(true);
    const saved = await written.json();
    expect(saved.flows[0].steps).toEqual([{ ...click, waitForNextMs: 5000 }, fill]);
    const [verified] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")), button("Verify with test run").click(),
    ]);
    expect((await verified.json()).status).toBe("passed");
    expect(f.events).toEqual(["scheduled", "ready", "input:Reviewed next-step wait"]);

    const testName = "Approved next-step wait";
    await button("New Test").click();
    await page.locator("#test-name").fill(testName);
    await page.locator("#base-url").fill(f.url);
    await page.getByLabel("Saved flow to reuse").selectOption(flowId);
    const [draftResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/draft")), button("Generate draft").click(),
    ]);
    const draft = await draftResponse.json();
    expect(draft.flowSource.steps[0]).toMatchObject({ id: click.id, waitForNextMs: 5000 });
    await expect(page.locator("#step-list").getByText("Up to 5 s for next step", { exact: true })).toBeVisible();
    await button("Approve all steps").click();
    const [approvedResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve")), button("Save Test").click(),
    ]);
    expect(approvedResponse.ok()).toBe(true);
    const approved = await approvedResponse.json();
    await f.save([{ ...click, waitForNextMs: 1000 }, fill], { id: flowId, expectedRevision: saved.revision });

    f.variant("timed-absent");
    const closed = f.awaitContextClose();
    const run = await f.post("run", { id: approved.id, baseURL: f.url, timeoutMs: 1000 });
    expect(run.ok()).toBe(true);
    const job = await run.json();
    await closed;
    await expect.poll(async () => (await request.get(`${f.reviewURL}/api/runs/${job.id}`).then(r => r.json())).report?.status).toBe("passed");
    expect(f.events).toEqual(["scheduled", "ready", "input:Reviewed next-step wait"]);
  } finally { await f.close(); }
});

test("Wait for next step stops on readiness and respects the exact text and its budget", async ({ browser, request }) => {
  const f = await fixture(browser, request, { slowTarget: true });
  try {
    const click = f.step("button1", "click");
    const check = { id: randomUUID(), action: "find-text", value: "Delayed control ready",
      region: { alias: "Readiness", locator: { by: "id", kind: "status", value: "delayed-status" } } } as const;
    const readyButton = f.step("button2", "click");
    expect((await f.post("manual-discovery-flows/save", { url: f.url, name: "Invalid wait", expectedRevision: 0,
      steps: [{ ...click, waitForNextMs: 16000 }, check] })).status()).toBe(400);
    let saved = await f.save([{ ...click, waitForNextMs: 1000 }, check]);
    const id = saved.flows[0].id;
    const verify = () => f.post("manual-discovery-flows/verify", { url: f.url, id,
      expectedRevision: saved.revision, expectedElementRevision: 1 }).then(response => response.json());
    expect((await verify()).steps[1]).toMatchObject({ status: "failed", expected: check.value,
      flowText: { scope: "Readiness", evidence: { count: 0 } } });
    expect(f.events).toEqual(["scheduled"]);
    f.variant("original");
    saved = await f.save([{ ...click, waitForNextMs: 5000 }, check], { id, expectedRevision: saved.revision });
    expect((await verify()).steps[1]).toMatchObject({ status: "passed", expected: check.value,
      flowText: { scope: "Readiness", evidence: { count: 1 } } });
    expect(f.events).toEqual(["scheduled", "ready"]);
    f.variant("original");
    saved = await f.save([{ ...click, waitForNextMs: 15000 }, readyButton], { id, expectedRevision: saved.revision });
    expect((await verify()).status).toBe("passed");
    expect(f.events).toEqual(["scheduled", "alternative:"]);
    f.variant("original");
    const fill = f.step("textbox1", "fill", "Must remain untouched");
    saved = await f.save([{ ...click, waitForNextMs: 5000 }, { ...fill, timeoutMs: 1000 }], { id, expectedRevision: saved.revision });
    expect((await verify()).steps[1]).toMatchObject({ status: "failed", reason: expect.stringMatching(/still disabled after 1 second/) });
    expect(f.events).toEqual(["scheduled"]);
  } finally { await f.close(); }
});

test("Run Tests timeout waits for a delayed default-timed step in an approved flow", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { slowTarget: true });
  try {
    const click = f.step("button1", "click");
    const fill = f.step("textbox1", "fill", "Delayed run note");
    const saved = await f.save([click, fill]);
    const testName = "Approved flow with default step timing";
    const generated = await f.post("saved-flow-tests/draft", { url: f.url, id: saved.flows[0].id,
      expectedRevision: saved.revision, expectedElementRevision: 1, testName });
    expect(generated.ok()).toBe(true);
    const draft = await generated.json();
    const approval = await f.post("saved-flow-tests/approve", { draftId: draft.draftId, testName,
      approvedStepIds: draft.definition.steps.map(({ id }: { id: string }) => id) });
    expect(approval.ok()).toBe(true);
    const { id } = await approval.json();
    await page.goto(f.reviewURL);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const outcomes = [];
    const cases = [[5000, "timed-absent", true], [5000, "timed-late", false],
      [10000, "timed-late", true], [15000, "original", true]] as const;
    for (const [timeout, variant] of cases) {
      f.variant(variant);
      await button("Run Tests").click();
      const run = page.getByRole("region", { name: "Run Tests", exact: true });
      await run.getByLabel("Test suite (website URL)", { exact: true }).selectOption(new URL(f.url).origin);
      await run.getByLabel("Test", { exact: true }).selectOption(id);
      await expect(run.getByText("Saved element steps set to Default use this timeout.", { exact: false })).toBeVisible();
      await run.getByLabel("Step timeout (also used for batch runs)", { exact: true }).selectOption(String(timeout));
      const [started] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/api/run")), button("Run selected test").click(),
      ]);
      expect(started.ok()).toBe(true);
      expect(started.request().postDataJSON()).toMatchObject({ id, timeoutMs: timeout });
      const job = await started.json();
      const url = `${f.reviewURL}/api/runs/${job.id}`;
      const result = await page.waitForResponse(async response => response.url() === url && (await response.json()).state === "finished").then(response => response.json());
      const { status, error } = result.report.steps[1];
      outcomes.push({ timeout, status, error, effects: [...f.events] });
    }
    expect(outcomes).toEqual(cases.map(([timeout, , passed]) => ({ timeout,
      status: passed ? "passed" : "execution-error",
      error: passed ? undefined : "The saved target was still disabled after 5 seconds.",
      effects: passed ? ["scheduled", "ready", "input:Delayed run note"] : ["scheduled"],
    })));
  } finally { await f.close(); }
});

test("a timed interaction rejects duplicates and same-position replacements before input", async ({ browser, request }) => {
  const f = await fixture(browser, request, { slowTarget: true });
  try {
    const click = f.step("button1", "click");
    const fill = { ...f.step("textbox1", "fill", "Must not be entered"), timeoutMs: 5000 };
    for (const timeoutMs of [0, 2000, 5001, 16000, "5000", null]) {
      const invalid = await f.post("manual-discovery-flows/save", { url: f.url, name: "Invalid timeout", expectedRevision: 0,
        steps: [click, { ...fill, timeoutMs }] });
      expect(invalid.status()).toBe(400);
    }
    const assertion = { id: randomUUID(), action: "find-text", value: "Expected", timeoutMs: 5000 };
    expect((await f.post("manual-discovery-flows/save", { url: f.url, name: "Assertion timeout", expectedRevision: 0,
      steps: [assertion] })).status()).toBe(400);
    const saved = await f.save([click, fill]);
    for (const [variant, effect] of [["timed-replacement", "replaced"], ["timed-duplicate", "duplicated"]] as const) {
      await test.step(variant, async () => {
        f.variant(variant);
        const response = await f.post("manual-discovery-flows/verify", {
          url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1,
        });
        expect(response.ok()).toBe(true);
        // The duplicate can be detected by the identity check even if the structural selector still matches one position.
        const reason = variant === "timed-duplicate" ? /identity could not be confirmed|matched more than one element/ : /identity could not be confirmed/;
        expect((await response.json()).steps[1]).toMatchObject({ status: "failed", reason: expect.stringMatching(reason) });
        expect(f.events).toEqual(["scheduled", effect]);
      });
    }
  } finally { await f.close(); }
});

test("find exact visible native heading text in a flow and an approved saved test @sanity", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { headingText: true });
  try {
    const click = f.step("button1", "click");
    const saved = await f.save([click], { name: "Task heading outcome" });
    const flow = saved.flows[0];
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(flow.id);
    await button("Add step").click();
    await page.getByLabel("Step 2 element", { exact: true }).selectOption({ label: "Visible heading" });
    const scope = page.getByLabel("Step 2 search scope", { exact: true });
    await expect(page.getByLabel("Step 2 interaction", { exact: true })).toHaveValue("find-text");
    async function saveFlow() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
      ]);
      expect(response.ok()).toBe(true);
      await expect(page.locator("#manual-flow-status")).toHaveText("Flow saved as an authored draft.");
      return response.json();
    }
    const observedFlow = await saveFlow();
    const selection = { url: f.url, id: flow.id, expectedRevision: observedFlow.revision, expectedElementRevision: 1 };
    const check = observedFlow.flows[0].steps[1];
    expect(check).toMatchObject({ action: "find-text", target: "heading", value: "" });
    expect((await f.post("saved-flow-tests/draft", { ...selection, testName: "Unfinished heading" })).status()).toBe(400);
    expect((await f.post("manual-discovery-flows/save", { url: f.url, name: "Conflicting scopes", expectedRevision: observedFlow.revision,
      steps: [{ ...check, region: { alias: "Other scope", locator: { by: "id", kind: "region", value: "any" } } }] })).status()).toBe(400);

    async function verifyInEditor() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")),
        button("Verify with test run").click(),
      ]);
      expect(response.ok()).toBe(true);
    }
    await verifyInEditor();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Observation ready");
    await expect(page.locator("#manual-flow-text-heading")).toHaveText("Visible headings at step 2");
    const results = page.locator("#manual-flow-text-results");
    await expect(results.locator(":scope > li")).toHaveCount(3);
    await expect(results).toContainText("Task list · 1 heading");
    await expect(results).toContainText("Task details · 1 heading");
    await expect(results.getByRole("button", { name: /Use this area/ })).toHaveCount(0);
    await page.getByLabel("Search captured text", { exact: true }).fill("TASK DETAILS");
    await expect(results.locator(":scope > li")).toHaveCount(2);
    await results.getByRole("listitem").filter({ has: page.getByText("Task details", { exact: true }) })
      .getByRole("button", { name: "Use as expected text", exact: true }).click();
    await expect(page.getByLabel("Step 2 expected text", { exact: true })).toHaveValue("Task details");
    const finalFlow = await saveFlow();
    selection.expectedRevision = finalFlow.revision;
    await expect(scope).toHaveValue("heading-text");
    await expect(scope.locator("option:checked")).toHaveText("Visible headings");
    await verifyInEditor();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Passed");

    f.variant("non-heading");
    const failed = await (await f.post("manual-discovery-flows/verify", selection)).json();
    expect(f.events).toEqual(["details shown"]);
    expect(failed).toMatchObject({ status: "failed", failed: 1, textObservation: { expectation: { after: 0 } } });
    expect(failed.steps[1]).toMatchObject({ element: "Visible heading", reason: expect.stringContaining("did not match any visible heading") });
    expect(failed.textObservation.entries.map(({ text }: { text: string }) => text)).toEqual(["Task list", "Project task details"]);

    await button("New Test").click();
    await page.locator("#base-url").fill(f.url);
    await page.locator("#test-name").fill("Approved heading outcome");
    await page.getByLabel("Generate with").selectOption("saved-flow");
    await page.getByLabel("Saved flow to reuse", { exact: true }).selectOption(flow.id);
    await button("Generate draft").click();
    await expect(page.locator("#step-list")).toContainText("Visible heading");
    await expect(page.locator("#step-list")).toContainText('Expected visible text "Task details"');
    await expect(button("Save Test")).toBeDisabled();
    await button("Approve all steps").click();
    const [approval] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve")), button("Save Test").click(),
    ]);
    expect(approval.ok()).toBe(true);
    const { id } = await approval.json();
    for (const [variant, verdict] of [["original", "passed"], ["non-heading", "assertion-failed"]] as const) {
      f.variant(variant);
      const closed = f.awaitContextClose();
      const started = await f.post("run", { id, baseURL: f.url });
      expect(started.status()).toBe(202);
      const job = await started.json();
      await closed;
      let result;
      await expect.poll(async () => {
        result = await request.get(f.reviewURL + "/api/runs/" + job.id).then(response => response.json());
        return result.state;
      }).toBe("finished");
      expect(result!.report.steps[1]).toMatchObject({ status: verdict, expected: "Task details" });
      expect(result!.report.steps[1]).not.toHaveProperty("domWideAssertion");
      expect(JSON.stringify(result)).not.toMatch(/Task list|Project task details|textObservation/);
      await button("Test Execution History").click();
      await page.locator(".history-entry").filter({ hasText: "Approved heading outcome" })
        .filter({ has: page.locator(".verdict").filter({ hasText: verdict === "passed" ? /^PASSED$/ : /^FAILED$/ }) })
        .getByRole("button", { name: "Open results", exact: true }).click();
      await expect(page.locator("#run-report-meta")).toContainText(job.id);
      if (verdict === "passed") {
        await expect(page.locator("#run-failure")).toBeHidden();
        await expect(page.locator("#run-summary")).toContainText("PASSED");
      } else {
        await expect(page.locator("#run-failure")).toContainText("Task details");
        await expect(page.locator("#run-failure")).toContainText("Visible headings");
        await expect(page.locator("#run-failure")).toContainText("No matching visible text within this scope.");
        await expect(page.locator("#run-failure")).toContainText("did not match any visible heading");
        await expect(page.locator("#run-steps .run-step[data-status=passed]")).toContainText("Click");
        await expect(page.locator("#run-artifacts a")).toHaveCount(1);
      }
    }
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("text refinement replays the working prefix and returns reliable areas without saving", async ({ browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true, privateAreas: true });
  try {
    const value = "Review report";
    const prefix = [f.step("textbox1", "fill", value), f.step("button1", "click")];
    const check = { id: randomUUID(), action: "find-text", value: "  Review   report " };
    const recall = async () => (await f.post("manual-discovery-flows/recall", { url: f.url })).json();
    const before = await recall();
    const payload = { url: f.url, expectedRevision: 0, expectedElementRevision: before.elementRevision, stepId: check.id };
    const refine = (steps: FlowStepInput[]) => f.post("manual-discovery-flows/refine", { ...payload, steps });
    expect((await refine([...prefix, check, f.step("checkbox1", "check")])).status()).toBe(400);
    expect(f.events).toEqual([]);
    const response = await refine([...prefix, check]);
    expect(response.status()).toBe(200);
    const result = await response.json();
    expect(result.status, JSON.stringify(result)).toBe("observed");
    expect(result.textObservation.entries).toContainEqual(expect.objectContaining({ text: value, count: 2, areas: expect.arrayContaining([
      { region: { alias: "Tasks", locator: { by: "label", kind: "list", value: "Tasks" } }, count: 1 },
      { region: { alias: "Notifications", locator: { by: "label", kind: "status", value: "Notifications" } }, count: 1 },
    ]) }));
    expect(JSON.stringify(result.textObservation)).not.toMatch(/Suppressed section|Do not capture|Hidden section|unsupported-table/);
    expect(f.events).toEqual(["input:" + value, "added:" + value]);
    f.variant("duplicate-area");
    const noMatch = await (await refine([...prefix, { ...check, value: "Absent text" }])).json();
    expect(noMatch.status).toBe("observed");
    expect(noMatch.textObservation.areas).toEqual(expect.arrayContaining([expect.objectContaining({ alias: "Notifications" })]));
    expect(noMatch.textObservation.areas).not.toEqual(expect.arrayContaining([expect.objectContaining({ alias: "Tasks" })]));
    expect(noMatch.textObservation.entries).not.toEqual(expect.arrayContaining([expect.objectContaining({ text: "Absent text" })]));
    f.variant("missing");
    const failed = await (await refine([...prefix, check])).json();
    expect(failed.status).toBe("failed");
    expect(failed.steps[1].status).toBe("failed");
    expect(failed.textObservation).toBeUndefined();
    expect(f.events).toEqual(["input:" + value]);
    expect(await recall()).toEqual(before);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("cancelling assertion refinement closes the fresh browser context", async ({ browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const check = { id: randomUUID(), action: "find-text", value: "Expected text" };
    const entered = f.pauseNextPage();
    const closed = f.awaitContextClose();
    const cancellation = new AbortController();
    const inspection = fetch(f.reviewURL + "/api/manual-discovery-flows/refine", { method: "POST",
      headers: { "Content-Type": "application/json" }, signal: cancellation.signal,
      body: JSON.stringify({ url: f.url, expectedRevision: 0, expectedElementRevision: 1,
        stepId: check.id, steps: [f.step("textbox1", "fill", "Should not be entered"), check] }),
    }).catch((error: Error) => error);
    await entered;
    cancellation.abort();
    expect(await inspection).toMatchObject({ name: "AbortError" });
    await closed;
    f.resumePage();
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("post-step discovery requires confirmation, refuses failed prefixes and reports incomplete coverage", async ({ browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const click = f.step("button1", "click");
    const prefix = { url: f.url, expectedRevision: 0, expectedElementRevision: 1, stepId: click.id, steps: [click], confirmed: true };
    const discover = (payload = prefix) => f.post("manual-discovery-flows/discover", payload);
    const initialContexts = f.contexts();
    expect((await discover({ ...prefix, confirmed: false })).status()).toBe(400);
    expect((await discover({ ...prefix, steps: [click, f.step("button2", "click")] })).status()).toBe(400);
    expect((await discover({ ...prefix, expectedElementRevision: 0 })).status()).toBe(409);
    expect(f.contexts()).toBe(initialContexts);
    for (const [variant, error] of [["missing", /target was not found/], ["navigation", /leave or reload/]] as const) {
      f.variant(variant);
      const result = await (await discover()).json();
      expect(result).toMatchObject({ status: "failed", error: expect.stringMatching(error), elements: [] });
      expect(result).not.toHaveProperty("scanId");
      expect(f.visits).toEqual(["/flow"]);
      expect(f.events).toEqual([]);
    }
    f.variant("with-frame");
    const partial = await (await discover()).json();
    expect(partial).toMatchObject({ status: "partial", limitations: expect.arrayContaining(["Child frames are not traversed."]) });
    expect(JSON.stringify(partial.elements)).not.toContain("Uninspected frame control");
    expect(partial).not.toHaveProperty("scanId");
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("a catalog change during Rescan prevents stale results from becoming saveable", async ({ browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const click = f.step("button1", "click");
    const reachedPage = f.pauseNextPage();
    const observing = f.post("manual-discovery-flows/discover", {
      url: f.url, expectedRevision: 0, expectedElementRevision: 1, stepId: click.id, steps: [click], confirmed: true, windowMs: 5000,
    });
    await reachedPage;
    let refreshed;
    try {
      const rename = await f.post("discovery-elements/rename", { url: f.url, expectedRevision: 1,
        id: f.step("textbox1", "fill").elementId, name: "Renamed while replaying" });
      expect(rename.ok()).toBe(true);
      refreshed = await rename.json();
    } finally { f.resumePage(); }
    const outdated = await observing;
    expect(outdated.status()).toBe(409);
    const conflict = await outdated.json();
    expect(conflict.category).toBe("discovery-snapshot-stale");
    expect(conflict).not.toHaveProperty("scanId");
    expect(f.events).toEqual(["middle:"]);
    expect(await (await f.post("discovery-elements/recall", { url: f.url })).json()).toEqual(refreshed);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("Rescan rejects invalid windows and observes for the 15-second limit without replaying the prefix", async ({ browser, request }) => {
  test.setTimeout(45_000);
  const f = await fixture(browser, request);
  try {
    const click = f.step("button1", "click");
    const prefix = { url: f.url, expectedRevision: 0, expectedElementRevision: 1, stepId: click.id, steps: [click], confirmed: true };
    const contexts = f.contexts();
    for (const windowMs of [0, -1000, 1500, 16_000, "5000", null]) {
      const response = await f.post("manual-discovery-flows/discover", { ...prefix, windowMs });
      expect(response.status()).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("1 to 15 whole seconds") });
    }
    expect(f.events).toEqual([]);
    expect(f.contexts()).toBe(contexts);
    const response = await f.post("manual-discovery-flows/discover", { ...prefix, windowMs: 15_000 });
    expect(response.ok()).toBe(true);
    const observed = await response.json();
    expect(observed).toMatchObject({ stable: true, status: "observed", windowMs: 15000 });
    expect(observed.observedForMs).toBeGreaterThanOrEqual(14_900);
    expect(observed.observedForMs).toBeLessThan(16_000);
    expect(f.events).toEqual(["middle:"]);
    expect(f.visits).toEqual(["/flow"]);
    expect(f.contexts()).toBe(contexts + 1);
  } finally { await f.close(); }
});

test("the Rescan preview fits both themes and cancellation during observation releases the browser", async ({ page, browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const stored = await f.save([f.step("button1", "click")]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(stored.flows[0].id);
    const rescan = button("Rescan after all steps");
    const preview = page.getByRole("dialog", { name: "Run step 1 and scan for elements" });
    const window = preview.getByLabel("Rescan observation window", { exact: true });
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      await rescan.click();
      await expect(window).toHaveValue("1000");
      await expect(window.locator("option")).toHaveText(["1 second (default)", "3 seconds", "5 seconds", "10 seconds", "15 seconds"]);
      expect(await preview.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
      await window.selectOption("15000");
      await button("Cancel").click();
      await expect(rescan).toBeFocused();
    }
    expect(f.events).toEqual([]);
    const closed = f.awaitContextClose();
    await rescan.click();
    await window.selectOption("15000");
    await button("Run and scan").click();
    await expect.poll(() => f.events).toEqual(["middle:"]);
    await expect(page.getByText(/then observing the page for 15 s/)).toBeVisible();
    await button("Cancel discovery").click();
    await closed;
    await expect(rescan).toBeFocused();
    await expect(page.getByRole("region", { name: /^Rescan after step/ })).toBeHidden();
    await rescan.click();
    const [fresh] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/discover")), button("Run and scan").click(),
    ]);
    expect(await fresh.json()).toMatchObject({ status: "observed", windowMs: 1000 });
    expect(f.events).toEqual(["middle:", "middle:"]);
    expect(f.visits).toEqual(["/flow", "/flow"]);
  } finally { await f.close(); }
});

test("Rescan preserves a working copy when the selected saved flow changed elsewhere", async ({ page, browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const fill = f.step("textbox1", "fill", "Original value");
    const saved = await f.save([fill]);
    const selectedFlow = saved.flows[0];
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selectedFlow.id);
    await button("Expand all").click();
    const workingValue = page.getByLabel("Step 1 value", { exact: true });
    await workingValue.fill("Working draft value");
    const concurrent = await f.save([{ ...fill, value: "Changed elsewhere" }], { id: selectedFlow.id, expectedRevision: saved.revision });
    const contexts = f.contexts();
    await button("Rescan after all steps").click();
    const [conflict] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/discover")), button("Run and scan").click(),
    ]);
    expect(conflict.status()).toBe(409);
    expect(await conflict.json()).toMatchObject({ category: "discovery-snapshot-stale" });
    await button("Refresh saved items").click();
    const copy = button("Keep draft as new flow");
    await expect(copy).toBeVisible();
    await expect(workingValue).toHaveValue("Working draft value");
    await copy.click();
    await expect(button("Rescan after all steps")).toBeFocused();
    await expect(page.getByLabel("Saved flow", { exact: true })).toHaveValue("");
    await expect(page.locator("#manual-flow-name")).toHaveValue("Synthetic flow (copy)");
    await expect(workingValue).toHaveValue("Working draft value");
    expect(f.contexts()).toBe(contexts);
    expect(f.events).toEqual([]);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(response.ok()).toBe(true);
    const written = await response.json();
    expect(written.flows).toHaveLength(2);
    expect(written.flows[0]).toEqual(concurrent.flows[0]);
    expect(written.flows[1]).toMatchObject({ name: "Synthetic flow (copy)", steps: [{ ...fill, value: "Working draft value" }] });
    expect(written.flows[1].id).not.toBe(selectedFlow.id);
  } finally { await f.close(); }
});

test("cancelling post-step discovery closes its browser context before prefix effects", async ({ browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const click = f.step("button1", "click");
    const entered = f.pauseNextPage();
    const closed = f.awaitContextClose();
    const cancellation = new AbortController();
    const inspection = fetch(f.reviewURL + "/api/manual-discovery-flows/discover", {
      method: "POST", signal: cancellation.signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: f.url, expectedRevision: 0, expectedElementRevision: 1,
        stepId: click.id, steps: [click], confirmed: true }),
    }).catch((error: Error) => error);
    await entered;
    cancellation.abort();
    expect(await inspection).toMatchObject({ name: "AbortError" });
    await closed;
    f.resumePage();
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("Find text offers explicit text and area choices for an unsaved working assertion @sanity", async ({ page, browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const value = "Tasks";
    const check = { id: randomUUID(), action: "find-text", value,
      region: { alias: "Notifications", locator: { by: "label", kind: "status", value: "Notifications" } } } as const;
    const stored = await f.save([check]);
    const saveRequests: string[] = [];
    page.on("request", req => { if (req.url().endsWith("/manual-discovery-flows/save")) saveRequests.push(req.url()); });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(stored.flows[0].id);
    await button("Expand all").click();
    const run = button("Refine search");
    const panel = page.getByRole("region", { name: "Fresh authoring observation" });
    const expected = page.getByLabel("Step 1 expected text", { exact: true });
    const scope = page.getByRole("combobox", { name: "Step 1 search scope", exact: true });
    await expect(button("Search whole page")).toHaveCount(0);
    await expect(panel).toBeHidden();
    const inspect = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(event => event.url().endsWith("/manual-discovery-flows/refine")), run.click(),
      ]);
      expect(response.ok()).toBe(true);
    };
    await inspect();
    await expect(panel.getByRole("button", {name:"Use text only · Tasks",exact:true})).toHaveCount(0);
    await panel.getByRole("button",{name:"Close observation"}).click();
    await expect(page.getByText('Verify "Tasks" is visible in Notifications.')).toBeVisible();
    await expected.fill("Missing task");
    await inspect();
    await expect(panel.getByRole("status")).toHaveText("No matching visible text found in this observation.");
    const inventory = panel.locator("details").filter({has:page.getByText("Choose a search area",{exact:true})});
    if (!await inventory.evaluate(el => (el as HTMLDetailsElement).open)) await inventory.locator("summary").click();
    await inventory.getByRole("radio", { name: "task-area · Region", exact: true }).check();
    await panel.getByRole("button",{name:"Apply selected area"}).click();
    await expect(expected).toHaveValue("Missing task");
    await expect(page.getByText('Verify "Missing task" is visible in task-area.')).toBeVisible();
    await scope.selectOption({ label: "Whole page" });
    await expect(expected).toHaveValue("Missing task");
    await expect(page.getByText('Verify "Missing task" is visible on the whole page.')).toBeVisible();
    expect(saveRequests).toEqual([]);
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("partial whole-page text evidence leads to an explicit bounded search area", async ({ browser, page, request }) => {
  const f = await fixture(browser, request, { regionalText: true, largePage: true });
  try {
    const expected = "Reviewed report";
    const saved = await f.save([f.step("textbox1", "fill", expected), f.step("button1", "click"),
      { id: randomUUID(), action: "find-text", value: expected }]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    async function verifyInEditor() {
      const [response] = await Promise.all([
        page.waitForResponse(reply => reply.url().endsWith("/manual-discovery-flows/verify")),
        button("Verify with test run").click(),
      ]);
      expect(response.ok()).toBe(true);
    }
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(saved.flows[0].id);
    await verifyInEditor();
    const results = page.getByRole("region", { name: "Latest test run · Failed" }).getByRole("list", { name: "Verification steps" });
    await expect(results.getByText("Search scope · Whole page", { exact: true })).toBeVisible();
    await expect(results.getByText(/exceeded the visible text capture limit/)).toBeVisible();

    const contexts = f.contexts();
    await results.getByRole("button", { name: "Review search area", exact: true }).click();
    const replay = button("Refine search");
    await expect(replay).toBeFocused();
    expect(f.contexts()).toBe(contexts);
    await replay.click();
    const panel = page.getByRole("region", { name: "Fresh authoring observation" });
    await expect(panel.getByRole("status")).toContainText("Choose a search area");
    const inventory = panel.locator("details").filter({has:page.getByText("Choose a search area",{exact:true})});
    if (!await inventory.evaluate(el => (el as HTMLDetailsElement).open)) await inventory.locator("summary").click();
    await inventory.getByRole("radio", { name: "task-area · Region", exact: true }).check();
    await panel.getByRole("button",{name:"Apply selected area"}).click();
    await expect(page.getByLabel("Step 3 expected text", { exact: true })).toHaveValue(expected);
    await expect(page.getByLabel("Step 3 search scope", { exact: true }).locator("option:checked")).toHaveText("Saved area · task-area");
    await button("Save flow").click();
    await verifyInEditor();
    const passed = page.getByRole("region", { name: "Latest test run · Passed" });
    await expect(passed).toContainText("3 passed · 0 failed");
    f.variant("toast-only");
    await verifyInEditor();
    await expect(results.getByText("Search scope · Saved area · task-area", { exact: true })).toBeVisible();
    await expect(results.getByText(/expected text was not visible/)).toBeVisible();
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("Find text keeps its editor and observation within the narrow flow viewport @sanity", async ({ page, browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const value = "Review report";
    const saved = await f.save([
      f.step("textbox1", "fill", value), f.step("button1", "click"),
      { id: randomUUID(), action: "find-text", value },
      { id: randomUUID(), action: "find-text", value: "Other expectation" },
    ]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    const contextsBeforeEditing = f.contexts();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(saved.flows[0].id);
    await button("Expand all").click();
    const edited = page.getByRole("region", { name: "Step 3 · Find text", exact: true });
    const other = page.getByRole("region", { name: "Step 4 · Find text", exact: true });
    const expected = edited.getByLabel("Step 3 expected text", { exact: true });
    const scope = edited.getByLabel("Step 3 search scope", { exact: true });
    const replay = edited.getByRole("button", { name: "Refine search", exact: true });
    const panel = edited.getByRole("region", { name: "Fresh authoring observation", exact: true });
    await expect(edited).toBeVisible();
    await expect(panel).toBeHidden();
    const scroll = page.locator(".manual-flow-step-scroll");
    const scrollOffset = await scroll.evaluate(element => {
      element.scrollLeft = element.scrollWidth;
      return element.scrollLeft;
    });
    expect(scrollOffset).toBe(0);
    const bounds = await scroll.boundingBox();
    expect(bounds).not.toBeNull();
    for (const control of [expected, scope, replay]) {
      const rect = await control.boundingBox();
      expect(rect?.x).toBeGreaterThanOrEqual(bounds!.x);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    }
    expect(f.contexts()).toBe(contextsBeforeEditing);
    await expected.focus();
    await page.keyboard.press("Tab");
    await expect(scope).toBeFocused();
    await edited.getByRole("checkbox",{name:/Capture area previews/}).check();
    await replay.focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("heading", { name: "Fresh authoring observation" })).toBeFocused();
    await expect(panel.getByRole("status")).toHaveText("2 exact matches observed.");
    await expect(panel.getByText(value, { exact: true })).toHaveCount(1);
    await expect(other.getByRole("region", { name: "Fresh authoring observation" })).toHaveCount(0);
    const choice = panel.getByRole("radio", { name: `${value} · Tasks · List`, exact: true });
    await panel.getByRole("button",{name:"Preview area · Tasks",exact:true}).click();
    await expect(panel.getByRole("img",{name:"Observed area · Tasks"})).toBeVisible();
    await panel.getByRole("button",{name:"Close preview"}).click();
    await expect(scope.locator("option:checked")).toHaveText("Whole page");
    const choiceBounds = await choice.boundingBox();
    expect(choiceBounds?.x).toBeGreaterThanOrEqual(bounds!.x);
    expect(choiceBounds!.x + choiceBounds!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    await choice.focus();
    await page.keyboard.press("Space");
    await panel.getByRole("button",{name:"Apply selected area"}).click();
    await expect(expected).toBeFocused();
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Tasks");
    await expect(panel).toBeHidden();
    const contextsAfterEditing = f.contexts();
    await page.getByLabel("Appearance", { exact: true }).selectOption("light");
    await expect(expected).toHaveValue(value);
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Tasks");
    await expect(other.getByLabel("Step 4 expected text", { exact: true })).toHaveValue("Other expectation");
    expect(f.contexts()).toBe(contextsAfterEditing);
    const entered = f.pauseNextPage();
    const closed = f.awaitContextClose();
    await replay.click();
    await entered;
    await panel.getByRole("button", { name: "Cancel inspection", exact: true }).click();
    await closed;
    f.resumePage();
    await expect(panel).toBeHidden();
    await expect(expected).toBeFocused();
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Tasks");
    await expect(button("Verify with test run")).toBeDisabled();
    expect(f.events).toEqual([`input:${value}`, `added:${value}`]);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("choose a dynamically rendered results area and reject the same text in a toast @sanity", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const check = { id: randomUUID(), action: "find-text", value: "" };
    const steps = [f.step("textbox1", "fill", "Review report"), f.step("button1", "click"), check];
    const saved = await f.save(steps, { name: "Task list outcome" });
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selection.id);
    await button("Expand all").click();
    const scope = page.getByLabel("Step 3 search scope", { exact: true });
    await expect(scope.locator("option:checked")).toHaveText("Whole page");
    const checkRow = page.getByRole("region", { name: "Step 3 · Find text", exact: true });
    const scopeLabel = checkRow.getByText("Search scope", { exact: true });
    await expect(scopeLabel).toBeVisible();
    await expect(scopeLabel).toHaveCSS("font-size", "16px");
    await expect(scope).toHaveCSS("font-size", "16px");
    await expect(scope).toHaveCSS("font-weight", "700");
    await expect(checkRow.getByText("Expected text", { exact: true })).toBeVisible();
    await expect(checkRow).toContainText("Leave blank to inspect captured text during verification.");
    async function verifyFlow() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")),
        button("Verify with test run").click(),
      ]);
      expect(response.ok()).toBe(true);
      return response.json();
    }
    await verifyFlow();
    const results = page.locator("#manual-flow-text-results");
    const search = page.getByLabel("Search captured text", { exact: true });
    await search.fill("Review report");
    await expect(results).toContainText("Tasks · List");
    await expect(results).toContainText("Notifications · Status message");
    await search.fill("Tasks");
    await expect(results).toContainText("1 match without an identifiable area");
    await expect(results.getByRole("button", { name: /Use this area/ })).toHaveCount(0);
    await search.fill("Review report");
    await results.getByRole("button", { name: "Use this area · Tasks", exact: true }).click();
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Tasks");
    const displayName = page.getByLabel("Step 3 area name", { exact: true });
    await expect(displayName).toBeHidden();
    await checkRow.getByText("Area settings", { exact: true }).click();
    await expect(checkRow.getByText("Area display name", { exact: true })).toBeVisible();
    await displayName.fill("Task list");
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Task list");
    await expect(checkRow).toContainText("List · Label Tasks");
    async function saveFlow() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
      ]);
      expect(response.ok()).toBe(true);
      return response.json();
    }
    await saveFlow();
    await verifyFlow();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Observation ready");
    const observationScope = page.locator("#manual-flow-text-scope");
    await expect(observationScope).toHaveText("Search scope · Saved area · Task list");
    await expect(observationScope).toHaveCSS("font-size", "16px");
    await search.fill("Review report");
    await expect(results).toContainText("Within Task list");
    await expect(results.getByRole("button", { name: /Use this area/ })).toHaveCount(0);
    await results.getByRole("button", { name: "Use as expected text", exact: true }).click();
    const expectedText = page.getByLabel("Step 3 expected text", { exact: true });
    await expect(expectedText).toHaveValue("Review report");
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Task list");
    const scoped = await saveFlow();
    const region = { alias: "Task list", locator: { by: "label", kind: "list", value: "Tasks" } };
    expect(scoped.flows[0].steps[2]).toEqual({ ...check, value: "Review report", region });
    const scopedSelection = { ...selection, expectedRevision: scoped.revision };
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/recall")),
      button("Create/Edit Flows").click(),
    ]);
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selection.id);
    await button("Expand all").click();
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Task list");
    await expect(expectedText).toHaveValue("Review report");
    f.variant("toast-only");
    const toastOnly = await verifyFlow();
    expect(toastOnly).toMatchObject({ status: "failed", failed: 1, textObservation: { entries: [], expectation: { after: 0 } } });
    const resultScope = page.locator("#manual-flow-run-steps li").nth(2).getByText("Search scope · Saved area · Task list", { exact: true });
    await expect(resultScope).toBeVisible();
    await expect(resultScope).toHaveCSS("font-size", "16px");
    await search.fill("Review report");
    await expect(results.getByRole("button", { name: "Use as expected text" })).toHaveCount(0);
    await expect(scope.locator("option:checked")).toHaveText("Saved area · Task list");
    expect(f.events).toContain("added:Review report");
    for (const [variant, reason] of [["missing-area", "not found"], ["duplicate-area", "More than one area"]] as const) {
      f.variant(variant);
      const failed = await verifyFlow();
      expect(failed.steps[2].reason).toContain(reason);
      expect(failed).not.toHaveProperty("textObservation");
      const detail = page.locator("#manual-flow-run-steps li[data-first-failure] details");
      await expect(detail).toHaveAttribute("open", "");
      await expect(detail.getByText("Observed: No matching-text evidence recorded.", { exact: true })).toBeVisible();
    }
    f.variant("partial-area");
    const partial = await verifyFlow();
    expect(partial.steps[2].flowText.evidence).toEqual({ count: 0, partial: true });
    await expect(page.getByText("Observed: Partial capture · 0 exact matches recorded.", { exact: true })).toBeVisible();

    const draft = await f.post("saved-flow-tests/draft", { ...scopedSelection, testName: "List outcome test" });
    expect(draft.ok()).toBe(true);
    const staged = await draft.json();
    expect(staged.flowSource.steps[2]).toMatchObject({ element: "Task list", region });
    const approval = await f.post("saved-flow-tests/approve", { draftId: staged.draftId, testName: "List outcome test",
      approvedStepIds: ["initial-navigation", ...steps.map(step => step.id)] });
    expect(approval.ok()).toBe(true);
    const { id } = await approval.json();
    for (const [variant, verdict] of [["original", "passed"], ["toast-only", "assertion-failed"]] as const) {
      f.variant(variant);
      const closed = f.awaitContextClose();
      const started = await f.post("run", { id, baseURL: f.url });
      expect(started.status()).toBe(202);
      const job = await started.json();
      await closed;
      await expect.poll(async () => {
        const result = await request.get(f.reviewURL + "/api/runs/" + job.id).then(response => response.json());
        return result.report?.status;
      }).toBe(verdict);
      const completed = await request.get(f.reviewURL + "/api/runs/" + job.id).then(response => response.json());
      expect(completed.report.discoveryFlow).toMatchObject({ url: f.url, flowId: scoped.flows[0].id, flowRevision: scoped.revision });
      expect(completed.report.steps[2]).toMatchObject({ expected: "Review report", flowText: {
        scope: "Task list", evidence: { count: variant === "original" ? 1 : 0, partial: false },
      } });
      expect(completed.report).not.toHaveProperty("textObservation");
    }
    const alternative = await f.save([steps[0], steps[1], { ...check, value: "Review report",
      region: { alias: "Toast by ID", locator: { by: "id", kind: "status", value: "notification" } } }],
      { name: "Toast ID check", expectedRevision: scoped.revision });
    expect(await (await f.post("manual-discovery-flows/verify", { ...selection, id: alternative.flows[1].id,
      expectedRevision: alternative.revision })).json()).toMatchObject({ status: "passed" });
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("History preserves the executed scope and opens the current assertion without replay", async ({ page, browser, request }) => {
  const f = await fixture(browser, request, { regionalText: true });
  try {
    const check = { id: randomUUID(), action: "find-text", value: "Review report",
      region: { alias: "Task list", locator: { by: "label", kind: "list", value: "Tasks" } } } as const;
    const steps = [f.step("textbox1", "fill", check.value), f.step("button1", "click"), check, f.step("checkbox1", "check")];
    const stored = await f.save(steps, { name: "Task list outcome" });
    const source = { url: f.url, id: stored.flows[0].id, expectedRevision: stored.revision, expectedElementRevision: 1 };
    const title = "List outcome history";
    const generated = await f.post("saved-flow-tests/draft", { ...source, testName: title });
    expect(generated.ok()).toBe(true);
    const staged = await generated.json();
    const approval = await f.post("saved-flow-tests/approve", { draftId: staged.draftId, testName: title,
      approvedStepIds: ["initial-navigation", ...steps.map(step => step.id)] });
    expect(approval.ok()).toBe(true);
    f.variant("toast-only");
    const closed = f.awaitContextClose();
    const started = await f.post("run", { id: (await approval.json()).id, baseURL: f.url });
    expect(started.status()).toBe(202);
    const { id: failedRun } = await started.json();
    await closed;
    const savedResult = () => request.get(f.reviewURL + "/api/runs/" + failedRun).then(response => response.json());
    await expect.poll(async () => (await savedResult()).report?.status).toBe("assertion-failed");
    expect(f.events).toEqual(["input:Review report", "added:Review report"]);
    const original = (await savedResult()).report;
    expect(original.steps[3].status).toBe("skipped");
    await f.save([steps[0], steps[1], { ...check, value: "Edited expectation" }, steps[3]],
      { id: source.id, name: "Task list outcome", expectedRevision: stored.revision });
    f.variant("toast-only");
    await page.goto(f.reviewURL);
    await page.getByRole("button", { name: "Test Execution History", exact: true }).click();
    const entry = page.locator(".history-entry").filter({ hasText: title }).filter({ has: page.getByRole("cell", { name: "FAILED", exact: true }) });
    const [historical] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/runs/" + failedRun)),
      entry.getByRole("button", { name: "Open results" }).click(),
    ]);
    expect(historical.ok()).toBe(true);
    const runStep = page.locator("#run-steps details").nth(2);
    await expect(runStep).toContainText("Search scope: Task list");
    await expect(runStep).toContainText("Observed: No matching visible text within this scope.");
    await runStep.getByRole("button", { name: "Review assertion" }).click();
    const expectedText = page.getByLabel("Step 3 expected text", { exact: true });
    await expect(expectedText).toBeFocused();
    await expect(expectedText).toHaveValue("Edited expectation");
    await expect(page.locator("#manual-flow-status")).toContainText("You are reviewing the current saved flow");
    expect((await savedResult()).report).toEqual(original);
    expect(f.events).toEqual([]);
    expect(f.visits).toEqual([]);
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("long Find text expectations stay within the verification and observation panels in both themes @sanity", async ({ page, browser, request }) => {
  const f = await fixture(browser, request, { visibleText: true });
  try {
    const expected = "Expected — 東京 🧪 " + "X".repeat(320);
    const saved = await f.save([{ id: randomUUID(), action: "find-text", value: expected }]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(saved.flows[0].id);
    async function verify() {
      const [response] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")),
        button("Verify with test run").click(),
      ]);
      expect(response.ok()).toBe(true);
      expect(await response.json()).toMatchObject({ status: "failed", passed: 0, failed: 1, notExecuted: 0,
        steps: [{ flowText: { evidence: { count: 0, partial: false } } }] });
    }
    await verify();
    const detail = page.locator("#manual-flow-run-steps details");
    const expectation = page.locator("#manual-flow-text-expectation");
    const input = page.getByLabel("Step 1 expected text", { exact: true });
    await expect(expectation).toContainText(expected);
    const contexts = f.contexts(), visits = [...f.visits];
    for (const width of [1440, 390]) for (const theme of ["dark", "light"]) {
      await page.setViewportSize({ width, height: 840 });
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const bounds = await expectation.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return { panelRight: element.getBoundingClientRect().right, textRight: range.getBoundingClientRect().right,
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth };
      });
      expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
      expect(bounds.textRight).toBeLessThanOrEqual(bounds.panelRight + 1);
      await expect(input).toHaveValue(expected);
      await detail.locator("summary").press("Enter");
      await expect(detail).not.toHaveAttribute("open", "");
      await detail.locator("summary").press("Enter");
      await expect(detail).toHaveAttribute("open", "");
      await detail.getByRole("button", { name: "Review assertion", exact: true }).press("Enter");
      await expect(input).toBeFocused();
    }
    expect(f.contexts()).toBe(contexts);
    expect(f.visits).toEqual(visits);
    await input.fill("Missing task");
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    await verify();
    for (const theme of ["dark", "light"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await expect(expectation).toContainText('Expected "Missing task"');
    }
    expect(f.events).toEqual([]);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("find text is a standalone step with searchable observation and correction @sanity", async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const f = await fixture(browser, request, { visibleText: true });
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const click = f.step("button1", "click");
    const saved = await f.save([f.step("textbox1", "fill", "Buy milk"), click, f.step("checkbox1", "check")], { name: "Add a task" });
    const flow = saved.flows[0];
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(flow.id);
    await button("Expand all").click();
    await expect(page.getByRole("button", { name: /Add text check|Find new text/ })).toHaveCount(0);
    await button("Insert above step 3").click();
    await page.getByLabel("Step 3 element", { exact: true }).selectOption({ label: "Visible page text" });
    await expect(page.getByLabel("Step 3 interaction", { exact: true })).toHaveValue("find-text");
    async function saveAndVerify() {
      const [save] = await Promise.all([page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click()]);
      expect(save.ok()).toBe(true);
      await expect(page.locator("#manual-flow-status")).toHaveText("Flow saved as an authored draft.");
      await Promise.all([page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")), button("Verify with test run").click()]);
      return save.json();
    }
    const draftFlow = await saveAndVerify();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Observation ready");
    await expect(page.locator("#manual-flow-run-counts")).toContainText("2 passed · 0 failed · 1 not executed");
    const verificationSteps = page.locator("#manual-flow-run-steps > li");
    await expect(verificationSteps.nth(2).getByText("Page text captured", { exact: true })).toBeVisible();
    const ineligible = await f.post("saved-flow-tests/draft", { url: f.url, id: flow.id, expectedRevision: draftFlow.revision,
      expectedElementRevision: 1, testName: "Unfinished observation" });
    expect(ineligible.status()).toBe(400);
    const results = page.locator("#manual-flow-text-results"), search = page.getByLabel("Search captured text", { exact: true });
    await expect(results.locator(":scope > li")).toHaveCount(1);
    await expect(results).toContainText("Buy milk · 1 new");
    expect(f.events).toEqual(["input:Buy milk", "added:Buy milk"]);
    const visits = [...f.visits];
    await search.fill("current");
    await expect(results).toContainText("Current tasks · 1 already visible");
    await expect(button("Use as expected text")).toHaveCount(1);
    for (const excluded of ["Hidden item", "Transparent item", "Editable value", "Synthetic protected form text"]) {
      await search.fill(excluded);
      await expect(results.locator(":scope > li")).toHaveCount(0);
    }
    expect(f.visits).toEqual(visits);
    await search.clear();
    await button("Use as expected text").click();
    const expectation = page.getByLabel("Step 3 expected text", { exact: true });
    await expect(expectation).toHaveValue("Buy milk");
    await expect(search).toBeHidden();
    await expect(button("Verify with test run")).toBeDisabled();
    await expectation.fill("Missing task");
    await saveAndVerify();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Failed");
    await expect(page.locator("#manual-flow-run-counts")).toContainText("2 passed · 1 failed · 1 not executed");
    await expect(verificationSteps.nth(2)).toHaveAttribute("data-first-failure", "true");
    await expect(verificationSteps.nth(2).locator("details")).toHaveAttribute("open", "");
    await expect(verificationSteps.nth(3).getByText("Not executed", { exact: true })).toBeVisible();
    await expect(page.locator("#manual-flow-text-expectation")).toContainText('Expected "Missing task"');
    await expect(page.locator("#manual-flow-text-expectation")).toContainText("Found 0 exact matches");
    await search.fill("milk");
    await expect(results).toContainText("Buy milk · 1 new");
    await button("Use as expected text").click();
    await saveAndVerify();
    await expect(page.locator("#manual-flow-verdict")).toContainText("Passed");
    await expect(page.locator("#manual-flow-run-counts")).toContainText("4 passed · 0 failed · 0 not executed");
    await expect(search).toBeHidden();
    const passedDetail = verificationSteps.nth(2).locator("details");
    await expect(passedDetail).not.toHaveAttribute("open", "");
    const completedVisits = [...f.visits];
    await page.setViewportSize({ width: 390, height: 840 });
    await page.getByLabel("Appearance", { exact: true }).selectOption("light");
    await passedDetail.locator("summary").press("Enter");
    await expect(passedDetail.getByText("Expected: Buy milk", { exact: true })).toBeVisible();
    const resultBounds = await passedDetail.boundingBox();
    expect(resultBounds!.x + resultBounds!.width).toBeLessThanOrEqual(390);
    await passedDetail.getByRole("button", { name: "Review assertion", exact: true }).press("Enter");
    await expect(expectation).toBeFocused();
    expect(f.visits).toEqual(completedVisits);
    await page.setViewportSize({ width: 1280, height: 720 });

    await button("New Test").click();
    await page.locator("#base-url").fill(f.url);
    await page.locator("#test-name").fill("Approved task outcome");
    await page.getByLabel("Generate with").selectOption("saved-flow");
    await page.getByLabel("Saved flow to reuse", { exact: true }).selectOption(flow.id);
    await button("Generate draft").click();
    await expect(page.locator("#draft-title")).toContainText("Flow test with text checks");
    await expect(page.locator("#step-list")).toContainText('Expected visible text "Buy milk"');
    await expect(button("Save Test")).toBeDisabled();
    await button("Approve all steps").click();
    const [approval] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve")), button("Save Test").click(),
    ]);
    expect(approval.ok()).toBe(true);
    const { id } = await approval.json();
    async function runApproved(expectedStatus: string) {
      const contextClosed = f.awaitContextClose();
      const run = await f.post("run", { id, baseURL: f.url });
      expect(run.status()).toBe(202);
      const job = await run.json();
      await contextClosed;
      let result;
      await expect.poll(async () => {
        result = await request.get(f.reviewURL + "/api/runs/" + job.id).then(response => response.json());
        return result.state;
      }).toBe("finished");
      expect(result!.report.status).toBe(expectedStatus);
      expect(JSON.stringify(result)).not.toMatch(/Current tasks|textObservation|Synthetic protected form text/);
      return result!.report;
    }
    await runApproved("passed");
    f.variant("deferred");
    const report = await runApproved("assertion-failed");
    expect(report.steps[2]).toMatchObject({ status: "assertion-failed", expected: "Buy milk" });
    expect(report.steps[3].status).toBe("skipped");
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("new text assertions exclude editable values and require a valid immediate action", async ({ browser, request }) => {
  test.setTimeout(45_000);
  const f = await fixture(browser, request, { visibleText: true });
  try {
    const fill = f.step("textbox1", "fill", "Only in the textbox");
    const check = { id: randomUUID(), action: "assert-new-text", afterStepId: fill.id, value: fill.value };
    for (const steps of [[check, fill], [fill, { ...check, afterStepId: randomUUID() }], [fill, { ...check, value: "" }]]) {
      expect((await f.post("manual-discovery-flows/save", { url: f.url, name: "Invalid", expectedRevision: 0, steps })).status()).toBe(400);
    }
    const response = await f.post("manual-discovery-flows/save", { url: f.url, name: "Textbox only", expectedRevision: 0, steps: [fill, check] });
    expect(response.ok()).toBe(true);
    const saved = await response.json();
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    expect((await f.post("manual-discovery-flows/observe", { ...selection, afterStepId: check.id })).status()).toBe(400);
    const result = await (await f.post("manual-discovery-flows/verify", selection)).json();
    expect(result).toMatchObject({ failed: 1, passed: 1, textObservation: { afterStepId: fill.id,
      expectation: { text: "Only in the textbox", before: 0, after: 0 } } });
    expect(JSON.stringify(result.textObservation.entries)).not.toContain(fill.value);
    const click = f.step("button1", "click");
    const nav = await f.save([click], { name: "Blocked navigation", expectedRevision: saved.revision });
    f.variant("navigation");
    const blocked = await f.post("manual-discovery-flows/observe", { ...selection, id: nav.flows[1].id,
      expectedRevision: nav.revision, afterStepId: click.id });
    const blockedResult = await blocked.json();
    expect(blockedResult).toMatchObject({ status: "failed", failed: 1, steps: [{ reason: expect.stringContaining("leave or reload") }] });
    expect(blockedResult).not.toHaveProperty("textObservation");
    expect(f.visits).toEqual(["/flow"]);
  } finally { await f.close(); }
});

test("an approved legacy linked check still requires a new occurrence on replay", async ({ browser, request }) => {
  test.setTimeout(60_000);
  const f = await fixture(browser, request, { visibleText: true });
  try {
    const value = "Legacy task";
    const fill = f.step("textbox1", "fill", value);
    const click = f.step("button1", "click");
    const check = { id: randomUUID(), action: "assert-new-text", afterStepId: click.id, value };
    const steps = [fill, click, check];
    const saved = await f.save(steps);
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    const verification = await f.post("manual-discovery-flows/verify", selection);
    expect(verification.ok()).toBe(true);
    expect(await verification.json()).toMatchObject({ status: "passed", passed: 3 });
    expect(f.events).toEqual([`input:${value}`, `added:${value}`]);

    const testName = "Legacy linked check";
    const draft = await f.post("saved-flow-tests/draft", { ...selection, testName });
    expect(draft.ok()).toBe(true);
    const { draftId, flowSource, definition } = await draft.json();
    expect(flowSource.steps[2]).toMatchObject({ afterStepId: click.id });
    expect(definition.steps[3].action).toMatchObject({ match: "exact", expected: value });
    const approval = await f.post("saved-flow-tests/approve", { draftId, testName,
      approvedStepIds: ["initial-navigation", ...steps.map(step => step.id)] });
    expect(approval.ok()).toBe(true);
    const { id } = await approval.json();

    for (const [variant, verdict] of [["original", "passed"], ["deferred", "assertion-failed"]] as const) {
      f.variant(variant);
      const closed = f.awaitContextClose();
      const started = await f.post("run", { id, baseURL: f.url });
      expect(started.status()).toBe(202);
      const job = await started.json();
      await closed;
      await expect.poll(async () => {
        const result = await request.get(f.reviewURL + "/api/runs/" + job.id).then(response => response.json());
        return result.report && [result.report.status, result.report.steps[2].id, result.report.steps[2].expected];
      }).toEqual([verdict, check.id, value]);
      expect(f.events).toEqual([`input:${value}`, variant === "original" ? `added:${value}` : "enabled"]);
    }
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("an existing linked check can be deliberately converted after moving it", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const f = await fixture(browser, request, { visibleText: true });
  try {
    const fill = f.step("textbox1", "fill", "Buy milk");
    const legacy = { id: randomUUID(), action: "assert-new-text", afterStepId: fill.id, value: "Current tasks" };
    const saved = await f.save([fill, legacy, f.step("button1", "click")]);
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    const previous = await (await f.post("manual-discovery-flows/verify", selection)).json();
    expect(previous).toMatchObject({ status: "failed", failed: 1, notExecuted: 1, textObservation: { expectation: { before: 1, after: 1 } } });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selection.id);
    await button("Expand all").click();
    await button("Move down step 2").click();
    const interaction = page.getByLabel("Step 3 interaction", { exact: true });
    await expect(interaction).toHaveValue("assert-new-text");
    await interaction.selectOption({ label: "Find text" });
    await expect(page.getByLabel("Step 3 expected text", { exact: true })).toHaveValue("Current tasks");
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(response.ok()).toBe(true);
    const updated = await response.json();
    expect(updated.flows[0].steps[2]).toEqual({ id: legacy.id, action: "find-text", value: legacy.value });
    const verified = await (await f.post("manual-discovery-flows/verify", { ...selection, expectedRevision: updated.revision })).json();
    expect(verified).toMatchObject({ status: "passed", passed: 3 });

    const other = new URL("/other", f.url).href;
    const check = { id: randomUUID(), action: "find-text", value: "Unapproved page" };
    const onlyText = await f.save([check], { url: other });
    const otherSelection = { url: other, id: onlyText.flows[0].id, expectedRevision: onlyText.revision, expectedElementRevision: 0 };
    expect(await (await f.post("manual-discovery-flows/verify", otherSelection)).json()).toMatchObject({ status: "passed", passed: 1 });
    const draft = await f.post("saved-flow-tests/draft", { ...otherSelection, testName: "Text-only test" });
    expect(draft.ok()).toBe(true);
    const approval = await f.post("saved-flow-tests/approve", { draftId: (await draft.json()).draftId, testName: "Text-only test",
      approvedStepIds: ["initial-navigation", check.id] });
    expect(approval.ok()).toBe(true);
    const blanks = await f.save([{ ...check, value: "" }, { id: randomUUID(), action: "find-text", value: "" }],
      { url: other, id: otherSelection.id, expectedRevision: onlyText.revision });
    const observed = await (await f.post("manual-discovery-flows/verify", { ...otherSelection, expectedRevision: blanks.revision })).json();
    expect(observed).toMatchObject({ status: "observed", passed: 0, failed: 0, notExecuted: 1,
      textObservation: { afterStepId: check.id } });
  } finally { await f.close(); }
});

test("native dropdown, radio and number steps run through verification and approved saved-flow tests @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request, { nativeControls: true });
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await expect(button("Credentials")).toHaveCount(0);
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await expect(page.getByRole("combobox", { name: "Default account", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Verify sign-in outcome", { exact: true })).toBeHidden();
    await page.getByRole("textbox", { name: "Flow name", exact: true }).fill("Order controls");
    const steps = [
      f.step("dropdown1", "select-option", "Express"), f.step("radio2", "select-radio"), f.step("number1", "enter-number", "2.5"),
    ];
    for (const [index, step] of steps.entries()) {
      await button("Add step").click();
      if (!index) await expect(page.getByLabel("Step 1 element", { exact: true }).getByRole("option", { name: /Requires a supported native form control/ })).toHaveCount(2);
      await page.getByLabel(`Step ${index + 1} element`, { exact: true }).selectOption(step.elementId);
      await page.getByLabel(`Step ${index + 1} interaction`, { exact: true }).selectOption(step.action);
      if (step.value) await page.getByLabel(`Step ${index + 1} value`, { exact: true }).fill(step.value);
    }
    const [savedResponse] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/save")), button("Save flow").click(),
    ]);
    expect(savedResponse.ok()).toBe(true);
    const saved = await savedResponse.json();
    const verify = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    const response = await f.post("manual-discovery-flows/verify", verify);
    expect(await response.json()).toMatchObject({ status: "passed", passed: 3, failed: 0, notExecuted: 0 });
    expect(f.events).toEqual(["delivery:quick", "packing:bag:true", "quantity:2.5"]);
    f.nativeVariant("original");

    await button("New Test").click();
    await page.locator("#base-url").fill(f.url);
    await page.locator("#test-name").fill("Approved order controls");
    await page.getByLabel("Generate with").selectOption("saved-flow");
    await page.getByLabel("Saved flow to reuse", { exact: true }).selectOption(saved.flows[0].id);
    await button("Generate draft").click();
    const cards = page.locator("#step-list .step");
    await expect(cards.nth(1)).toContainText('Option label "Express"');
    await expect(cards.nth(2)).toContainText("Select radio button");
    await expect(cards.nth(3)).toContainText('Value "2.5"');
    await expect(button("Save Test")).toBeDisabled();
    await button("Approve all steps").click();
    const [approval] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve")), button("Save Test").click(),
    ]);
    expect(approval.ok()).toBe(true);
    expect(f.visits).toEqual([]);
    const testId = (await approval.json()).id;
    const run = await f.post("run", { id: testId, baseURL: f.url });
    expect(run.status()).toBe(202);
    const job = await run.json();
    await expect.poll(async () => (await request.get(f.reviewURL + "/api/runs/" + job.id).then(r => r.json())).report?.status).toBe("passed");
    expect(f.events).toEqual(["delivery:quick", "packing:bag:true", "quantity:2.5"]);
    await expect.poll(async () => (await request.get(f.reviewURL + "/api/history").then(r => r.json())).entries)
      .toEqual([expect.objectContaining({ verdict: "passed", title: "Approved order controls" })]);
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("invalid native control actions fail before mutation and skip later steps", async ({ browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request, { nativeControls: true });
  try {
    const option = f.step("dropdown1", "select-option", "Express"), radio = f.step("radio2", "select-radio");
    const number = f.step("number1", "enter-number", "2.5"), after = f.step("button1", "click");
    const saved = await f.save([option, radio, number, after]);
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    for (const scenario of [
      { variant: "duplicate-option", reason: "More than one option", events: [] },
      { variant: "multiple-select", reason: "target has changed", events: [] },
      { variant: "disabled-radio", reason: "target has changed", events: ["delivery:quick"] },
      { variant: "tight-range", reason: "number is invalid", events: ["delivery:quick", "packing:bag:true"] },
    ] as const) {
      f.nativeVariant(scenario.variant);
      const result = await (await f.post("manual-discovery-flows/verify", selection)).json();
      expect(result).toMatchObject({ status: "failed", passed: scenario.events.length, failed: 1, notExecuted: 3 - scenario.events.length });
      expect(result.steps[scenario.events.length].reason).toContain(scenario.reason);
      expect(f.events).toEqual(scenario.events);
    }
    let revision = saved.revision;
    for (const [label, reason] of [["Missing", "No option"], ["Unavailable", "disabled or hidden"]]) {
      f.nativeVariant("original");
      const changed = await f.save([{ ...option, value: label }, after], { id: selection.id, expectedRevision: revision });
      revision = changed.revision;
      const result = await (await f.post("manual-discovery-flows/verify", { ...selection, expectedRevision: revision })).json();
      expect(result).toMatchObject({ status: "failed", passed: 0, failed: 1, notExecuted: 1 });
      expect(result.steps[0].reason).toContain(reason);
      expect(f.events).toEqual([]);
    }
    for (const invalid of [{ ...number, value: "1e999" }, { ...option, value: "" }, { ...radio, value: "literal" }]) {
      expect((await f.post("manual-discovery-flows/save", { url: f.url, name: "Invalid", expectedRevision: revision, steps: [invalid] })).status()).toBe(400);
    }
    const hidden = await f.post("manual-discovery-accounts/list", { origin: new URL(f.url).origin });
    expect(hidden.status()).toBe(404);
  } finally { await f.close(); }
});

test("verify a saved Discovery flow in the editor and rerun a manually corrected draft @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request);
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const verify = button("Verify with test run");
    const flowChoice = page.getByLabel("Saved flow", { exact: true });
    const summary = page.locator("#manual-flow-verdict");
    const resultRows = page.locator("#manual-flow-run-steps li");
    const fill = f.step("textbox1", "fill", "<Sample report>");
    const click = f.step("button1", "click");
    const save = await f.save([fill, click]);
    const saved = save.flows[0];
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL").fill(f.url);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await expect(page.locator("#manual-flow-verify-help")).toHaveText("Save this flow before verifying.");
    await expect(verify).toBeDisabled();
    await flowChoice.selectOption(saved.id);
    await expect(verify).toBeEnabled();
    const waitForVerification = () => page.waitForResponse(response =>
      response.url() === f.reviewURL + "/api/manual-discovery-flows/verify" && response.status() === 200);

    const opened = f.pauseNextPage();
    const firstRun = waitForVerification();
    await verify.click();
    await opened;
    await expect(summary).toContainText("Running");
    await expect(verify).toBeDisabled();
    const duplicate = await f.post("manual-discovery-flows/verify", {
      url: f.url, id: saved.id, expectedRevision: 1, expectedElementRevision: 1,
    });
    expect(duplicate.status()).toBe(409);
    f.resumePage();
    await firstRun;
    await expect(summary).toContainText("Passed");
    await expect(page.locator("#manual-flow-run-counts")).toHaveText(/^2 passed · 0 failed · 0 not executed · [\d.]+ s$/);
    await expect(resultRows.first().getByText("1. Enter text — textbox1", { exact: true })).toBeVisible();
    await expect(resultRows.nth(1).getByText("2. Click — button1", { exact: true })).toBeVisible();
    await expect(resultRows.getByText("Passed", { exact: true })).toHaveCount(2);
    await expect(resultRows.first()).toHaveAttribute("data-step-id", fill.id);
    expect(f.events).toEqual(["input:<Sample report>", "middle:<Sample report>"]);

    await button("Expand all").click();
    const value = page.getByLabel("Step 1 value", { exact: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    const fieldTops = await page.getByRole("region", { name: "Step 1 details" })
      .locator(".flow-step-fields :is(select,input)").evaluateAll(fields => fields.map(field => field.getBoundingClientRect().top));
    expect(fieldTops).toHaveLength(3);
    expect(new Set(fieldTops).size).toBe(1);
    await value.fill("Edited report");
    await expect(summary).toBeHidden();
    await expect(verify).toBeDisabled();
    await expect(page.locator("#manual-flow-verify-help")).toHaveText("Save your changes before verifying.");
    expect(f.visits).toEqual(["/flow"]);
    await button("Save flow").click();
    await expect(verify).toBeEnabled();
    f.variant("missing");
    await Promise.all([waitForVerification(), verify.click()]);
    await expect(summary).toContainText("Failed");
    await expect(resultRows.nth(1)).toContainText("The saved target was not found");
    expect(f.events).toEqual(["input:Edited report"]);

    const alternative = f.step("button2", "click");
    await page.getByLabel("Step 2 element", { exact: true }).selectOption(alternative.elementId);
    await expect(summary).toBeHidden();
    await button("Save flow").click();
    await expect(verify).toBeEnabled();
    f.variant("missing");
    await Promise.all([waitForVerification(), verify.click()]);
    await expect(summary).toContainText("Passed");
    await expect(resultRows.nth(1)).toHaveAttribute("data-step-id", click.id);
    expect(f.events).toEqual(["input:Edited report", "alternative:Edited report"]);
    f.variant("unavailable");
    await Promise.all([waitForVerification(), verify.click()]);
    await expect(page.locator("#manual-flow-setup-error")).toContainText("Page setup:");
    await expect(resultRows.getByText("Not executed", { exact: true })).toHaveCount(2);
    await expect(resultRows.getByText("Failed", { exact: true })).toHaveCount(0);
    await button("New Flow").click();
    await expect(summary).toBeHidden();
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("verification directs a cross-page same-site link to a reviewed Switch page @sanity", async ({ page, browser, request }) => {
  const f = await fixture(browser, request, { navigationLink: true });
  try {
    const click = f.step("link1", "click");
    const check = f.step("checkbox1", "check");
    const saved = await f.save([click, check]);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(saved.flows[0].id);
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify")),
      button("Verify with test run").click(),
    ]);
    expect(response.ok()).toBe(true);
    const result = await response.json();
    expect(result).toMatchObject({ status: "failed", passed: 0, failed: 1, notExecuted: 1 });
    expect(f.events).toEqual([]);
    expect(f.visits).toEqual(["/flow"]);
    const reason = "This link opens a different page on the same site. End this page with the click, then add Switch page and review the destination URL.";
    expect(result.steps).toMatchObject([{ status: "failed", reason }, { status: "not-executed" }]);
    await expect(page.locator("#manual-flow-run-steps li").first()).toContainText(reason);
  } finally { await f.close(); }
});

test("verification pins saved definitions and stops safely on failure or navigation @sanity", async ({ browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request);
  try {
    const fill = f.step("textbox1", "fill", "Synthetic value");
    const clear = f.step("textbox1", "clear");
    const click = f.step("button1", "click");
    const check = f.step("checkbox1", "check");
    const uncheck = f.step("checkbox1", "uncheck");
    const saved = await f.save([fill, check, uncheck, clear, click]);
    const verify = (changes = {}) => f.post("manual-discovery-flows/verify", {
      url: f.url, id: saved.flows[0].id, expectedRevision: 1, expectedElementRevision: 1, ...changes,
    });
    async function run(result = verify()) {
      const response = await result;
      expect(response.status()).toBe(200);
      return response.json();
    }
    const files = await readdir(f.root, { recursive: true });
    const [flowFile] = await readdir(join(f.root, "discovery-manual-flows"));
    const path = join(f.root, "discovery-manual-flows", flowFile);
    const original = await readFile(path, "utf8");
    expect((await verify({ steps: [click] })).status()).toBe(400);
    expect((await verify({ id: randomUUID() })).status()).toBe(409);
    expect((await verify({ expectedRevision: 0 })).status()).toBe(409);
    expect((await verify({ expectedElementRevision: 0 })).status()).toBe(409);
    const corrupted = JSON.parse(original);
    corrupted.flows[0].steps.at(-1).elementId = randomUUID();
    await writeFile(path, JSON.stringify(corrupted));
    expect((await verify()).status()).toBe(409);
    await writeFile(path, original);
    expect(f.visits).toEqual([]);
    const ok = await run();
    expect(ok).toMatchObject({ status: "passed", passed: 5, failed: 0, notExecuted: 0 });
    expect(ok.steps.map((step: { id: string }) => step.id)).toEqual([fill.id, check.id, uncheck.id, clear.id, click.id]);
    expect(f.events).toEqual(["input:Synthetic value", "check:true", "check:false", "input:", "middle:"]);
    expect(JSON.stringify(ok)).not.toMatch(/Synthetic value|selector|trace\.zip|failure\.png/);
    expect((await readdir(f.root, { recursive: true })).sort()).toEqual(files.sort());
    expect(await readFile(path, "utf8")).toBe(original);

    const edited = await f.save([fill, click, check], { id: saved.flows[0].id, expectedRevision: 1 });
    const editedBytes = await readFile(path, "utf8");
    for (const [variant, reason] of [["missing", /not found/], ["delayed-replacement", /identity could not be confirmed/],
      ["disabled", /cannot be used/], ["navigation", /leave or reload/], ["history", /leave or reload/], ["popup", /leave or reload/]] as const) {
      f.variant(variant);
      const result = await run(verify({ expectedRevision: edited.revision }));
      expect(result, variant).toMatchObject({ status: "failed", passed: 1, failed: 1, notExecuted: 1 });
      expect(result.steps.map((step: { status: string }) => step.status)).toEqual(["passed", "failed", "not-executed"]);
      expect(result.steps[1].reason).toMatch(reason);
      if (variant === "popup") expect(result.windowEvents).toContainEqual(expect.objectContaining({sourceUrl:f.url,stepId:click.id,closedByRunner:expect.any(Boolean)}));
      expect(f.events).toEqual(["input:Synthetic value"]);
      expect(f.visits).toEqual(["/flow"]);
    }
    for (const variant of ["password", "credential-form"] as const) {
      f.variant(variant);
      const result = await run(verify({ expectedRevision: edited.revision }));
      expect(result, variant).toMatchObject({ status: "failed", passed: 0, failed: 1, notExecuted: 2 });
      expect(result.steps[0].reason).toMatch(/form with a password or sensitive field/);
      expect(f.events).toEqual([]);
    }
    for (const variant of ["redirect", "external", "unavailable"] as const) {
      f.variant(variant);
      const result = await run(verify({ expectedRevision: edited.revision }));
      expect(result, variant).toMatchObject({ status: "failed", passed: 0, failed: 0, notExecuted: 3,
        setupError: expect.stringMatching(variant === "unavailable" ? /Could not open/ : /leave or reload/) });
      expect(JSON.stringify(result)).not.toContain("diagnostic-content-must-not-escape");
      expect(f.visits).toEqual(["/flow"]);
      expect(f.events).toEqual([]);
    }
    expect(await readFile(path, "utf8")).toBe(editedBytes);
    expect((await readdir(f.root, { recursive: true })).sort()).toEqual(files.sort());
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("the shared runner refuses multiple live matches without interacting", async ({ browser, request }) => {
  const f = await fixture(browser, request);
  try {
    const result = await runDiscoveryFlow({
      schemaVersion: 1, id: "ambiguous-target", version: 1, title: "Ambiguous target",
      steps: [
        { id: "setup", description: "Open", action: { kind: "navigate", url: f.url } },
        { id: "click", description: "Click", action: { kind: "click", target: { by: "css", value: "button" } } },
      ],
    }, f.url, new Map([["click", { type: "button" }]]), browser);
    expect(result.steps[1]).toMatchObject({ status: "execution-error", error: "The saved target matched more than one element." });
    expect(result.artifacts).toEqual({});
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("New Test reviews one exact-URL saved flow, saves an approved copy and runs it through History @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request);
  try {
    const fill = f.step("textbox1", "fill", "Example task");
    const click = f.step("button1", "click");
    const steps = [fill, click, f.step("checkbox1", "check"), f.step("checkbox1", "uncheck"), f.step("textbox1", "clear")];
    const one = await f.save(steps, { name: "Task workflow" });
    const other = await f.save([click], { name: "Unselected workflow", expectedRevision: one.revision });
    const alternateURL = new URL("/other", f.url).href;
    const alternateScan = await (await f.post("discovery-elements/scan", { url: alternateURL })).json();
    const alternateControl = alternateScan.elements[0];
    expect((await f.post("discovery-elements/save", {
      url: alternateURL, scanId: alternateScan.scanId, expectedRevision: 0,
      selected: [{ id: alternateControl.id, name: alternateControl.name }],
    })).ok()).toBe(true);
    await f.save([{ id: randomUUID(), elementId: alternateControl.id, action: "click" }], { url: alternateURL, name: "Other page flow" });
    f.variant("original");
    const contextsBeforeDraft = f.contexts();

    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const choose = page.getByLabel("Saved flow to reuse", { exact: true });
    const url = page.locator("#base-url");
    await page.goto(f.reviewURL);
    await expect(page.getByLabel("Application URL")).toHaveCount(1);
    await url.fill(alternateURL);
    await page.locator("#test-name").fill("Saved task case");
    await page.getByLabel("Generate with").selectOption("groq");
    await page.locator("#requirements").fill("Unrelated instructions to keep for the other generation methods.");
    await page.getByLabel("Generate with").selectOption("saved-flow");
    await expect(page.getByLabel("Application URL")).toHaveCount(1);
    await expect(choose.locator("option")).toHaveText(["Select a saved flow", "Other page flow · 1 step · 1 page"]);
    await choose.selectOption({ label: "Other page flow · 1 step · 1 page" });
    await url.fill(f.url);
    await expect(choose.locator("option")).toHaveText(["Select a saved flow", "Task workflow · 5 steps · 1 page", "Unselected workflow · 1 step · 1 page"]);
    await expect(choose).toHaveValue("");
    await expect(button("Generate draft")).toBeDisabled();
    await expect(page.locator("#requirements")).toBeHidden();
    await expect(page.locator("#requirements")).toHaveValue("Unrelated instructions to keep for the other generation methods.");
    await choose.selectOption(one.flows[0].id);
    const draftResponse = page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/draft"));
    await button("Generate draft").click();
    const draft = await (await draftResponse).json();
    await expect(page.getByRole("heading", { name: "Test Draft", exact: true })).toBeVisible();
    await expect(page.locator("#draft-title")).toContainText("Interaction-only test");
    await expect(page.locator("#draft-hint")).toContainText("Task workflow");
    const cards = page.locator("#step-list .step");
    await expect(cards.locator("strong")).toHaveText([
      "Setup · Open saved page", "Step 1 · Enter text — textbox1", "Step 2 · Click — button1", "Step 3 · Check — checkbox1",
      "Step 4 · Uncheck — checkbox1", "Step 5 · Clear text — textbox1",
    ]);
    await expect(cards.nth(1)).toContainText('Value "Example task"');
    expect(draft.definition.steps.slice(1).map((step: { id: string }) => step.id)).toEqual(steps.map(step => step.id));
    expect(draft.definition).not.toHaveProperty("sourceInstructions");
    expect(draft.definition.steps.some((step: { action: { kind: string } }) => step.action.kind.startsWith("assert"))).toBe(false);
    await expect(button("Edit fields")).toHaveCount(0);
    await expect(button("Save Test")).toBeDisabled();
    expect((await f.post("run", { id: draft.draftId, baseURL: f.url })).status()).toBe(400);
    expect((await request.get(f.reviewURL + "/api/tests").then(response => response.json())).tests).toEqual([]);
    expect(f.visits).toEqual([]);

    await page.locator("#save-test-name").fill("Reviewed task case");
    await button("Approve all steps").click();
    const approval = page.waitForResponse(response => response.url().endsWith("/saved-flow-tests/approve"));
    await button("Save Test").click();
    const saved = await (await approval).json();
    await expect(page.locator("#saved")).toContainText("Approved test saved");
    expect(f.visits).toEqual([]);
    expect(f.contexts()).toBe(contextsBeforeDraft);

    const updated = await f.save([click], { name: "Changed source flow", id: one.flows[0].id, expectedRevision: other.revision });
    expect((await f.post("manual-discovery-flows/remove", {
      url: f.url, id: one.flows[0].id, expectedRevision: updated.revision, confirmed: true,
    })).ok()).toBe(true);
    await f.restart();
    const recalled = await request.get(f.reviewURL + "/api/tests/" + saved.id).then(response => response.json());
    expect(recalled.definition).toEqual({ ...draft.definition, title: "Reviewed task case" });
    expect(recalled.flowSource).toEqual(draft.flowSource);
    expect(f.visits).toEqual([]);

    await page.reload();
    await button("Run Tests").click();
    await page.locator("#suite-site").selectOption(new URL(f.url).origin);
    await page.locator("#approved-tests").selectOption(saved.id);
    await expect(page.getByLabel("Execution URL")).toHaveValue(f.url);
    await expect(page.getByLabel("Execution URL")).toHaveAttribute("readonly", "");
    await expect(page.locator("#export-playwright")).toBeHidden();
    await expect(page.locator("#suite-test-list").getByRole("checkbox", { name: /Reviewed task case/ })).toBeEnabled();
    await button("Run selected test").click();
    await expect(page.locator("#run-summary")).toContainText(/PASSED.*Reviewed task case.*Interaction-only test/);
    await expect(page.locator("#run-totals")).toContainText("5 passed, 0 not executed");
    expect(f.events).toEqual(["input:Example task", "middle:Example task", "check:true", "check:false", "input:"]);
    const history = await request.get(f.reviewURL + "/api/history").then(response => response.json());
    expect(history.entries).toEqual([expect.objectContaining({ kind: "single", verdict: "passed", title: "Reviewed task case" })]);
    const runId = history.entries[0].id;
    const run = await request.get(f.reviewURL + "/api/runs/" + runId).then(response => response.json());
    expect(run.learningCandidates).toEqual([]);
    expect(run.report.artifacts).toEqual({});
    expect(JSON.stringify(run.report)).not.toMatch(/Example task|nth-of-type/);
    expect((await readdir(join(f.root, "run-results", runId))).sort()).toEqual(["report.json", "run-metadata.json"]);
    await f.restart();
    const restored = await request.get(f.reviewURL + "/api/runs/" + runId).then(response => response.json());
    expect(restored.report).toEqual(run.report);
    await page.reload();
    await page.locator('.app-nav button[data-view="diagnostics"]').click();
    const historyRow = page.getByRole("row").filter({ hasText: "Reviewed task case" });
    await expect(historyRow).toContainText("PASSED");
    await historyRow.getByRole("button", { name: "Open results" }).click();
    await expect(page.locator("#run-summary")).toContainText("Interaction-only test");
    expect(f.events).toEqual(["input:Example task", "middle:Example task", "check:true", "check:false", "input:"]);
    await button("Run Tests").click();
    await page.locator("#suite-site").selectOption(new URL(f.url).origin);
    await page.locator("#approved-tests").selectOption(saved.id);
    await button("View saved test").click();
    await expect(page.locator("#draft-hint")).toContainText("Task workflow");
    await expect(button("Save Test")).toBeDisabled();
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("saved-flow approval rejects stale, forged and unapproved tests and retains restricted runtime failures", async ({ browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request);
  try {
    const steps = [f.step("textbox1", "fill", "Synthetic input"), f.step("button1", "click"), f.step("checkbox1", "check")];
    const collection = await f.save(steps);
    const flowId = collection.flows[0].id;
    const createDraft = (changes = {}) => f.post("saved-flow-tests/draft", {
      url: f.url, testName: "Flow safety case", id: flowId, expectedRevision: 1, expectedElementRevision: 1, ...changes,
    });
    expect((await createDraft({ requirements: "An instruction that must not be ignored" })).status()).toBe(400);
    expect((await createDraft({ url: f.url + "?query=another" })).status()).toBe(400);
    expect((await createDraft({ expectedElementRevision: 2 })).status()).toBe(409);
    const pending = await (await createDraft()).json();
    const approve = (draft: typeof pending, changes = {}) => f.post("saved-flow-tests/approve", {
      draftId: draft.draftId, testName: "Flow safety case",
      approvedStepIds: draft.definition.steps.map((step: { id: string }) => step.id), ...changes,
    });
    expect((await approve(pending, { approvedStepIds: ["initial-navigation", steps[0].id] })).status()).toBe(400);
    expect((await approve(pending, { definition: pending.definition })).status()).toBe(400);
    expect((await f.post("save", { testName: "Ordinary bypass", baseURL: f.url, definition: pending.definition })).status()).toBe(400);
    expect((await f.post("save", { testName: "Ordinary bypass", baseURL: f.url,
      definition: { ...pending.definition, kind: "saved-flow-test" } })).status()).toBe(400);
    await f.save(steps, { id: flowId, expectedRevision: 1, name: "Updated name" });
    expect((await createDraft()).status()).toBe(409);
    expect((await approve(pending)).status()).toBe(409);
    const fresh = await (await createDraft({ expectedRevision: 2 })).json();
    const approval = await approve(fresh);
    expect(approval.ok()).toBe(true);
    const { id, file } = await approval.json();
    expect((await approve(fresh)).status()).toBe(409);
    expect((await f.post("run", { id, baseURL: f.url + "/" })).status()).toBe(400);
    expect((await f.post("suites", { ids: [id], baseURL: f.url })).status()).toBe(400);
    const exportAttempt = await request.get(f.reviewURL + "/api/tests/" + id + "/export.ts?baseURL=" + encodeURIComponent(f.url));
    expect(exportAttempt.status()).toBe(400);
    expect(await exportAttempt.text()).toContain("unavailable for saved-flow tests");
    expect(f.visits).toEqual([]);

    const bytes = await readFile(file, "utf8");
    const modified = JSON.parse(bytes);
    modified.payload.flow.steps[0].step.value = "Forged value";
    await writeFile(file, JSON.stringify(modified));
    expect((await f.post("run", { id, baseURL: f.url })).status()).toBe(400);
    expect((await request.get(f.reviewURL + "/api/tests/" + id)).status()).toBe(404);
    expect(f.visits).toEqual([]);
    await writeFile(file, bytes);

    for (const variant of ["missing", "disabled", "navigation", "password", "unavailable"] as const) {
      f.variant(variant);
      const contextClosed = f.awaitContextClose();
      const start = await f.post("run", { id, baseURL: f.url });
      expect(start.status()).toBe(202);
      const { id: runId } = await start.json();
      const resultURL = f.reviewURL + "/api/runs/" + runId;
      await contextClosed;
      await expect.poll(async () => (await request.get(resultURL).then(response => response.json())).state).toBe("finished");
      const { report } = await request.get(resultURL).then(response => response.json());
      expect(report.executionKind).toBe("saved-flow");
      expect(report.status).toBe("execution-error");
      const setup = variant === "unavailable";
      const states = setup ? ["skipped", "skipped", "skipped"] : variant === "password" ?
        ["execution-error", "skipped", "skipped"] : ["passed", "execution-error", "skipped"];
      expect(report.steps.map((step: { status: string }) => step.status), variant).toEqual(states);
      if (setup) expect(report.error).toContain("Could not open the saved page");
      else expect(report).not.toHaveProperty("error");
      expect(f.visits).toEqual(["/flow"]);
      expect(f.events).toEqual(variant === "password" || setup ? [] : ["input:Synthetic input"]);
    }
    expect(await readFile(file, "utf8")).toBe(bytes);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("rediscover three initially unavailable textboxes and a checkbox after saving a flow @sanity", async ({ page, browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request);
  try {
    const first = await f.save([f.step("button1", "click")]);
    const flow = first.flows[0];
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL").fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(flow.id);
    f.variant("deferred");
    await button("Elements").click();
    const response = await f.post("discovery-elements/scan", { url: f.url });
    expect(response.ok()).toBe(true);
    const scan = await response.json();
    const names = ["textbox2", "textbox3", "textbox4", "checkbox2"];
    const additions = names.map(name => scan.elements.find((item: { name: string }) => item.name === name));
    expect(additions.map(item => [item.type, item.disabled, item.readOnly])).toEqual([
      ["textbox", true, false], ["textbox", false, true], ["textbox", true, false], ["checkbox", true, false],
    ]);
    const saved = await f.post("discovery-elements/save", { url: f.url, scanId: scan.scanId, expectedRevision: 1,
      confirmNew: true, selected: additions.map(({ id, name }) => ({ id, name })) });
    expect(saved.ok()).toBe(true);
    await button("Flows").click();
    await expect(page.getByLabel("Step 1 element", { exact: true }).locator("option").filter({ hasText: "textbox2 (Text field) (Disabled when scanned" })).toBeEnabled();
    for (let index = 0; index < additions.length; index++) {
      await button("Add step").click();
      const number = index + 2;
      const choice = page.getByLabel(`Step ${number} element`, { exact: true });
      await expect(choice.locator(`option[value="${additions[index].id}"]`)).toBeEnabled();
      await choice.selectOption(additions[index].id);
      await page.getByLabel(`Step ${number} interaction`, { exact: true }).selectOption(index === 3 ? "check" : "fill");
      if (index !== 3) await page.getByLabel(`Step ${number} value`, { exact: true }).fill("Sample " + (index + 1));
    }
    await button("Save flow").click();
    await expect(button("Verify with test run")).toBeEnabled();
    await button("Verify with test run").click();
    await expect(page.locator("#manual-flow-run-counts")).toContainText("5 passed · 0 failed · 0 not executed");
    expect(f.events).toEqual(["enabled", "new1:Sample 1", "new2:Sample 2", "new3:Sample 3", "newcheck:true"]);
    // Without the enabling step, the unchanged live guard must fail safely.
    const current = await (await f.post("manual-discovery-flows/recall", { url: f.url })).json();
    const edited = await f.save(current.flows[0].steps.slice(1), { id: flow.id, expectedRevision: current.revision });
    f.variant("deferred");
    const failed = await f.post("manual-discovery-flows/verify", { url: f.url, id: flow.id, expectedRevision: edited.revision, expectedElementRevision: 2 });
    expect(failed.ok()).toBe(true);
    expect(await failed.json()).toMatchObject({ status: "failed", passed: 0, failed: 1, notExecuted: 3 });
    expect(f.events).toEqual([]);
    await f.restart();
    const recalled = await (await f.post("manual-discovery-flows/recall", { url: f.url })).json();
    for (const item of additions) expect(recalled.elements.find((element: { id: string }) => element.id === item.id).actions.length).toBeGreaterThan(0);
    expect(f.counts()).toEqual({ providerCalls: 0, redirectedRequests: 0 });
  } finally { await f.close(); }
});

test("a reviewed native button can enable and change caption without accepting a competing target", async ({ browser, request }) => {
  test.setTimeout(75_000);
  const f = await fixture(browser, request, { activation: true });
  try {
    const trigger = { ...f.step("button1", "click"), waitForNextMs: 5000 };
    const target = f.step("button3", "click");
    const saved = await f.save([trigger, target]);
    const selection = { url: f.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    for (const variant of ["original", "activation-replacement", "activation-duplicate", "activation-changed"] as const) {
      f.variant(variant);
      const result = await f.post("manual-discovery-flows/verify", selection);
      expect(result.ok()).toBe(true);
      const report = await result.json();
      const accepted = variant === "original" || variant === "activation-replacement";
      expect(report.status, JSON.stringify({ variant, setupError: report.setupError, steps: report.steps, events: f.events }))
        .toBe(accepted ? "passed" : "failed");
      if (!accepted) expect(report.steps[1].reason).toMatch(/identity could not be confirmed/);
      expect(f.events).toEqual(accepted ? ["scheduled", "ready", "activated:true"] : ["scheduled", "ready"]);
    }
    expect((await f.post("manual-discovery-flows/save", { url: f.url, id: selection.id, expectedRevision: saved.revision, name: "Invalid non-click action",
      steps: [trigger, { ...target, action: "clear" }] })).status()).toBe(400);

    f.variant("activation-replacement");
    const testName = "Reviewed activation";
    const drafted = await f.post("saved-flow-tests/draft", { ...selection, testName });
    expect(drafted.ok()).toBe(true);
    const draft = await drafted.json();
    const approved = await f.post("saved-flow-tests/approve", { draftId: draft.draftId, testName,
      approvedStepIds: draft.definition.steps.map(({ id }: { id: string }) => id) });
    expect(approved.ok()).toBe(true);
    const closed = f.awaitContextClose();
    const run = await f.post("run", { id: (await approved.json()).id, baseURL: f.url });
    if (run.ok()) await closed;
    expect(run.ok()).toBe(true);
    const { id } = await run.json();
    await expect.poll(async () => (await request.get(f.reviewURL + "/api/runs/" + id).then(response => response.json())).report?.status)
      .toBe("passed");
    expect(f.events).toEqual(["scheduled", "ready", "activated:true"]);
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("D40", async ({ page, browser, request }) => {
  test.setTimeout(110_000);
  const f = await fixture(browser, request, { listbox: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  try {
    const trigger = f.step("button3", "click");
    const saved = await f.save([trigger], { name: "Choose a reviewed browser" });
    const id = saved.flows[0].id;
    const initial = await (await f.post("manual-discovery-flows/recall", { url: f.url })).json();
    expect(initial.elements.some((element: { type: string }) => element.type === "option")).toBe(false);
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await field("Flow page URL").fill(f.url);
    await button("Create/Edit Flows").click();
    await field("Saved flow").selectOption(id);
    await button("Rescan after all steps").click();
    await field("Rescan observation window").selectOption("3000");
    const observed = page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/discover"));
    await button("Run and scan").click();
    const report = await (await observed).json();
    expect(report).toMatchObject({ status: "observed", stable: true, windowMs: 3000 });
    const options = report.elements.filter((element: { type: string }) => element.type === "option");
    expect(options.map((option: { description: { text: string }; disabled: boolean }) => [option.description.text, option.disabled]))
      .toEqual([["Firefox", false], ["Disabled browser", true]]);
    const results = page.locator("#manual-element-observation");
    const table = results.getByRole("table", { name: "Discovered elements from Rescan" });
    for (const name of ["Firefox", "Disabled browser"])
      await table.getByRole("row").filter({ hasText: name }).getByRole("checkbox").check();
    await results.getByRole("checkbox", { name: "I reviewed the selected controls" }).check();
    const added = page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/saveDiscovered"));
    await results.getByRole("button", { name: "Save selected elements", exact: true }).click();
    expect((await added).ok()).toBe(true);
    if (await button("Close observation").isVisible()) await button("Close observation").click();

    await button("Add step").click();
    await field("Step 2 element").selectOption(options[0].id);
    await field("Step 2 interaction").selectOption("click");
    await button("Add step").click();
    await field("Step 3 element").selectOption({ label: "Visible page text" });
    await field("Step 3 expected text").fill("Browser: Firefox");
    await button("Save flow").click();
    const verified = page.waitForResponse(response => response.url().endsWith("/manual-discovery-flows/verify"));
    await button("Verify with test run").click();
    expect(await (await verified).json()).toMatchObject({ status: "passed", passed: 3 });
    expect(f.events.slice(-2)).toEqual(["opened", "selected:Firefox:true"]);

    let catalogue = await (await f.post("manual-discovery-flows/recall", { url: f.url })).json();
    const flow = catalogue.flows[0];
    const selection = { url: f.url, id, expectedRevision: catalogue.revision, expectedElementRevision: 2 };
    const testName = "D40 approved listbox choice";
    const drafted = await f.post("saved-flow-tests/draft", { ...selection, testName });
    expect(drafted.ok()).toBe(true);
    const draft = await drafted.json();
    const approved = await f.post("saved-flow-tests/approve", { draftId: draft.draftId, testName,
      approvedStepIds: draft.definition.steps.map(({ id }: { id: string }) => id) });
    expect(approved.ok()).toBe(true);
    f.variant("original");
    const closed = f.awaitContextClose();
    const run = await f.post("run", { id: (await approved.json()).id, baseURL: f.url });
    if (run.ok()) await closed;
    expect(run.ok()).toBe(true);
    const { id: job } = await run.json();
    await expect.poll(async () => (await request.get(f.reviewURL + "/api/runs/" + job).then(response => response.json())).report?.status)
      .toBe("passed");
    expect(f.events).toEqual(["opened", "selected:Firefox:true"]);

    for (const variant of ["option-duplicate", "option-changed"] as const) {
      f.variant(variant);
      const failed = await (await f.post("manual-discovery-flows/verify", selection)).json();
      expect(failed.steps[1]).toMatchObject({ status: "failed", reason: expect.stringMatching(/identity could not be confirmed/) });
      expect(f.events).toEqual(["opened"]);
    }
    f.variant("original");
    catalogue = await f.save([trigger, { ...flow.steps[1], elementId: options[1].id }], { id, expectedRevision: catalogue.revision });
    const disabled = await (await f.post("manual-discovery-flows/verify", { ...selection, expectedRevision: catalogue.revision })).json();
    expect(disabled.steps[1]).toMatchObject({ status: "failed" });
    expect(f.events).toEqual(["opened"]);
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("Find text suggestions use reviewed evidence and require explicit replay and acceptance", async ({page,browser,request}) => {
  const f = await fixture(browser,request,{headingText:true,privateAreas:true,plainTextOutcome:true});
  try {
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    const saved = await f.save([f.step("button1","click"),{id:randomUUID(),action:"find-text",value:"Original expectation"}]);
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Scan a single page").click();
    await page.getByLabel("Page URL",{exact:true}).fill(f.url);
    const [scan] = await Promise.all([page.waitForResponse(r=>r.url().endsWith("/discovery-elements/scan")),button("Scan page").click()]);
    const report = await scan.json();
    expect(report.prominent).toContain("Task list");
    expect(report.prominent).not.toContain("Transparent heading");
    expect(report.prominent).not.toContain("Do not capture this sample");
    expect(report.prominent).not.toContain("Unchanged paragraph");
    await button("Flows").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow",{exact:true}).selectOption(saved.flows[0].id);
    await button("Expand all").click();
    const input = page.getByLabel("Step 2 expected text",{exact:true});
    const initial = page.getByLabel("Verification suggestion",{exact:true});
    await initial.selectOption("Project task details");
    await expect(input).toHaveValue("Original expectation");
    const scanAgain = button("Scan for updated suggestions");
    const contexts = f.contexts();
    const prompt = page.waitForEvent("dialog");
    page.once("dialog",dialog=>dialog.dismiss());
    await scanAgain.click();
    const confirmation = (await prompt).message();
    expect(confirmation).toContain(new URL(f.url).origin + new URL(f.url).pathname);
    expect(confirmation).toMatch(/1\. Click · button1/i);
    expect(confirmation).not.toContain("Original expectation");
    expect(f.contexts()).toBe(contexts);
    expect(f.events).toEqual([]);
    page.once("dialog",dialog=>dialog.accept());
    await Promise.all([page.waitForResponse(r=>r.url().endsWith("/manual-discovery-flows/refine")),scanAgain.click()]);
    const panel = page.getByRole("region",{name:"Fresh authoring observation"});
    const refreshed = panel.getByLabel("Verification suggestion",{exact:true});
    await expect(refreshed.locator("option:checked")).toHaveText("Changed · Task details");
    await expect(refreshed).toContainText("Changed · Mission accomplished");
    await expect(refreshed).not.toContainText(/Private dialog heading|Protected dialog heading|Unchanged paragraph|Unlisted feedback|Field echo sample/);
    await expect(input).toHaveValue("Original expectation");
    expect(f.events).toEqual(["details shown"]);
    await panel.screenshot({path:test.info().outputPath("verification-suggestions.png")});
    await refreshed.selectOption("Mission accomplished");
    await expect(panel).toContainText("Whole page · No uniquely identified search area");
    await refreshed.selectOption("Task details");
    await expect(panel).toContainText("Search scope · Task detail dialog");
    await expect(input).toHaveValue("Original expectation");
    await panel.getByRole("button",{name:"Use suggestion",exact:true}).click();
    await expect(input).toHaveValue("Task details");
    await expect(page.getByLabel("Step 2 search scope",{exact:true})).toHaveValue("scoped-text");
    const [written] = await Promise.all([page.waitForResponse(r=>r.url().endsWith("/manual-discovery-flows/save")),button("Save flow").click()]);
    expect((await written.json()).flows[0].steps[1]).toMatchObject({
      value:"Task details", region:{alias:"Task detail dialog",locator:{by:"label",kind:"region",value:"Task detail dialog"}},
    });
    const [verified] = await Promise.all([page.waitForResponse(r=>r.url().endsWith("/manual-discovery-flows/verify")),button("Verify with test run").click()]);
    expect((await verified.json()).status).toBe("passed");
    expect(f.counts().providerCalls).toBe(0);
  } finally { await f.close(); }
});

test("failed verification suggestion refresh preserves the manual expectation", async ({page,browser,request}) => {
  const f = await fixture(browser,request,{headingText:true});
  try {
    const saved = await f.save([f.step("button1","click"),{id:randomUUID(),action:"find-text",value:"Keep this text"}]);
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    await page.goto(f.reviewURL);
    await button("Discovery").click();
    await button("Flows").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(f.url);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow",{exact:true}).selectOption(saved.flows[0].id);
    await button("Expand all").click();
    f.variant("missing");
    page.once("dialog",dialog=>dialog.accept());
    await Promise.all([page.waitForResponse(r=>r.url().endsWith("/manual-discovery-flows/refine")),button("Scan for updated suggestions").click()]);
    const panel=page.getByRole("region",{name:"Fresh authoring observation"});
    await expect(panel.getByRole("status")).toContainText(/Step 1|unavailable|changed/);
    await expect(panel.getByLabel("Verification suggestion")).toHaveCount(0);
    await expect(page.getByLabel("Step 2 expected text",{exact:true})).toHaveValue("Keep this text");
    expect(f.events).toEqual([]);
  } finally { await f.close(); }
});

test("updated suggestions sample through the preceding authored wait", async ({browser, request}) => {
  const f = await fixture(browser, request, {slowTarget:true});
  try {
    const click = f.step("button1", "click");
    const check = {id:randomUUID(), action:"find-text", value:""};
    const catalogue = await (await f.post("manual-discovery-flows/recall", {url:f.url})).json();
    const refresh = async (trigger: FlowStepInput) => {
      const response = await f.post("manual-discovery-flows/refine", {url:f.url, expectedRevision:0,
        expectedElementRevision:catalogue.elementRevision, stepId:check.id, steps:[trigger,check]});
      expect(response.status()).toBe(200);
      return (await response.json()).textObservation;
    };
    const early = await refresh(click);
    expect(early.suggestions.map((item:{text:string}) => item.text)).not.toContain("Delayed control ready");
    const waited = await refresh({...click, waitForNextMs:5000});
    expect(waited.suggestions[0]).toEqual({text:"Delayed control ready",changed:true});
    expect(waited.sampleWindowMs).toBeGreaterThanOrEqual(5000);
    expect(f.events).toContain("ready");
  } finally { await f.close(); }
});
