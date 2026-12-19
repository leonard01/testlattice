import {builderCommand} from "./graphical-controls.js";
import {test,expect,type Page} from "@playwright/test";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createReviewServer} from "../src/review-server.js";
import {createMultiPageFixture} from "../src/demo/multi-page-fixture.js";
import {websiteDirectory} from "../src/site-storage.js";
import {listen,button,authorJourney} from "./visual-fixture.js";

async function workspace(page:Page) {
  const root=await mkdtemp(join(tmpdir(),"switch-"));
  const server=await createReviewServer(root,page.context().browser()!);
  const fixture=createMultiPageFixture();
  const app=await listen(server), home=await listen(fixture)+"/";
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:1600,height:1120});
  const click=(name:string)=>button(page,name).click();
  const close=async()=>{
    for(const s of [server,fixture]) {
      s.closeAllConnections();
      await new Promise<void>(done=>s.close(()=>done()));
    }
    await rm(root,{recursive:true,force:true});
    expect(errors).toEqual([]);
  };
  return {root,app,home,fixture,click,close};
}

test("4A-T01/03–06/10/11/13/14 ordinary working copy, immutable revisions and read-only history",async({page,request})=>{
  const {root,app,home,fixture,click,close}=await workspace(page);
  try {
    const sample=JSON.parse(await readFile("examples/add-task.json","utf8"));
    sample.steps.push({id:"absent",description:"No warnings",action:{kind:"assert-count",expected:0,
      target:{by:"css",value:".warning"},provenance:"human-confirmed"}});
    const save=await request.post(app+"/api/save",{data:{definition:sample,baseURL:home,testName:"Lifecycle"}});
    expect(save.ok()).toBeTruthy();
    const {id}=await save.json();
    const path=join(websiteDirectory(root,home),id);
    const bytes=await readFile(path,"utf8"), original=JSON.parse(bytes);
    await page.goto(app);
    await page.locator("#nav-run").click();
    await page.getByLabel("Test suite (website URL)").selectOption({index:1});
    await page.locator("#approved-tests").selectOption(id);
    await click("Edit test");
    const contacts:string[]=[];
    fixture.on("request",r=>contacts.push(r.url!));
    page.on("request",r=>{if (r.method()==="POST") contacts.push(r.url());});
    const graph=page.locator("#canvas-editor"), steps=page.locator("#step-list .step");
    for(let i=0;i<2;i++) {
      await click("Graphical builder");
      await expect(graph).toContainText(id);
      await expect(graph.locator(".vb-node")).toHaveCount(original.steps.length+2);
      await graph.locator('[data-id="standard/absent"]').click();
      await expect(graph.locator("#vb-properties dd").filter({hasText:/^0$/})).toHaveCount(1);
      await click("Standard editor");
      await expect(graph).not.toBeVisible();
    }
    expect(contacts).toEqual([]);
    const edit=async()=>steps.nth(1).getByRole("button",{name:"Edit fields"}).click();
    await edit();
    await steps.nth(1).getByLabel("Description").fill("Review status");
    await click("Graphical builder");
    await expect(page.locator("#switch-error")).toContainText("Finish or cancel");
    await click("Apply changes");
    await click("Graphical builder");
    const card=graph.locator('[data-id="standard/empty"]');
    await expect(card).toContainText("Review status");
    await card.focus();
    await page.keyboard.press("ArrowRight");
    const point=await card.evaluate(el=>el.style.transform);
    await graph.getByRole("button",{name:"Edit fields"}).click();
    const fields=page.locator("#canvas-edit");
    await fields.getByLabel("Expected text").fill("  pending  ");
    await fields.getByRole("button",{name:"Apply changes"}).click();
    await click("Standard editor");
    await expect(steps.nth(1)).toContainText("pending");
    await click("Graphical builder");
    expect(await card.evaluate(el=>el.style.transform)).toEqual(point);
    await click("Standard editor");
    expect(await readFile(path,"utf8")).toEqual(bytes);
    expect(contacts).toEqual([]);
    await click("Graphical builder");
    const layoutDone=page.waitForResponse(r=>r.url().endsWith("/layout") && r.request().method()==="POST");
    await click("Save layout");
    expect((await layoutDone).ok()).toBeTruthy();
    await click("Standard editor");
    expect(await readFile(path,"utf8")).toEqual(bytes);
    await click("Approve all steps");
    await click("Save Test");
    await expect(page.locator("#saved")).toContainText("Amended test saved");
    const tests=(await (await request.get(app+"/api/tests")).json()).tests;
    expect(tests).toHaveLength(1);
    const head=tests[0].id;
    const amended=(await (await request.get(app+"/api/tests/"+head)).json()).definition;
    expect(amended.id).toBe(original.id);
    expect(amended.version).toBe(original.version+1);
    const expected=structuredClone(original.steps);
    expected[1].description="Review status";
    expected[1].action.expected="  pending  ";
    expect(amended.steps).toEqual(expected);
    expect(await readFile(join(root,"revisions","standard",head,id),"utf8")).toEqual(bytes);
    expect((await (await request.get(app+"/api/tests/"+head+"/revisions/"+id)).json()).definition).toEqual(original);
    const layout=await (await request.get(app+"/api/tests/"+head+"/layout")).json();
    expect(layout.layout.positions.some(([key]:[string])=>key==="standard/empty")).toBe(true);
    await click("Inspect revision");
    expect(await card.evaluate(el=>el.style.transform)).toEqual(point);
    await card.click();
    await expect(card).toContainText(original.steps[1].description);
    await expect(graph.getByRole("button",{name:"Edit fields"})).toHaveCount(0);
    await click("Standard editor");
    await edit();
    await steps.nth(1).getByLabel("Expected text").fill("session_id=synthetic");
    await click("Apply changes");
    await click("Graphical builder");
    await expect(page.locator("#switch-error")).toContainText("credential");
    expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain("session_id=synthetic");
  } finally { await close(); }
});

