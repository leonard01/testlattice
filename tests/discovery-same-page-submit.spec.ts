import { expect, test, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser } from "playwright";
import { createReviewServer } from "../src/review-server.js";
import { scanPageElements } from "../src/application-discovery.js";
import { runDiscoveryFlow } from "../src/runner.js";
import type { TestDefinition, TestStep } from "../src/domain.js";
import type { FlowTarget } from "../src/discovery-flow-run-policy.js";

const pagePath = "/disabled-submit";
const token = "fixture-antiforgery-sample";
type Mode = "normal" | "wrong-page" | "query" | "foreign" | "get" | "multipart" |
  "changed-body" | "sensitive" | "redirect" | "timed" | "changed-target" | "unsolicited";

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function formFixture() {
  let mode: Mode = "normal";
  const documents: string[] = [], effects: string[] = [];
  const outside = createServer((_request, response) => {
    effects.push("foreign");
    response.end();
  });
  const outsideUrl = await listen(outside);
  const app = createServer(async (request, response) => {
    if (request.url === "/effect") {
      effects.push("continued");
      response.writeHead(204).end();
      return;
    }
    if (request.url === "/favicon.ico") { response.writeHead(204).end(); return; }
    documents.push(request.method + " " + request.url);
    if (request.url !== pagePath) { response.writeHead(404).end(); return; }
    let submitted = false;
    if (request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      submitted = body.get("select_state") === "enabled" && body.get("submit") === "Submit" &&
        body.get("csrfmiddlewaretoken") === token &&
        request.headers.cookie?.split("; ").includes("csrf=fixture-cookie") === true;
      if (mode === "redirect") { response.writeHead(303, { Location: "/other" }).end(); return; }
      if (mode === "timed") {
        await delay(1300);
        if (response.destroyed) return;
      }
    }
    const action = mode === "wrong-page" ? "/other" : mode === "query" ? pagePath + "?other=1" :
      mode === "foreign" ? outsideUrl + "/other" : pagePath;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Set-Cookie", "csrf=fixture-cookie; Path=/; HttpOnly; SameSite=Lax");
    response.end(`<!doctype html><main><h1>Disabled submit</h1>
      <form method="${mode === "get" ? "get" : "post"}" action="${action}" ${mode === "multipart" ? 'enctype="multipart/form-data"' : ""}>
        <input type="hidden" name="csrfmiddlewaretoken" value="${token}">
        <label for="state">Select state</label>
        <select id="state" name="select_state" onchange="document.getElementById('submit').disabled=this.value!=='enabled'">
          <option value="disabled">Disabled</option><option value="enabled">Enabled</option>
        </select>
        <input id="submit" name="submit" type="submit" value="Submit" disabled
          ${mode === "changed-body" ? 'onclick="document.getElementById(\'state\').value=\'disabled\'"' : ""}>
        ${mode === "sensitive" ? '<input type="password" name="password">' : ""}
      </form>
      ${submitted ? "<p>Submitted</p>" : ""}
      <section><button id="continue" onclick="fetch('/effect')">${submitted && mode === "changed-target" ? "Different action" : "Continue"}</button></section>
      ${mode === "unsolicited" ? "<script>setTimeout(() => location.reload(), 150)</script>" : ""}
      </main>`);
  });
  const url = (await listen(app)) + pagePath;
  return {
    url, documents, effects,
    select(next: Mode) { mode = next; documents.length = effects.length = 0; },
    async close() { await Promise.all([close(app), close(outside)]); },
  };
}

async function controls(url: string, browser: Browser) {
  const scan = await scanPageElements(url, browser);
  function named(name: string) {
    const item = scan.elements.find(element => element.description?.text === name);
    if (!item) throw new Error("Fixture control missing: " + name);
    return item;
  }
  return { scan, dropdown: named("Select state"), submit: named("Submit"), next: named("Continue") };
}

