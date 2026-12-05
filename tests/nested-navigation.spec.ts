import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ensureAllowedNavigation } from "../src/inspect.js";
import { generateDraft, makeGenerationPrompt } from "../src/generation.js";
import { runTest } from "../src/runner.js";
import { preflightSelectors } from "../src/preflight.js";
import { generatePlaywrightSpec } from "../src/export.js";

test.use({ trace: "off" });

const appHTML = `<!doctype html>
<html lang="en"><head><title>TodoMVC fixture</title></head><body>
  <main>
    <h1>todos</h1>
    <input id="todo" autocomplete="off" placeholder="What needs to be done?" />
    <ul id="tasks"></ul>
    <p role="status">0 items left</p>
  </main>
  <script>
    const input = document.querySelector('#todo');
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !input.value.trim()) return;
      const item = document.createElement('li');
      item.textContent = input.value.trim();
      document.querySelector('#tasks').appendChild(item);
      document.querySelector('[role=status]').textContent =
        document.querySelectorAll('#tasks li').length + ' item left';
      input.value = '';
    });
  </script>
</body></html>`;

function testDefinition() {
  return {
    schemaVersion: 1, id: "todomvc-groceries", title: "Buy groceries in TodoMVC",
    version: 1,
    steps: [
      { id: "open", description: "Open configured TodoMVC application", action: {
        kind: "navigate", url: "/",
      } },
      { id: "fill", description: "Enter Buy groceries", action: {
        kind: "fill", target: { by: "placeholder", value: "What needs to be done?" },
        value: "Buy groceries",
      } },
      { id: "enter", description: "Submit by pressing Enter", action: {
        kind: "press", target: { by: "placeholder", value: "What needs to be done?" },
        key: "Enter",
      } },
      { id: "visible", description: "Buy groceries appears in the list", action: {
        kind: "assert-visible", target: { by: "text", value: "Buy groceries" },
        provenance: "requirements",
      } },
      { id: "count", description: "One item is left", action: {
        kind: "assert-text", target: { by: "role", role: "status" },
        expected: "1 item left", provenance: "requirements",
      } },
      { id: "url", description: "We have not left the TodoMVC app", action: {
        kind: "assert-url", expected: "/", provenance: "requirements",
      } },
    ],
  };
}
async function site(duplicatePlaceholder = false): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.url !== "/todomvc/") {
      res.writeHead(404, { "Content-Type": "text/html" });
      res.end("<h1>404 Not Found</h1>");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(duplicatePlaceholder
      ? appHTML.replace('<ul id="tasks"></ul>',
        '<input id="todo-copy" placeholder="What needs to be done?" /><ul id="tasks"></ul>')
      : appHTML);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: "http://127.0.0.1:" +
    (server.address() as AddressInfo).port + "/todomvc/#/" };
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
}

test("a bare / navigates to the configured nested hash app, never the 404 origin root", async ({ browser }, info) => {
  const { server, url } = await site();
  try {
    const base = new URL(url);
    expect(ensureAllowedNavigation("/", base).href).toBe(url);
    expect(ensureAllowedNavigation("#/active", base).href)
      .toBe(url.replace("#/", "#/active"));
    expect(ensureAllowedNavigation("/todomvc/#/active", base).href)
      .toBe(url.replace("#/", "#/active"));
    expect(ensureAllowedNavigation(base.origin + "/", base).href).toBe(base.origin + "/");
    expect(() => ensureAllowedNavigation("https://unrelated.example/", base))
      .toThrow(/origin/);

    // This is a previously saved script with the old first-step shorthand.
    const report = await runTest(testDefinition(), {
      baseURL: url, outputDir: info.outputPath("nested-todomvc"), timeoutMs: 1500,
    }, browser);
    expect(report.status, JSON.stringify(report, null, 2)).toBe("passed");
    expect(report.steps.every((step) => step.status === "passed")).toBe(true);
    expect(report.steps.find((step) => step.id === "url")?.observed).toBe(url);
    // Explicit placeholder locators execute without runtime substitution.
    for (const id of ["fill", "enter"]) {
      expect(report.steps.find((step) => step.id === id)?.resolution).toBeUndefined();
    }

    // Preflight still proposes a correction for old, incorrect label locators.
    const legacy = testDefinition();
    for (const step of legacy.steps) {
      if (step.action.kind === "fill" || step.action.kind === "press") {
        step.action.target = { by: "label", value: "What needs to be done?" };
      }
    }
    const preflight = await preflightSelectors(legacy, url, browser);
    expect(preflight.inspectedURL).toBe(url);
    expect(preflight.findings.some((finding) =>
      finding.suggestedTarget?.by === "placeholder" &&
      finding.suggestedTarget.value === "What needs to be done?")).toBe(true);
    const rejected = await runTest(legacy, {
      baseURL: url, outputDir: info.outputPath("legacy-invalid-label"), timeoutMs: 500,
    }, browser);
    expect(rejected.steps.find(step => step.id === "open")?.status).toBe("passed");
    expect(rejected.steps.find(step => step.id === "fill")?.status).toBe("execution-error");
    expect(rejected.steps.find(step => step.id === "enter")?.status).toBe("skipped");
    const standalone = generatePlaywrightSpec(testDefinition(), {
      baseURL: url, timeoutMs: 1500,
    });
    expect(standalone).toContain('sameOriginURL("/todomvc/#/")');
    expect(standalone).not.toContain('sameOriginURL("/")');
  } finally {
    await stop(server);
  }
});

