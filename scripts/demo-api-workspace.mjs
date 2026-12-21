import {channel} from "node:diagnostics_channel";
import assert from "node:assert/strict";
import {capacityFile} from "../tests/fixtures/api/generation-capacity.mjs";
import {chromium} from "playwright";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

const arrivals=[];
channel("testlattice.warehouse.arrival").subscribe(ns=>arrivals.push(ns));
async function rate(name,history,raw) {
  const events=history.audits.flatMap(a=>a.events.filter(e=>e.type==="dispatched"));
  const metrics=times=>{
    times.sort((a,b)=>a-b);
    let peak=0,left=0,min=Infinity;
    times.forEach((x,i)=>{
      while(x-times[left]>=1000) left++;
      peak=Math.max(peak,i-left+1);
      if(i>=50) min=Math.min(min,x-times[i-50]);
    });
    return {count:times.length,peak,minSpan51Ms:min};
  };
  const summary={name,scheduler:metrics(events.map(e=>e.monotonicMs)),utc:metrics(events.map(e=>Date.parse(e.at))),
    network:metrics(raw.map(n=>Number(BigInt(n)-BigInt(raw[0]))/1e6)),active:Math.max(...events.map(e=>e.active))};
  console.log("Workspace rate",JSON.stringify(summary));
  await writeFile(folder+"/"+name+"-rate.json",JSON.stringify({events,arrivalNanoseconds:raw,summary}));
  assert.ok(events.length>50 && summary.scheduler.peak<=50 && summary.active<=20);
}
const folder="qa-audit/api-workspace";
await mkdir(folder,{recursive:true});
const root=await mkdtemp(join(tmpdir(),"api-journey-"));
const browser=await chromium.launch();
const server=await createReviewServer(root,browser);
server.listen(0,"127.0.0.1");
await once(server,"listening");
const capture=process.env.API_WAREHOUSE_VIDEO==="1";
const viewport={width:1500,height:1000};
const context=await browser.newContext({viewport,...(capture?{recordVideo:{dir:root,size:viewport}}:{})});
let page=await context.newPage();
const button = name => page.getByRole("button",{name,exact:true}).click({timeout:10000});
// Pace the recording at checkpoints, outside the measured interactions.
const started=performance.now(),chapters=[];
async function chapter(name,ms=2800) {
  if(!capture) return;
  chapters.push({name,seconds:(performance.now()-started)/1000});
  await page.waitForTimeout(ms);
}
async function shot(name) {
  await page.screenshot({path:folder+"/"+name+".png"});
  await chapter(name,/results|defects|evidence/.test(name)?4400:2500);
}
const by = id => page.locator("#"+id);
const wait = selector => page.locator(selector).first().waitFor({timeout:12000});
const timings={};
async function measure(label,work) {
  const start=await page.evaluate(()=>performance.now());
  await work();
  const data=await page.evaluate(async start=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const round=n=>Math.round(n*10)/10;
    const entries=performance.getEntriesByType("resource").filter(x=>x.startTime>=start&&x.name.endsWith("/api/workbench"));
    const totalMs=performance.now()-start;
    const serviceMs=entries.reduce((n,x)=>n+(x.serverTiming.find(y=>y.name==="workbench")?.duration||0),0);
    return {totalMs:round(totalMs),serviceMs:round(serviceMs),browserAndTransportMs:round(totalMs-serviceMs),
      calls:entries.length,bytes:entries.reduce((n,x)=>n+x.decodedBodySize,0),nodes:document.querySelectorAll("*").length,
      heapMiB:Math.round(performance.memory.usedJSHeapSize/1048576)};
  },start);
  timings[label]=data;
  console.log("Workspace metric",label,JSON.stringify(data));
}
const ui = name => page.locator('[data-do="'+name+'"]').first();
const pick = (selector,action) => Promise.all([page.waitForResponse(r=>r.url().endsWith("/api/workbench") &&
  r.request().postDataJSON()?.action===action,{timeout:10000}),selector()]);