async function post(request: APIRequestContext, reviewURL: string, path: string, data: unknown) {
  const response = await request.post(reviewURL + "/api/" + path, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test("verifies and replays one native same-page submit with its confirmation and next pinned target", async ({ page, browser, request }) => {
  const fixture = await formFixture();
  const root = await mkdtemp(join(tmpdir(), "discovery-same-page-submit-"));
  const review = await createReviewServer(root, browser, async () => { throw new Error("Unexpected model call"); });
  const reviewURL = await listen(review);
  try {
    const scan = await post(request, reviewURL, "discovery-elements/scan", { url: fixture.url });
    const named = (name: string) => scan.elements.find((element: { description?: {text: string} }) => element.description?.text === name);
    const picked = ["Select state", "Submit", "Continue"].map(name => ({ id: named(name).id, name }));
    expect(named("Submit").disabled).toBe(true);
    await post(request, reviewURL, "discovery-elements/save", { url: fixture.url, scanId: scan.scanId, expectedRevision: 0, selected: picked });

    const steps = [
      { id: randomUUID(), elementId: picked[0].id, action: "select-option", value: "Enabled" },
      { id: randomUUID(), elementId: picked[1].id, action: "click" },
      { id: randomUUID(), action: "find-text", value: "Submitted" },
      { id: randomUUID(), elementId: picked[2].id, action: "click" },
    ];
    const saved = await post(request, reviewURL, "manual-discovery-flows/save", { url: fixture.url, name: "Submit and continue", expectedRevision: 0, steps });
    const selection = { url: fixture.url, id: saved.flows[0].id, expectedRevision: saved.revision, expectedElementRevision: 1 };
    await page.goto(reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Flows", exact: true }).click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(fixture.url);
    await page.getByRole("button", { name: "Create/Edit Flows", exact: true }).click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption(selection.id);
    fixture.select("normal");
    const verification = page.waitForResponse(response => response.url() === reviewURL + "/api/manual-discovery-flows/verify");
    await page.getByRole("button", { name: "Verify with test run", exact: true }).click();
    expect(await (await verification).json()).toMatchObject({ status: "passed", passed: 4 });
    expect(fixture.documents).toEqual(["GET " + pagePath, "POST " + pagePath]);
    expect(fixture.effects).toEqual(["continued"]);

    const name = "Approved same-page submit";
    const { draftId } = await post(request, reviewURL, "saved-flow-tests/draft", { ...selection, testName: name });
    const { id } = await post(request, reviewURL, "saved-flow-tests/approve", {
      draftId, testName: name, approvedStepIds: ["initial-navigation", ...steps.map(step => step.id)],
    });
    fixture.select("normal");
    const run = await post(request, reviewURL, "run", { id, baseURL: fixture.url });
    const result = async () => (await request.get(reviewURL + "/api/runs/" + run.id)).json();
    await expect.poll(async () => (await result()).report?.status, { timeout: 15000 }).toBe("passed");
    const completed = await result();
    expect(completed.report.steps.map((step: { status: string }) => step.status)).toEqual(Array(steps.length).fill("passed"));
    expect(completed.report.artifacts).toEqual({});
    expect(JSON.stringify(completed.report)).not.toContain(token);
    expect(fixture.documents).toEqual(["GET " + pagePath, "POST " + pagePath]);
    expect(fixture.effects).toEqual(["continued"]);
  } finally {
    await Promise.all([close(review), fixture.close()]);
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses unreviewed documents, changed payloads and redirects, and preserves timeout and identity checks", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await formFixture();
  try {
    const { dropdown, submit, next } = await controls(fixture.url, browser);
    const target = (value: string) => ({ by: "css" as const, value });
    const steps: TestStep[] = [
      { id: "open", description: "Open practice page", action: { kind: "navigate", url: fixture.url } },
      { id: "select", description: "Enable submit", action: { kind: "select-option", target: target(dropdown.locator.selector), value: "Enabled" } },
      { id: "submit", description: "Submit form", action: { kind: "click", target: target(submit.locator.selector) } },
      { id: "confirm", description: "Verify confirmation", action: { kind: "assert-text", target: target("body"), expected: "Submitted", match: "exact", provenance: "requirements" } },
      { id: "continue", description: "Continue", action: { kind: "click", target: target(next.locator.selector) } },
    ];
    const definition: TestDefinition = { schemaVersion: 1, id: "form", title: "Protected native submission", version: 1, steps };
    const targets = new Map<string, FlowTarget>([["select", dropdown], ["submit", submit], ["continue", next]]);
    const run = (model = definition, pinned = targets) => runDiscoveryFlow(model, fixture.url, pinned, browser, 4000, { findSteps: new Set(["confirm"]) });
    for (const mode of ["wrong-page", "query", "foreign", "get", "multipart", "changed-body"] as const) {
      fixture.select(mode);
      const report = await run();
      expect(report.status, mode).toBe("execution-error");
      expect(report.steps[2]?.status, mode).toBe("execution-error");
      expect(report.steps[2].error, mode).toMatch(/leave or reload/);
      expect(fixture.documents, mode).toEqual(["GET " + pagePath]);
      expect(fixture.effects, mode).toEqual([]);
    }
    fixture.select("sensitive");
    const protectedForm = await run();
    expect(protectedForm.steps[1].status).toBe("execution-error");
    expect(protectedForm.steps[2].status).toBe("skipped");
    expect(fixture.documents).toEqual(["GET " + pagePath]);
    expect(fixture.effects).toEqual([]);
    for (const mode of ["redirect", "timed"] as const) {
      fixture.select(mode);
      const pinned = new Map(targets);
      if (mode === "timed") pinned.set("submit", { ...submit, timeoutMs: 1000 });
      const report = await run(definition, pinned);
      expect(report.status, mode).toBe("execution-error");
      expect(report.steps[2]?.status, mode).toBe("execution-error");
      expect(report.steps[2].error, mode).toMatch(mode === "timed" ? /timeout|after 1 second/ : /leave or reload/);
      expect(fixture.documents, mode).toEqual(["GET " + pagePath, "POST " + pagePath]);
      expect(fixture.effects, mode).toEqual([]);
    }
    fixture.select("changed-target");
    const changed = await run();
    expect(changed.steps[3].status).toBe("passed");
    expect(changed.steps[4].error).toContain("identity could not be confirmed");
    expect(fixture.documents).toEqual(["GET " + pagePath, "POST " + pagePath]);
    expect(fixture.effects).toEqual([]);

    fixture.select("unsolicited");
    const unsolicited = await run({ ...definition, steps: [steps[0], steps[3]] }, new Map());
    expect(unsolicited.steps[1].error).toMatch(/leave or reload/);
    expect(fixture.documents).toEqual(["GET " + pagePath]);
  } finally { await fixture.close(); }
});



test("follows one reviewed link redirect to the exact destination and rejects other hops", async ({ browser }) => {
  test.setTimeout(60_000);
  const sourcePath = "/source", aliasPath = "/checkbox", destinationPath = "/checkbox/single_checkbox";
  const documents: string[] = [];
  let mode = "approved";
  const app = createServer((request, response) => {
    if (request.url === "/favicon.ico") { response.writeHead(204).end(); return; }
    documents.push(request.method + " " + request.url);
    if (request.url === aliasPath && mode !== "alias-200") {
      response.writeHead(302, { Location: mode === "wrong-hop" ? "/unreviewed" : "checkbox/single_checkbox" }).end();
      return;
    }
    if (request.url === destinationPath && mode === "second-hop") {
      response.writeHead(302, { Location: "/unreviewed" }).end();
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(request.url === sourcePath
      ? '<main><a id="checkbox" href="/checkbox">Checkbox</a></main>'
      : "<main><h1>Checkboxes</h1></main>");
  });
  const origin = await listen(app);
  const source = origin + sourcePath, destination = origin + destinationPath;
  try {
    const { elements } = await scanPageElements(source, browser);
    const link = elements.find(element => element.type === "link" && element.description?.text === "Checkbox");
    if (!link) throw new Error("Fixture checkbox link missing");
    const definition: TestDefinition = { schemaVersion: 1, id: "checkbox", title: "Reviewed checkbox destination", version: 1,
      steps: [
        { id: "open", description: "Open source", action: { kind: "navigate", url: source } },
        { id: "click", description: "Click checkbox link", action: { kind: "click", target: { by: "css", value: link.locator.selector } } },
        { id: "heading", description: "Verify destination heading", action: { kind: "assert-text", target: { by: "css", value: "body" },
          expected: "Checkboxes", match: "exact", provenance: "requirements" } },
      ],
    };
    async function run(nextMode: string, reviewedURL?: string) {
      mode = nextMode;
      documents.length = 0;
      return runDiscoveryFlow(definition, source, new Map([["click", link!]]), browser, 4000, {
        findSteps: new Set(["heading"]), headingSteps: new Set(["heading"]),
        transitions: reviewedURL ? [{ stepId: "click", source, destination: reviewedURL }] : [],
      });
    }

    const withoutSwitch = await run("approved");
    expect(withoutSwitch.steps[1].error).toContain("add Switch page");
    expect(documents).toEqual(["GET " + sourcePath]);

    const reviewed = await run("approved", destination);
    expect(reviewed.steps[1].transition, JSON.stringify({ steps: reviewed.steps, documents })).toMatchObject({ actualUrl: destination });
    expect(reviewed.steps[2].status).toBe("passed");
    expect(reviewed.status).toBe("passed");
    expect(documents).toEqual([sourcePath, aliasPath, destinationPath].map(path => "GET " + path));

    for (const [variation, reviewedURL, visited] of [
      ["wrong-hop", destination, [sourcePath, aliasPath]],
      ["alias-200", destination, [sourcePath, aliasPath]],
      ["second-hop", destination, [sourcePath, aliasPath, destinationPath]],
      ["unrelated", origin + "/unreviewed", [sourcePath]],
    ] as const) {
      const rejected = await run(variation, reviewedURL);
      expect(rejected.steps[1].error, variation).toContain("did not reach the reviewed destination");
      expect(rejected.steps[2].status, variation).toBe("skipped");
      expect(documents, variation).toEqual(visited.map(path => "GET " + path));
    }
  } finally { await close(app); }
});


test("clicks a verified self-link on Page C once and blocks an unreviewed reload or redirect", async ({ browser }) => {
  test.setTimeout(60_000);
  const startPath = "/start", middlePath = "/middle", textPath = "/textarea/single";
  const documents: string[] = [];
  let mode: "normal" | "cancel" | "scripted" | "redirect" = "normal";
  let pageVisits = 0;
  const app = createServer((request, response) => {
    if (request.url === "/favicon.ico") { response.writeHead(204).end(); return; }
    documents.push(request.method + " " + request.url);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === startPath) {
      response.end('<main><a id="middle" href="/middle">Open middle page</a></main>');
    } else if (request.url === middlePath) {
      response.end('<main><a id="text-page" href="/textarea/single">Open text page</a></main>');
    } else if (request.url === textPath) {
      const refreshed = ++pageVisits > 1;
      if (refreshed && mode === "redirect") {
        response.writeHead(302, { Location: "/otherwise" }).end();
        return;
      }
      const handler = mode === "cancel" ? ' onclick="event.preventDefault()"' :
        mode === "scripted" ? ' onclick="event.preventDefault(); location.reload()"' : "";
      response.end(`<main><h1>${refreshed ? "Reload completed" : "Text input"}</h1>
        <a id="current" href="${textPath}"${handler}>Textarea</a>
        <label for="text">Text area</label><textarea id="text"></textarea></main>`);
    } else response.writeHead(404).end();
  });
  const origin = await listen(app);
  const source = origin + startPath, middle = origin + middlePath, destination = origin + textPath;
  async function scanLink(url: string, label: string) {
    const { elements } = await scanPageElements(url, browser);
    const link = elements.find(element => element.type === "link" && element.description?.text === label);
    if (!link) throw new Error("Fixture link missing: " + label);
    return link;
  }
  try {
    const links = await Promise.all([scanLink(source, "Open middle page"), scanLink(middle, "Open text page"),
      scanLink(destination, "Textarea")]);
    const clickSteps = links.map((link, index): TestStep => ({
      id: ["first", "second", "self"][index],
      description: link.description!.text,
      action: { kind: "click", target: { by: "css", value: link.locator.selector } },
    }));
    const definition: TestDefinition = { schemaVersion: 1, id: "self-link", title: "Same-page Textarea link", version: 1,
      steps: [
        { id: "open", description: "Open starting page", action: { kind: "navigate", url: source } },
        ...clickSteps,
        { id: "heading", description: "Verify refreshed document", action: { kind: "assert-text",
          target: { by: "css", value: "body" }, expected: "Reload completed", match: "exact", provenance: "requirements" } },
      ],
    };
    const targets = new Map(clickSteps.map((step, index) => [step.id, links[index]]));
    async function run(nextMode: typeof mode) {
      pageVisits = documents.length = 0;
      mode = nextMode;
      return runDiscoveryFlow(definition, source, targets, browser, 4000, {
        transitions: [{ stepId: "first", source, destination: middle },
          { stepId: "second", source: middle, destination }],
        findSteps: new Set(["heading"]), headingSteps: new Set(["heading"]),
      });
    }
    const visited = [startPath, middlePath, textPath].map(path => "GET " + path);

    const passed = await run("normal");
    expect(passed.steps.map(step => step.status), JSON.stringify({ steps: passed.steps, documents })).toEqual(Array(5).fill("passed"));
    expect(documents).toEqual([...visited, "GET " + textPath]);

    const cancelled = await run("cancel");
    expect(cancelled.steps[3].status, JSON.stringify({ steps: cancelled.steps, documents })).toBe("passed");
    expect(cancelled.steps[4].status).toBe("assertion-failed");
    expect(documents).toEqual(visited);

    for (const variant of ["scripted", "redirect"] as const) {
      const rejected = await run(variant);
      expect(rejected.steps[3].error, variant).toMatch(/leave or reload/);
      expect(rejected.steps[4].status, variant).toBe("skipped");
      expect(documents, variant).toEqual(variant === "redirect" ? [...visited, "GET " + textPath] : visited);
    }
  } finally { await close(app); }
});

type TextareaMode = "normal" | "prefilled" | "mutate" | "replace";

async function textareaFixture() {
  const path = "/textarea/single";
  const requests: string[] = [];
  let mode: TextareaMode = "normal";
  let expected = "Test Text";
  const app = createServer(async (request, response) => {
    if (request.url === "/favicon.ico") { response.writeHead(204).end(); return; }
    requests.push(request.method + " " + request.url);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/start") {
      response.end('<main><a id="open-text" href="/textarea/single">Open text page</a></main>');
      return;
    }
    if (request.url !== path) { response.writeHead(404).end(); return; }
    let confirmed = false;
    if (request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const fields = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      confirmed = fields.get("text_area") === expected && fields.get("token") === "fixture-nonce" &&
        fields.get("submit") === "Submit";
    }
    const alter = mode === "replace"
      ? "const field = document.getElementById('message'); const replacement = field.cloneNode(); replacement.value = field.value; field.replaceWith(replacement);"
      : "document.getElementById('message').value = 'Changed by page';";
    response.end('<main><a id="self" href="' + path + '">Textarea</a>' +
      '<button id="alter" type="button" onclick="' + alter + '">Alter textarea</button>' +
      '<form method="post"><input name="token" type="hidden" value="fixture-nonce">' +
      '<label for="message">Text area</label><textarea id="message" name="text_area">' +
      (mode === "prefilled" ? "Test Text" : "") + '</textarea>' +
      '<input name="submit" type="submit" value="Submit"></form>' +
      (confirmed ? "<p>Test Text</p>" : "") + "</main>");
  });
  const origin = await listen(app);
  return {
    source: origin + "/start", destination: origin + path, path, requests,
    reset(next: TextareaMode = "normal", expectedValue = "Test Text") {
      mode = next;
      expected = expectedValue;
      requests.length = 0;
    },
    close: () => close(app),
  };
}

test("finds the submitted textarea text in authoring and verification after a reviewed page switch", async ({ page, browser, request }) => {
  test.setTimeout(60_000);
  const fixture = await textareaFixture();
  const root = await mkdtemp(join(tmpdir(), "discovery-textarea-replay-"));
  const review = await createReviewServer(root, browser, async () => { throw new Error("Unexpected model call"); });
  const reviewURL = await listen(review);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const click = (name: string) => button(name).click();
  async function via(endpoint: string, name: string) {
    const [response] = await Promise.all([page.waitForResponse(res => res.url() === reviewURL + "/api/" + endpoint), click(name)]);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  async function save(url: string, names: string[]) {
    const scan = await post(request, reviewURL, "discovery-elements/scan", { url });
    const selected = names.map(name => {
      const found = scan.elements.find((element: { description?: { text: string } }) => element.description?.text === name);
      if (!found) throw new Error("Missing fixture control: " + name);
      return { id: found.id, name };
    });
    await post(request, reviewURL, "discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0, selected });
  }
  try {
    await save(fixture.source, ["Open text page"]);
    await save(fixture.destination, ["Textarea", "Text area", "Submit"]);
    await page.goto(reviewURL);
    await click("Discovery");
    await click("Flows");
    await label("Flow page URL").fill(fixture.source);
    await click("Create/Edit Flows");
    await click("New Flow");
    await page.locator("#manual-flow-name").fill("Submit a practice textarea");
    await click("Add step");
    await label("Step 1 element").selectOption({ label: "Open text page (Link)" });
    await label("Step 1 interaction").selectOption("click");
    await click("Switch page");
    await label("Expected destination URL").fill(fixture.destination);
    await via("discovery-two-page/saveDraft", "Save flow");
    await click("Review destination");
    const reviewed = await via("discovery-two-page/capture", "Run and review");
    expect(reviewed.report.status).toBe("passed");

    for (const [index, name, interaction] of [[2, "Textarea (Link)", "click"], [3, "Text area (Text field)", "fill"], [4, "Submit (Button)", "click"]] as const) {
      await click("Add step");
      await label("Step " + index + " element").selectOption({ label: name });
      await label("Step " + index + " interaction").selectOption(interaction);
      if (interaction === "fill") await label("Step " + index + " value").fill("Test Text");
    }
    await click("Add step");
    await label("Step 5 element").selectOption({ label: "Visible page text" });
    await label("Step 5 expected text").fill("Test Text");

    const expectedRequests = ["GET /start", "GET " + fixture.path, "GET " + fixture.path, "POST " + fixture.path];
    fixture.reset();
    page.once("dialog", dialog => dialog.accept());
    const observed = await via("discovery-two-page/refine", "Refine search");
    expect(observed.status).toBe("observed");
    expect(observed.textObservation.entries).toEqual(expect.arrayContaining([expect.objectContaining({ text: "Test Text" })]));
    expect(fixture.requests).toEqual(expectedRequests);

    await via("discovery-two-page/saveDraft", "Save flow");
    fixture.reset();
    page.once("dialog", dialog => dialog.accept());
    const verified = await via("discovery-two-page/verify", "Verify with test run");
    expect(verified.steps.map((step: { status: string }) => step.status)).toEqual(Array(5).fill("passed"));
    expect(fixture.requests).toEqual(expectedRequests);
  } finally {
    await Promise.all([close(review), fixture.close()]);
    await rm(root, { recursive: true, force: true });
  }
});

test("allows authored textarea line breaks and rejects prefilled, changed, replaced and reloaded fields", async ({ browser }) => {
  test.setTimeout(60_000);
  const fixture = await textareaFixture();
  try {
    const scan = await scanPageElements(fixture.destination, browser);
    const targets = new Map<string, FlowTarget>();
    function target(id: string, text: string) {
      const element = scan.elements.find(item => item.description?.text === text);
      if (!element) throw Error("Fixture control missing: " + text);
      targets.set(id, element);
      return { by: "css" as const, value: element.locator.selector };
    }
    const field = target("fill", "Text area");
    const fill = (value = "Test Text"): TestStep => ({
      id: "fill", description: "Fill textarea", action: { kind: "fill", target: field, value },
    });
    const submit: TestStep = { id: "submit", description: "Submit textarea", action: {
      kind: "click", target: target("submit", "Submit"),
    } };
    const alter: TestStep = { id: "alter", description: "Change textarea after fill", action: {
      kind: "click", target: target("alter", "Alter textarea"),
    } };
    const reload: TestStep = { id: "reload", description: "Reload using self link", action: {
      kind: "click", target: target("reload", "Textarea"),
    } };
    const run = (steps: TestStep[]) => runDiscoveryFlow({
      schemaVersion: 1, id: "textarea-form", title: "Reviewed textarea value", version: 1,
      steps: [{ id: "open", description: "Open textarea page", action: { kind: "navigate", url: fixture.destination } }, ...steps, submit,
        { id: "find", description: "Find submitted text", action: { kind: "assert-text", target: { by: "css", value: "body" },
          expected: "Test Text", match: "exact", provenance: "requirements" } }],
    }, fixture.destination, targets, browser, 4000, { findSteps: new Set(["find"]) });

    fixture.reset("normal", "Test\r\nText");
    const multiline = await run([fill("Test\nText")]);
    expect(multiline.status).toBe("passed");
    expect(fixture.requests).toEqual(["GET " + fixture.path, "POST " + fixture.path]);

    for (const [mode, steps, visits] of [
      ["prefilled", [], 1],
      ["mutate", [fill(), alter], 1],
      ["replace", [fill(), alter], 1],
      ["prefilled", [fill(), reload], 2],
    ] as const) {
      fixture.reset(mode);
      const rejected = await run([...steps]);
      expect(rejected.steps.find(step => step.id === "submit")?.error, mode).toMatch(/leave or reload/);
      expect(rejected.steps.at(-1)?.status, mode).toBe("skipped");
      expect(fixture.requests, mode).toEqual(Array(visits).fill("GET " + fixture.path));
    }
  } finally { await fixture.close(); }
});

test("popup diagnostics after a native GET keep submitted values out of Verify, reports and History", async ({ browser, request }) => {
  const canary = "71839264";
  let popup = false, submissions = 0;
  const app = createServer((req, res) => {
    if (req.url?.includes("quantity=" + canary)) submissions++;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end('<form action="/form" method="get"><input type="number" name="quantity" value="' + canary +
      '"><button id="send">Submit</button></form><button id="next">Continue</button>' +
      (popup && req.url?.includes("?") ? '<script>next.onclick=()=>window.open("/preview")</script>' : ""));
  });
  const url = await listen(app) + "/form";
  const root = await mkdtemp(join(tmpdir(),"popup-history-"));
  const review = await createReviewServer(root, browser);
  const base = await listen(review);
  try {
    const scan = await post(request,base,"discovery-elements/scan",{url});
    const selected = ["Submit","Continue"].map(name => ({
      id:scan.elements.find((e: {description?: {text:string}}) => e.description?.text === name).id, name
    }));
    await post(request,base,"discovery-elements/save",{url,scanId:scan.scanId,expectedRevision:0,selected});
    const steps = selected.map(item => ({id:randomUUID(),elementId:item.id,action:"click"}));
    const testName = "Query privacy";
    const saved = await post(request,base,"manual-discovery-flows/save",{url,name:testName,expectedRevision:0,steps});
    const selection = {url,id:saved.flows[0].id,expectedRevision:saved.revision,expectedElementRevision:1};
    const verify = () => post(request,base,"manual-discovery-flows/verify",selection);
    const baseline = await verify();
    expect(baseline.status, JSON.stringify(baseline.steps)).toBe("passed");
    const {draftId} = await post(request,base,"saved-flow-tests/draft",{...selection,testName});
    const {id} = await post(request,base,"saved-flow-tests/approve",{draftId,testName,approvedStepIds:["initial-navigation",...steps.map(s=>s.id)]});
    popup = true;
    const failed = await verify();
    expect(failed.windowEvents).toContainEqual(expect.objectContaining({sourceUrl:url,stepId:steps[1].id}));
    expect(JSON.stringify(failed)).not.toContain(canary);
    const run = await post(request,base,"run",{id,baseURL:url});
    const reportUrl = base + "/api/runs/" + run.id + "/report.json";
    await expect.poll(async () => (await request.get(reportUrl)).status()).toBe(200);
    const report = await (await request.get(reportUrl)).json();
    expect(report.windowEvents).toContainEqual(expect.objectContaining({sourceUrl:url,stepId:steps[1].id}));
    expect(JSON.stringify(report)).not.toContain(canary);
    expect(await readFile(join(root,"run-results",run.id,"report.json"),"utf8")).not.toContain(canary);
    const history = await (await request.get(base + "/api/history")).text();
    expect(history).toContain(run.id);
    expect(history).not.toContain(canary);
    expect(submissions).toBeGreaterThanOrEqual(3);
  } finally {
    await Promise.all([close(review),close(app)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("pins an incidental GET query and a reviewed native POST to one exact request", async ({ browser }) => {
  test.setTimeout(90_000);
  const sourcePath = "/native-form", destinationPath = "/echo";
  const hits: string[] = [];
  const effects: string[] = [];
  let mode: "get" | "changed-query" | "post" | "changed-body" | "redirect" | "sensitive" = "get";
  const app = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.example");
    if (url.pathname === "/favicon.ico") { response.writeHead(204).end(); return; }
    if (url.pathname === "/continue") { effects.push("continued"); response.writeHead(204).end(); return; }
    hits.push(request.method + " " + request.url);
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (url.pathname === sourcePath && url.search) {
      response.end('<main><h1>Number received</h1><button id="continue" onclick="fetch(\'/continue\')">Continue</button></main>');
    } else if (url.pathname === destinationPath && request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("notes");
      if (mode === "redirect") response.writeHead(303, { Location: "/unknown" }).end();
      else response.end(input === "TLQA notes" ? "<main><h1>Echo received</h1></main>" : "<main><h1>Wrong form value</h1></main>");
    } else if (url.pathname === sourcePath) {
      const get = mode === "get" || mode === "changed-query";
      response.end(`<!doctype html><main><form action="${get ? sourcePath : destinationPath}" method="${get ? "get" : "post"}">
        <label for="number">Quantity</label><input id="number" type="number" name="number" value="1">
        <label for="notes">Notes</label><textarea id="notes" name="notes" ${get ? "disabled" : ""}></textarea>
        ${mode === "sensitive" ? '<input type="password" name="password">' : ""}
        <button id="submit" ${mode === "changed-query" ? 'onclick="document.getElementById(\'number\').value=9"' :
          mode === "changed-body" ? 'onclick="document.getElementById(\'notes\').value=\'changed\'"' : ""}>Submit form</button>
        </form><button id="continue" onclick="fetch('/continue')">Continue</button></main>`);
    } else response.writeHead(404).end();
  });
  const origin = await listen(app), source = origin + sourcePath, destination = origin + destinationPath;
  try {
    const scan = await scanPageElements(source, browser);
    const labels = ["Quantity", "Notes", "Submit form", "Continue"];
    const [number, notes, submit, next] = labels.map(name => {
      const control = scan.elements.find(item => item.description?.text === name);
      if (!control) throw new Error("Missing fixture control " + name);
      return control;
    });
    const target = (element: typeof submit) => ({ by: "css" as const, value: element.locator.selector });
    const open: TestStep = { id: "open", description: "Open the form", action: { kind: "navigate", url: source } };
    const fill: TestStep = { id: "fill", description: "Enter practice value",
      action: { kind: "fill", target: target(number), value: "42" } };
    const echoFill: TestStep = { ...fill, action: { kind: "fill", target: target(notes), value: "TLQA notes" } };
    const send: TestStep = { id: "submit", description: "Submit the form", action: { kind: "click", target: target(submit) } };
    const find = (expected: string): TestStep => ({ id: "find", description: "Find the result", action: {
      kind: "assert-text", target: { by: "css", value: "body" }, expected, match: "exact", provenance: "requirements",
    } });
    const advance: TestStep = { id: "continue", description: "Use the new document", action: { kind: "click", target: target(next) } };
    const execute = (selected: typeof mode, reviewed = false, expectedDestination = destination) => {
      mode = selected;
      hits.length = effects.length = 0;
      const get = selected === "get" || selected === "changed-query";
      const definition: TestDefinition = { schemaVersion: 1, id: "native-document", title: "Native form document", version: 1,
        steps: [open, get ? fill : echoFill, send, find(get ? "Number received" : "Echo received"), ...(get ? [advance] : [])] };
      const targets = new Map<string, FlowTarget>([["fill", get ? number : notes], ["submit", submit], ["continue", next]]);
      return runDiscoveryFlow(definition, source, targets, browser, 4000, {
        findSteps: new Set(["find"]), headingSteps: new Set(["find"]),
        ...(reviewed && { transitions: [{ stepId: "submit", source, destination: expectedDestination }] }),
      });
    };

    const get = await execute("get");
    expect(get.steps.map(step => step.status)).toEqual(Array(5).fill("passed"));
    expect(hits).toEqual(["GET " + sourcePath, "GET " + sourcePath + "?number=42"]);
    expect(effects).toEqual(["continued"]);
    for (const [selected, reviewed, wrong] of [
      ["changed-query", false, false], ["post", false, false], ["post", true, true],
      ["changed-body", true, false], ["redirect", true, false], ["sensitive", true, false],
    ] as const) {
      const denied = await execute(selected, reviewed, wrong ? origin + "/unknown" : destination);
      expect(denied.status, selected).toBe("execution-error");
      expect(denied.steps[3].status, selected).toBe("skipped");
      expect(hits, selected).toEqual(["GET " + sourcePath, ...(selected === "redirect" ? ["POST " + destinationPath] : [])]);
      expect(effects, selected).toEqual([]);
    }
    const postResult = await execute("post", true);
    expect(postResult.steps.map(step => step.status)).toEqual(Array(4).fill("passed"));
    expect(postResult.steps[2].transition?.actualUrl).toBe(destination);
    expect(hits).toEqual(["GET " + sourcePath, "POST " + destinationPath]);
  } finally { await close(app); }
});


test("reviews an exact native link handled in the same document and rejects an unexpected route", async ({ browser }) => {
  const hits: string[] = [];
  let unexpected = false;
  const server = createServer((request, response) => {
    if (request.url === "/favicon.ico") { response.writeHead(204).end(); return; }
    hits.push(request.url ?? "");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><main><a id="open" href="/forms">Open Forms</a><h1>Start</h1>
      <script>document.querySelector('#open').addEventListener('click', (event) => {
        event.preventDefault();
        ${unexpected ? "history.pushState({}, '', '/other');" : ""}
        history.pushState({}, '', '/forms');
        document.querySelector('h1').textContent = 'Forms restored';
      });</script></main>`);
  });
  const origin = await listen(server), source = origin + "/start", destination = origin + "/forms";
  try {
    const scan = await scanPageElements(source, browser);
    const open = scan.elements.find(element => element.description?.text === "Open Forms")!;
    const definition: TestDefinition = { schemaVersion: 1, id: "reviewed-router", title: "Review a client route", version: 1, steps: [
      { id: "initial", description: "Open the initial page", action: { kind: "navigate", url: source } },
      { id: "open", description: "Use the reviewed link", action: { kind: "click", target: { by: "css", value: open.locator.selector } } },
      { id: "check", description: "Find the destination outcome", action: {
        kind: "assert-text", target: { by: "css", value: "body" }, expected: "Forms restored", match: "exact", provenance: "requirements",
      } },
    ] };
    const run = (reviewed: boolean) => {
      hits.length = 0;
      return runDiscoveryFlow(definition, source, new Map([["open", open]]), browser, 4000, {
        findSteps: new Set(["check"]), headingSteps: new Set(["check"]),
        ...(reviewed && { transitions: [{ stepId: "open", source, destination }] }),
      });
    };
    const allowed = await run(true);
    expect(allowed.steps.map(step => step.status)).toEqual(["passed", "passed", "passed"]);
    expect(allowed.steps[1].transition?.actualUrl).toBe(destination);
    expect(hits).toEqual(["/start"]);
    expect((await run(false)).steps[2].status).toBe("skipped");
    expect(hits).toEqual(["/start"]);
    unexpected = true;
    const rejected = await run(true);
    expect(rejected.steps[1].status).toBe("execution-error");
    expect(rejected.steps[2].status).toBe("skipped");
    expect(hits).toEqual(["/start"]);
  } finally { await close(server); }
});

test("reviews a real document click on a page that requests speculative navigation", async ({ browser }) => {
  const requests: { path: string; speculative: boolean }[] = [];
  const app = createServer((request, response) => {
    const path = request.url ?? "";
    if (path === "/favicon.ico") { response.writeHead(204).end(); return; }
    requests.push({ path, speculative: !!request.headers["sec-purpose"] });
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(path === "/details" ? "<h1>Reviewed details</h1>" : `<!doctype html>
      <script type="speculationrules">{"prefetch":[{"source":"list","urls":["/details"],"eagerness":"immediate"}]}</script>
      <style>#open:not([data-ready]) { pointer-events: none; }</style>
      <main><a id="open" href="/details">Open details</a></main>
      <script>setTimeout(() => document.querySelector("#open").dataset.ready = "true", 600);</script>`);
  });
  const origin = await listen(app), source = origin + "/start", destination = origin + "/details";
  try {
    const scan = await scanPageElements(source, browser);
    const link = scan.elements.find(element => element.description?.text === "Open details")!;
    expect(link.identityFingerprint).toBeTruthy();
    const definition: TestDefinition = {
      schemaVersion: 1, id: "speculative-link", title: "Review details", version: 1, sourceUrl: source,
      steps: [
        { id: "open", description: "Open the source", action: { kind: "navigate", url: source } },
        { id: "click", description: "Use the reviewed link", action: { kind: "click", target: { by: "css", value: link.locator.selector } } },
        { id: "find", description: "Check the destination", action: {
          kind: "assert-text", target: { by: "css", value: "body" }, expected: "Reviewed details", match: "exact", provenance: "requirements",
        } },
      ],
    };
    requests.length = 0;
    const report = await runDiscoveryFlow(definition, source, new Map([["click", link]]), browser, 5000, {
      transitions: [{ stepId: "click", source, destination }], findSteps: new Set(["find"]), headingSteps: new Set(["find"]),
    });
    expect(report.steps.map(step => step.status), JSON.stringify({ steps: report.steps, requests })).toEqual(["passed", "passed", "passed"]);
    expect(report.steps[1].transition?.actualUrl).toBe(destination);
    expect(requests).toEqual([{ path: "/start", speculative: false }, { path: "/details", speculative: false }]);
  } finally { await close(app); }
});

test("identifies a uniquely captioned native select and uses an obscured input’s own label", async ({ browser }) => {
  const states: string[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/state/")) {
      states.push(request.url);
      response.writeHead(204).end();
      return;
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><main>
      <style>label { display:inline-block; position:relative; width:85px; height:30px; }
      label input { position:absolute; opacity:0; } label span { position:absolute; inset:0; }</style>
      <div>Order by<select onchange="fetch('/state/'+this.value)"><option>Default</option><option value="descending">High to low</option></select></div>
      <div>Duplicate<label>One<input type="text"></label><select><option>Default</option></select></div>
      <div>Repeated<select><option>Default</option></select></div>
      <div>Repeated<select><option>Default</option></select></div>
      <label><input type="checkbox" onchange="fetch('/state/'+this.checked)"><span>Apple</span></label>
      <div><input type="radio" name="choice" value="one"><label for="">First choice</label></div>
      <div><input type="radio" name="choice" value="two"><label for="">Second choice</label></div>
      </main>`);
  });
  const url = await listen(server) + "/";
  try {
    const scan = await scanPageElements(url, browser);
    const sorter = scan.elements.find(element => element.description?.text === "Order by")!;
    const apple = scan.elements.find(element => element.description?.text === "Apple")!;
    expect(sorter.description?.source).toBe("Nearby text");
    expect(sorter.identityFingerprint).toBeTruthy();
    expect(apple.identityFingerprint).toBeTruthy();
    const radios = scan.elements.filter(element => element.type === "radio");
    expect(radios.map(element => element.description?.text)).toEqual(["First choice", "Second choice"]);
    expect(new Set(radios.map(element => element.identityFingerprint)).size).toBe(2);
    const repeated = scan.elements.filter(element => element.description?.text === "Repeated");
    expect(repeated).toHaveLength(2);
    expect(repeated.every(element => !element.identityFingerprint)).toBe(true);
    const target = (control: typeof apple) => ({ by: "css" as const, value: control.locator.selector });
    const steps: TestStep[] = [
      { id: "start", description: "Open controls", action: { kind: "navigate", url } },
      { id: "sort", description: "Order high to low", action: { kind: "select-option", target: target(sorter), value: "High to low" } },
      ...(["check", "check", "uncheck"] as const).map((kind, index): TestStep => ({
        id: "apple-" + index, description: "Set the Apple checkbox", action: { kind, target: target(apple) },
      })),
    ];
    const targets = new Map<string, FlowTarget>([["sort", sorter], ...steps.slice(2).map(step => [step.id, apple] as const)]);
    const report = await runDiscoveryFlow({ schemaVersion: 1, id: "styled-controls", title: "Use styled controls", version: 1, steps },
      url, targets, browser, 4000);
    expect(report.steps.map(step => step.status)).toEqual(Array(5).fill("passed"));
    expect(states).toEqual(["/state/descending", "/state/true", "/state/false"]);
  } finally { await close(server); }
});


test("waits for a reviewed replacement only when the preceding step explicitly allows readiness time", async ({ browser }) => {
  let replacement = true;
  const effects: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.example");
    if (url.pathname === "/record") { effects.push(url.searchParams.get("label") ?? ""); response.writeHead(204).end(); return; }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><main><button id="enable" onclick="setTimeout(() => {
      ${replacement ? "document.querySelector('#target').placeholder = 'Ready to edit';" : ""}
    }, 400)">Enable editing</button>
    <input id="target" placeholder="Not ready" oninput="fetch('/record?label='+encodeURIComponent(this.placeholder))">
    ${url.pathname === "/ready" ? "<script>document.querySelector('#target').placeholder = 'Ready to edit';</script>" : ""}
    </main>`);
  });
  const origin = await listen(server), source = origin + "/start", ready = origin + "/ready";
  try {
    const initial = await scanPageElements(source, browser);
    const readyScan = await scanPageElements(ready, browser);
    const button = initial.elements.find(element => element.description?.text === "Enable editing")!;
    const target = readyScan.elements.find(element => element.description?.text === "Ready to edit")!;
    expect(target.identityFingerprint).toBeTruthy();
    const definition: TestDefinition = { schemaVersion: 1, id: "delayed-identity", title: "Wait for reviewed target", version: 1, steps: [
      { id: "open", description: "Open the initial page", action: { kind: "navigate", url: source } },
      { id: "enable", description: "Enable the new state", action: { kind: "click", target: { by: "css", value: button.locator.selector } } },
      { id: "fill", description: "Type in the reviewed target",
        action: { kind: "fill", target: { by: "css", value: target.locator.selector }, value: "TLQA replacement" } },
    ] };
    const targets = new Map<string, FlowTarget>([["enable", button], ["fill", { ...target, targetSourceUrl: ready }]]);
    const noReadiness = await runDiscoveryFlow(definition, source, targets, browser, 3000);
    expect(noReadiness.steps[2].status).toBe("execution-error");
    expect(effects).toEqual([]);
    const configured = { readinessWaits: new Map([["fill", 1600]]) };
    const observed = await runDiscoveryFlow(definition, source, targets, browser, 3000, configured);
    expect(observed.steps.map(step => step.status)).toEqual(["passed", "passed", "passed"]);
    expect(effects).toEqual(["Ready to edit"]);
    replacement = false;
    effects.length = 0;
    const denied = await runDiscoveryFlow(definition, source, targets, browser, 3000, configured);
    expect(denied.steps[2].error).toMatch(/identity could not be confirmed/);
    expect(effects).toEqual([]);
  } finally { await close(server); }
});


test("reports pointer interception and stops while the overlay still covers the saved button", async ({ browser }) => {
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><main><h1>Overlay practice</h1>
      <div style="position:relative;width:160px;height:40px">
      <button id="submit" style="width:160px;height:40px" onclick="this.textContent='Order submitted'">Submit practise order</button>
      <button id="dismiss" style="position:absolute;inset:0" onclick="this.setAttribute('data-clicked','true')">Dismiss overlay</button>
      </div></main>`);
  });
  const url = await listen(server) + "/";
  try {
    const scan = await scanPageElements(url, browser);
    const dismiss = scan.elements.find(element => element.description?.text === "Dismiss overlay")!;
    const submit = scan.elements.find(element => element.description?.text === "Submit practise order")!;
    const steps: TestStep[] = [
      { id: "start", description: "Open overlay", action: { kind: "navigate", url } },
      ...[dismiss, submit].map((element, index): TestStep => ({
        id: index ? "submit" : "dismiss", description: "Click a saved control",
        action: { kind: "click", target: { by: "css", value: element.locator.selector } },
      })),
      { id: "check", description: "Verify the outcome", action: {
        kind: "assert-text", target: { by: "css", value: "body" }, expected: "Order submitted", match: "exact", provenance: "requirements",
      } },
    ];
    const report = await runDiscoveryFlow({ schemaVersion: 1, id: "covered-target", title: "Check for an overlay", version: 1, steps },
      url, new Map<string, FlowTarget>([["dismiss", dismiss], ["submit", { ...submit, timeoutMs: 1500 }]]), browser, 4000,
      { findSteps: new Set(["check"]) });
    expect(report.steps.map(step => step.status)).toEqual(["passed", "passed", "execution-error", "skipped"]);
    expect(report.steps[2].error).toMatch(/another element is covering this target/i);
  } finally { await close(server); }
});

for (const captionSource of ["heading", "tab"] as const) test("an unlabelled select uses a unique local " + captionSource, async ({ browser }) => {
  const effects: string[] = [];
  let variant: "ordinary" | "changed" | "ambiguous" | "disabled" = "ordinary";
  const app = createServer((request, response) => {
    if (request.url?.startsWith("/selected/")) { effects.push(request.url); response.writeHead(204).end(); return; }
    const select = `<p><select ${variant === "disabled" ? "disabled" : ""} onchange="fetch(\'/selected/\'+this.value)">
      <option>Choose</option><option value="ca">Canada</option></select></p>`;
    const caption = variant === "changed" ? "Choose destination" : "Select Country";
    const section = captionSource === "heading" ? `<div><h3>${caption}</h3><div>${select}</div></div>` : `<div>
      <ul><li role="tab" aria-controls="country-picker">${caption}</li></ul>
      <div><h3 hidden role="tab" aria-controls="country-picker">${caption}</h3>
        <div aria-labelledby="country-picker">${select}</div></div></div>`;
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><main>${section}${variant === "ambiguous" ? section : ""}</main>`);
  });
  const url = await listen(app) + "/";
  try {
    const scan = await scanPageElements(url, browser);
    const original = scan.elements.find(element => element.description?.text === "Select Country")!;
    expect(original.description?.source).toBe("Nearby text");
    expect(original.identityFingerprint).toBeTruthy();
    const definition: TestDefinition = { schemaVersion: 1, id: "choose-country", title: "Select country", version: 1, sourceUrl: url, steps: [
      { id: "open", description: "Open the reviewed page", action: { kind: "navigate", url } },
      { id: "select", description: "Select Canada", action: { kind: "select-option", target: { by: "css", value: original.locator.selector }, value: "Canada" } },
    ] };
    const targets = new Map([["select", { ...original, timeoutMs: 1000 }]]);
    expect((await runDiscoveryFlow(definition, url, targets, browser)).status).toBe("passed");
    expect(effects).toEqual(["/selected/ca"]);
    for (const change of ["changed", "ambiguous", "disabled"] as const) {
      variant = change;
      expect((await runDiscoveryFlow(definition, url, targets, browser)).steps[1].status).toBe("execution-error");
    }
    expect(effects).toEqual(["/selected/ca"]);
  } finally { await close(app); }
});

test("an explicit opening timeout gives asynchronous setup time without retrying clicks", async ({ browser }) => {
  const effects: string[] = [];
  const app = createServer(async (request, response) => {
    if (request.url === "/hydrate.js") {
      await delay(400);
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      response.end(`document.querySelector("#dismiss").onclick = () => {
        fetch("/dismissed"); document.querySelector("#cover").remove();
      }; document.querySelector("#submit").onclick = () => {
        fetch("/submitted"); document.querySelector("output").textContent = "Order submitted"; };`);
      return;
    }
    if (request.url === "/dismissed" || request.url === "/submitted") { effects.push(request.url); response.writeHead(204).end(); return; }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(`<!doctype html><script async src="/hydrate.js"></script><main>
      <div id="cover"><button id="dismiss">Dismiss banner</button></div>
      <button id="submit">Submit Order</button><output></output></main>`);
  });
  const url = await listen(app) + "/";
  try {
    const scan = await scanPageElements(url, browser);
    const buttons = ["Dismiss banner", "Submit Order"].map(name => scan.elements.find(element => element.description?.text === name)!);
    const definition: TestDefinition = { schemaVersion: 1, id: "settle-first-action", title: "Run the order exercise", version: 1, sourceUrl: url, steps: [
      { id: "open", description: "Open the reviewed page", action: { kind: "navigate", url } },
      ...buttons.map((target, index): TestStep => ({ id: "click" + index, description: "Click " + target.description!.text,
        action: { kind: "click", target: { by: "css", value: target.locator.selector } } })),
      { id: "outcome", description: "Verify the order result", action: { kind: "assert-text", target: { by: "css", value: "body" },
        expected: "Order submitted", match: "exact", provenance: "requirements" } },
    ] };
    const targets = new Map(buttons.map((target, index) => ["click" + index, { ...target, ...(index === 0 && { timeoutMs: 3000 }) }]));
    const report = await runDiscoveryFlow(definition, url, targets, browser, undefined, { findSteps: new Set(["outcome"]) });
    expect(report.steps.map(step => step.status)).toEqual(["passed", "passed", "passed", "passed"]);
    expect(effects).toEqual(["/dismissed", "/submitted"]);
  } finally { await close(app); }
});

test("a reviewed catalogue link survives one transient document failure without a second click", async ({ browser }) => {
  let failure = 502, hits = 0, clicks = 0, retryAfter = false, persistent = false;
  const server = createServer((req, res) => {
    if (req.url === "/category") {
      res.setHeader("Content-Type", "text/html");
      res.end('<a href="/book" onclick="navigator.sendBeacon(\'/clicked\')">Sharp Objects</a>');
    } else if (req.url === "/clicked") { clicks++; res.writeHead(204).end(); }
    else if (req.url === "/book") {
      hits++;
      if (hits === 1 || persistent) {
        if (failure === 0) { req.socket.destroy(); return; }
        if (retryAfter) res.setHeader("Retry-After", "60");
        res.writeHead(failure).end("Temporarily unavailable");
      } else res.end("<h1>Book details</h1>");
    } else res.writeHead(404).end();
  });
  const base = await listen(server), source = base + "/category", destination = base + "/book";
  try {
    const scan = await scanPageElements(source, browser);
    const link = scan.elements.find(el => el.description?.text === "Sharp Objects")!;
    const definition: TestDefinition = { schemaVersion: 1, id: "book-link", title: "Open a book", version: 1, steps: [
      { id: "start", description: "Open catalogue", action: { kind: "navigate", url: source } },
      { id: "open", description: "Open book", action: { kind: "click", target: { by: "css", value: link.locator.selector } } },
      { id: "check", description: "Check book", action: { kind: "assert-text", target: { by: "css", value: "body" },
        expected: "Book details", match: "exact", provenance: "requirements" } },
    ] };
    for (const scenario of [
      { status: 502, requests: 2, passed: true }, { status: 0, requests: 2, passed: true },
      { status: 404, requests: 1 }, { status: 502, requests: 1, retryAfter: true },
      { status: 504, requests: 2, persistent: true },
    ]) {
      failure = scenario.status; hits = clicks = 0;
      retryAfter = !!scenario.retryAfter;
      persistent = !!scenario.persistent;
      const report = await runDiscoveryFlow(definition, source, new Map([["open", link]]), browser, 3000, {
        transitions: [{ stepId: "open", source, destination }], findSteps: new Set(["check"]), headingSteps: new Set(["check"]),
      });
      if (scenario.passed) {
        expect(report.status, JSON.stringify(report.steps[1])).toBe("passed");
        expect(report.steps[1].transition?.actualUrl).toBe(destination);
      } else {
        expect(report.steps[1].error).toContain("HTTP " + scenario.status);
        expect(report.steps[2].status).toBe("skipped");
      }
      expect(hits).toBe(scenario.requests);
      expect(clicks).toBe(1);
    }
  } finally { await close(server); }
});

test("opening a Discovery page has its own deadline before the first authored step", async ({ browser }) => {
  test.setTimeout(50_000);
  let stall = false;
  const server = createServer(async (req, res) => {
    if (req.url !== "/start") { res.writeHead(404).end(); return; }
    if (stall) return;
    await delay(650);
    res.end("<h1>Ready</h1>");
  });
  const source = await listen(server) + "/start";
  const definition: TestDefinition = { schemaVersion: 1, id: "slow-start", title: "Slow page", version: 1, steps: [
    { id: "start", description: "Open page", action: { kind: "navigate", url: source } },
    { id: "ready", description: "Find heading", action: { kind: "assert-text", target: { by: "css", value: "body" },
      expected: "Ready", match: "exact", provenance: "requirements" } },
  ] };
  const run = () => runDiscoveryFlow(definition, source, new Map(), browser, 300, {
    findSteps: new Set(["ready"]), headingSteps: new Set(["ready"]),
  });
  try {
    expect((await run()).status).toBe("passed");
    stall = true;
    const stalled = await run();
    expect(stalled.steps[0].error).toContain(source);
    expect(stalled.steps[0].error).toMatch(/30 seconds.*before step 1/);
    expect(stalled.steps[1].status).toBe("skipped");
    expect(stalled.durationMs).toBeLessThan(35_000);
  } finally { await close(server); }
});

test("table pagination retains its reviewed table identity when page size changes the button position", async ({browser}) => {
  let duplicate = false;
  let deferSelect = false;
  const delayedSelect = `<script>
    const control = document.querySelector("select");
    const label = control.parentNode;
    control.remove();
    setTimeout(() => label.append(control), 700);
  </script>`;
  const app = createServer((_req,res) => res.end('<table id="rows"><tr><td>Record</td></tr></table>' +
    '<label>Page size<select onchange="document.getElementById(\'second\').remove();document.body.append(...Array.from({length:2000},()=>document.createElement(\'span\')))"><option>10</option><option>25</option></select></label>' +
    '<nav><button id="second">2</button><button aria-controls="rows" aria-label="Next" onclick="document.title=\'next\'">›</button>' +
    (duplicate ? '<button aria-controls="rows" aria-label="Next">›</button>' : '') + '</nav>' + (deferSelect ? delayedSelect : '')));
  const url = await listen(app) + "/";
  try {
    const scan = await scanPageElements(url,browser);
    const size = scan.elements.find(e => e.type === "dropdown")!;
    const next = scan.elements.find(e => e.locator.selector.startsWith("button[aria-controls"))!;
    expect(next.identityFingerprint).toBeTruthy();
    const definition: TestDefinition = {schemaVersion:1,id:"table-page",version:1,title:"Next table page",steps:[
      {id:"open",description:"Open table",action:{kind:"navigate",url}},
      {id:"size",description:"Change size",action:{kind:"select-option",target:{by:"css",value:size.locator.selector},value:"25"}},
      {id:"next",description:"Next page",action:{kind:"click",target:{by:"css",value:next.locator.selector}}}
    ]};
    deferSelect = true;
    const targets = new Map([["size",size],["next",next]]);
    expect((await runDiscoveryFlow(definition,url,targets,browser)).status).toBe("passed");
    duplicate = true;
    expect((await runDiscoveryFlow(definition,url,targets,browser)).steps[2].status).toBe("execution-error");
  } finally { await close(app); }
});
