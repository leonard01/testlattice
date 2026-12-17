import {openDiscoverySuite} from "./open-discovery-suite.js";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

const groups = "discovery-url-groups/", elements = "discovery-elements/";
async function workspace({ browser, page }: { browser: Browser; page: Page }) {
  const root = await mkdtemp(join(tmpdir(), "review-publication-"));
  const visits: string[] = [];
  let gate: Promise<void> | undefined, entered: () => void, resume: () => void;
  let response: "normal" | "empty" | "outage" = "normal";
  const site = createServer(async (req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    if (gate) { entered(); await gate; }
    if (response === "outage") { res.writeHead(503).end("Unavailable"); return; }
    res.setHeader("Content-Type", "text/html");
    res.end(response === "empty" ? "<p>No controls</p>" : "<button id=read>Read " + req.url + "</button>");
  });
  const origin = await listen(site), a = origin + "/a", b = origin + "/b";
  let app = await createReviewServer(root, browser), base = await listen(app);
  const post = (path: string, data: object) => page.request.post(base + "/api/" + path, {data});
  const ok = async (path: string, data: object) => {
    const result = await post(path, data);
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  };
  const suiteFile = join(root, "test-suites.json");
  const suites = async () => JSON.parse(await readFile(suiteFile, "utf8"));
  const { savedGroupId: groupId } = await ok(groups + "save", {
    name:"Paper", expectedRevision:0, pages:[{url:a},{url:b}],
  });
  const catalogue = await ok("test-suites", {action:"create", expectedRevision:(await suites()).revision, name:"Digital", origin});
  const receiver = catalogue.suites.find((s: {name:string}) => s.name === "Digital").id;
  const context = {groupId, expectedSuiteRevision:catalogue.revision, expectedSuiteId:groupId};
  async function files() {
    const entries = (await readdir(root, {recursive:true})).filter(name => name.endsWith(".json"));
    return Object.fromEntries(await Promise.all(entries.map(async name => {
      const file = join(root, name);
      return [name, { bytes:await readFile(file, "utf8"), modified:(await stat(file)).mtimeMs }];
    })));
  }
  return {
    a, b, groupId, context, visits, suiteFile, suites, post, ok, files,
    open: async () => { await page.goto(base); await page.locator("#nav-discovery").click(); },
    restart: async () => { await close(app); app = await createReviewServer(root, browser); base = await listen(app); },
    move: () => ok("test-suites", {action:"assignGroup", expectedRevision:catalogue.revision, groupId, suiteId:receiver}),
    serve: (mode: typeof response) => { response = mode; },
    hold() {
      gate = new Promise<void>(resolve => { resume = resolve; });
      return new Promise<void>(resolve => { entered = resolve; });
    },
    release() { gate = undefined; resume?.(); },
    async dispose() {
      resume?.();
      await Promise.all([close(app), close(site)]);
      await rm(root, {recursive:true, force:true});
    },
    scanURL: base + "/api/" + groups + "scan",
  };
}

test("F04 picker open, cancel and confirm are read-only, startup still repairs a missing assignment", async ({browser, page}) => {
  const w = await workspace({browser, page});
  const choice = page.locator("#discovery-suite-choice");
  async function browse(count = 2) {
    const before = await w.files();
    for (const action of ["Cancel", "Escape", "Open"]) {
      await page.locator("#discovery-open-suite").click();
      await choice.selectOption(w.groupId);
      expect(await w.files()).toEqual(before);
      if (action === "Escape") await page.keyboard.press("Escape");
      else if (action === "Cancel") await page.locator("#discovery-suite-picker").getByRole("button", {name:"Cancel"}).click();
      else {
        await page.locator("#discovery-suite-confirm").click();
        await expect(page.locator("#workspace-suite")).toHaveValue(w.groupId);
        await expect(page.locator("#element-group-results button")).toHaveCount(count);
      }
      await expect(choice).toBeHidden();
      expect(await w.files()).toEqual(before);
    }
  }
  try {
    await w.open();
    await expect(page.locator("#workspace-suite option", {hasText:"Paper"})).toHaveCount(1);
    await browse();
    await page.locator("#nav-existing").click();
    await page.locator("#nav-discovery").click();
    await expect(page.locator("#element-group-results button")).toHaveCount(0);
    const legacy = await w.suites();
    delete legacy.groupAssignments;
    await writeFile(w.suiteFile, JSON.stringify(legacy));
    // No initial owner is recorded. Do not infer an assignment from a matching name or ID.
    await browse(0);
    await expect(page.getByText("This suite has no pages.", {exact:true})).toBeVisible();
    const before = await w.files();
    await w.restart();
    const recovered = await w.suites();
    expect(recovered.revision).toBe(legacy.revision + 1);
    expect(recovered.groupAssignments).toHaveLength(1);
    expect(recovered.groupAssignments[0].groupId).toBe(w.groupId);
    expect(recovered.suites.some((s:{id:string}) => s.id === recovered.groupAssignments[0].suiteId)).toBe(true);
    const repaired = await w.files();
    expect(repaired["discovery-url-groups.json"]).toEqual(before["discovery-url-groups.json"]);
    await w.restart();
    expect(await w.files()).toEqual(repaired);
    await w.open();
    await browse(0);
    expect(w.visits).toEqual([]);
  } finally { await w.dispose(); }
});

