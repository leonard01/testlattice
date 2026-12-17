import {expect, test, type Browser, type APIRequestContext} from "@playwright/test";
import {createHash,randomUUID} from "node:crypto";
import {mkdtemp, readdir, readFile, rm, cp} from "node:fs/promises";
import {createServer, type Server} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createReviewServer} from "../src/review-server.js";
import {openDiscoverySuite} from "./open-discovery-suite.js";

async function listen(server:Server) {
  await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing port");
  return "http://127.0.0.1:" + address.port;
}
async function close(server:Server) {
  server.closeAllConnections();
  await new Promise<void>(done=>server.close(()=>done()));
}
async function workspace(browser:Browser, request:APIRequestContext) {
  const dir = await mkdtemp(join(tmpdir(),"group-one-")), root = join(dir,"live");
  const visits:string[] = [];
  let offline = false;
  const site = createServer((req,res)=>{
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    visits.push(req.url!);
    if (offline || req.url === "/failed") return res.writeHead(503).end();
    res.setHeader("Content-Type","text/html");
    res.end('<header><button type="button" id="help">Help</button></header>');
  });
  const origin = await listen(site);
  const start = (path:string) => createReviewServer(path,browser,async()=>{throw Error("No AI");});
  let app = await start(root), base = await listen(app);
  const post = async (path:string, data:object={}, status=200)=>{
    const r = await request.post(base+"/api/"+path,{data});
    expect(r.status(),path+" "+(r.status()!==status ? await r.text() : "")).toBe(status);
    return r.json();
  };
  const get = async (path:string) => (await request.get(base+"/api/test-suites"+path)).json();
  const pages = (id?:string) => get("/pages"+(id ? "?suiteId="+id : ""));
  const restart = async (copy="live")=>{
    await close(app);
    app = await start(join(dir,copy));
    base = await listen(app);
    return base;
  };
  async function manifest() {
    const result:Record<string,string> = {};
    for (const file of (await readdir(root,{recursive:true,withFileTypes:true})).filter(f=>f.isFile()))
      result[join(file.parentPath,file.name)] = createHash("sha256").update(await readFile(join(file.parentPath,file.name))).digest("hex");
    return result;
  }
  const step = (url:string,value="Help")=>({kind:"step",url,step:{id:randomUUID(),action:"find-text",value}});
  const lifecycle = "test-suites/lifecycle";
  const preview = async (suiteId:string,action="delete",url?:string,groupId?:string) => {
    const {suiteRevision,groupRevision} = await pages();
    const input = {suiteId,action,url,groupId,expectedRevision:suiteRevision,expectedGroupRevision:groupRevision};
    const {summary,confirmation} = await post(lifecycle,input);
    return {summary,confirm:(status=200)=>post(lifecycle,{...input,confirmation},status)};
  };
  return {root,dir,base,origin,visits,post,get,pages,restart,manifest,step,preview,failVisits:()=>{offline=true;},async cleanup(){
    await Promise.all([close(site),close(app)]);
    await rm(dir,{recursive:true,force:true});
  }};
}

