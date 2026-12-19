import {diagnoseSuiteTraces, builderCommand} from "./graphical-controls.js";
import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, rm, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";
import { createReviewServer } from "../src/review-server.js";
import { websiteDirectory } from "../src/site-storage.js";
import { authorJourney, authorOverview, button, listen } from "./visual-fixture.js";

test.use({actionTimeout: 7000});

function controls(page:Page) {
  const builder = page.locator("#visual-builder");
  const click = (name: string) => builderCommand(builder,name);
  const field = (name:string) => builder.getByLabel(name,{exact:true});
  const accept = (value?:string) => page.once("dialog",d=>d.accept(value));
  const result = builder.locator("#vb-result");
  const records = builder.locator("#vb-records");
  const enter = async (app:string) => {
    await page.goto(app);
    await button(page,"Discovery").click();
    await button(page,"Visual Test Builder (Experimental)").click();
    if (!await page.locator("#workspace-suite").inputValue()) await page.locator("#workspace-suite").selectOption({index:1});
    await expect(builder.locator("#vb-options")).toContainText("Browse packages");
  };
  const operation = async (name:string,action:string) => {
    const done = page.waitForResponse(r=>r.url().endsWith("/visual-drafts/"+action));
    await click(name);
    const response = await done;
    const data = await response.json();
    expect(response.ok(),data.error).toBeTruthy();
    await expect(builder).not.toHaveAttribute("inert");
    return data;
  };
  return {click,field,accept,result,records,enter,operation,builder};
}

