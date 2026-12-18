import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";
import { createReviewServer } from "../src/review-server.js";
import { websiteDirectory } from "../src/site-storage.js";
import { authorJourney, button, listen } from "./visual-fixture.js";

test.use({actionTimeout: 7000});

function controls(page:Page) {
  const builder = page.locator("#visual-builder");
  const click = (name:string) => builder.getByRole("button",{name,exact:true}).click();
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
    expect(await readFile(file,"utf8")).toEqual(bytes);
    snapshot.bindings[0].visits[0].steps[0].target=null;
    await writeFile(file,JSON.stringify(snapshot));
    expect((await post("run",{id,testSuiteId:suiteId,baseURL:home})).ok()).toBeFalsy();
    expect((await post("suites",{ids:[other,id],testSuiteId:suiteId})).ok()).toBeFalsy();
  }finally{
    server.close();site.close();await rm(root,{recursive:true,force:true});
  }
});
