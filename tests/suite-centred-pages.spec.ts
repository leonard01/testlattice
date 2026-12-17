import {openDiscoverySuite} from "./open-discovery-suite.js";
import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

test("suite pages retain their observation sources across screens, pending edits and restart", async ({ browser, page, request }) => {
  test.setTimeout(90_000);
  let caption = "Original print";
  const visits: string[] = [];
  const site = createServer((req, res) => {
    if (req.url !== "/favicon.ico") visits.push(req.url!);
    res.end("<button>" + caption + "</button>");
  });
  const origin = await listen(site);
  const print = origin + "/books?edition=print", ebook = origin + "/books?edition=ebook";
  const root = await mkdtemp(join(tmpdir(), "suite-centred-pages-"));
  let app = await createReviewServer(root, browser), base = await listen(app);
  const post = async (path: string, data: object) => {
    const result = await request.post(base + "/api/" + path, {data});
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  };
  const suite = page.locator("#workspace-suite"), rows = page.locator("#element-group-results button");
  const choose = async (source: string) => {
    await rows.first().click();
    await page.getByRole("dialog", {name:"Choose page observation"}).getByRole("button", {name:new RegExp(source)}).click();
  };
  const open = async (id: string) => {
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    await openDiscoverySuite(page, id);
  };
  try {
    const books = (await post("discovery-url-groups/save", {expectedRevision:0,name:"Books",pages:[{url:print}]})).savedGroupId;
    const editions = (await post("discovery-url-groups/save", {expectedRevision:1,name:"Editions",initialSuiteId:books,pages:[{url:print},{url:ebook}]})).savedGroupId;
    const current = await (await request.get(base + "/api/test-suites")).json();
    const suites = await post("test-suites", {action:"create",expectedRevision:current.revision,name:"Empty",origin});
    const empty = suites.suites.find((item:{name:string})=>item.name==="Empty").id;
    const flow = await post("components/change", {expectedRevision:0,mode:"save",name:"Read ebook",groupId:editions,suiteId:null,
      nodes:[{kind:"step",url:ebook,step:{id:crypto.randomUUID(),action:"find-text",value:"Chapter"}}]});
    const explicit = await post("components/change",{expectedRevision:flow.revision,mode:"save",name:"Explicit empty-suite flow",groupId:editions,suiteId:empty,
      nodes:[{kind:"step",url:ebook,step:{id:crypto.randomUUID(),action:"find-text",value:"Chapter"}}]});
    await open(empty);
    await page.locator("#show-manual-flows").click();
    await page.locator("#gf-open").click();
    await page.locator("#gf-flow").selectOption(explicit.id);
    await expect(page.locator("#gf-name")).toHaveValue("Explicit empty-suite flow");
    await expect(page.locator("#gf-suite")).toHaveValue(empty);
    await expect(page.locator("#gf-group")).toHaveValue(editions);
    await page.locator("#gf-new").click();
    await expect(page.locator("#gf-group")).toHaveValue("");
    await open(books);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute("data-url",print);
    await expect(rows.nth(1)).toHaveAttribute("data-url",ebook);
    await expect(page.locator("#element-group-add-urls")).toBeEnabled();
    await choose("Books");
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/discovery-url-groups/scan")), page.locator("#element-group-rescan").click()]);
    const found = page.getByRole("table",{name:"Discovered elements"});
    await expect(found).toContainText("Original print");
    const previousVisits = visits.length;
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/discovery-url-groups/scan")), page.locator("#element-group-rescan").click()]);
    expect(visits.slice(previousVisits)).toEqual(["/books?edition=print"]);
    await found.getByRole("textbox", {name:"Rename button1",exact:true}).fill("Pending print");
    await found.getByRole("textbox").first().press("Tab");
    await found.getByRole("checkbox", {name:"Select Pending print"}).check();
    await page.locator("#discovery-open-suite").click();
    await page.locator("#discovery-suite-choice").selectOption(empty);
    await page.locator("#discovery-suite-confirm").click();
    await page.locator('#pending-elements [value="cancel"]').click();
    await expect(suite).toHaveValue(books);
    await expect(found.getByRole("checkbox",{name:"Select Pending print"})).toBeChecked();
    await page.getByRole("button", {name:"Save selected elements",exact:true}).click();
    await expect.poll(async () => (await post("discovery-elements/recall",{url:print})).elements.map((e:{name:string})=>e.name)).toEqual(["Pending print"]);
    await openDiscoverySuite(page,empty);
    await expect(rows).toHaveCount(0);
    await expect(page.locator("#suite-first-page")).toBeVisible();
    await openDiscoverySuite(page,books);
    await choose("Editions");
    caption = "Later edition";
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/discovery-url-groups/scan")), page.locator("#element-group-rescan").click()]);
    await expect(found).toContainText("Later edition");
    await page.locator("#show-manual-flows").click();
    await expect(page.locator('#manual-flow-history optgroup[label="Active suite pages"] option')).toHaveText([print,ebook]);
    await page.locator("#gf-open").click();
    await page.locator("#gf-flow").selectOption(flow.id);
    await expect(page.locator("#gf-name")).toHaveValue("Read ebook");
    await expect(page.locator("#gf-group")).toHaveValue(editions);
    await page.locator("#nav-existing").click();
    await page.locator("#edit-suite").selectOption(books);
    await expect(page.locator("#suite-member-urls li")).toHaveText([print,ebook]);
    await close(app);
    app = await createReviewServer(root, browser);
    base = await listen(app);
    await open(books);
    for (const [label,expected] of [["Books","Original print"],["Editions","Later edition"]]) {
      await choose(label);
      await expect(found).toContainText(expected);
      await expect(page.getByText(/This observation is read-only/)).toBeVisible();
    }
    expect((await post("discovery-elements/recall",{url:print})).elements).toHaveLength(1);
    const previously = await (await request.get(base + "/api/test-suites")).json();
    const moved = await post("test-suites",{action:"assignGroup",groupId:editions,suiteId:empty,expectedRevision:previously.revision});
    const original = await readFile(join(root,"discovery-url-groups.json"));
    for (const action of ["scan","queue","saveShared"]) {
      const stale = await request.post(base + "/api/discovery-url-groups/" + action,{data:{
        groupId:editions,url:print,expectedSuiteId:books,expectedSuiteRevision:moved.revision
      }});
      expect(stale.status()).toBe(409);
    }
    expect(await readFile(join(root,"discovery-url-groups.json"))).toEqual(original);

    await open(books);
    await page.locator("#element-group-add-urls").click();
    await page.getByLabel("Page 1 URL",{exact:true}).fill(origin + "/appendix");
    await page.getByRole("button",{name:"Add to suite",exact:true}).click();
    await expect(rows).toHaveCount(2);
    await expect(rows.last()).toHaveAttribute("data-url",origin + "/appendix");
    const inventory = await post("discovery-url-groups/list",{});
    expect(inventory.groups.find((g:{id:string})=>g.id===books).pages.map((p:{url:string})=>p.url)).toEqual([print,origin + "/appendix"]);
    const extra = Array.from({length:6},(_,i)=>({url:origin + "/extra/" + i}));
    await post("discovery-url-groups/save",{expectedRevision:inventory.revision,name:"Appendix",initialSuiteId:books,pages:extra});
    await open(books);
    await rows.first().click();
    const beforeScan = visits.length;
    await page.locator("#element-group-scan").click();
    await page.getByRole("dialog",{name:"Choose pages to scan"}).getByRole("button",{name:/Appendix/}).click();
    await page.locator("#suite-scan-options input").last().check();
    await Promise.all([page.waitForResponse(r=>r.url().endsWith("/api/discovery-url-groups/scan")),page.locator("#suite-scan-start").click()]);
    expect(visits.slice(beforeScan)).toEqual(["/extra/5"]);
  } finally {
    await Promise.all([close(app),close(site)]);
    await rm(root,{recursive:true,force:true});
  }
});