test("F04 missing assignment with an explicit initial owner stays browsable without a write", async ({browser, page}) => {
  const w = await workspace({browser, page});
  try {
    const {savedGroupId} = await w.ok(groups + "save", {
      expectedRevision:1, name:"Linked", initialSuiteId:w.groupId, pages:[{url:w.a + "?edition=2"}],
    });
    await w.open();
    await expect(page.locator("#workspace-suite option", {hasText:"Paper"})).toHaveCount(1);
    const legacy = await w.suites();
    legacy.groupAssignments = legacy.groupAssignments.filter((link:{groupId:string}) => link.groupId !== savedGroupId);
    await writeFile(w.suiteFile, JSON.stringify(legacy));
    const before = await w.files();
    await page.locator("#discovery-open-suite").click();
    await page.locator("#discovery-suite-choice").selectOption(w.groupId);
    expect(await w.files()).toEqual(before);
    await page.locator("#discovery-suite-confirm").click();
    await expect(page.locator("#element-group-results button")).toHaveCount(3);
    expect(await w.files()).toEqual(before);
    expect(w.visits).toEqual([]);
    await w.restart();
    expect((await w.suites()).groupAssignments).toContainEqual({groupId:savedGroupId, suiteId:w.groupId});
  } finally { await w.dispose(); }
});

type Workspace = Awaited<ReturnType<typeof workspace>>;
async function live(w: Workspace) {
  const {reviewId} = await w.ok(elements + "beginReview", {});
  const input = (url:string) => ({...w.context, reviewId, url, capturePreview:true});
  const scan = async (url:string) => (await w.ok(groups + "scan", input(url))).report;
  const a = await scan(w.a), b = await scan(w.b);
  const recall = async (url:string) => (await w.ok(groups + "page", {groupId:w.groupId, reviewId, url})).report;
  const preview = (url:string, report:typeof a) => w.post(elements + "preview", {
    url, reviewId, observationId:report.preview.id, elementId:report.preview.elementIds[0],
  });
  async function check() {
    for (const [url, original] of [[w.a, a], [w.b, b]] as const) {
      expect(original.scanId).toBeTruthy();
      expect(await recall(url)).toMatchObject({scanId:original.scanId, elements:original.elements, preview:original.preview});
      expect((await preview(url, original)).status()).toBe(200);
    }
  }
  const saveA = () => w.post(elements + "save", {url:w.a, scanId:a.scanId, expectedRevision:0,
    selected:[{id:a.elements[0].id, name:"Original A"}]});
  return {reviewId, input, scan, a, b, recall, preview, check, saveA};
}

test("F05 move during a visit rejects direct and waiting scans without touching either live review or history", async ({browser, page}) => {
  const w = await workspace({browser, page});
  try {
    const r = await live(w);
    const before = await w.files();
    const started = w.hold();
    const pending = w.post(groups + "scan", r.input(w.a));
    await started;
    await r.check();
    await w.ok(groups + "queue", r.input(w.b));
    await w.move();
    w.release();
    expect((await pending).status()).toBe(409);
    await expect.poll(async () => (await w.ok(groups + "list", {})).groups[0].pages[1].scanState).toBe("Failed");
    expect((await w.post(groups + "scan", r.input(w.b))).status()).toBe(409);
    expect(w.visits).toEqual(["/a", "/b", "/a"]);
    await r.check();
    const after = await w.files();
    expect(after).toEqual({...before, "test-suites.json":after["test-suites.json"]});
    expect((await r.saveA()).ok()).toBe(true);
  } finally { await w.dispose(); }
});

test("F05 disconnected requests and a released review cannot publish late results", async ({browser, page}) => {
  const w = await workspace({browser, page});
  try {
    const r = await live(w);
    const before = await w.files();
    const started = w.hold();
    const controller = new AbortController();
    const dropped = fetch(w.scanURL, {method:"POST", body:JSON.stringify(r.input(w.a)),
      headers:{"Content-Type":"application/json"}, signal:controller.signal});
    await started;
    controller.abort();
    await expect(dropped).rejects.toMatchObject({name:"AbortError"});
    w.release();
    await expect.poll(async () => (await w.ok(groups + "list", {})).groups[0].pages[0].scanState).toBe("Failed");
    await r.check();
    expect(await w.files()).toEqual(before);

    const second = w.hold();
    const late = w.post(groups + "scan", r.input(w.a));
    await second;
    await w.ok(elements + "releaseReview", {reviewId:r.reviewId});
    w.release();
    expect((await late).status()).toBe(409);
    expect(await w.files()).toEqual(before);
    expect((await r.recall(w.a)).scanId).toBeUndefined();
    expect((await r.preview(w.a, r.a)).ok()).toBe(false);
    expect((await r.saveA()).status()).toBe(409);
  } finally { await w.dispose(); }
});

