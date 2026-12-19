import {diagnoseSuiteTraces, builderCommand, openAdvanced} from "./graphical-controls.js";
import {test,expect} from "@playwright/test";
import {mkdtemp,readFile,rename,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createReviewServer} from "../src/review-server.js";
import {createConditionalFixture} from "../src/demo/conditional-fixture.js";
import {button,listen,authorJourney} from "./visual-fixture.js";
import {createMultiPageFixture} from "../src/demo/multi-page-fixture.js";
import {createServer} from "node:http";
import type {Page} from "@playwright/test";

test.use({actionTimeout:7000});


function verify(page:Page) {
  const view=page.locator(".verify-panel"),status=view.locator(".verify-status");
  const press=(name:string)=>view.getByRole("button",{name,exact:true}).click();
  const target=(name:string)=>view.getByLabel(name,{exact:true});
  const plan=async(kind="entire",id?:string)=>{
    await target("Verification scope").selectOption(kind);
    if (id) await target("Verify target").selectOption(id);
    await press("Review scope");
  };
  const finish=async(verdict="scope passed")=>{
    await expect(view).toContainText("can change real data");
    const started=page.waitForResponse(r=>r.url().endsWith("/verification/start"));
    await press("Confirm and verify");
    const response=await started;
    expect(response.status()).toBe(202);
    await expect(target("Temporary attempt")).toHaveValue((await response.json()).id);
    await expect(status).toContainText("Verification · "+verdict,{timeout:20000});
    await expect(status).toContainText("Current working snapshot");
    console.log(await status.innerText());
  };
  return {view,status,press,plan,finish,target,close:()=>press("Close results")};
}


