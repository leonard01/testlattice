import {builderCommand} from "./graphical-controls.js";
import {test,expect,type Page} from "@playwright/test";
import {createServer} from "node:http";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {websiteDirectory} from "../src/site-storage.js";
import {createVisualStorage} from "../src/visual-storage.js";
import {createReviewServer} from "../src/review-server.js";
import {button,listen} from "./visual-fixture.js";

async function createDraft(page:Page,app:string,home:string,eligible:number){
  const click=(name:string)=>builderCommand(page,name);
  const field=(name:string)=>page.getByLabel(name,{exact:true});
  const builder=page.locator("#visual-builder");
  const prop=(name:string)=>builder.getByLabel(name,{exact:true});
  const start=prop("Starting page");
  await page.goto(app);
  await click("Discovery");await click("Elements");await click("New suite");
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("textbox",{name:"Suite name"}).fill("Check headings");
  await field("Page 1 URL").fill(home);
  if (!eligible) await dialog.getByRole("checkbox",{name:"Starting page"}).uncheck();
  if (eligible===2) {
    await click("Add URL");
    await field("Page 2 URL").fill(home+"catalog");
    await dialog.getByRole("checkbox",{name:"Starting page"}).last().check();
  }
  await click("Create suite");
  await click("Visual Test Builder (Experimental)");
  await builder.getByRole("button",{name:"New Test",exact:true}).click();await dialog.getByLabel("Test name").fill("Quick check");
  await expect(dialog.getByLabel("Starting page")).toHaveCount(0);
  await click("Create test");
  await expect(start).toHaveValue(eligible===1 ? home : "");
  const operation=async(name:string,action:string)=>{
    const done=page.waitForResponse(r=>r.url().endsWith("/visual-drafts/"+action));
    await click(name);
    const response=await done;
    expect(response.ok(),await response.text()).toBe(true);
    await expect(builder).not.toHaveAttribute("inert");
    return response.json();
  };
  return {builder,prop,click,start,operation};
}

for(const eligible of [0,2]) test("Begin test with "+eligible+" eligible pages saves incomplete and guards approval",async({page,browser})=>{
  const root=await mkdtemp(join(tmpdir(),"g7-start-"));
  const server=await createReviewServer(root,browser),site=createServer((req,res)=>res.end("<h1>Welcome</h1>"));
  try {
    const app=await listen(server),home=await listen(site)+"/";
    const {builder,prop,click,start,operation}=await createDraft(page,app,home,eligible);
    await expect(start.locator("option")).toHaveCount(eligible+1);
    const {record}=await operation("Save draft","save");
    expect(record.status).toBe("Incomplete");
    await click("Clear canvas");await operation("Open draft","open");
    const begin=builder.locator('[data-id="start"].vb-node');
    await begin.click();
    await expect(start).toHaveValue("");
    await click("Validate");
    await expect(builder.locator("#vb-results")).toContainText("Begin test");
    await expect(button(page,"Approve")).toBeDisabled();
    const blocked=await page.request.post(app+"/api/run",{data:{id:record.testId,testSuiteId:record.suiteId,baseURL:home},headers:{Origin:app}});
    expect(blocked.ok()).toBe(false);
    if (!eligible) return;
    await start.selectOption(home);
    await click("Add verification");await prop("Expected text").fill("Welcome");
    await operation("Validate","validate");
    await click("Standard editor");await click("Graphical builder");
    await begin.click();await expect(start).toHaveValue(home);
    await start.selectOption(home+"catalog");
    await expect(button(page,"Approve")).toBeDisabled();
    await click("Validate");
    await expect(builder.locator("#vb-results [data-level=error]").first()).toBeVisible();
    const saved=await operation("Save draft","save");
    expect(saved.record.status).toBe("Incomplete");
    await click("Clear canvas");
    const {graph}=await operation("Open draft","open");
    expect(graph.page).toBe(home+"catalog");
    expect(graph.blocks[0]).toMatchObject({page:home,expected:"Welcome"});
  } finally {server.close();site.close();await rm(root,{recursive:true,force:true});}
});

