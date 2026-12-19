import {walkthrough} from "./gui-recording.js";
import {builderCommand} from "./graphical-controls.js";
import {test,expect} from "@playwright/test";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createReviewServer} from "../src/review-server.js";
import {createConditionalFixture} from "../src/demo/conditional-fixture.js";
import {createMultiPageFixture} from "../src/demo/multi-page-fixture.js";
import {authorJourney,button,listen} from "./visual-fixture.js";
import {evaluateCondition,observeCondition,type Gate} from "../src/conditional-evaluation.js";
import type {ConditionLeaf} from "../src/visual-graph.js";

import {readPinnedDiscoveryIdentity} from "../src/application-discovery.js";

test.use({actionTimeout:7000});

test("G5-T05,10–12,24–25 native read-only observations, missing and invalid targets",async({page})=>{
  const site=createConditionalFixture();
  try {
    const home=await listen(site)+"/";
    await page.goto(home);
    const pins=new Map<string,string>();
    for (const selector of ["#stock","#buy","#quantity"]) {
      const handle=await page.locator(selector).elementHandle();
      pins.set(selector,(await readPinnedDiscoveryIdentity(page,handle,home))!);
      await handle.dispose();
    }
    const probe=(type:ConditionLeaf["type"],selector:string,expected?:string,compare?:ConditionLeaf["compare"],
        ms=0,signal?:AbortSignal)=>{
      const gate:Gate={id:"item-1",scope:[],offset:1,page:home,timeoutMs:ms,
        tree:{op:"AND",children:[{type,expected,compare}]},probes:[{identity:pins.get(selector) || "missing",selector}]};
      return evaluateCondition(gate,observeCondition(page,gate,async()=>{expect(page.url()).toBe(home);}),signal);
    };
    for (const [type,selector,value,expected] of [
      ["exists","#stock",undefined,true],["not exists","#gone",undefined,false],
      ["visible","#buy",undefined,true],["not visible","#gone",undefined,false],
      ["text equals","#buy","Buy now","Buy now"],["text contains","#buy","y n","Buy now"],
      ["text excludes","#buy","not","Buy now"],["URL matches","","/",home],
      ["enabled","#buy",undefined,true],["checked","#stock",undefined,true],["unchecked","#stock",undefined,true],
      ["input value","#quantity","0","0"]
    ] as const) {
      const result=await probe(type,selector,value);
      expect(result.outcome,JSON.stringify(result)).toBe(type==="unchecked"?"FALSE":"TRUE");
      expect(result.leaves[0].observed).toBe(expected);
    }
    expect((await probe("count","#gone","0","=")).outcome).toBe("TRUE");
    expect((await probe("count","button","4",">=")).outcome).toBe("TRUE");
    expect((await probe("exists","[")).outcome).toBe("ERROR");
    for (const type of ["input value","text equals","text contains","text excludes","enabled","disabled","checked","unchecked"] as const)
      expect((await probe(type,"#gone","0")).outcome).toBe("ERROR");
    const controller=new AbortController();
    const waiting=probe("exists","#gone",undefined,undefined,10000,controller.signal);
    setTimeout(()=>controller.abort(),120);
    await expect(waiting).rejects.toMatchObject({name:"AbortError"});
    expect((await probe("exists","#gone",undefined,undefined,1000)).outcome).toBe("FALSE");
    site.configure({duplicate:true});
    await page.reload();
    expect((await probe("exists","#stock")).outcome).toBe("ERROR");
    expect((await probe("disabled","#buy")).outcome).toBe("TRUE");
    expect(site.effects).toEqual([]);
  } finally {site.close();}
});