test("G6-T01,03–05,15–17,21,23,26 standard unsaved diagnosis, correction and comparison",async({page,browser})=>{
  test.setTimeout(90000);
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const html=await readFile("demo/index.html");
  const traffic:string[]=[];
  const site=createServer((req,res)=>{traffic.push(req.url!);if(req.url!=="/") {res.writeHead(404).end();return;}res.setHeader("Content-Type","text/html");res.end(html);});
  const server=await createReviewServer(root,browser);
  try {
    const home=await listen(site)+"/", app=await listen(server);
    const v=verify(page),open=()=>page.locator("#verify-standard").click();
    await page.goto(app);
    const errors:string[]=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.locator("#provider").selectOption("fixture");
    await page.locator("#test-name").fill("Practice tasks");
    await page.locator("#base-url").fill(home);
    const generated=page.waitForResponse(r=>r.url().endsWith("/api/generate"));
    await page.locator("#generate").click();
    const response=await generated;
    expect(response.ok(),await response.text()).toBeTruthy();
    traffic.length=0;
    const second=page.locator("#step-list .step").nth(1);
    const edit=async(value:string)=>{
      await second.getByRole("button",{name:"Edit fields"}).click();
      await second.getByLabel("Expected text").fill(value);
      await button(page,"Apply changes").click();
    };
    await edit("7 tasks, 0 completed");
    await open();
    await v.plan("step","empty");
    await v.finish("assertion failed");
    const failure=v.view.locator('[data-state="assertion-failed"]');
    await expect(failure).toContainText('Expected "7 tasks, 0 completed"');
    await expect(failure).toContainText('Observed "0 tasks, 0 completed"');
    await failure.getByRole("button",{name:"Go to step"}).click();
    await expect(second).toBeFocused();
    await edit("0 tasks, 0 completed");
    await open();
    await expect(v.status).toContainText("Outdated · Working draft changed");
    await v.press("Verify again");
    await v.finish();
    await v.press("Compare attempts");
    await expect(v.view).toContainText("Changed · empty · assertion-failed → passed");
    await v.close();
    await button(page,"Graphical builder").click();
    await page.locator("#vb-verify").click();
    await expect(v.status).toContainText("Current working snapshot");
    await v.plan("through","add");
    await v.finish();
    await expect(v.view.locator("[data-state=passed]")).toHaveCount(4);
    await v.plan();
    await v.finish();
    await expect(v.view.locator("[data-state=passed]")).toHaveCount(9);
    expect(traffic.filter(url=>url==="/")).toHaveLength(4);
    expect(errors).toEqual([]);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});
async function stockDraft(page:Page,site:ReturnType<typeof createConditionalFixture>,app:string,home:string,capture?:(name:string)=>Promise<void>) {
  const b=(name:string)=>button(page,name), f=(name:string)=>page.getByLabel(name,{exact:true});
  const builder=page.locator("#visual-builder");
  const click = (name: string) => builderCommand(builder,name);
  const prop=(name:string)=>builder.getByLabel(name,{exact:true});
  const select=(name:string,value:string|{label:string})=>prop(name).selectOption(value);
  const card=(id:number)=>page.locator('.vb-node[data-id="item-'+id+'"]');
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("dialog",d=>d.accept());
  await page.goto(app);
  await b("Discovery").click();
  await b("Visual Test Builder (Experimental)").click();
  await b("Elements").click();
  await b("New suite").click();
  await page.getByRole("dialog").getByRole("textbox",{name:"Suite name"}).fill("Practice shop");
  await f("Page 1 URL").fill(home);
  await b("Create suite").click();
  await b("Scan a single page").click();
  await f("Page URL").fill(home);
  await b("Scan page").click();
  for(const caption of ["In stock","Reserve item","Notify me","Finish visit","Eligible","Buy now","Member","Delivery","Collection","Quantity"]){
    const row=page.getByRole("region",{name:"Found elements"}).getByRole("row").filter({hasText:caption});
    await row.getByRole("button",{name:"Use suggested name"}).click();
    await row.getByRole("checkbox").check();
  }
  await b("Save selected elements").click();
  await expect(page.getByText(/10 at saved positions/).first()).toBeVisible();
  const traffic:string[]=[];
  site.on("request",r=>traffic.push(r.url!));
  await b("Visual Test Builder (Experimental)").click();
  if (capture) {
    await builder.scrollIntoViewIfNeeded();
    await capture("00-default");
  }
  await click("New Test");
  await prop("Test name").fill("Practice stock");
  await click("Create test");
  await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
  async function operation(label:string,path:string) {
    const done=page.waitForResponse(r=>r.url().endsWith("/visual-drafts/"+path));
    await click(label);
    const response=await done;
    expect(response.ok(),await response.text()).toBeTruthy();
    await expect(builder).not.toHaveAttribute("inert");
    return response.json();
  }
  const action=async(label:string)=>{
    await click("Add action");
    await select("Saved element",{label:label+" (Button)"});
    await select("Interaction","click");
  };
  const arm=async(id:number,choice:string)=>{await card(id).click();await click("Insert on "+choice);};

  await click("Add IF");
  await select("Observation","checked");
  await select("Condition element",{label:"In stock"});
  await arm(1,"TRUE");await action("Reserve item");
  await arm(1,"FALSE");await action("Notify me");
  await action("Finish visit");
  await click("Add verification");
  return {b,builder,click,prop,select,operation,card,errors,traffic};
}

test("G6-T02–04,06–07,10–14,21–22,24,26,28–30 scoped branch effects and approved coverage",async({page,browser,request})=>{
  test.setTimeout(180_000);
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const server=await createReviewServer(root,browser), site=createConditionalFixture();
  const app=await listen(server), home=await listen(site)+"/";
  const get=async(path:string)=>(await request.get(app+"/api/"+path)).json();
  try {
    const {b,builder,click,prop,select,operation,card,errors,traffic}=await stockDraft(page,site,app,home);
    const v=verify(page);
    await click("Verify");
    await v.plan();
    await expect(v.view.getByRole("alert")).toContainText("Blocked");
    await v.plan("step","item-5");
    await expect(v.view.getByRole("alert")).toContainText("Isolation");
    await v.press("Review required prefix");
    await expect(v.view).toContainText("Outside scope · item-6");
    expect(traffic).toEqual([]);
    await v.finish();
    expect(site.effects).toEqual(["reserve","continue"]);
    await expect(v.view.locator('[data-state=passed], [data-state=TRUE]')).toHaveCount(4);
    await v.close();
    await expect(builder.getByText(/Text · Exact · Visible page text/)).toBeVisible();
    await prop("Expected text").fill("Visit complete");
    await click("Standard editor");
    await page.locator("#vb-verify-standard").click();
    await expect(v.status).toContainText("Outdated · Working draft changed");
    await expect(v.status).toContainText("outside a verified prefix");
    expect(site.effects).toEqual(["reserve","continue"]);
    site.configure({});
    await v.plan("through","item-1");
    await v.finish();
    await expect(v.view.locator("[data-state=FALSE]")).toHaveCount(1);
    expect(site.effects).toEqual([]);
    await v.plan("through","item-3");
    await v.finish("target not reached");
    await expect(v.view.locator('[data-state="not taken"]')).toHaveCount(1);
    expect(site.effects).toEqual([]);
    await v.close();
    await click("Graphical builder");
    await card(1).click();
    await click("Collapse branches");
    await click("Verify");
    await expect(v.status).toContainText("Current working snapshot");
    await v.plan("through","item-5");
    await v.finish();
    expect(site.effects).toEqual(["notify","continue"]);
    site.configure({duplicate:true});
    await v.plan();
    await v.finish("execution error");
    await expect(v.view.locator("[data-state=ERROR]")).toHaveCount(1);
    await expect(v.view.locator("[data-state=unknown]")).toHaveCount(2);
    expect(site.effects).toEqual([]);
    site.configure({stock:true});
    await v.plan();
    await v.finish();
    expect(site.effects).toEqual(["reserve","continue"]);
    await expect(v.target("Temporary attempt").locator("option")).toHaveCount(5);
    await v.close();
    site.configure({});
    expect((await get("history")).total).toBe(0);
    await operation("Validate","validate");
    await operation("Approve","approve");
    expect(site.effects).toEqual([]);
    await click("Run approved v1");
    const start=page.waitForResponse(r=>r.url().endsWith("/api/run"));
    await b("Run this revision").click();
    const {id}=await (await start).json();
    await expect(b("Inspect history")).toBeVisible({timeout:30000});
    const model=await get("runs/"+id+"/graph");
    expect(model.job.report.status).toBe("passed");
    expect(model.coverage[0]).toMatchObject({TRUE:0,FALSE:1,ERROR:0});
    expect(site.effects).toEqual(["notify","continue"]);
    await b("Close results").click();
    await click("Verify");
    await v.press("Clear results");
    await expect(v.status).toContainText("No temporary results");
    expect((await get("history")).total).toBe(1);
    expect((await get("runs/"+id+"/graph")).coverage).toEqual(model.coverage);
    expect(errors).toEqual([]);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});

test("Graphical library reopens a conditional draft and runs both branches of the same suite revision",async({page,browser,request})=>{
  test.setTimeout(180_000);
  const root=await mkdtemp(join(tmpdir(),"graphical-library-"));
  const server=await createReviewServer(root,browser),site=createConditionalFixture();
  const app=await listen(server),home=await listen(site)+"/";
  const capture=async(name:string)=>{
    if (process.env.GRAPHICAL_EVIDENCE)
      await page.screenshot({path:join(process.env.GRAPHICAL_EVIDENCE,name+".png")});
  };
  const get=async(path:string)=>(await request.get(app+"/api/"+path)).json();
  try {
    await page.setViewportSize({width:1500,height:1050});
    const {b,builder,click,prop,operation,card,errors}=await stockDraft(page,site,app,home,capture);
    await builder.locator("#vb-validation summary").click();
    const findings=builder.locator("#vb-results button[data-level=error]");
    await expect(findings.first()).toBeVisible();
    await builder.scrollIntoViewIfNeeded();
    await capture("00-findings");
    await findings.first().click();
    await expect(card(6)).toHaveAttribute("aria-pressed","true");
    await builder.locator("#vb-validation summary").click();
    await prop("Expected text").fill("Visit complete");
    const suiteId=await page.locator("#workspace-suite").inputValue();
    await click("Fit view");
    await card(1).click();
    await builder.scrollIntoViewIfNeeded();
    await capture("00-conditional");
    const insert=builder.getByRole("button",{name:"Insert on TRUE",exact:true});
    await insert.press("Enter");
    const menu=builder.locator("#vb-insert-menu");
    await expect(menu).toBeVisible();
    await expect(menu).toContainText("item-1 TRUE");
    await expect(menu.getByRole("button",{name:"Add action"})).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("button",{name:"Add verification"})).toBeFocused();
    await capture("01-insert");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(insert).toBeFocused();
    await page.locator("#appearance").selectOption("light");
    await expect(page.locator("html")).toHaveAttribute("data-theme","light");
    await click("Insert after item-4");
    await expect(menu).toContainText("item-1 FALSE");
    await capture("01-light");
    await page.mouse.click(5,5);
    await expect(menu).toBeHidden();
    await page.locator("#appearance").selectOption("dark");
    await expect(card(7)).toHaveCount(0);
    await click("Insert after item-3");
    await menu.getByRole("button",{name:"Cancel"}).click();
    await expect(menu).toBeHidden();
    await click("Insert after item-3");
    await page.keyboard.press("Enter");
    await expect(card(7)).toHaveAttribute("aria-pressed","true");
    await click("Undo");
    await expect(card(7)).toHaveCount(0);
    await click("Redo");
    await expect(card(7)).toHaveCount(1);
    await click("Undo");
    const {record}=await operation("Save draft","save");
    expect(record.status).toBe("Saved draft");
    expect(record.suiteId).toBe(suiteId);
    await page.reload();
    await b("Test Management").click();
    const row=page.locator("#catalog-rows tr").filter({hasText:"Practice stock"});
    await expect(row).toContainText("Practice shop");
    await expect(row).toContainText("needs approval");
    await page.locator("#catalog-status [value=approved]").check();
    await expect(row).toHaveCount(0);
    await page.locator("#catalog-status [value=draft]").check();
    await page.locator("#catalog-search").fill("No match");
    await expect(row).toHaveCount(0);
    await page.locator("#catalog-search").fill("Practice stock");
    await expect(row).toHaveCount(1);
    await capture("02-management");
    await row.getByRole("button",{name:"Open draft Practice stock"}).click();
    await expect(builder.locator("#vb-context")).toContainText("Practice shop");
    await expect(builder.locator("#vb-title")).toHaveText("Practice stock");
    await expect(builder.locator("#vb-dirty")).toHaveText("Saved draft");
    await expect(builder.locator("#vb-run-saved")).toBeHidden();
    await builder.scrollIntoViewIfNeeded();
    await capture("03-reopened");
    site.configure({stock:true});
    const v=verify(page);
    await click("Verify");await v.plan();await v.finish();
    expect(site.effects).toEqual(["reserve","continue"]);
    await capture("04-verify");
    await v.close();
    expect((await get("history")).total).toBe(0);
    await operation("Validate","validate");
    const {record:approved}=await operation("Approve","approve");
    expect(approved).toMatchObject({version:1,suiteId,testId:record.testId});
    await expect(b("Run saved revision")).toBeVisible();
    await builder.scrollIntoViewIfNeeded();
    await capture("04-approved");
    await click("Test details");
    await expect(builder.locator("#vb-suite")).toBeDisabled();
    await click("Cancel");
    await b("Test Management").click();
    await page.locator("#catalog-status [value=all]").check();
    await expect(row).toContainText("Approved");
    await expect(row).toHaveCount(1);
    await row.getByRole("button",{name:"Run Tests for Practice stock"}).click();
    await expect(page.locator("#suite-site")).toHaveValue(suiteId);
    await expect(page.locator("#approved-tests")).toHaveValue(approved.fileId);
    await expect(page.locator("#suite-test-list input")).toHaveCount(1);
    const member=page.locator("#suite-test-list input");
    const settings=await page.context().newPage();
    await b("Select first 10").click();
    for (const stock of [true,false]) {
      if (!stock) {
        const refreshed=page.waitForResponse(r=>r.url().endsWith("/api/tests"));
        await b("Run Tests").click();
        await refreshed;
      }
      await expect(page.locator("#suite-site")).toHaveValue(suiteId);
      await expect(member).toHaveCount(1);
      await expect(member).toHaveValue(approved.fileId);
      await expect(member).toBeChecked();
      site.configure({stock});
      const start=page.waitForResponse(r=>r.url().endsWith("/api/suites"));
      await b("Run selected suite").click();
      const batch=await (await start).json();
      await expect(page.locator("#suite-status")).toContainText("Suite complete",{timeout:30000});
      const report=await get("suites/"+batch.id+"/report.json");
      expect(report.tests).toMatchObject([{fileId:approved.fileId,version:1,verdict:"passed"}]);
      const run=await get("runs/"+report.tests[0].runId+"/graph");
      expect(run.job.report.decisions[0].outcome).toBe(stock?"TRUE":"FALSE");
      expect(site.effects).toEqual([stock?"reserve":"notify","continue"]);
      console.log("Suite revision",approved.fileId,stock?"TRUE":"FALSE",site.effects.join(","));
      await capture(stock?"05-true":"06-false");
      await settings.goto(home+"setup");
      await expect(settings.locator("p")).toContainText(stock?"reserve, continue":"notify, continue");
      if (process.env.GRAPHICAL_EVIDENCE)
        await settings.screenshot({path:join(process.env.GRAPHICAL_EVIDENCE,stock?"05-effects.png":"06-effects.png")});
    }
    await settings.close();
    expect(errors).toEqual([]);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});

test("G7 cancelled after a decision, failed batch survives revision, removal, reassignment and restart",async({page,browser,request})=>{
  test.setTimeout(180_000);
  const root=await mkdtemp(join(tmpdir(),"g7-history-"));
  let server=await createReviewServer(root,browser),app=await listen(server);
  const site=createConditionalFixture(),home=await listen(site)+"/";
  const get=async(path:string)=>(await request.get(app+"/api/"+path)).json();
  const post=async(path:string,data:unknown)=>{
    const r=await request.post(app+"/api/"+path,{data,headers:{Origin:app}});
    expect(r.ok(),await r.text()).toBeTruthy();
    return r.json();
  };
  try {
    const {b,builder,click,prop,select,operation,card,errors}=await stockDraft(page,site,app,home);
    const suiteId=await page.locator("#workspace-suite").inputValue();
    const approve=async()=>{
      await operation("Validate","validate");
      return (await operation("Approve","approve")).record.fileId;
    };
    await builder.getByText("Advanced options",{exact:true}).click();
    await select("Assertion","assert-url");
    await prop("Expected URL").fill("/missing");
    site.configure({stock:true,enabled:true});
    const negative=await approve();
    await click("Run approved v1");
    const start=page.waitForResponse(r=>r.url().endsWith("/api/run"));
    await b("Run this revision").click();
    const {id}=await (await start).json();
    await expect.poll(()=>site.effects,{intervals:[50,100]}).toEqual(["reserve","continue"]);
    const terminal=page.waitForResponse(async r=>r.url()===app+"/api/runs/"+id && (await r.json()).state==="finished");
    await b("Cancel run").click();
    const confirmed=await (await terminal).json();
    expect(confirmed.report.status).toBe("cancelled");
    await expect(page.locator(".execution-view [role=status]")).toContainText("Cancelled");
    await expect(page.getByText(/Selected path verdict/).first()).toContainText("Cancelled");
    const stopped=await get("runs/"+id+"/graph");
    expect(stopped.coverage[0]).toMatchObject({TRUE:1,FALSE:0,ERROR:0});
    expect(stopped.job.report.steps.at(-1).status).toBe("cancelled");
    expect(stopped.job.report.steps.some((step:{status:string})=>step.status==="passed")).toBe(true);
    expect(site.effects).toEqual(["reserve","continue"]);
    await b("Close results").click();

    const title="Open project",definition={schemaVersion:1,title,id:"standard",version:1,steps:[
      {id:"open",description:"Start",action:{kind:"navigate",url:home}},
      {id:"check",description:"Verify",action:{kind:"assert-url",expected:home,provenance:"human-confirmed"}}]};
    const revision=async()=>(await get("test-suites")).revision;
    const pass=await post("save",{baseURL:home,definition,testName:title,suiteChoice:{id:suiteId,expectedRevision:await revision()}});
    diagnoseSuiteTraces(browser);
    const batch=await post("suites",{ids:[pass.id,negative],testSuiteId:suiteId});
    const detail="suites/"+batch.id+"/report.json";
    await expect.poll(async()=>(await get("suites/"+batch.id)).state,{timeout:30000}).toBe("finished");
    const file=join(root,"run-results","suites",batch.id,"report.json");
    const original=await readFile(file,"utf8");
    const expected={id:batch.id,verdict:"failed",summary:{total:2,passed:1,failed:1}};
    const report=await get(detail);
    expect(report).toMatchObject({...expected,tests:[{fileId:pass.id,verdict:"passed"},{fileId:negative,version:1,verdict:"assertion-failed"}]});
    const current="current:"+suiteId, recorded="as-run:"+JSON.stringify([suiteId,"Practice shop"]);
    const check=async(matches:number)=>{
      for(const scope of [current,recorded]) {
        const query="?siteUrl=__all__&suite="+encodeURIComponent(scope);
        const history=await get("history"+query);
        expect(history).toMatchObject({passed:0,failed:1});
        expect(history.entries[0]).toMatchObject({...expected,...(scope===current?{currentMembers:matches}:{})});
        const trends=await get("history/trends"+query);
        const runs=trends.days.flatMap((day:{runs:unknown[]})=>day.runs);
        for(const member of report.tests) expect(runs).toContainEqual(expect.objectContaining({id:member.runId,verdict:member.verdict}));
      }
      expect((await get("history")).total).toBe(2);
      expect(await readFile(file,"utf8")).toBe(original);
    };
    await check(2);
    await card(3).click();await openAdvanced(builder);
    await prop("Node name").fill("Renamed only");
    expect(await approve()).not.toBe(negative);
    await check(1);
    await b("Test Execution History").click();
    for(const scope of [recorded,current]){
      const refreshed=page.waitForResponse(r=>r.url().includes("/api/history?") && new URL(r.url()).searchParams.get("suite")===scope);
      await page.locator("#history-site").selectOption(scope);
      await refreshed;
      const row=page.locator(".history-entry").filter({hasText:"FAILED"});
      await expect(row).toContainText("1 / 2 passed");
      if(scope===current) {
        await expect(row).toContainText("1 of 2 recorded tests match");
        await row.getByRole("button",{name:"Open results"}).click();
        await expect(page.locator("#suite-status")).toContainText("FAILED");
        await expect(page.locator("#suite-summary")).toContainText("1 passed, 1 assertion failed");
      }
    }
    const assign=async(target:string|null)=>post("test-suites",{action:"assign",suiteId:target,testId:pass.id,expectedRevision:await revision()});
    await assign(null);
    await check(0);
    const other=await post("test-suites",{action:"create",expectedRevision:await revision(),name:"Other",origin:new URL(home).origin});
    const otherId=other.suites.find((s:{name:string})=>s.name==="Other").id;
    await assign(otherId);
    await check(0);
    expect((await get("history?suite=current:"+otherId)).entries[0]).toMatchObject({...expected,currentMembers:1});
    server.close();
    server=await createReviewServer(root,browser);app=await listen(server);
    await check(0);
    expect((await get("history?verdict=cancelled")).entries).toMatchObject([{id,verdict:"cancelled"}]);
    expect((await get("runs/"+id+"/graph")).job.report.status).toBe("cancelled");
    expect(errors).toEqual([]);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});

test("G6-T08–09,20,26 selected repeated flow, reviewed prefixes and source loss",async({page,browser})=>{
  test.setTimeout(90000);
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const site=createMultiPageFixture(),server=await createReviewServer(root,browser);
  const builder=page.locator("#visual-builder");
  const click = (name: string) => builderCommand(builder,name);
  const field=(name:string)=>builder.getByLabel(name,{exact:true});
  try {
    const home=await listen(site)+"/",app=await listen(server);
    await page.goto(app);
    await button(page,"Discovery").click();
    await authorJourney(page,home);
    // The ordinary saved-flow editor must re-resolve the reviewed source too.
    const standard=await page.context().newPage();
    try {
      await standard.goto(app);
      await standard.locator("#test-name").fill("Browse once");
      await standard.locator("#base-url").fill(home);
      await standard.locator("#new-test-saved-flow").selectOption({index:1});
      await standard.locator("#generate").click();
      await standard.locator("#verify-standard").click();
      const draft=verify(standard);
      await draft.plan("flow");
      await draft.finish();
      await expect(draft.view.locator("[data-state=passed]")).toHaveCount(4);
    } finally {await standard.close();}
    await button(page,"Visual Test Builder (Experimental)").click();
    await expect(builder.locator("#vb-options")).toContainText("Browse packages");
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
    const traffic:string[]=[];
    site.on("request",r=>traffic.push(r.url!));
    const v=verify(page);
    await click("Standard editor");
    await page.locator("#vb-verify-standard").click();
    await v.target("Verification scope").selectOption("flow");
    const keys=await v.target("Verify target").locator("option").evaluateAll(options=>options.map(o=>(o as HTMLOptionElement).value));
    expect(new Set(keys).size).toBe(2);
    await v.plan("flow",keys[1]);
    await expect(v.view).toContainText("Outside scope · item-");
    expect(traffic).toEqual([]);
    await v.finish();
    expect(traffic).toEqual(["/","/catalog","/","/catalog"]);
    await expect(v.view.locator('[data-step^="'+keys[1]+'/"][data-state=passed]')).toHaveCount(3);
    await v.close();
    await click("Graphical builder");
    await click("Verify");
    await expect(v.status).toContainText("Current working snapshot");
    await v.plan("flow",keys[0]);
    await expect(v.view).toContainText("Confirm and verify");
    await rename(join(root,"discovery-elements"),join(root,"old-elements"));
    await v.press("Confirm and verify");
    await expect(v.view.getByRole("alert")).not.toBeEmpty();
    await v.close();
    await click("Verify");
    await expect(v.status).toContainText("Outdated · Earlier draft or dependency state");
    expect(traffic).toHaveLength(4);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});