for (const action of ["scan","queue"] as const) {
  test("moving a collection during " + action + " preserves its previous observation", async ({browser,request}) => {
    let reached!: () => void, release!: () => void;
    const started = new Promise<void>(done => { reached = done; });
    const held = new Promise<void>(done => { release = done; });
    let delayed = false;
    const site = createServer(async (_,res) => {
      if (delayed) { reached(); await held; }
      res.end(delayed ? "<button>New observation</button>" : "<button>Original observation</button>");
    });
    const root = await mkdtemp(join(tmpdir(),"suite-scan-race-"));
    const app = await createReviewServer(root,browser);
    const url = await listen(site) + "/", base = await listen(app);
    const post = (path:string,data:object) => request.post(base + "/api/" + path,{data});
    try {
      const group = await post("discovery-url-groups/save",{expectedRevision:0,name:"Original",pages:[{url}]});
      expect(group.ok()).toBe(true);
      const {savedGroupId} = await group.json();
      const catalogue = await (await request.get(base + "/api/test-suites")).json();
      const other = await post("test-suites",{action:"create",name:"Receiver",origin:new URL(url).origin,expectedRevision:catalogue.revision});
      expect(other.ok()).toBe(true);
      const {revision,suites} = await other.json();
      const receiver = suites.find((s:{name:string})=>s.name==="Receiver").id;
      const original = await post("discovery-url-groups/scan",{groupId:savedGroupId,url});
      expect(original.ok()).toBe(true);
      const bytes = await readFile(join(root,"discovery-url-groups.json"));
      delayed = true;
      const result = post("discovery-url-groups/" + action,{groupId:savedGroupId,url,expectedSuiteId:savedGroupId,expectedSuiteRevision:revision});
      await started;
      const move = await post("test-suites",{action:"assignGroup",groupId:savedGroupId,suiteId:receiver,expectedRevision:revision});
      expect(move.ok()).toBe(true);
      release();
      expect((await result).status()).toBe(action==="scan" ? 409 : 200);
      if (action==="queue") {
        await expect.poll(async () => {
          const list = await (await post("discovery-url-groups/list",{})).json();
          return list.groups[0].pages[0].scanState;
        },{timeout:15_000}).toBe("Failed");
      }
      expect(await readFile(join(root,"discovery-url-groups.json"))).toEqual(bytes);
    } finally {
      release();
      await Promise.all([close(app),close(site)]);
      await rm(root,{recursive:true,force:true});
    }
  });
}