test("4A-T02–09/11/12/14/15 graphical graph order, pinned steps, cancelled edits and revision safety",async({page,request})=>{
  test.setTimeout(90_000);
  const {root,app,home,fixture,close}=await workspace(page);
  const builder=page.locator("#visual-builder"), dialog=page.locator("#vb-standard-view");
  const click = (name: string) => builderCommand(builder,name);
  const field=(name:string)=>builder.getByLabel(name,{exact:true});
  const operation=async(name:string,action:string)=>{
    const reply=page.waitForResponse(r=>r.url().endsWith("/visual-drafts/"+action));
    await click(name);
    const res=await reply;
    expect(res.ok()).toBeTruthy();
    return res.json();
  };
  const approve=async()=>{
    await operation("Validate","validate");
    page.once("dialog",d=>d.accept());
    return operation("Approve","approve");
  };
  try {
    await page.goto(app);
    await button(page,"Discovery").click();
    await authorJourney(page,home);
    await button(page,"Visual Test Builder (Experimental)").click();
    await expect(builder.locator("#vb-options")).toContainText("Browse packages");
    await click("New Test");
    await field("Test name").fill("Switch views");
    await click("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    await click("Add reusable flow");
    await field("Saved flow").selectOption({index:1});
    await click("Expand flow");
    const visits:string[]=[];
    fixture.on("request",r=>visits.push(r.url!));
    await click("Add verification");
    await builder.getByText("Advanced options",{exact:true}).click();
    await field("Assertion").selectOption("assert-url");
    await field("Expected URL").fill("/catalog?a=1");
    await click("Disconnect incoming arrow");
    await click("Standard editor");
    await expect(dialog).not.toBeVisible();
    await expect(builder.locator("#vb-result")).toContainText("Connect Start");
    await expect(field("Expected URL")).toHaveValue("/catalog?a=1");
    await click("Undo");
    await click("Add verification");
    await builder.getByText("Advanced options",{exact:true}).click();
    await field("Assertion").selectOption("assert-url");
    await field("Expected URL").fill("/catalog?a=2");
    await click("Move earlier");
    const first=await approve();
    const path=join(websiteDirectory(root,home),first.record.fileId);
    const original=await readFile(path,"utf8");
    const location=()=>builder.locator('.vb-node[data-id="item-1"]').evaluate(el=>el.style.transform);
    const before=await location();
    for(let i=0;i<2;i++){
      const {rows}=await operation("Standard editor","steps");
      expect(rows.flatMap((r:{steps:unknown[]})=>r.steps)).toEqual(first.definition.steps);
      await expect(dialog).toContainText("5 s timeout");
      await expect(dialog).toContainText("Switch page → "+home+"catalog");
      await expect(dialog.locator(".step").nth(4)).toContainText("?a=2");
      await expect(dialog.locator(".step").nth(5)).toContainText("?a=1");
      await click("Graphical builder");
    }
    expect(await readFile(path,"utf8")).toEqual(original);
    await operation("Validate","validate");
    await click("Standard editor");
    const last=dialog.locator(".step").last();
    await last.getByRole("button",{name:"Edit fields"}).click();
    await field("Expected URL / path").fill("/catalog?edit=1");
    await page.route("**/visual-drafts/steps",route=>route.fulfill({status:409,json:{error:"Synthetic refusal"}}),{times:1});
    await click("Apply changes");
    await expect(dialog).toContainText("Synthetic refusal");
    await expect(field("Expected URL / path")).toHaveValue("/catalog?edit=1");
    await click("Cancel");
    await expect(last).toContainText("?a=1");
    await click("Add URL check");
    await dialog.getByLabel("Description",{exact:true}).fill("Final path");
    await field("Expected URL / path").fill("/catalog?final");
    await click("Apply changes");
    await expect(dialog.locator(".step").last()).toContainText("Final path");
    await click("Graphical builder");
    expect(await location()).toEqual(before);
    await expect(button(page,"Approve")).toBeDisabled();
    await expect(field("Expected URL")).toHaveValue("/catalog?final");
    const next=await approve();
    expect(next.record.testId).toEqual(first.record.testId);
    expect(next.record.base).toEqual(first.record.fileId);
    expect(next.definition.steps.slice(0,-1)).toEqual(first.definition.steps);
    const amended=JSON.parse(await readFile(join(websiteDirectory(root,home),next.record.fileId),"utf8"));
    expect(amended.bindings).toEqual(JSON.parse(original).bindings);
    expect(await readFile(path,"utf8")).toEqual(original);
    const run=await request.post(app+"/api/run",{data:{id:next.record.fileId,baseURL:home}});
    expect(run.ok()).toBeFalsy();
    expect(visits).toEqual([]);
  } finally { await close(); }
});