test("v1 overlap, exact observation rollback, retirement, retained definitions and fresh import", async ({browser,request,page}, info)=>{
  const w = await workspace(browser,request);
  const {origin,post,pages,preview,step,manifest} = w, address = origin+"/book?edition=a", other = origin+"/book?edition=b";
  const g = "discovery-url-groups/", change = "components/change";
  try {
    const add = async (name:string,expectedRevision:number,initialSuiteId?:string) =>
      (await post(g+"save",{expectedRevision,name,initialSuiteId,pages:[{url:address},{url:other}]})).savedGroupId;
    const books = await add("Books",0), prints = await add("Print",1,books), second = await add("Other",2);
    const scan = (groupId:string) => post(g+"scan",{groupId,url:address});
    await scan(books);
    const {report} = await scan(prints);
    const element = await post("discovery-elements/save",{url:address,scanId:report.scanId,expectedRevision:0,
      selected:[{id:report.elements[0].id,name:"Help"}]});
    const ordinary = await post("manual-discovery-flows/save",{url:address,expectedRevision:0,name:"Local help",
      steps:[{id:randomUUID(),elementId:element.elements[0].id,action:"click"}]});
    const input = {mode:"save",groupId:books,suiteId:null,name:"Inherited",nodes:[step(address),step(address)]};
    const original = await post(change,{...input,expectedRevision:0});
    const empty = (await post("test-suites",{action:"create",expectedRevision:(await pages()).suiteRevision,
      name:"Explicit",origin})).suites.find((s:{name:string})=>s.name==="Explicit").id;
    const explicit = await post(change,{...input,suiteId:empty,name:"Explicit flow",expectedRevision:1});
    const baseline = await manifest();
    expect(JSON.parse(await readFile(join(w.root,"test-suites.json"),"utf8")).schemaVersion).toBe(1);
    await cp(w.root,join(w.dir,"backup"),{recursive:true});
    await w.restart();
    expect(await manifest()).toEqual(baseline);
    const stale = await preview(books,"detach",address);
    expect(stale.summary).toMatchObject({pages:1,observations:2,ordinary:1,elements:1,inherited:1,explicit:0});
    await scan(books);
    await stale.confirm(409);
    const before = await manifest();
    const detach = await preview(books,"detach",address);
    await detach.confirm();
    await detach.confirm(409);
    expect((await pages(books)).pages.map((p:{url:string})=>p.url)).toEqual([other]);
    expect((await pages(second)).pages).toHaveLength(2);
    await post(g+"scan",{groupId:prints,url:address},409);
    await post(change,{...input,name:"Unreviewed",expectedRevision:2},400);
    await (await preview(books,"restore",address,prints)).confirm();
    const restored = (await pages(books)).pages.find((p:{url:string})=>p.url===address);
    expect(restored.sources.map((s:{groupId:string})=>s.groupId)).toEqual([prints]);
    expect((await post(g+"page",{groupId:prints,url:address})).report.scanId).toBeUndefined();
    const onlyFlows = await preview(empty);
    expect(onlyFlows.summary).toMatchObject({pages:0,explicit:1,tests:0});
    await onlyFlows.confirm();
    await (await preview(books)).confirm();
    const base = await w.restart();
    const retained = await manifest();
    expect(Object.keys(retained).filter(key=>retained[key]!==before[key])).toEqual([join(w.root,"test-suites.json")]);
    expect(Object.keys(retained).sort()).toEqual(Object.keys(before).sort());
    expect((await w.get("")).suites.map((s:{id:string})=>s.id)).toEqual([second]);
    expect((await post("manual-discovery-flows/recall",{url:address})).flows).toEqual(ordinary.flows);
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    await page.locator("#retained-pages").click();
    await page.locator("#retained-search").fill("edition=a");
    await expect(page.locator("#retained-list button")).toHaveCount(2);
    await page.locator("#retained-list button").first().click();
    await expect(page.locator("#retained-list")).toContainText("Saved: Help");
    await page.screenshot({path:info.outputPath("retained.png")});
    await page.keyboard.press("Escape");
    await page.locator("#show-manual-flows").click();
    await page.locator("#manual-flow-history").selectOption(address);
    const picker = page.locator("#manual-flow-selection");
    await picker.selectOption(explicit.id);
    await expect(page.locator("#gf-name")).toHaveValue("Explicit flow");
    await expect(page.locator("#gf-group")).toHaveValue(books);
    await page.locator("#gf-editor").screenshot({path:info.outputPath("retained-flow.png")});
    const draft = await post("components/draft",{groupId:books,suiteId:empty,id:explicit.id,expectedRevision:2});
    expect(draft.suiteChoice).toBeUndefined();
    await post(change,{...input,expectedRevision:2,name:"Unrelated"},400);
    await post(change,{...input,id:original.id,expectedRevision:2,nodes:[step(other)]},400);
    await page.getByLabel("Select step 1",{exact:true}).check();
    page.once("dialog",dialog=>dialog.accept("Extract"));
    const [response] = await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/components/change")),
      page.getByRole("button",{name:"Save as Flow",exact:true}).click(),
    ]);
    expect(response.ok()).toBe(true);
    const copy = await response.json();
    expect(copy.id).not.toBe(explicit.id);
    await expect(page.locator("#gf-status")).toHaveText("Saved subset: Extract");
    const edited = await post(change,{...input,id:original.id,expectedRevision:3,name:"Edited"});
    expect(edited.id).toBe(original.id);
    const again = (await post("test-suites",{action:"create",origin,name:"Books",expectedRevision:(await pages()).suiteRevision}))
      .suites.find((s:{name:string})=>s.name==="Books");
    expect(again.id).not.toBe(books);
    expect((await pages(again.id)).pages).toEqual([]);
    const bundle = await post("transfer/export");
    await w.restart("import");
    await post("transfer/import",bundle);
    await w.restart("import");
    expect((await pages()).pages[0].sources.filter((s:{retained:string})=>s.retained==="deleted")).toHaveLength(2);
    expect((await post("components/library")).map((f:{id:string})=>f.id)).toEqual([original.id,explicit.id,copy.id]);
    await w.restart("backup");
    expect((await pages(books)).pages[0].sources).toHaveLength(2);
    expect((await post("components/library")).map((f:{id:string})=>f.id)).toEqual([original.id,explicit.id]);
  } finally {await w.cleanup();}
});