test("Compact builder saves, verifies, validates and runs an exact heading in both themes",async({page,browser})=>{
  const root=await mkdtemp(join(tmpdir(),"builder-header-"));
  const server=await createReviewServer(root,browser);
  const site=createServer((_req,res)=>{res.setHeader("Content-Type","text/html");res.end("<h1>Welcome</h1>");});
  try {
    await page.setViewportSize({width:1500,height:1050});
    const app=await listen(server),home=await listen(site)+"/";
    const {builder,click,prop,operation}=await createDraft(page,app,home,1);
    const state=builder.locator("#vb-check-state");
    const bar=builder.locator(".vb-bar"),tools=builder.locator(".vb-toolbar");
    await expect(state).toHaveText("Not validated");
    await expect(builder.getByRole("button",{name:/^Validate/})).toHaveCount(1);
    await expect(builder.locator("#vb-approve")).toBeDisabled();
    for (const theme of ["dark","light"]) {
      await page.locator("#appearance").selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
      await click("Library");
      await expect(builder.locator("#vb-library")).toBeHidden();
      await click("Library");
      await expect(builder.locator("#vb-library")).toBeVisible();
      await button(page,"Add Step").press("Enter");
      const picker=builder.locator("#vb-insert-menu");
      await expect(picker.locator("#vb-insert-options button")).toHaveText(["Action","Verification","Reusable flow","Page transition","IF condition"]);
      await page.keyboard.press("Escape");
      await expect(picker).toBeHidden();
      await expect(button(page,"Add Step")).toBeFocused();
      expect((await bar.boundingBox())!.height+(await tools.boundingBox())!.height).toBeLessThan(135);
      await click("Zoom in");
      await expect(builder.locator("#vb-scale")).toHaveText("120%");
      await click("Fit view");
      await click("Auto layout");
    }
    await click("Add verification");
    await prop("Expected text").fill("Welcome");
    await operation("Save draft","save");
    await expect(state).toHaveText("Not validated");
    await expect(builder.locator("#vb-counts")).toContainText("0 errors");
    await click("Verify");
    await page.locator(".verify-panel").getByLabel("Verification scope").selectOption("entire");
    await click("Review scope");
    await click("Confirm and verify");
    await expect(page.locator(".verify-status")).toContainText("Verification · scope passed",{timeout:15000});
    await click("Close results");
    await operation("Validate","validate");
    await expect(state).toHaveText("Validated");
    await prop("Expected text").fill("Changed");
    await expect(state).toHaveText("Not validated");
    await expect(builder.locator("#vb-approve")).toBeDisabled();
    await click("Undo");
    await expect(prop("Expected text")).toHaveValue("Welcome");
    await operation("Validate","validate");
    page.once("dialog",d=>d.accept());
    const {record}=await operation("Approve","approve");
    expect(record.version).toBe(1);
    await expect(builder.locator("#vb-approve")).toBeHidden();
    await expect(state).toHaveText("Approval saved");
    await expect(builder.locator("#vb-path")).toHaveText("Saved revision · v1");
    await expect(builder.locator("#vb-reason")).toContainText("recheck current sources");
    await click("Run saved revision");
    await click("Run this revision");
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed",{timeout:15000});
  } finally {server.close();site.close();await rm(root,{recursive:true,force:true});}
});

test("Saved graphical draft moves between compatible suites and stays discoverable under the right filter", async({page,browser})=>{
  const root=await mkdtemp(join(tmpdir(),"visual-suites-"));
  const server=await createReviewServer(root,browser),site=createServer((req,res)=>res.end("<h1>Welcome</h1>"));
  try {
    const app=await listen(server),home=await listen(site)+"/";
    const catalogue=await (await page.request.get(app+"/api/test-suites")).json();
    const created=await page.request.post(app+"/api/test-suites",{headers:{Origin:app},data:{
      action:"create",expectedRevision:catalogue.revision,name:"Other suite",origin:new URL(home).origin}});
    expect(created.ok(),await created.text()).toBe(true);
    const other=(await created.json()).suites.find((s:{name:string})=>s.name==="Other suite").id;
    const {builder,click,operation}=await createDraft(page,app,home,0);
    const {record}=await operation("Save draft","save");
    const picker=builder.locator("#vb-suite");
    await click("Test details");
    await expect(picker).toHaveValue(record.suiteId);
    await picker.selectOption(other);
    page.once("dialog",d=>d.accept());
    const result=await operation("Move draft","move");
    expect(result.record).toMatchObject({suiteId:other,testId:record.testId});
    expect(result.record.stamp).not.toEqual(record.stamp);
    await expect(builder.locator("#vb-context")).toContainText("Other suite");
    await click("Test Management");
    const row=page.locator("#catalog-rows tr").filter({hasText:"Quick check"});
    await expect(row).toContainText("Other suite");
    const filter=page.locator("#edit-suite");
    await filter.selectOption(record.suiteId);
    await expect(row).toHaveCount(0);
    await filter.selectOption("");
    await expect(row).toHaveCount(1);
    await row.getByRole("button",{name:"Open draft Quick check"}).click();
    await expect(builder.locator("#vb-dirty")).toHaveText("Incomplete");
    await expect(page.locator("#workspace-suite")).toHaveValue(other);
    await expect(builder.locator("#vb-title")).toHaveText("Quick check");
  } finally {server.close();site.close();await rm(root,{recursive:true,force:true});}
});

