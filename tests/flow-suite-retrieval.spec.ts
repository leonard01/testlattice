import {openDiscoverySuite} from "./open-discovery-suite.js";
import { test, expect, type Browser, type APIRequestContext } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

const print = "https://example.test/books?edition=print";
const digital = "https://example.test/books?edition=digital";
const step = (value: string) => ({ id: crypto.randomUUID(), action: "find-text", value });

// Existing records include a legacy binding and explicit placement outside the backing group.
async function workspace(browser: Browser, request: APIRequestContext) {
  const root = await mkdtemp(join(tmpdir(), "flow-retrieval-"));
  const app = await createReviewServer(root, browser);
  await new Promise<void>(done => app.listen(0, "127.0.0.1", done));
  const address = app.address();
  if (!address || typeof address === "string") throw Error("Missing port");
  const base = "http://127.0.0.1:" + address.port;
  async function close() {
    app.closeAllConnections();
    await new Promise<void>(done => app.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
  async function post(path: string, data: object) {
    const response = await request.post(base + "/api/" + path, { data });
    if (!response.ok()) throw Error(path + " failed with status " + response.status());
    return response.json();
  }
  try {
    const ids: string[] = [];
    for (const name of ["Alpha", "Beta", "Digital"]) {
      const group = await post("discovery-url-groups/save", { expectedRevision: ids.length, name,
        pages: [{ url: name === "Digital" ? digital : print }] });
      ids.push(group.savedGroupId);
    }
    const [a,b,c] = ids;
    const source: string = (await post("manual-discovery-flows/save", {
      url: print, name: "Shared print", expectedRevision: 0, steps: [step("Print edition")]
    })).flows[0].id;
    const plain: string = (await post("manual-discovery-flows/save", {
      url: print, name: "Independent", expectedRevision: 1, steps: [step("Second")]
    })).flows.find((f: {name:string}) => f.name === "Independent").id;
    await post("manual-discovery-flows/save", { url: digital, name: "Digital only",
      expectedRevision: 0, steps: [step("Digital")] });
    let revision = 0;
    const create = async (name: string, groupId: string, suiteId: string | null): Promise<string> =>
      (await post("components/change", { groupId, suiteId, name, expectedRevision: revision++,
        mode: "save", nodes: [{ kind: "step", url: print, step: step(name) }] })).id;
    const alpha = await create("Alpha default", a, null);
    const explicit = await create("Beta explicit", a, b);
    const beta = await create("Beta default", b, null);
    const bound = await post("components/bind", { groupId: a, suiteId: null, url: print,
      id: source, expectedRevision: revision++ });
    return { base, close, post, a,b,c, source, plain, alpha, explicit, beta, bound };
  } catch (error) { await close(); throw error; }
}

test("F01 saved flows follow committed suite changes and preserve the exact page and drafts", async ({page, browser, request}) => {
  const w = await workspace(browser, request);
  const suite = page.locator("#workspace-suite"), pages = page.locator("#manual-flow-history");
  const saved = page.locator("#manual-flow-selection"), name = page.locator("#manual-flow-name");
  const choices = saved.locator("option");
  const menu = (names: string[]) => ["Choose a saved flow", "Shared print", "Independent", ...names];
  const alpha = menu(["Alpha default"]), beta = menu(["Beta explicit", "Beta default"]);
  try {
    await page.goto(w.base);
    await page.locator("#nav-discovery").click();
    await openDiscoverySuite(page, w.a);
    await page.locator("#show-manual-flows").click();
    await pages.selectOption(print);
    await expect(choices).toHaveText(alpha);
    await saved.selectOption(w.plain);
    await expect(name).toHaveValue("Independent");
    await name.fill("Pending name");
    await suite.selectOption(w.b);
    await expect(choices).toHaveText(beta);
    await expect(name).toHaveValue("Pending name");
    await expect(saved).toHaveValue(w.plain);
    await saved.selectOption(w.explicit);
    await page.locator('#manual-flow-unsaved [value="cancel"]').click();
    await expect(name).toHaveValue("Pending name");
    await expect(saved).toHaveValue(w.plain);
    await saved.selectOption(w.explicit);
    await page.locator('#manual-flow-unsaved [value="discard"]').click();
    await expect(page.locator("#gf-flow")).toHaveValue(w.explicit);
    await expect(page.locator("#gf-group")).toHaveValue(w.a);
    await expect(page.locator("#gf-suite")).toHaveValue(w.b);
    await page.locator("#gf-name").fill("Keep this draft");
    page.once("dialog", dialog => dialog.dismiss());
    await suite.selectOption(w.a);
    await expect(suite).toHaveValue(w.b);
    await expect(page.locator("#gf-name")).toHaveValue("Keep this draft");
    await expect(page.locator("#gf-flow")).toHaveValue(w.explicit);
    page.once("dialog", dialog => dialog.accept());
    await suite.selectOption(w.a);
    await expect(saved).toBeVisible();
    await expect(choices).toHaveText(alpha);
    await expect(saved).toHaveValue("");
  } finally { await w.close(); }
});

test("F01 delayed membership cannot change the latest options or silently change the exact URL", async ({page, browser, request}, info) => {
  const w = await workspace(browser, request);
  const suite = page.locator("#workspace-suite"), pages = page.locator("#manual-flow-history");
  const saved = page.locator("#manual-flow-selection"), choices = saved.locator("option");
  const menu = (names: string[]) => ["Choose a saved flow", "Shared print", "Independent", ...names];
  const alpha = menu(["Alpha default"]), beta = menu(["Beta explicit", "Beta default"]);
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  try {
    await page.goto(w.base);
    await page.locator("#nav-discovery").click();
    await openDiscoverySuite(page, w.a);
    await page.locator("#show-manual-flows").click();
    await pages.selectOption(print);
    await expect(choices).toHaveText(alpha);
    const slow = "**/api/test-suites/pages?suiteId=" + w.c;
    await page.route(slow, async route => {
      const response = await route.fetch();
      await held;
      await route.fulfill({response});
    }, {times:1});
    const delayed = page.waitForRequest(slow);
    await suite.selectOption(w.c);
    await delayed;
    await expect(choices).toHaveText(menu([]));
    await expect(page.locator("#manual-flow-url")).toHaveValue(print);
    await suite.selectOption(w.a);
    await suite.selectOption(w.b);
    await expect(choices).toHaveText(beta);
    const finished = page.waitForResponse(slow);
    release();
    await (await finished).finished();
    await expect(pages).toHaveValue(print);
    await expect(choices).toHaveText(beta);
    await saved.selectOption(w.beta);
    await expect(page.locator("#gf-name")).toHaveValue("Beta default");
    await expect(page.locator("#gf-group")).toHaveValue(w.b);
    await expect(page.locator("#gf-suite")).toHaveValue("");
    await page.screenshot({path: info.outputPath("beta-flow.png")});
    await suite.selectOption(w.c);
    await pages.selectOption(digital);
    await expect(choices).toHaveText(["Choose a saved flow", "Digital only"]);
    await suite.selectOption(w.a);
    await expect(pages).toHaveValue("");
    await expect(choices).toHaveText(["Choose a saved flow", "Digital only"]);
    await pages.selectOption(print);
    await expect(choices).toHaveText(alpha);
    await suite.selectOption("");
    await expect(choices).toHaveText(menu(["Alpha default","Beta explicit","Beta default"]));
  } finally { release(); await w.close(); }
});

test("F02 New Test retrieves a shared ordinary flow once outside the binding suite", async ({page, browser, request}, info) => {
  const w = await workspace(browser, request);
  try {
    await page.goto(w.base);
    await page.locator("#nav-new").click();
    const suite = page.locator("#new-test-suite"), flow = page.locator("#new-test-saved-flow");
    const shared = flow.locator("option", {hasText:"Shared print"});
    await page.locator("#base-url").fill(print);
    await expect(shared).toHaveAttribute("value", w.source);
    await suite.selectOption(w.a);
    await expect(shared).toHaveAttribute("value", w.bound.id);
    await expect(flow.locator("option")).toHaveCount(4);
    await suite.selectOption(w.b);
    await expect(flow.locator("option",{hasText:"Beta explicit"})).toHaveCount(1);
    await expect(shared).toHaveAttribute("value", w.source);
    await expect(flow.locator("option")).toHaveCount(5);
    await expect(flow.locator("option",{hasText:"Alpha default"})).toHaveCount(0);
    await suite.selectOption(w.c);
    await expect(flow.locator("option",{hasText:"Digital only"})).toHaveCount(1);
    await expect(shared).toHaveCount(0);
    await suite.selectOption(w.b);
    await flow.selectOption(w.source);
    await expect(page.locator("#base-url")).toHaveValue(print);
    await page.locator("#test-name").fill("Beta print edition");
    await page.screenshot({path: info.outputPath("beta-choice.png")});
    await page.locator("#generate").click();
    await expect(page.locator("#draft-title")).toContainText("Beta print edition");
    await expect(page.locator("#approve-test-suite")).toHaveValue(w.b);
    await expect(page.locator("body")).toContainText("Print edition");
    await page.screenshot({path: info.outputPath("beta-review.png")});
  } finally { await w.close(); }
});

test("F02 explicit placement, current revisions and insertion copies stay distinct", async ({page, browser, request}) => {
  const w = await workspace(browser, request);
  try {
    const scope = { groupId: w.a, suiteId: w.b };
    const placed = await w.post("components/bind", { ...scope, id: w.plain, url: print,
      expectedRevision: w.bound.revision });
    const updated = await w.post("components/change", { ...scope, id: placed.id, expectedRevision: placed.revision,
      name: "Revised Beta", mode: "save", nodes: [{ kind: "step", url: print, step: step("Revision two") }] });
    const current = { groupId: w.b, suiteId: null };
    const list = await w.post("components/list", current);
    const catalogue = list.catalogues.find((c: {url:string}) => c.url === print);
    const reusable = catalogue.flows.find((f: {id:string}) => f.id === w.source);
    const copy = await w.post("components/reuse", { ...current, id: w.source, url: print,
      pageRevision: catalogue.revision, elementRevision: catalogue.elementRevision,
      journeyRevision: reusable.journeyRevision, expectedRevision: updated.revision });
    await page.goto(w.base);
    await page.locator("#nav-discovery").click();
    const suite = page.locator("#workspace-suite");
    await openDiscoverySuite(page, w.b);
    await page.locator("#show-manual-flows").click();
    await page.locator("#manual-flow-history").selectOption(print);
    const saved = page.locator("#manual-flow-selection");
    await expect(saved.locator("option")).toHaveText(["Choose a saved flow", "Shared print", "Revised Beta", "Beta explicit", "Beta default"]);
    await saved.selectOption(w.source);
    await expect(page.locator("#manual-flow-name")).toHaveValue("Shared print");
    await saved.selectOption(w.plain);
    await expect(page.locator("#gf-flow")).toHaveValue(placed.id);
    await expect(page.locator("#gf-steps")).toContainText("Revision two");
    await suite.selectOption(w.a);
    await expect(saved.locator("option")).toHaveText(["Choose a saved flow", "Shared print", "Independent", "Alpha default"]);
    await saved.selectOption(w.plain);
    await expect(page.locator("#manual-flow-name")).toHaveValue("Independent");

    await page.locator("#nav-new").click();
    const chooser = page.locator("#new-test-suite"), options = page.locator("#new-test-saved-flow option");
    await chooser.selectOption(w.b);
    await expect(options.filter({hasText:"Revised Beta"})).toHaveAttribute("value", placed.id);
    await expect(options.filter({hasText:"Independent"})).toHaveCount(0);
    await expect(options.filter({hasText:"Shared print"})).toHaveCount(1);
    await expect(options.filter({hasText:"Shared print"})).toHaveAttribute("value", w.source);
    await w.post("components/change", { ...current, id: copy.id, expectedRevision: copy.revision,
      name: "Independent copy", mode: "save", nodes: [{ kind: "step", url: print, step: step("Different") }] });
    await page.locator("#refresh-new-test-flows").click();
    await expect(options.filter({hasText:"Independent copy"})).toHaveAttribute("value", copy.id);
    await expect(options.filter({hasText:"Shared print"})).toHaveAttribute("value", w.source);
    await chooser.selectOption(w.a);
    await expect(options.filter({hasText:"Independent"})).toHaveAttribute("value", w.plain);
    await expect(options.filter({hasText:"Revised Beta"})).toHaveCount(0);
  } finally { await w.close(); }
});
