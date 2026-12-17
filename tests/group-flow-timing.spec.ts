import {openDiscoverySuite} from "./open-discovery-suite.js";
import { expect, test } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing listener");
  return "http://127.0.0.1:" + address.port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

test("reusable step timing survives nesting, Verify, and immutable approved suite execution #320", async ({ page, browser, request }) => {
  test.setTimeout(110_000);
  const root = await mkdtemp(join(tmpdir(), "group-flow-timing-"));
  const requests: string[] = [];
  let variant = "normal";
  const fixture = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    requests.push(req.method + " " + req.url);
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/") {
      res.end('<form method="get" action="' + (variant === "changed-action" ? "/unexpected" : "/search") +
        '"><label for="q">Search terms</label><input id="q" name="q"><input type="submit" value="Search"></form>');
    } else if (req.url === "/search?q=Health+Book" && variant === "redirect") {
      res.writeHead(302, { location: "/unexpected" }).end();
    } else if (req.url === "/search?q=Health+Book") {
      const respond = setTimeout(() => res.end(`<h1>Matching books</h1><script>
        sessionStorage.setItem("book", new URLSearchParams(location.search).get("q"));
        setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<a id="book" href="/book">Health Book</a>'), 1550);
      </script>`), 5950);
      res.once("close", () => clearTimeout(respond));
    } else if (req.url === "/search") {
      res.end('<a id="book" href="/book">Health Book</a>');
    } else if (req.url === "/book") {
      res.end(`<button id="add">Add book</button><output></output><script>
        document.getElementById("add").onclick = async () => {
          const response = await fetch("/add/" + encodeURIComponent(sessionStorage.getItem("book")), { method:"POST" });
          if (response.ok) document.querySelector("output").textContent = "Basket contains Health Book";
        };
      </script>`);
    } else if (req.method === "POST" && req.url === "/add/Health%20Book") {
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end("Unexpected request");
    }
  });
  const site = await listen(fixture), home = site + "/", results = site + "/search", book = site + "/book";
  const server = await createReviewServer(root, browser);
  const app = await listen(server);
  const post = async (path: string, data: object) => {
    const response = await request.post(app + "/api/" + path, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const gf = (id: string) => page.locator("#gf-" + id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const add = async (url: string, target: string, value?: string, timeoutMs?: number) => {
    await gf("step-editor").locator("summary").click();
    await gf("page").selectOption(url);
    await gf("element").selectOption({ label: target });
    if (value !== undefined) await gf("value").fill(value);
    if (timeoutMs !== undefined) {
      const timing = gf("pending-timing");
      await timing.getByRole("button", { name: /^Timing for step/ }).click();
      const timeout = timing.getByLabel(/^Step \d+ timeout$/);
      await timeout.selectOption(String(timeoutMs));
      await gf("action").selectOption("clear");
      await expect(timeout).toHaveValue(String(timeoutMs));
      await gf("action").selectOption("fill");
      await expect(timeout).toHaveValue(String(timeoutMs));
    }
    await gf("add-step").click();
  };
  const insert = async (id: string) => {
    await gf("add-flow").click();
    await gf("source").selectOption(id);
  };
  const save = async (name: string) => {
    await gf("name").fill(name);
    await gf("save").click();
    await expect(gf("status")).toContainText("Flow saved.");
    return gf("flow").inputValue();
  };

  try {
    const group = await post("discovery-url-groups/save", {
      expectedRevision: 0, name: "Fixture books", pages: [home, results, book].map(url => ({ url })),
    });
    const ids = new Map<string, string>();
    for (const url of [home, results, book]) {
      const scan = await post("discovery-elements/scan", { url });
      const selected = scan.elements.filter((element: { description?: { text: string } }) =>
        ["Search terms", "Search", "Health Book", "Add book"].includes(element.description?.text ?? ""),
      ).map((element: { id: string; description: { text: string } }) => ({ id: element.id, name: element.description.text }));
      expect(selected).toHaveLength(url === home ? 2 : 1);
      for (const item of selected) ids.set(item.name, item.id);
      await post("discovery-elements/save", { url, scanId: scan.scanId, expectedRevision: 0, confirmNew: true, selected });
    }
    await post("manual-discovery-flows/save", {
      url: home, expectedRevision: 0, name: "Ordinary search",
      steps: [
        { id: crypto.randomUUID(), elementId: ids.get("Search terms"), action: "fill", value: "Health Book" },
        { id: crypto.randomUUID(), elementId: ids.get("Search"), action: "click" },
      ],
    });
    await page.goto(app);
    await button("Discovery").click();
    await openDiscoverySuite(page,group.savedGroupId);
    await button("Flows").click();
    await page.getByLabel("Flow page URL", { exact: true }).fill(home);
    await button("Create/Edit Flows").click();
    await page.getByLabel("Saved flow", { exact: true }).selectOption({ label: "Ordinary search" });
    await button("Expand all").click();
    await button("Timing for step 2").click();
    const ordinaryChoices = await page.getByLabel("Step 2 timeout", { exact: true }).locator("option").evaluateAll(
      options => options.map(option => ({ value: (option as HTMLOptionElement).value, label: option.textContent })),
    );
    expect(ordinaryChoices.map(option => option.value)).toEqual(["", "1000", "3000", "5000", "10000", "15000"]);
    await button("Saved suite flows").click();
    await expect(gf("group")).toHaveValue(group.savedGroupId);
    await add(home, "Search terms", "Health Book", 10000);
    await add(home, "Search");
    await gf("arrival").selectOption(results);
    const searchStep = gf("steps").locator(":scope > li").nth(1);
    await searchStep.locator(":scope > details > summary").first().click();
    const timingToggle = searchStep.getByRole("button", { name: "Timing for step 2", exact: true });
    await expect(timingToggle).toBeVisible({ timeout: 2400 }); // Fails on the original candidate.
    await timingToggle.click();
    const timeout = searchStep.getByLabel("Step 2 timeout", { exact: true });
    const nextWait = searchStep.getByLabel("Maximum wait after step 2");
    expect(await timeout.locator("option").evaluateAll(
      options => options.map(option => ({ value: (option as HTMLOptionElement).value, label: option.textContent })),
    )).toEqual(ordinaryChoices);
    await expect(timeout).toHaveValue("");
    await expect(nextWait).toHaveValue("");
    const searchId = await save("Search books");
    const scope = { groupId: group.savedGroupId, suiteId: await gf("suite").inputValue() || null };
    const snapshot = () => post("components/list", scope);
    requests.length = 0;
    const stored = await snapshot();
    const search = stored.flows.find((flow: { id: string }) => flow.id === searchId);
    expect(search.versions[search.head - 1].nodes[0].step.timeoutMs).toBe(10000);
    const defaultRun = await post("components/verify", { ...scope, id: searchId, expectedRevision: (await snapshot()).revision });
    expect(defaultRun.steps[1]).toMatchObject({ status: "failed", transition: { timeoutMs: 5000 } });
    expect(requests).toEqual(["GET /", "GET /search?q=Health+Book"]);

    await searchStep.locator(":scope > details > summary").first().click();
    await timingToggle.click();
    await timeout.selectOption("15000");
    await nextWait.selectOption("3000");
    expect(await save("Search books")).toBe(searchId);
    await gf("flow").selectOption("");
    await gf("flow").selectOption(searchId);
    await searchStep.locator(":scope > details > summary").first().click();
    await timingToggle.click();
    await expect(timeout).toHaveValue("15000");
    await expect(nextWait).toHaveValue("3000");
    await searchStep.screenshot({ path: test.info().outputPath("reusable-search-timing.png") });

    await gf("flow").selectOption("");
    await insert(searchId);
    const innerId = await save("Search component");
    await gf("flow").selectOption("");
    await insert(innerId);
    await add(results, "Health Book");
    await add(book, "Add book");
    await add(book, "Visible page text", "Basket contains Health Book");
    const composedId = await save("Find and add Health Book");
    const selection = async () => ({ ...scope, id: composedId, expectedRevision: (await snapshot()).revision });
    const verify = async () => { requests.length = 0; return post("components/verify", await selection()); };
    const expectedRequests = ["GET /", "GET /search?q=Health+Book", "GET /book", "POST /add/Health%20Book"];

    const verified = await verify();
    expect(verified.status, JSON.stringify(verified)).toBe("passed");
    expect(verified.steps[1].transition).toMatchObject({ expectedUrl: results, actualUrl: results, timeoutMs: 15000 });
    expect(verified.paths[verified.steps[1].id]).toHaveLength(3);
    expect(requests).toEqual(expectedRequests);

    const draft = await post("components/draft", await selection());
    const approved = await post("saved-flow-tests/approve", {
      draftId: draft.draftId, testName: "Approved timed books",
      approvedStepIds: draft.definition.steps.map((step: { id: string }) => step.id),
    });
    const catalogue = await request.get(app + "/api/test-suites").then(response => response.json());
    const executionSuite = catalogue.suites.find((suite: { tests: { id: string }[] }) =>
      suite.tests.some(item => item.id === approved.id),
    );
    expect(executionSuite).toBeDefined();
    const runSuite = async () => {
      requests.length = 0;
      const run = await post("suites", { ids: [approved.id], baseURL: home, timeoutMs: 5000, testSuiteId: executionSuite.id });
      const read = () => request.get(app + "/api/suites/" + run.id).then(response => response.json());
      await expect.poll(async () => (await read()).state, { timeout: 23_000 }).toBe("finished");
      return read();
    };
    const firstSuite = await runSuite();
    expect(firstSuite, JSON.stringify(firstSuite)).toMatchObject({ verdict: "passed" });
    expect(requests).toEqual(expectedRequests);

    for (const changed of ["redirect", "changed-action"]) {
      variant = changed;
      const refused = await verify();
      expect(refused.steps.map((step: { status: string }) => step.status), changed)
        .toEqual(["passed", "failed", "not-executed", "not-executed", "not-executed"]);
      expect(requests).toEqual(changed === "redirect" ? expectedRequests.slice(0, 2) : expectedRequests.slice(0, 1));
    }
    variant = "normal";

    await gf("flow").selectOption(searchId);
    await searchStep.locator(":scope > details > summary").first().click();
    await timingToggle.click();
    await timeout.selectOption("3000");
    await gf("save").click();
    await gf("impact").getByText("Update all affected flows", { exact: true }).click();
    await gf("confirm").click();
    await expect(gf("status")).toContainText("Flow saved");
    const late = await verify();
    expect(late.steps[1]).toMatchObject({ status: "failed", transition: { timeoutMs: 3000 } });
    expect(late.steps[1].reason).toMatch(/did not respond within the step timeout/);
    expect(late.steps.slice(2).map((step: { status: string }) => step.status)).toEqual(Array(3).fill("not-executed"));
    expect(requests).toEqual(expectedRequests.slice(0, 2));

    const rerun = await runSuite();
    expect(rerun).toMatchObject({ verdict: "passed" });
    expect(requests).toEqual(expectedRequests);
    const history = await request.get(app + "/api/suites/" + firstSuite.id).then(response => response.json());
    expect(history).toEqual(firstSuite);
  } finally {
    await Promise.all([close(server), close(fixture)]);
    await rm(root, { recursive: true, force: true });
  }
});