test("mixed sites, query-specific keyboard review beyond ten rows, pending changes and a neutral return", async ({browser,page,request},info)=>{
  const w = await workspace(browser,request), other = w.origin.replace("127.0.0.1","localhost");
  const loc = (id:string)=>page.locator("#"+id), click = (id:string)=>loc(id).click();
  const addresses = [w.origin+"/book?edition=1",...Array.from({length:9},(_,i)=>w.origin+"/items/"+i),
    w.origin+"/book?edition=2", other+"/book?edition=2",w.origin+"/failed"];
  const feedback = loc("suite-scan-feedback"), url = loc("element-group-page-url"), rows = loc("element-group-results").locator("button");
  const table = page.getByRole("table",{name:"Discovered elements"});
  const picker = loc("review-page-picker");
  async function choose(index:number,state:string) {
    await picker.locator("summary").click();
    await picker.locator("input").fill(addresses[index]);
    const match = picker.getByRole("button");
    await expect(match).toHaveCount(1);
    await expect(match).toContainText(state);
    await page.keyboard.press("Tab");
    await expect(match).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(url).toHaveText(addresses[index]);
  }
  try {
    await page.goto(w.base);
    await click("nav-discovery");
    await click("element-group-new");
    await loc("element-group-name").fill("Library");
    await page.getByText("Paste URLs",{exact:true}).click();
    await page.getByLabel("One URL per line").fill(addresses.join("\n"));
    await click("element-group-import");
    await click("element-group-save");
    await expect(rows.first()).toBeVisible();
    const id = await loc("workspace-suite").inputValue();
    await click("element-group-scan");
    for (const i of [0,10,11,12]) await loc("suite-scan-options").locator("input").nth(i).check();
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/scan") && r.request().postDataJSON().url === addresses[12]),
      click("suite-scan-start")
    ]);
    await expect(feedback).toContainText("3 of 13 scanned");
    await expect(feedback).toContainText("1 failed");
    await expect(loc("element-group-scan")).toBeEnabled();
    await rows.first().click();
    const label = table.getByRole("textbox").first(), box = table.getByRole("checkbox").first();
    await label.fill("First edition");
    await box.check();
    await choose(10,"Scanned");
    await expect(label).toHaveValue("button1");
    await expect(box).not.toBeChecked();
    await choose(12,"Failed");
    await expect(loc("element-group-rescan")).toHaveText("Retry scan");
    await choose(2,"Not scanned");
    await expect(loc("element-group-rescan")).toHaveText("Scan selected URL");
    await page.setViewportSize({width:390,height:844});
    await picker.locator("summary").click();
    await picker.locator("input").fill("edition=2");
    await expect(picker.getByRole("button")).toHaveCount(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({path:info.outputPath("query-picker.png")});
    await page.keyboard.press("Escape");
    await choose(11,"Scanned");
    await choose(0,"Scanned");
    await expect(label).toHaveValue("First edition");
    await expect(box).toBeChecked();
    expect(w.visits).toEqual(["/book?edition=1","/book?edition=2","/book?edition=2","/failed"]);
    await click("nav-existing");
    await loc("pending-elements").locator('[value="cancel"]').click();
    await expect(box).toBeChecked();
    await click("nav-existing");
    await loc("pending-elements").locator('[value="save"]').click();
    await expect(loc("edit-suite")).toBeVisible();
    expect((await w.post("discovery-elements/recall",{url:addresses[0]})).elements[0].name).toBe("First edition");
    await click("nav-discovery");
    await expect(loc("workspace-suite")).toBeHidden();
    await expect(rows).toHaveCount(0);
    await expect(loc("element-group-scan")).toBeDisabled();
  } finally {await w.cleanup();}
});