test("F05 outage preserves a usable observation, an accepted empty replacement retires only that page", async ({browser, page}) => {
  const w = await workspace({browser, page});
  try {
    const r = await live(w);
    const before = await w.files();
    w.serve("outage");
    const failed = await w.post(groups + "scan", r.input(w.a));
    expect(failed.status()).toBe(409);
    expect(await failed.text()).toContain("previous observation was kept");
    await r.check();
    expect(await w.files()).toEqual(before);
    w.serve("empty");
    const replacement = await r.scan(w.a);
    expect(replacement.elements).toEqual([]);
    expect((await r.recall(w.a)).elements).toEqual([]);
    expect((await r.preview(w.a, r.a)).status()).toBe(410);
    expect((await r.saveA()).status()).toBe(409);
    expect((await r.recall(w.b)).scanId).toBe(r.b.scanId);
    expect((await r.preview(w.b, r.b)).status()).toBe(200);
    expect((await w.ok(elements + "history", {})).urls).toEqual([w.a, w.b]);
  } finally { await w.dispose(); }
});

test("F05 cancel remaining scans, reopen an unvisited page and save its pending name and selection", async ({browser, page}) => {
  const w = await workspace({browser, page});
  try {
    await w.open();
    await openDiscoverySuite(page, w.groupId);
    await page.getByLabel("Capture previews for this public or synthetic page").filter({visible:true}).check();
    const batch = page.locator("#element-group-scan");
    const cancel = page.getByRole("button", {name:"Cancel remaining scans"});
    const rows = page.locator("#element-group-results button");
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/discovery-url-groups/scan") && r.request().postDataJSON().url === w.b),
      batch.click()
    ]);
    await expect(cancel).toBeHidden();
    await rows.nth(1).click();
    const table = page.getByRole("table", {name:"Discovered elements"});
    const name = table.getByRole("textbox").first(), box = table.getByRole("checkbox").first();
    await name.fill("Pending B");
    await name.press("Tab");
    await box.check();
    const started = w.hold();
    await batch.click();
    await page.getByRole("dialog", {name:"Rescan pages"}).getByRole("button", {name:"Rescan pages"}).click();
    await started;
    await expect(page.locator("#workspace-suite")).toBeDisabled();
    await expect(page.locator("#discovery-open-suite")).toBeDisabled();
    await cancel.click();
    w.release();
    await expect(page.getByText("Remaining scans cancelled.", {exact:true})).toBeVisible();
    await rows.first().click();
    await rows.nth(1).click();
    await expect(name).toHaveValue("Pending B");
    await expect(box).toBeChecked();
    await expect(box).toBeEnabled();
    await expect(table.getByRole("button", {name:/preview/i})).toBeVisible();
    expect(w.visits).toEqual(["/a", "/b", "/a"]);
    await page.locator("#element-save-button").click();
    await expect.poll(async () => (await w.ok(elements + "recall", {url:w.b})).elements).toMatchObject([{name:"Pending B"}]);
    expect((await w.ok(elements + "recall", {url:w.a})).elements).toEqual([]);
  } finally { await w.dispose(); }
});

test("detach during a visit revokes only that review and blocks stale queued work",async ({browser,page})=>{
  const w = await workspace({browser,page});
  try {
    const r = await live(w);
    const before = await w.files();
    const started = w.hold();
    const pending = w.post(groups+"scan",r.input(w.a));
    await started;
    await w.ok(groups+"queue",r.input(w.b));
    const change = {action:"detach",suiteId:w.groupId,url:w.a,
      expectedRevision:w.context.expectedSuiteRevision,expectedGroupRevision:1};
    const {confirmation} = await w.ok("test-suites/lifecycle",change);
    await w.ok("test-suites/lifecycle",{...change,confirmation});
    w.release();
    expect((await pending).status()).toBe(409);
    await expect.poll(async ()=>(await w.ok(groups+"list",{})).groups[0].pages[1].scanState).toBe("Failed");
    expect(w.visits).toEqual(["/a","/b","/a"]);
    expect((await r.recall(w.a)).scanId).toBeUndefined();
    expect((await r.saveA()).status()).toBe(409);
    expect((await r.preview(w.a,r.a)).ok()).toBe(false);
    expect(await r.recall(w.b)).toMatchObject({scanId:r.b.scanId,preview:r.b.preview});
    expect((await r.preview(w.b,r.b)).ok()).toBe(true);
    const after = await w.files();
    expect(after).toEqual({...before,"test-suites.json":after["test-suites.json"]});
    await w.restart();
    expect((await w.suites()).groupAssignments[0].excluded).toEqual([w.a]);
  } finally {await w.dispose();}
});