test("approved repeated visits, shared suite execution, equivalent effects and immutable evidence",async({page,browser,request})=>{
  test.setTimeout(90_000);
  const root=await mkdtemp(join(tmpdir(),"g4-"));
  const site=createMultiPageFixture(),server=await createReviewServer(root,browser);
  const {click,field,accept,operation,builder}=controls(page);
  try {
    const home=await listen(site)+"/",app=await listen(server);
    const post=(path:string,data:unknown)=>request.post(app+"/api/"+path,{data,headers:{Origin:app}});
    const get=async(path:string)=>(await request.get(app+"/api/"+path)).json();
    await page.goto(app);
    await button(page,"Discovery").click();
    await authorJourney(page,home);
    await button(page,"Visual Test Builder (Experimental)").click();
    await expect(builder.locator("#vb-options")).toContainText("Browse packages");
    const suiteId=await page.locator("#workspace-suite").inputValue();
    await click("New Test");
    await field("Test name").fill("Repeated catalog");
    await click("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    for(let i=0;i<2;i++){
      if(i){
        await click("Add page transition");
        await field("Transition type").selectOption("navigate");
        await field("Expected destination").selectOption(home);
      }
      await click("Add reusable flow");
      await field("Saved flow").selectOption({index:1});
    }
    await click("Add verification");
    await builder.getByText("Advanced options",{exact:true}).click();
    await field("Assertion").selectOption("assert-text");
    await field("Target by").selectOption("id");
    await field("Target value").fill("catalog-project");
    await field("Matching").selectOption("contains");
    await field("Scope").selectOption("target");
    await field("Expected text").fill("Project: Sandbox project");
    const {record:d}=await operation("Save draft","save");
    expect((await post("run",{id:d.testId,baseURL:home,testSuiteId:suiteId})).ok()).toBe(false);
    await operation("Validate","validate");
    accept();
    const {record,definition}=await operation("Approve","approve");
    const id=record.fileId,file=join(websiteDirectory(root,home),id);
    const bytes=await readFile(file,"utf8");
    const snapshot=JSON.parse(bytes);
    expect(snapshot.bindings).toHaveLength(2);
    expect(snapshot.bindings[0].key).not.toEqual(snapshot.bindings[1].key);
    const traffic:string[]=[];
    site.on("request",r=>traffic.push(r.url!));
    await field("Expected text").fill("Unapproved expectation");
    await click("Run approved v1");
    const start=page.waitForResponse(r=>r.url().endsWith("/api/run"));
    await button(page,"Run this revision").click();
    const runId=(await (await start).json()).id;
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed",{timeout:30000});
    const first=(await get("runs/"+runId)).report;
    expect(first.steps.map((s:{id:string})=>s.id)).toEqual(definition.steps.map((s:{id:string})=>s.id));
    expect(first.steps.at(-1).observed).toContain("Project: Sandbox project");
    expect(traffic).toEqual(["/","/catalog","/","/catalog"]);
    await button(page,"Close results").click();
    await expect(field("Expected text")).toHaveValue("Unapproved expectation");
    const catalogue=await get("test-suites");
    const standard={schemaVersion:1,title:"Open project",id:"standard",version:1,steps:[
      {id:"open",description:"Start",action:{kind:"navigate",url:home}},
      {id:"check",description:"Verify",action:{kind:"assert-url",expected:home,provenance:"human-confirmed"}}]};
    const response=await post("save",{baseURL:home,definition:standard,testName:standard.title,
      suiteChoice:{id:suiteId,expectedRevision:catalogue.revision}});
    expect(response.ok(),await response.text()).toBe(true);
    const other=(await response.json()).id;
    diagnoseSuiteTraces(browser);
    const batch=await post("suites",{ids:[other,id],testSuiteId:suiteId});
    expect(batch.status(),await batch.text()).toBe(202);
    const path="suites/"+(await batch.json()).id;
    await expect.poll(async()=>(await get(path)).state,{timeout:30000}).toEqual("finished");
    const tests=(await get(path+"/report.json")).tests;
    expect(tests.map((t:{verdict:string})=>t.verdict)).toEqual(["passed","passed"]);
    const second=(await get("runs/"+tests[1].runId)).report;
    const semantic=(report:typeof first)=>report.steps.map(({durationMs,...s}:{durationMs:number})=>s);
    expect(semantic(second)).toEqual(semantic(first));
    expect(traffic).toEqual(["/","/catalog","/","/catalog","/","/","/catalog","/","/catalog"]);
    // A separate tab keeps the unsaved working copy mounted while the user
    // selects the exact same file through the ordinary Run Tests controls.
    const runTab=await page.context().newPage();
    const openSuite=async()=>{
      await runTab.goto(app);
      await runTab.locator("#nav-run").click();
      await runTab.locator("#suite-site").selectOption(suiteId);
      await expect(runTab.locator("#suite-test-list input")).toHaveCount(2);
    };
    await openSuite();
    await button(runTab,"Select first 10").click();
    const launched=runTab.waitForResponse(r=>r.url().endsWith("/api/suites"));
    await button(runTab,"Run selected suite").click();
    const mixed=await (await launched).json();
    await expect(runTab.locator("#suite-status")).toContainText("Suite complete",{timeout:30000});
    const members=(await get("suites/"+mixed.id+"/report.json")).tests;
    expect(members.map((m:{fileId:string})=>m.fileId).sort()).toEqual([id,other].sort());
    const selected=members.find((m:{fileId:string})=>m.fileId===id);
    expect(semantic((await get("runs/"+selected.runId)).report)).toEqual(semantic(first));
    const history=await get("runs/"+runId+"/graph");
    expect(history.history.map((r:{id:string})=>r.id)).toContain(tests[1].runId);
    expect(history.steps.filter((step:{meta?:{flow?:string}})=>step.meta?.flow)).toHaveLength(6);
    await operation("Validate","validate");
    accept();
    const next=await operation("Approve","approve");
    expect(next.record.testId).toBe(record.testId);
    expect(next.record.version).toBe(2);
    const active=(await get("tests")).tests.filter((t:{kind:string})=>t.kind==="graphical");
    expect(active.map((t:{id:string})=>t.id)).toEqual([next.record.fileId]);
    expect((await post("run",{id,testSuiteId:suiteId,baseURL:home})).ok()).toBeFalsy();
    await openSuite();
    await runTab.locator("#approved-tests").selectOption(next.record.fileId);
    const sentNegative=runTab.waitForResponse(r=>r.url().endsWith("/api/run"));
    await button(runTab,"Run selected test").click();
    const negativeId=(await (await sentNegative).json()).id;
    await expect(runTab.locator("#run-summary")).toContainText("FAILED",{timeout:30000});
    const failed=(await get("runs/"+negativeId)).report;
    expect(failed.status).toBe("assertion-failed");
    await runTab.close();
    await click("Run approved v2");
    const dialog=page.getByRole("dialog",{name:"Run approved revision"});
    await button(page,"Run this revision").click();
    await expect(dialog.getByRole("status")).toContainText("assertion-failed",{timeout:30000});
    const sameVersion=(await get("runs/"+negativeId+"/graph")).history.find((r:{fileId:string;id:string})=>
      r.fileId===next.record.fileId && r.id!==negativeId);
    expect(semantic((await get("runs/"+sameVersion.id)).report)).toEqual(semantic(failed));
    await button(page,"Inspect history").click();
    const view=page.getByRole("dialog",{name:"Execution history"});
    await view.locator('.result-map [data-state="assertion-failed"]').click();
    await expect(view.locator('.execution-card[data-state="assertion-failed"] pre')).toContainText("Unapproved expectation");
    await expect(view.locator('.execution-card[data-state="assertion-failed"] pre')).toContainText("Project: Sandbox project");
    await view.getByLabel("Historical execution").selectOption(negativeId);
    await button(page,"Compare runs").click();
    await expect(view).toContainText("Unchanged");
    await expect(view).not.toContainText("Modified");
    await view.getByLabel("Historical execution").selectOption(runId);
    await button(page,"Compare runs").click();
    await expect(view).toContainText("Modified");
    await button(page,"View selected run").click();
    await expect(view).toContainText(runId);
    await expect(view.locator(".result-map [data-state=passed]")).toHaveCount(definition.steps.length);
    await view.getByRole("button",{name:"Close results"}).click();
    await dialog.getByRole("button",{name:"Close results"}).click();
    // Remove only this fixture's live catalogues. Replay must neither rescan
    // nor silently substitute another page, locator, or flow revision.
    for(const dir of ["discovery-elements","discovery-manual-flows"])
      await rename(join(root,dir),join(root,dir+"-unavailable"));
    const historic=await post("run",{id,approvedRevision:id,testSuiteId:suiteId,baseURL:home});
    expect(historic.status()).toBe(202);
    const historicId=(await historic.json()).id;
    await expect.poll(async()=>(await get("runs/"+historicId)).report?.status,{timeout:30000}).toEqual("passed");
    expect(semantic((await get("runs/"+historicId)).report)).toEqual(semantic(first));
    expect(await readFile(file,"utf8")).toEqual(bytes);
    snapshot.bindings[0].visits[0].steps[0].target=null;
    await writeFile(file,JSON.stringify(snapshot));
    expect((await request.get(app+"/api/runs/"+historicId+"/graph")).status()).toBe(409);
    expect((await post("run",{id,testSuiteId:suiteId,baseURL:home})).ok()).toBeFalsy();
    expect((await post("suites",{ids:[other,id],testSuiteId:suiteId})).ok()).toBeFalsy();
  }finally{
    server.close();site.close();await rm(root,{recursive:true,force:true});
  }
});