test("Find text location reviews an exact prefix and only offers a unique observed area",async({page,browser})=>{
  test.setTimeout(90000);
  const root=await mkdtemp(join(tmpdir(),"g7-area-"));
  const traffic:string[]=[];
  const server=await createReviewServer(root,browser),site=createServer((req,res)=>{
    traffic.push(req.url!);
    res.setHeader("Content-Type","text/html");
    res.end('<main><h1>Welcome back</h1><p>Same</p><p>Same</p><div id="count" role="status">1 task</div></main>');
  });
  try {
    const app=await listen(server),home=await listen(site)+"/";
    const {builder,prop,click,operation}=await createDraft(page,app,home,1);
    await click("Add verification");
    await expect(prop("Scope")).toBeHidden();
    const dialog=page.locator(".verify-panel");
    for(const [text,verdict,message] of [
      ["Welcome","assertion failed","No exact match"],
      ["Same","scope passed","Location is ambiguous"],
      ["1 task","scope passed","One exact match"]
    ]) {
      await prop("Expected text").fill(text);
      traffic.length=0;
      await click("Find text location");
      await expect(dialog.getByLabel("Verification scope")).toHaveValue("through");
      await click("Review scope");
      await expect(dialog).toContainText("can change real data");
      expect(traffic).toEqual([]);
      await click("Confirm and verify");
      await expect(dialog.locator(".verify-status")).toContainText("Verification · "+verdict,{timeout:15000});
      await expect(dialog).toContainText(message);
      expect(traffic).toEqual(["/"]);
      if(text!=="1 task") {
        await expect(dialog.getByRole("button",{name:/Refine search/})).toHaveCount(0);
        await click("Close results");
      }
    }
    await click("Refine search to count");
    await expect(builder.locator("#vb-properties")).toContainText("Area count");
    expect((await (await page.request.get(app+"/api/history")).json()).total).toBe(0);
    await operation("Save draft","save");
    await click("Clear canvas");
    const {graph}=await operation("Open draft","open");
    expect(graph.blocks[0]).toMatchObject({assertion:"find-text",scope:"region",expected:"1 task",region:{locator:{by:"id",value:"count"}}});
    await operation("Validate","validate");
    page.once("dialog",d=>d.accept());
    await operation("Approve","approve");
    await builder.getByRole("button",{name:"Run approved v1",exact:true}).click();await click("Run this revision");
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed",{timeout:15000});
  } finally {server.close();site.close();await rm(root,{recursive:true,force:true});}
});

test("Unsigned legacy graphical approval is inspectable and only the new approved revision runs",async({page,browser})=>{
  const root=await mkdtemp(join(tmpdir(),"g7-legacy-"));
  const server=await createReviewServer(root,browser),site=createServer((req,res)=>res.end("Fixture"));
  try {
    const app=await listen(server),home=await listen(site)+"/";
    const {builder,click,operation}=await createDraft(page,app,home,1);
    const suiteId=await page.locator("#workspace-suite").inputValue();
    page.on("dialog",d=>d.accept());
    await click("Clear canvas");
    // Write a separate historical fixture through the pre-signing storage contract.
    const unused=async()=>{throw Error("This URL-only fixture has no external sources.");};
    const old=createVisualStorage(root,async()=>({pages:[home],flows:[],targets:unused,recall:unused,source:unused}),async()=>{});
    const graph={schemaVersion:1,suiteId,name:"Archived URL",description:"",page:home,grouping:false,
      moved:[],expanded:[],closedVisits:[],links:[{from:"start",to:"item-1"},{from:"item-1",to:"end"}],
      blocks:[{key:"item-1",kind:"Verification",assertion:"assert-url",page:home,expected:"/"}]};
    const review=await old.handle("validate",{suiteId,graph});
    if(!("ticket" in review)) throw Error("Expected a validation ticket");
    const saved=await old.handle("approve",{suiteId,graph,ticket:review.ticket});
    if(!("record" in saved) || !saved.record || !("fileId" in saved.record)) throw Error("Missing legacy record");
    const id=saved.record.fileId;
    const path=join(websiteDirectory(root,home),id);
    const original=await readFile(path,"utf8");
    expect(JSON.parse(original).signature).toBeUndefined();
    await click("Refresh library");
    const archive=builder.locator(".vb-record").filter({hasText:"Archived URL"});
    await expect(archive).toContainText("Inspection only");
    await expect(archive.getByRole("button",{name:"Run approved v1"})).toHaveCount(0);
    const response=await page.request.post(app+"/api/run",{data:{id,approvedRevision:id,testSuiteId:suiteId,baseURL:home},headers:{Origin:app}});
    expect(response.ok()).toBe(false);
    await operation("Edit as draft","open");
    await operation("Validate","validate");
    const next=await operation("Approve","approve");
    expect(next.record).toMatchObject({version:2,runnable:true});
    await click("Run approved v2");await click("Run this revision");
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed",{timeout:15000});
    expect(await readFile(path,"utf8")).toBe(original);
  } finally {server.close();site.close();await rm(root,{recursive:true,force:true});}
});