test("generated draft uses the snapshot's exact TodoMVC URL, including /todomvc/#/", async ({ browser }, info) => {
  const { server, url } = await site();
  try {
    const draft = await generateDraft({
      baseURL: url, model: "test-stub",
      requirements: 'Enter "Buy groceries", press Enter and verify it appears.',
    }, async () => JSON.stringify(testDefinition()), browser);
    const first = draft.definition.steps[0].action;
    expect(first.kind).toBe("navigate");
    if (first.kind !== "navigate") throw new Error("Expected navigation");
    expect(first.url).toBe(url);
    expect(draft.snapshot.url).toBe(url);
    expect(draft.snapshot.controls).toContainEqual({
      kind: "textbox", name: "What needs to be done?",
      placeholder: "What needs to be done?",
    });

    const { system, prompt } = makeGenerationPrompt("Add a task", draft.snapshot);
    expect(system).toContain("First step MUST navigate to exact snapshot URL (path/query/hash included): " + JSON.stringify(url));
    expect(system).toContain("For fields with known placeholder use exact placeholder for fill and press on same field");
    expect(prompt).toContain(JSON.stringify({kind: "textbox", name: "What needs to be done?", placeholder: "What needs to be done?"}));
    expect(system).not.toContain("Navigate action: {kind:'navigate',url:'/'}");

    const report = await runTest(draft.definition, {
      baseURL: url, outputDir: info.outputPath("generated-todomvc"), timeoutMs: 1500,
    }, browser);
    expect(report.status, JSON.stringify(report, null, 2)).toBe("passed");
    expect(report.steps.find((step) => step.id === "visible")?.status).toBe("passed");
  } finally {
    await stop(server);
  }
});

test("fresh AI scripts explicitly use placeholder for both fill and press Enter", async ({ browser }, info) => {
  const { server, url } = await site();
  try {
    const definition = testDefinition();
    for (const step of definition.steps) {
      if ((step.id === "fill" || step.id === "enter") &&
          (step.action.kind === "fill" || step.action.kind === "press")) {
        step.action.target = { by: "placeholder", value: "What needs to be done?" };
      }
    }
    const draft = await generateDraft({
      baseURL: url, model: "stub",
      requirements: 'Enter "Buy groceries", press Enter and verify it appears.',
    }, async () => JSON.stringify(definition), browser);
    expect(draft.definition.steps.find(step => step.id === "enter")?.action).toMatchObject({
      kind: "press", target: { by: "placeholder", value: "What needs to be done?" },
      key: "Enter",
    });
    const report = await runTest(draft.definition, {
      baseURL: url, outputDir: info.outputPath("placeholder-todomvc"), timeoutMs: 1500,
    }, browser);
    expect(report.status, JSON.stringify(report, null, 2)).toBe("passed");
    expect(report.steps.every((step) => step.status === "passed")).toBe(true);
    const preflight = await preflightSelectors(draft.definition, url, browser);
    expect(preflight.findings.some((finding) =>
      finding.stepId === "fill" && finding.matches === 1)).toBe(true);
    const source = generatePlaywrightSpec(draft.definition, { baseURL: url });
    expect(source).toContain(
      'page.getByPlaceholder("What needs to be done?", { exact: true })');
    expect(source).toContain('await target.press("Enter")');
  } finally {
    await stop(server);
  }
});

test("ambiguous explicit placeholder fails safely instead of pressing on an arbitrary input", async ({ browser }, info) => {
  const { server, url } = await site(true);
  try {
    const report = await runTest(testDefinition(), {
      baseURL: url, outputDir: info.outputPath("ambiguous-placeholder"),
      timeoutMs: 300,
    }, browser);
    expect(report.status).toBe("execution-error");
    expect(report.steps.find((step) => step.id === "fill")?.status).toBe("execution-error");
    expect(report.steps.find((step) => step.id === "fill")?.resolution).toBeUndefined();
    expect(report.steps.find((step) => step.id === "enter")?.status).toBe("skipped");
  } finally {
    await stop(server);
  }
});