async function authorize(mode="clean") {
  await wait("#mode");
  await by("mode").selectOption(mode);
  await by("allow").check();
  await by("post").check();
  await chapter("Confirm "+mode+" mode and POST permission");
  await button("Run approved tests");
}
async function complete() {
  await page.locator("#results tbody").waitFor({timeout:40000});
}
async function recorded() {
  const list=await createApiStore(root).executionHistory();
  const item=list.items.find(x=>!seen.has(x.id));
  assert.ok(item);
  seen.add(item.id);
  return createApiStore(root).history(item.id);
}
const seen=new Set();
const errors=[];
context.on("page",p=>p.on("pageerror",error=>{errors.push(error.message);console.log("Page error",error.message);}));
try {
  await page.goto("http://127.0.0.1:"+server.address().port);
  await button("API Testing");
  await page.waitForURL("**/api-testing");
  assert.equal(context.pages().length,1);
  await wait("#uploadFile");
  await shot("01-import");
  await ui("newSuite").click();await by("newName").fill("Warehouse");
  await button("Import warehouse demo");
  await wait("#complete");
  await shot("02-generate");
  await button("Generate tests");
  await by("policy-invalid").selectOption("manual");await ui("savePolicy").click();
  await wait("#cases tbody");
  await shot("03-review");
  const group=await by("suggest").locator("option").evaluateAll(list=>list.find(o=>/^e\d+$/.test(o.value)&&o.textContent.startsWith("POST /shipments"))?.value);
  await by("suggest").selectOption(group);
  for (const [status,remaining] of [["422",453],["400",0]]) {
    if (!remaining) await by("suggest").selectOption("pending");
    await by("status").fill(status);
    await measure("preview"+status,async()=>{await button("Preview changes");await wait("#affected tbody");});
    await shot("04-preview-"+status);
    await measure("apply"+status,async()=>{
      await button("Apply expectations");
      await page.locator("#modal").waitFor({state:"hidden"});
      await wait("#cases tbody");
    });
    console.log("Workspace review",await page.locator(".metrics").first().innerText());
  }
  const saveWarehouse=async()=>{
    await ui("saveSuite").click();await by("suiteState").getByText(/Saved/).waitFor();
  };
  const resumeWarehouse=async()=>{
    await wait("#named");
    assert.equal(await by("named").inputValue(),"");
    const choice=await by("named").locator("option").evaluateAll(list=>list.find(o=>o.textContent.startsWith("Warehouse ·")).value);
    await by("named").selectOption(choice);await ui("openNamed").click();await wait("#complete");
  };
  await saveWarehouse();
  await by("runAction").getByRole("button",{name:"Run tests… · 1000 eligible",exact:true}).click();
  await wait('[data-do="approve"]');
  await shot("05-approval");
  await measure("approve",async()=>{await button("Approve 1000 tests");await wait("#allow");});
  await by("allow").check();
  await by("post").check();
  await shot("06-execute");
  await button("Run approved tests");
  await wait("progress[value]");
  await measure("progressUpdate",async()=>{
    const previous=await by("progress").evaluate(el=>el.value);
    await page.waitForFunction(n=>document.querySelector("#progress")?.value>n,previous);
  });
  await shot("07-progress");
  const prior=await by("progress").evaluate(el=>el.value);
  await by("nav-run").click();await wait('#nav-run[aria-current="page"]');
  await by("nav-api").click();await wait("#named");await by("returnRun").click();await wait("#progress[value]");
  assert.ok(await by("progress").evaluate(el=>el.value)>=prior);
  assert.equal(context.pages().length,1);
  await shot("07-return");
  await page.locator("#results tbody").waitFor({timeout:40000});
  await shot("08-results");
  const store=createApiStore(root);
  const initialRuns=await store.listRuns();
  assert.equal(initialRuns.length,1);
  const [id]=initialRuns;
  const {run,audits}=await store.history(id);
  const outcomes=Object.fromEntries(Object.entries(Object.groupBy(run.results,r=>r.outcome)).map(([k,v])=>[k,v.length]));
  const observation={id,outcomes,dispatched:audits.reduce((s,a)=>s+a.count,0),errors};
  console.log("Workspace walkthrough",JSON.stringify(observation));
  await writeFile(folder+"/walkthrough.json",JSON.stringify(observation));
  assert.deepEqual(outcomes,{passed:1000});
  assert.equal(observation.dispatched,1000);
  seen.add(run.id);
  const baseline=await store.history(id);
  await writeFile(folder+"/baseline.json",JSON.stringify(baseline));
  await rate("baseline",baseline,arrivals.splice(0));
  assert.equal(baseline.tests.filter(t=>t.chain[0].assertions[0].decision?.kind==="bulk").length,544);
  assert.equal(await by("results").locator("tbody tr").count(),25);
  assert.match(await page.locator("main").innerText(),/732 \/ 958/);
  await button("Run again");
  await authorize("defects");
  await complete();
  const fault=await recorded();
  assert.equal(fault.approval.id,baseline.approval.id);
  assert.equal(fault.audits.reduce((n,a)=>n+a.count,0),1000);
  const failed=fault.run.results.filter(r=>r.outcome==="assertion-failed");
  assert.equal(failed.length,153);
  await writeFile(folder+"/defects.json",JSON.stringify(fault));
  await shot("09-defects");
  await by("groups").scrollIntoViewIfNeeded();
  await shot("10-groups");
  await measure("group",async()=>{
    await ui("members").click();
    await wait("#results .tag");
    await page.getByText("Selected failure group",{exact:true}).waitFor();
  });
  await measure("evidence",async()=>{
    await ui("evidence").click();
    await wait("dialog[open] table");
  });
  const detail=await page.locator("#modal").innerText();
  const chosen=failed.find(r=>detail.includes(r.testId));
  assert.ok(chosen);
  await page.getByText("Approved request",{exact:true}).click();
  await page.getByText("Redacted response",{exact:true}).click();
  await shot("11-evidence");
  await button("Close");
  await page.locator("[data-result]").first().check();
  page.once("dialog",d=>d.accept());
  await button("Rerun selected failures");
  await authorize("defects");
  await complete();
  const repeat=await recorded();
  assert.deepEqual(repeat.run.results.map(r=>[r.testId,r.outcome]),[[chosen.testId,"assertion-failed"]]);
  await ui("history").click();
  await wait("main tbody");
  const clickRun=runId=>page.locator('button[data-id="'+runId+'"]').click();
  await measure("openResults",async()=>{await clickRun(id);await complete();});
  await button("Run again");
  arrivals.length=0;
  await authorize();
  await page.waitForFunction(()=>document.querySelector("#progress")?.value>=360);
  await button("Cancel execution");
  await complete();
  const stopped=await recorded();
  await rate("cancel",stopped,arrivals.splice(0));
  const cancelled=stopped.run.results.filter(r=>r.outcome==="cancelled").length;
  assert.ok(cancelled>0 && cancelled<1000);
  assert.ok(stopped.audits.reduce((n,a)=>n+a.count,0)<1000);
  await shot("12-cancelled");
  await ui("home").click();await resumeWarehouse();await button("Review latest suite");
  await wait("#cases tbody");
  await pick(()=>by("source").selectOption("bulk"),"view");
  await page.locator("#cases tbody tr").first().getByText("bulk",{exact:true}).waitFor();
  await ui("inspect").click();
  await ui("editStep").click();
  await by("override").fill("409");
  await button("Save revision");
  await wait("#cases tbody");
  await page.locator("#modal").waitFor({state:"hidden"});
  await saveWarehouse();
  await by("nav-existing").click();await wait('#nav-existing[aria-current="page"]');
  await by("nav-api").click();await resumeWarehouse();
  await page.reload();await resumeWarehouse();await button("Review latest suite");
  await wait("#cases tbody");
  assert.match(await page.locator("main").innerText(),/Revision 6/);
  await ui("history").click();
  await wait("main tbody");
  await shot("13-history");
  await clickRun(id);
  await complete();
  await page.reload();await wait("#named");await ui("history").click();await wait("main tbody");await clickRun(id);
  await complete();
  assert.match(await page.locator("main").innerText(),/Revision 5/);
  assert.equal(await page.locator(".metrics strong").nth(2).innerText(),"1000");
  assert.deepEqual(await store.history(id),baseline);
  await chapter("Original approval and results unchanged",3900);
  console.log("Workspace control",JSON.stringify({baseline:1000,defects:failed.length,
    defectPasses:1000-failed.length,rerun:repeat.run.results[0].outcome,cancelled,historical:true}));
  await ui("home").click();
  await wait("#uploadFile");
  await by("appearance").selectOption("light");
  await by("uploadFile").setInputFiles("tests/fixtures/api/generation.yaml");
  await button("Import specification");
  await wait("#complete");
  await button("Clear");
  assert.equal(await page.locator(".op:checked").count(),0);
  await page.locator(".op").first().check();
  await button("Select eligible");
  assert.equal(await page.locator(".op:checked").count(),6);
  assert.equal(await page.locator("#strategies input:disabled").count(),7);
  await by("limit").fill("100");
  await button("Generate tests");
  await wait("#cases tbody");
  assert.equal(await page.locator(".metrics strong").first().innerText(),"100");
  await page.getByText(/Generation coverage & omissions/).click();
  await shot("14-coverage-light");
  await pick(()=>by("state").selectOption("unresolved"),"view");
  await page.locator("#cases tbody tr").first().getByText("Requires review",{exact:true}).waitFor();
  await ui("inspect").click();
  await ui("editStep").click();
  await by("override").fill("409");
  await button("Save revision");
  await page.locator("#modal").waitFor({state:"hidden"});
  await wait("#cases tbody");
  await by("status").fill("400");
  await button("Add rule");
  await by("status").fill("422");
  await button("Preview changes");
  await wait("#affected tbody");
  assert.equal(await by("modalTitle").innerText(),"Conflicting expectations");
  assert.ok(await ui("apply").isDisabled());
  await shot("15-conflicts");
  await button("Cancel");
  await page.locator("#modal").waitFor({state:"hidden"});
  assert.equal(await by("status").inputValue(),"");
  assert.ok(await by("rules").isHidden());
  assert.equal(await by("state").inputValue(),"unresolved");
  await pick(()=>button("Clear filters & selection"),"view");
  await by("status").fill("400");
  await button("Preview changes");
  await wait("#affected tbody");
  const cells=page.locator("dialog .metrics strong");
  assert.ok(Number(await cells.nth(2).innerText())>0);
  const before=Number(await cells.nth(1).innerText());
  await ui("exclude").click();
  await page.waitForFunction(n=>Number(document.querySelectorAll("dialog .metrics strong")[1]?.textContent)===n,before-1);
  await wait("#affected tbody");
  await button("Apply expectations");
  await page.locator("#modal").waitFor({state:"hidden"});
  await wait("#cases tbody");
  await pick(()=>by("source").selectOption("individual"),"view");
  await page.locator("#cases tbody tr").first().getByText("individual",{exact:true}).waitFor();
  await ui("inspect").click();
  await wait("dialog[open] [data-do=editStep]");
  assert.match(await page.locator("dialog[open]").innerText(),/409/);
  await button("Close");
  await button("Undo last change");
  await page.locator('[data-do="undo"]').waitFor({state:"detached"});
  await wait("#cases tbody");
  page.once("dialog",d=>d.accept());await ui("home").click();
  await wait("#uploadFile");
  await by("uploadFile").setInputFiles({name:"capacity.json",mimeType:"application/json",buffer:capacityFile().bytes});
  await button("Import specification");
  await wait("#complete");
  await by("limit").fill("5000");
  await by("complete").uncheck();
  for (const el of await page.locator("#strategies input").all()) if(await el.getAttribute("id")!=="pick-happy-variance") await el.uncheck();
  await page.getByText("Advanced settings",{exact:true}).click();
  await by("combinations").selectOption("exhaustive");
  await shot("16-capacity-config");
  await measure("generate5000",async()=>{await button("Generate tests");await wait("#cases tbody");});
  assert.equal(await page.locator(".metrics strong").first().innerText(),"5000");
  assert.equal(await by("cases").locator("tbody tr").count(),25);
  await button("Settings");
  await wait('[data-do="suite"]');
  await measure("open5000",async()=>{
    await button("Review latest suite");
    await wait("#cases tbody");
  });
  await measure("filter5000",async()=>{await pick(()=>by("method").selectOption("POST"),"view");});
  await measure("search5000",async()=>{await pick(()=>by("search").fill("options"),"view");});
  assert.equal(await by("cases").locator("tbody tr").count(),25);
  assert.equal(await page.locator("html").getAttribute("data-theme"),"light");
  await shot("17-capacity-light");
  await page.setViewportSize({width:760,height:960});
  await by("cases").scrollIntoViewIfNeeded();
  await shot("18-narrow");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1500,height:1000});
  await by("status").fill("400");
  await measure("preview5000",async()=>{await button("Preview changes");await wait("dialog[open] .metrics strong");});
  assert.equal(await page.locator("dialog .metrics strong").nth(2).innerText(),"5000");
  await button("Cancel");await page.locator("body[aria-busy=true]").waitFor({state:"detached"});
  await by("runAction").getByRole("button",{name:"Run tests… · 5000 eligible",exact:true}).click();
  await wait('[data-do="approve"]');
  const beforeCount=(await store.listRuns()).length;
  await measure("approve5000",async()=>{await button("Approve 5000 tests");await wait("main .bad");});
  assert.equal((await store.listRuns()).length,beforeCount);
  assert.equal(await page.locator('[data-do="start"]').count(),0);
  await shot("21-design-only");
  page.once("dialog",d=>d.accept());await ui("home").click();await resumeWarehouse();
  await button("Request builder");
  await by("template").selectOption("oGET /inventory");
  await page.waitForFunction(()=>document.querySelector("#path")?.value==="/inventory");
  await button("Save request");
  await by("allow").check();
  await button("Send once");
  await by("observed").getByText(/^HTTP 200/).waitFor();
  await shot("19-request");
  await button("observed · status 200");
  assert.equal(JSON.parse(await by("checks").inputValue())[0].expected,200);
  await button("Create test");
  await wait("#cases tbody tr");
  assert.equal(await page.locator("#cases tbody tr").count(),1);
  await ui("inspect").click();
  await wait("dialog[open] [data-do=editStep]");
  assert.match(await page.locator("dialog[open]").innerText(),/human-confirmed/);
  await shot("20-assertion");
  assert.deepEqual(errors,[]);
  await writeFile(folder+"/metrics.json",JSON.stringify(timings,null,2));
  console.log("Workspace acceptance",JSON.stringify({capacity:5000,rendered:25,conflict:true,override:true,undo:true,light:true,narrow:true}));
} catch (e) {
  console.log("Workspace stopped",page.url(),(await page.locator("body").innerText()).slice(0,760));
  await shot("stopped");
  throw e;
} finally {
  if(capture) {
    const video=page.video();
    await context.close();
    await video.saveAs(folder+"/warehouse-demo.webm");
    await writeFile(folder+"/chapters.json",JSON.stringify(chapters,null,2));
  }
  await browser.close();
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  await rm(root,{recursive:true,force:true});
}