test("filter and cancel from neutral, discard a live edit and reload from an active suite",async ({browser,page,request})=>{
  const w = await workspace(browser,request);
  const loc = (id:string)=>page.locator("#"+id), click = (id:string)=>loc(id).click();
  const rows = loc("element-group-results").locator("button"), feedback = loc("suite-scan-feedback");
  try {
    const url = w.origin.replace("127.0.0.1","localhost")+"/book?edition=2";
    const {savedGroupId:id} = await w.post("discovery-url-groups/save",{expectedRevision:0,name:"Library",
      newSuiteName:"Library",pages:[{url:w.origin+"/home"},{url}]});
    await page.goto(w.base);
    await click("nav-discovery");
    await click("discovery-open-suite");
    await loc("discovery-suite-search").fill("not present");
    await expect(loc("discovery-suite-confirm")).toBeDisabled();
    await loc("discovery-suite-search").fill("localhost");
    await expect(loc("discovery-suite-choice").locator("option")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(loc("discovery-suite-picker")).toBeHidden();
    await expect(rows).toHaveCount(0);
    await openDiscoverySuite(page,id);
    await rows.last().click();
    await click("element-group-rescan");
    const table = page.getByRole("table",{name:"Discovered elements"});
    await table.getByRole("textbox").first().fill("Discard me");
    await table.getByRole("checkbox").first().check();
    await click("nav-existing");
    await loc("pending-elements").locator('[value="discard"]').click();
    await expect(loc("edit-suite")).toBeVisible();
    expect((await w.post("discovery-elements/recall",{url})).elements).toEqual([]);
    await click("nav-discovery");
    await openDiscoverySuite(page,id);
    await expect(feedback).toContainText("1 of 2 scanned");
    await page.reload();
    await click("nav-discovery");
    await page.waitForLoadState("networkidle");
    await expect(rows).toHaveCount(0);
    await expect(feedback).toBeEmpty();
    await expect(loc("element-group-scan")).toBeDisabled();
  } finally {await w.cleanup();}
});

test("F06 counts distinct observed URLs independently of source choice and routes new pages explicitly",async ({browser,page,request},info)=>{
  const w = await workspace(browser,request);
  const g = "discovery-url-groups/", url = w.origin+"/first", other = w.origin+"/other";
  try {
    const {savedGroupId:id} = await w.post(g+"save",{expectedRevision:0,name:"Books",pages:[{url},{url:other}]});
    const {savedGroupId:second} = await w.post(g+"save",{expectedRevision:1,name:"Editions",initialSuiteId:id,pages:[{url}]});
    for (const groupId of [id,second]) await w.post(g+"scan",{url,groupId});
    await page.goto(w.base);
    await page.locator("#nav-discovery").click();
    await openDiscoverySuite(page,id);
    const rows = page.locator("#element-group-results button"), feedback = page.locator("#suite-scan-feedback");
    await expect(feedback).toContainText("1 of 2 scanned");
    for (const name of [/Books/,/Editions/]) {
      await rows.first().click();
      await page.getByRole("dialog",{name:"Choose page observation"}).getByRole("button",{name}).click();
      await expect(page.locator("#element-group-page-url")).toHaveText(url);
      await expect(feedback).toContainText("1 of 2 scanned");
      await rows.last().click();
      await expect(page.locator("#element-group-page-url")).toHaveText(other);
      await expect(feedback).toContainText("1 of 2 scanned");
    }
    expect(w.visits).toEqual(["/first","/first"]);
    await page.screenshot({path:info.outputPath("overlap.png")});
    for (const path of ["/new","/next"]) {
      await page.locator("#element-group-add-urls").click();
      await page.getByLabel("Page 1 URL",{exact:true}).fill(w.origin+path);
      await page.getByRole("button",{name:"Add to suite",exact:true}).click();
      await expect(page.locator("#element-group-page-url")).toHaveText(w.origin+path);
    }
    const {groups} = await w.post(g+"list");
    expect(groups.map((x:{pages:{url:string}[]})=>x.pages.map(p=>p.url))).toEqual([
      [url,other],[url],[w.origin+"/new",w.origin+"/next"]
    ]);
    const {savedGroupId:third} = await w.post(g+"save",{expectedRevision:4,name:"Offline",initialSuiteId:id,pages:[{url}]});
    w.failVisits();
    await w.post(g+"scan",{url,groupId:third});
    await page.reload();
    await page.locator("#nav-discovery").click();
    await openDiscoverySuite(page,id);
    await expect(feedback).toContainText("1 of 4 scanned");
    await expect(feedback).toContainText("1 failed");
    await rows.first().click();
    await page.getByRole("dialog",{name:"Choose page observation"}).getByRole("button",{name:/Offline/}).click();
    await expect(page.locator("#element-group-rescan")).toHaveText("Retry scan");
    await rows.nth(1).click();
    await expect(feedback).toContainText("1 of 4 scanned");
    await expect(feedback).toContainText("1 failed");
    await w.restart();
    expect((await w.get("")).groupAssignments.filter((a:{designated:boolean})=>a.designated)).toEqual([
      {groupId:groups[2].id,suiteId:id,designated:true}
    ]);
  } finally { await w.cleanup(); }
});