test("Discovery opens a saved suite explicitly and keeps Found elements columns usable", async ({browser,page,request},info) => {
  const root = await mkdtemp(join(tmpdir(),"discovery-open-suite-"));
  const site = createServer((_,res)=>res.end('<a id="home" href="/next">Single UI Elements</a><button id="save">Save</button>'));
  const origin = await listen(site), url = origin + "/";
  const app = await createReviewServer(root,browser), base = await listen(app);
  try {
    const result = await request.post(base+"/api/discovery-url-groups/save",{data:{expectedRevision:0,name:"Practice",pages:[{url}]}});
    expect(result.ok()).toBe(true);
    const {savedGroupId} = await result.json();
    await page.setViewportSize({width:1440,height:900});
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    const suite = page.locator("#workspace-suite"), members = page.locator("#element-group-members");
    await expect(suite.locator("option").filter({hasText:"Practice"})).toHaveCount(1);
    await expect(suite).toHaveValue("");
    await expect(members).toBeHidden();
    await expect(page.locator("#suite-scan-feedback")).toBeEmpty();
    const opener = page.getByRole("button",{name:"Open saved suite",exact:true});
    await opener.click();
    const dialog = page.getByRole("dialog",{name:"Open saved suite"});
    await dialog.getByLabel("Test suite",{exact:true}).selectOption(savedGroupId);
    await dialog.getByRole("button",{name:"Open suite",exact:true}).click();
    await expect(suite).toHaveValue(savedGroupId);
    await page.getByRole("button",{name:"Review "+url,exact:true}).click();
    await page.getByLabel("Capture previews for this public or synthetic page").filter({visible:true}).check();
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/discovery-url-groups/scan")), page.locator("#element-group-rescan").click()]);
    const table = page.getByRole("table",{name:"Discovered elements",exact:true});
    const preview = table.getByRole("button",{name:/Preview/i}).first();
    await expect(preview).toBeVisible();
    const assertLayout = async () => {
      const metrics = await table.evaluate(t=>{
        const cells = t.querySelectorAll("tbody tr:first-child td"), preview = cells[6].querySelector("button")!;
        const range = document.createRange(); range.selectNodeContents(preview);
        return {lines:range.getClientRects().length, description:cells[2].clientWidth, interactions:cells[5].clientWidth,
          inside:preview.getBoundingClientRect().right <= cells[6].getBoundingClientRect().right+1};
      });
      expect(metrics.lines).toBe(1);
      expect(metrics.inside).toBe(true);
      expect(metrics.description).toBeGreaterThanOrEqual(metrics.interactions * 0.9);
    };
    await assertLayout();
    await page.screenshot({path:info.outputPath("found-elements.png")});
    await page.locator("#explorer-toggle").click();
    await assertLayout();
    await page.screenshot({path:info.outputPath("found-elements-wide.png")});
    await page.locator("#explorer-toggle").click();
    await opener.click();
    await dialog.getByRole("button",{name:"Cancel"}).click();
    await expect(table).toBeVisible();
    await page.setViewportSize({width:390,height:844});
    await preview.scrollIntoViewIfNeeded();
    await expect(preview).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await preview.click();
    await expect(page.locator("#element-image-preview")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.setViewportSize({width:1440,height:900});
    await page.locator("#nav-existing").click();
    await page.locator("#nav-discovery").click();
    await expect(members).toBeHidden();
    await expect(table).toBeHidden();
    await expect(page.locator("#suite-scan-feedback")).toBeEmpty();
    await page.reload();
    await page.locator("#nav-discovery").click();
    await expect(members).toBeHidden();
    await page.screenshot({path:info.outputPath("discovery-opening.png")});
    await opener.click();
    await expect(dialog.getByLabel("Test suite",{exact:true}).locator("option").filter({hasText:"Practice"})).toHaveCount(1);
    await page.screenshot({path:info.outputPath("open-saved-suite.png")});
    await dialog.getByLabel("Test suite",{exact:true}).selectOption(savedGroupId);
    await dialog.getByRole("button",{name:"Open suite",exact:true}).click();
    await expect(members).toContainText("Scanned");
  } finally {
    await Promise.all([close(app),close(site)]);
    await rm(root,{recursive:true,force:true});
  }
});