test("G5-T17–18 reviewed reusable journey and return transition inside one arm",async({page: fixture,browser})=>{
  test.setTimeout(90000);
  const {page,pause,finish}=await walkthrough(fixture);
  const root=await mkdtemp(join(tmpdir(),"g5-flow-"));
  const server=await createReviewServer(root,browser),site=createMultiPageFixture();
  try {
    const home=await listen(site)+"/",app=await listen(server);
    await page.goto(app);await button(page,"Discovery").click();
    await authorJourney(page,home,pause);
    await button(page,"Visual Test Builder (Experimental)").click();
    const builder=page.locator("#visual-builder");
    const click = (name: string) => builderCommand(builder,name);
    const field=(name:string)=>builder.getByLabel(name,{exact:true});
    await expect(builder.locator("#vb-options")).toContainText("Browse packages");
    await pause("Visual Test Builder • Start with + New Test in the header.");
    await click("New Test");await field("Test name").fill("Branch journey");
    await pause("Branch journey • Keep the selected Package selection suite.");
    await click("Create test");
    await expect(builder.getByLabel("Starting page",{exact:true})).toHaveValue(home);
    await click("Add IF");await field("Observation").selectOption("URL matches");await field("Expected").fill("/");
    await pause("Test the current URL to choose the next path.");
    await click("Insert on TRUE");await click("Add reusable flow");await field("Saved flow").selectOption({index:1});
    await pause("TRUE • Reuse Browse packages without copying its steps.");
    await click("Insert after item-3");await click("Add page transition");
    await field("Transition type").selectOption("navigate");await field("Expected destination").selectOption(home);
    await click("Add verification");
    const traffic:string[]=[];
    site.on("request",req=>traffic.push(req.url!));
    await field("Expected text").fill("Project set");
    await pause("Return to setup and check the heading after the join.");
    await click("Standard editor");
    await expect(builder.locator("#vb-standard-view")).toContainText("Project set");
    await pause("The standard editor shows the same conditional structure.");
    await click("Graphical builder");
    for (const verdict of ["assertion failed","scope passed"]) {
      if (verdict==="scope passed") await field("Expected text").fill("Project setup");
      if (verdict==="scope passed") await pause("Correct the draft to match the full heading, Project setup.");
      await click("Verify");
      const panel=page.locator(".verify-panel");
      await panel.getByRole("button",{name:"Review scope"}).click();
      await pause("Verify • Review the scope before opening the test site.");
      expect(traffic).toEqual([]);
      await panel.getByRole("button",{name:"Confirm and verify"}).click();
      await expect(panel.locator(".verify-status")).toContainText("Verification · "+verdict,{timeout:20000});
      expect(traffic).toEqual(["/","/catalog","/"]);
      await pause(verdict==="scope passed"
        ? "The selected path passed. Verify leaves no permanent run."
        : "The exact heading check failed. Project set is incomplete.");
      traffic.length=0;
      await panel.getByRole("button",{name:"Close results"}).click();
    }
    expect((await (await page.request.get(app+"/api/history")).json()).total).toBe(0);
    page.once("dialog",d=>d.accept());
    await click("Validate");
    await pause("Validate the working draft before approving revision 1.");
    await click("Approve");
    await click("Run approved v1");
    await pause("Approval confirmed • Run the saved revision.");
    await button(page,"Run this revision").click();
    await expect(page.locator(".execution-view [role=status]")).toContainText("passed",{timeout:30000});
    expect(traffic).toEqual(["/","/catalog","/"]);
    await pause("Revision 1 passed on the selected path.");
    await button(page,"Inspect history").click();
    const history=page.getByRole("dialog",{name:"Execution history"});
    await expect(history.getByLabel("Historical execution").locator("option")).toHaveCount(1);
    await pause("Inspect history • Only the approved execution was recorded.");
    const runId=await history.getByLabel("Historical execution").inputValue();
    expect(runId).toBeTruthy();
    await history.getByRole("button",{name:"Close results"}).click();
    await page.getByRole("dialog",{name:"Run approved revision"}).getByRole("button",{name:"Close results"}).click();
    await button(page,"Test Execution History").click();
    const entry=page.locator(".history-entry").filter({hasText:"Branch journey"});
    await expect(entry).toContainText("PASSED");
    await pause("Open Branch journey again from Test Execution History.");
    await entry.getByRole("button",{name:"Open results"}).click();
    await expect(page.locator("#graph-result")).toBeVisible();
    await expect(page.locator("#graph-result")).toHaveAttribute("data-run",runId);
    await pause("The original result stays linked to the execution.");
    await finish();
  } finally {
    server.close();site.close();
    await rm(root,{recursive:true,force:true});
  }
});
