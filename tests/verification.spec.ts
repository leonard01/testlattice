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
    await expect(v.status).toContainText("Outdated");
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
test("G6-T02–04,06–07,10–14,21–22,24,26,28–30 scoped branch effects and approved coverage",async({page,browser,request})=>{
  test.setTimeout(180_000);
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const server=await createReviewServer(root,browser), site=createConditionalFixture();
  const app=await listen(server), home=await listen(site)+"/";
  const b=(name:string)=>button(page,name), f=(name:string)=>page.getByLabel(name,{exact:true});
  const builder=page.locator("#visual-builder");
  const click=(name:string)=>builder.getByRole("button",{name,exact:true}).click();
  const prop=(name:string)=>builder.getByLabel(name,{exact:true});
  const select=(name:string,value:string|{label:string})=>prop(name).selectOption(value);
  const get=async(path:string)=>(await request.get(app+"/api/"+path)).json();
  const post=(path:string,data:unknown)=>request.post(app+"/api/"+path,{data,headers:{Origin:app}});
  const card=(id:number)=>page.locator('.vb-node[data-id="item-'+id+'"]');
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("dialog",d=>d.accept());
  try {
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
    await click("New Test");
    await prop("Test name").fill("Practice stock");
    await builder.getByRole("combobox",{name:"Starting page"}).selectOption(home);
    await click("Create test");
    async function operation(label:string,path:string) {
      const done=page.waitForResponse(r=>r.url().endsWith("/visual-drafts/"+path));
      await click(label);
      const response=await done;
      expect(response.ok(),await response.text()).toBeTruthy();
      await expect(builder).not.toHaveAttribute("inert");
      return response.json();
    }
    const leaf=async(path:string,type:string,label:string)=>{
      await select("Observation "+path,type);
      await select("Condition element "+path,{label});
    };
    const action=async(label:string)=>{
      await click("Add action");
      await select("Saved element",{label:label+" (Button)"});
      await select("Interaction","click");
    };
    const arm=async(id:number,choice:string)=>{await card(id).click();await click("Insert on "+choice);};

    const v=verify(page);
    await click("Add IF");
    await leaf("1.1","checked","In stock");
    await arm(1,"TRUE");await action("Reserve item");
    await arm(1,"FALSE");await action("Notify me");
    await action("Finish visit");
    await click("Add verification");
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
    await select("Assertion","find-text");await select("Scope","page");
    await prop("Expected text").fill("Visit complete");
    await click("Standard editor");
    await page.locator("#vb-verify-standard").click();
    await expect(v.status).toContainText("Outdated");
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

test("G6-T08–09,20,26 selected repeated flow, reviewed prefixes and source loss",async({page,browser})=>{
  test.setTimeout(90000);
  const root=await mkdtemp(join(tmpdir(),"g6-"));
  const site=createMultiPageFixture(),server=await createReviewServer(root,browser);
  const builder=page.locator("#visual-builder");
  const click=(name:string)=>builder.getByRole("button",{name,exact:true}).click();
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
    await builder.getByRole("combobox",{name:"Starting page"}).selectOption(home);
    await click("Create test");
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
    await expect(v.status).toContainText("Outdated");
    expect(traffic).toHaveLength(4);
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});