test("two approved instances execute their own nested suite component snapshots",async({page,browser,request})=>{
  const root=await mkdtemp(join(tmpdir(),"nested-"));
  const site=createMultiPageFixture(),server=await createReviewServer(root,browser);
  const {click,field,accept,operation,builder}=controls(page);
  try {
    const home=await listen(site)+"/",app=await listen(server);
    await page.goto(app);
    await authorOverview(page,home);
    await button(page,"Visual Test Builder (Experimental)").click();
    await expect(builder.locator("#vb-options")).toContainText("Project overview");
    await click("New Test");
    await field("Test name").fill("Twice through project");
    await click("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    const instanceIds:string[]=[];
    for(let i=0;i<2;i++){
      await click("Add reusable flow");
      const picker=field("Saved flow");
      // Inspecting a flow also reserves a key. Only the authored card's
      // actual identity is meaningful, regardless of the numeric suffix.
      const key=await picker.getAttribute("data-key");
      expect(key).toMatch(/^item-[1-9][0-9]*$/);
      instanceIds.push(key!);
      const value=await picker.locator("option").filter({hasText:"Project overview"}).getAttribute("value");
      await picker.selectOption(value!);
    }
    expect(new Set(instanceIds).size).toBe(2);
    const validation=await operation("Validate","validate");
    if(validation.review) await field("I reviewed these warnings").check();
    accept();
    const {definition}=await operation("Approve","approve");
    const sent=page.waitForResponse(r=>r.url().endsWith("/api/run"));
    await click("Run approved v1");
    await button(page,"Run this revision").click();
    const {id}=await (await sent).json();
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed");
    const report=(await (await request.get(app+"/api/runs/"+id)).json()).report;
    expect(report.steps.map((s:{id:string})=>s.id)).toEqual(definition.steps.map((s:{id:string})=>s.id));
    expect(report.steps).toHaveLength(3);
    for(const [i,child] of report.steps.slice(1).entries()){
      expect(child.id.startsWith(instanceIds[i]+"/")).toBe(true);
      expect(child.componentPath).toEqual(expect.arrayContaining(["Project overview · rev 1","Project heading · rev 1"]));
      expect(child.expected).toEqual("Project setup");
      expect(child.flowText.evidence.count).toBeGreaterThan(0);
    }
  }finally{
    server.close();site.close();await rm(root,{recursive:true,force:true});
  }
});

test("review one exact click, use transient crops, reject stale evidence and stop on missed navigation",async({page,browser,request})=>{
  test.setTimeout(90_000);
  const root=await mkdtemp(join(tmpdir(),"click-"));
  const visits:string[]=[];
  let script="";
  const site=createServer((req,res)=>{
    visits.push(req.url!);
    res.setHeader("Content-Type","text/html");
    res.end(req.url==="/"?`<!doctype html><title>Start</title><a href="/catalog" id="open">Open catalog</a>
      <script>document.querySelector("a").onclick=e=>{${script}}</script>`:"<h1>Package catalog</h1>");
  });
  const server=await createReviewServer(root,browser);
  const {click,field,accept,operation,builder}=controls(page);
  const press=(name:string)=>button(page,name).click();
  try {
    const home=await listen(site)+"/",app=await listen(server);
    await page.goto(app);
    await press("Discovery");
    await press("Elements");
    await press("New suite");
    await page.getByRole("dialog").getByRole("textbox",{name:"Suite name"}).fill("Projects");
    await page.getByLabel("Page 1 URL",{exact:true}).fill(home);
    await press("Create suite");
    await press("Add page");
    await page.getByLabel("Page 1 URL",{exact:true}).fill(home+"catalog");
    await press("Add to suite");
    await press("Scan a single page");
    await page.getByLabel("Page URL",{exact:true}).fill(home);
    await page.locator("#element-preview-enabled").check();
    await page.locator("#builder-preview-opt").check();
    await press("Scan page");
    const link=page.getByRole("region",{name:"Found elements"}).getByRole("row").filter({hasText:"Open catalog"});
    await link.getByRole("button",{name:"Use suggested name"}).click();
    await link.getByRole("checkbox").check();
    await press("Save selected elements");
    await expect(page.locator("#element-discovery")).toContainText("Saved 1 element.");
    await press("Visual Test Builder (Experimental)");
    await click("New Test");
    await field("Test name").fill("One click");
    await click("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    visits.length=0;
    await click("Add action");
    await field("Saved element").selectOption({label:"Open catalog (Link)"});
    await field("Interaction").selectOption("click");
    await click("Enlarge preview");
    await expect(page.getByRole("dialog",{name:"Saved element preview"}).locator("img")).toBeVisible();
    await press("Close preview");
    expect(visits).toEqual([]);
    await click("Add page transition");
    await field("Transition type").selectOption("interaction");
    await field("Expected destination").selectOption(home+"catalog");
    await field("Trigger action").selectOption({index:1});
    accept();
    await operation("Review destination","destination");
    expect(visits).toEqual(["/","/catalog"]);
    await click("Add verification");
    await builder.getByText("Advanced options",{exact:true}).click();
    await field("Assertion").selectOption("assert-url");
    await field("Expected URL").fill("/catalog");
    await operation("Validate","validate");
    accept();
    const {record,definition}=await operation("Approve","approve");
    expect(definition.steps.map((s:{action:{kind:string}})=>s.action.kind)).toEqual(["navigate","click","assert-url"]);
    const snapshot=JSON.parse(await readFile(join(websiteDirectory(root,home),record.fileId),"utf8"));
    expect(JSON.stringify(snapshot.graph)).not.toMatch(/blob:|data:image|observationId|reviewId/);
    const post=(path:string,data:unknown)=>request.post(app+"/api/"+path,{data,headers:{Origin:app}});
    const {testId,fileId,suiteId}=record;
    snapshot.graph.blocks[1].windowMs=3000;
    expect((await post("visual-drafts/validate",{base:fileId,testId,suiteId,graph:snapshot.graph})).ok()).toBe(false);
    const run={id:fileId,baseURL:home,testSuiteId:suiteId};
    const job=async(id:string)=>(await request.get(app+"/api/runs/"+id)).json();
    for(const behavior of ["","e.preventDefault();location.href='/wrong'","e.preventDefault();location.href='http://127.0.0.1:1/blocked'"]) {
      visits.length=0;
      script=behavior;
      const started=await post("run",run);
      expect(started.status()).toBe(202);
      const {id}=await started.json();
      await expect.poll(async()=>(await job(id)).state,{timeout:15000}).toEqual("finished");
      const {report}=await job(id);
      expect(report.status).toBe(script?"execution-error":"passed");
      expect(report.steps[2].status).toBe(script?"skipped":"passed");
      expect(visits).toEqual(script?["/"]:["/","/catalog"]);
    }
    script="e.preventDefault()";
    visits.length=0;
    await click("Run approved v1");
    const sent=page.waitForResponse(r=>r.url().endsWith("/api/run"));
    await press("Run this revision");
    const {id}=await (await sent).json();
    await page.getByLabel("Follow execution").uncheck();
    await expect(page.locator(".result-map [data-state=running]")).toHaveCount(1);
    expect((await post("run",run)).status()).toBe(409);
    await press("Cancel run");
    await expect(page.locator(".execution-view [role=status]")).toContainText("Cancelled");
    const result=await job(id);
    expect(result.report.cancelled).toBe(true);
    expect(result.report.status).toBe("cancelled");
    expect(result.report.steps[2]?.status).not.toBe("passed");
    expect(visits).toEqual(["/"]);

    // Interrupt a different run from the browser side, without requesting
    // cancellation. The guarded click must not be misreported as a pass.
    const interrupted=await post("run",run);
    const interruptedId=(await interrupted.json()).id;
    await expect.poll(async()=>(await job(interruptedId)).progress?.active).toBe(definition.steps[1].id);
    const executing=browser.contexts().find(c=>c!==page.context() && c.pages().some(p=>p.url()===home));
    expect(executing).toBeDefined();
    await executing!.close();
    await expect.poll(async()=>(await job(interruptedId)).state,{timeout:15000}).toBe("finished");
    const failure=await job(interruptedId);
    expect(failure.report.status).toBe("execution-error");
    expect(failure.report.cancelled).toBeUndefined();
    expect(failure.report.steps.at(-1).status).toBe("skipped");

    // A full/unwritable history directory cannot turn a failure into success
    // or suggest a durable record exists.
    await rename(join(root,"run-results"),join(root,"history-backup"));
    await writeFile(join(root,"run-results"),"fixture");
    script="e.preventDefault();location.href='/wrong'";
    const fault=(await (await post("run",run)).json()).id;
    await expect.poll(async()=>(await job(fault)).state,{timeout:15000}).toBe("finished");
    const incomplete=await job(fault);
    expect(incomplete.report.status).toBe("execution-error");
    expect(incomplete.error).toContain("history could not be saved");
  }finally{
    server.close();site.close();await rm(root,{recursive:true,force:true});
  }
});
