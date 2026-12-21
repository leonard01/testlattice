import assert from "node:assert/strict";
import {channel} from "node:diagnostics_channel";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

const out="qa-audit/api-workspace/retest";
await mkdir(out,{recursive:true});
const calls=[],journal=[],errors=[],external=[];
channel("testlattice.items").subscribe(event=>calls.push(event));
const root=await mkdtemp(join(tmpdir(),"api-review-"));
const store=createApiStore(root);
const browser=await chromium.launch();
const server=await createReviewServer(root,browser);
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
const context=await browser.newContext({viewport:{width:1536,height:1050}});
context.setDefaultTimeout(10000);
await context.route("**/*",route=>{
  if(new URL(route.request().url()).origin!==origin) {
    external.push(new URL(route.request().url()).hostname);
    return route.abort();
  }
  return route.continue();
});
context.on("page",p=>{
  p.on("pageerror",e=>errors.push(e.message));
  p.on("response",r=>{
    if(r.url().endsWith("/api/workbench")) journal.push({at:new Date().toISOString(),action:r.request().postDataJSON().action,http:r.status()});
  });
});
const main=await context.newPage();
let p=main;
const by=id=>p.locator("#"+id);
const ready=async()=>p.locator("body[aria-busy=true]").waitFor({state:"detached"});
const allowLeave=d=>d.accept();
const go=async action=>{
  await ready();
  if(action==="home" && !p.listenerCount("dialog")) p.once("dialog",allowLeave);
  await p.locator('[data-do="'+action+'"]:visible').first().click();
  await ready();
  if(action==="home") p.removeListener("dialog",allowLeave);
};
const wait=selector=>p.locator(selector).first().waitFor();
const text=()=>by("main").innerText();
const proof=async(name,details={})=>{
  await p.screenshot({path:out+"/"+name+".png"});
  journal.push({checkpoint:name,...details,at:new Date().toISOString()});
  console.log("Retest",name,JSON.stringify(details));
};
const approve=async(high=false)=>{
  await go("approval");
  if(high) {
    await go("approve");
    await wait("#notice:not([hidden])");
    assert.match(await by("notice").innerText(),/Acknowledge/);
    await by("ack").check();
  }
  await go("approve");
  await wait("#allow");
};
const dispatch=async()=>{
  await by("allow").check();
  if(await by("post").count()) await by("post").check();
  await go("start");
};
const complete=async()=>{
  await wait("#results tbody");
  const entry=(await store.executionHistory()).items[0];
  return await store.history(entry.id);
};
const template=async key=>{
  await by("template").selectOption("o"+key);
  await ready();
  await p.waitForFunction(key=>document.querySelector("#requestName").value===key,key);
};
const post=async(name,expected=201,follow=true)=>{
  await template("POST /items");
  await by("body").fill(JSON.stringify({name}));
  await go("saveRequest");
  await by("scenario").selectOption("creation");
  await by("expected").fill(String(expected));
  if(follow){
    await p.getByText("Verify with a saved GET",{exact:true}).click();
    await by("follow").selectOption({label:"GET /items/{id}"});
    await by("getStatus").fill("200");
  }
};
async function historyDuringFilter(saved,theme) {
  await by("appearance").selectOption(theme);
  const path=origin+"/api/workbench";
  const release=Promise.withResolvers();
  const isFilter=req=>req.url()===path && req.postDataJSON().action==="rows";
  const hold=async route=>{
    if(isFilter(route.request())) await release.promise;
    await route.continue();
  };
  const requests=()=>journal.filter(entry=>entry.action==="history").length;
  const before=requests();
  await p.route(path,hold);
  try {
    const filtering=p.waitForRequest(isFilter);
    await by("query").fill("items");
    // One direct click causes blur and change. Also cover clicking after tabbing out.
    const history=p.getByRole("button",{name:"History",exact:true});
    if(theme==="dark") await by("query").press("Tab");
    await history.first().click();
    await filtering;
    await history.last().click();
    assert.equal(await by("busy").innerText(),"Opening history…");
    await proof("history-pending-"+theme);
  } finally {
    release.resolve();
    await ready();
    await p.unroute(path,hold);
  }
  await wait('[data-do="results"]');
  assert.equal(requests(),before+1);
  assert.match(await text(),/Execution history/);
  await proof("history-open-"+theme);
  await go("results");
  await wait("#results tbody");
  assert.ok((await text()).includes(saved.run.id.slice(0,8)));
  assert.deepEqual(await store.history(saved.run.id),saved);
}
async function repeat(status,isPost=false){
  const size=(await store.listAudits()).length;
  await by("allow").check();
  if(isPost) {
    await go("observe");
    assert.equal((await store.listAudits()).length,size);
    await by("post").check();
  }
  await go("observe");
  assert.match(await by("observed").innerText(),new RegExp("HTTP "+status));
  assert.equal(await by("allow").isChecked(),false);
  if(isPost) assert.equal(await by("post").isChecked(),false);
  await go("observe");
  assert.equal((await store.listAudits()).length,size+1);
  assert.match(await by("notice").innerText(),/Confirm/);
}
try {
  await p.goto(origin);
  await by("nav-api").click();
  await wait("#uploadFile");
  assert.equal(context.pages().length,1);
  await p.getByRole("button",{name:"Test Management"}).click();
  await p.waitForURL("**/?module=existing");
  await wait('#nav-existing[aria-current]');
  await p.goBack();await wait("#uploadFile");
  await p.goForward();await wait('#nav-existing[aria-current]');
  await by("nav-api").click();
  await go("items");
  await go("builder");
  await template("GET /items/{id}");
  await go("saveRequest");
  await repeat(404);
  await proof("01-get-consent");
  await post("sample");
  await repeat(201,true);
  await proof("02-post-consent");
  await go("createTest");
  await approve();
  assert.equal(await p.locator(".metrics strong").nth(1).innerText(),"2");
  const idx=calls.length;
  await dispatch();
  const success=await complete();
  assert.deepEqual(calls.slice(idx).map(c=>[c.path,c.status]),[["POST /items",201],["GET /items/17",200]]);
  assert.equal(success.audits[0].count,2);
  assert.equal(success.run.results[0].outcome,"passed");
  await proof("03-dependent-success",{calls:calls.slice(idx)});
  async function filterThenHistory(theme) {
    await by("appearance").selectOption(theme);
    // Hold just the result rows while the real History click arrives.
    let release,started;
    const held=new Promise(resolve=>release=resolve),pending=new Promise(resolve=>started=resolve);
    const routeRows=async route=>{
      if(route.request().postDataJSON().action!=="rows")return route.continue();
      started();await held;await route.continue();
    };
    await p.route("**/api/workbench",routeRows);
    try {
      await by("verdict").selectOption({index:1});
      await pending;
      await p.locator('[data-do="history"]').first().dblclick();
    } finally {release();}
    await ready();
    await p.unroute("**/api/workbench",routeRows);
    const arrived=await p.locator('[data-do="results"]').first().isVisible();
    await proof("history-"+theme,{arrived});
    assert.ok(arrived);
    assert.match(await text(),/Execution history/);
    assert.equal(await by("results").count(),0);
    await go("results");await wait("#results tbody");
    assert.ok((await text()).includes(success.run.id.slice(0,8)));
    assert.deepEqual((await store.history(success.run.id)).run,success.run);
  }
  await filterThenHistory("dark");
  await filterThenHistory("light");
  await historyDuringFilter(success,"dark");
  await historyDuringFilter(success,"light");
  assert.equal(calls.length,idx+2);
  await go("home");
  await go("open");await go("builder");
  const literal=success.workspace.requests.find(r=>r.method==="GET" && r.parameters[0].value===17);
  await by("template").selectOption("r"+literal.id);await ready();
  assert.deepEqual(JSON.parse(await by("params").inputValue()),literal.parameters);
  await post("rejected");
  const choices=await by("follow").locator("option").allTextContents();
  assert.deepEqual(choices,["No follow-up","GET /items/{id}"]);
  const [create,read]=success.tests[0].chain;
  const bound=success.workspace.requests.find(r=>r.id===read.requestId);
  const fixed=success.workspace.requests.find(r=>r.method==="GET" && r.id!==read.requestId);
  assert.deepEqual(bound.parameters.find(x=>x.in==="path").value,{captureId:create.captures[0].id});
  assert.equal(await by("follow").inputValue(),fixed.id);
  assert.equal(await by("template").locator('option[value="r'+bound.id+'"]').count(),0);
  assert.equal(await by("template").locator('option[value="r'+fixed.id+'"]').count(),1);
  await proof("dependent-options",{choices,fixed:fixed.id,bound:bound.id,capture:create.captures[0].id});
  await go("createTest");await approve();
  const before=calls.length;
  await dispatch();
  const rejected=await complete();
  assert.deepEqual(calls.slice(before).map(c=>[c.path,c.status]),[["POST /items",400]]);
  assert.equal(rejected.audits[0].count,1);
  assert.deepEqual(await store.history(success.run.id),success);
  assert.equal(rejected.run.results[0].outcome,"assertion-failed");
  await proof("04-dependent-rejected",{calls:calls.slice(before)});
  await go("home");await go("open");await go("builder");
  await post("alternate",200,false);
  await by("allow").check();await by("post").check();await go("observe");
  assert.match(await by("observed").innerText(),/High/);
  await proof("05-observation");
  await go("createTest");
  assert.match(await text(),/High/);
  await go("inspect");
  assert.match(await by("modal").innerText(),/High/);
  await proof("06-deviation");
  await go("close");
  await approve(true);
  assert.match(await text(),/High/);
  await dispatch();
  const changed=await complete();
  assert.equal(changed.run.results[0].outcome,"passed");
  assert.equal(changed.approval.acknowledgedHigh.length,1);
  assert.equal(changed.run.highCount,1);
  await proof("07-pass-with-contract-deviation");
  const saved=p.waitForEvent("download");
  await go("export");
  const download=await saved;
  await download.saveAs(out+"/export.json");
  const exported=JSON.parse(await (await import("node:fs/promises")).readFile(out+"/export.json","utf8"));
  assert.equal(exported.summary.deviations.high,1);
  assert.deepEqual(exported.summary.deviations.rows[0].notices.map(n=>n.source),["authored","observed","execution"]);
  await go("history");assert.match(await text(),/High/);
  await go("results");await wait("#results tbody");
  await p.reload();await wait("#named");await go("history");await go("results");await wait("#results tbody");assert.match(await text(),/High/);
  await proof("08-reopened");

  await go("home");await go("warehouse");await go("builder");
  await by("path").fill("/inventory/{id}");
  await by("requestName").fill("Unsupported");
  await by("params").fill('[{"in":"path","name":"id","value":1}]');
  await go("saveRequest");
  await by("allow").check();await go("observe");
  assert.equal(await by("allow").isChecked(),false);
  assert.match(await by("observed").innerText(),/No HTTP/);
  const prior=await store.listRuns();
  for(const chain of [false,true]) {
    if(chain) {
      await go("home");
      await p.locator("main tbody tr").filter({hasText:"Warehouse generation"}).getByRole("button",{name:"Open"}).click();
      await go("builder");await template("POST /inventory");await go("saveRequest");
      await p.getByText("Verify with a saved GET",{exact:true}).click();
      await by("follow").selectOption({label:"Unsupported"});await by("getStatus").fill("200");
    }
    await by("expected").fill(chain?"201":"200");
    await go("createTest");await approve();await dispatch();
    await wait('[data-do="plan"]');
    assert.match(await text(),new RegExp("0 of "+(chain?2:1)+" requests dispatched"));
    p.once("dialog",d=>d.accept());await p.reload();await wait("#named");
    await by("returnRun").click();await wait('[data-do="plan"]');
    assert.equal(await p.locator('[data-do="cancel"]').count(),0);
    assert.deepEqual(await store.listRuns(),prior);
    await proof(chain?"10-denied-pair":"09-denied-get");
  }
  await go("home");
  await p.locator("main tbody tr").filter({hasText:"Warehouse generation"}).getByRole("button",{name:"Open"}).click();
  await go("builder");await template("GET /inventory");await go("saveRequest");
  await by("expected").fill("200");await go("createTest");
  await approve();await dispatch();assert.equal((await complete()).run.results[0].outcome,"passed");
  await proof("11-recovered");
  await go("home");await go("warehouse");
  await by("limit").fill("100");await go("generate");
  await by("policy-invalid").selectOption("manual");await go("savePolicy");
  await by("appearance").selectOption("light");
  await go("pending");
  await go("inspect");await go("editStep");
  await p.getByText("Observe response · optional",{exact:true}).click();
  await by("allow").check();
  if(await by("post").count()) await by("post").check();
  await go("observe");
  assert.match(await by("advice").innerText(),/Observed (400|422)/);
  await proof("12a-case-observation");
  await by("override").fill("400");
  await p.locator("dialog .bodyForm summary").click();
  await by("individualkind").selectOption("string");await by("individualpointer").fill("/error");
  await by("individualvalue").fill("invalid input");
  await go("saveEdit");
  assert.equal(await by("state").inputValue(),"unresolved");
  await go("clear");
  await by("source").selectOption("individual");await ready();
  await go("inspect");
  assert.match(await by("modal").innerText(),/invalid input/);
  await go("approveOne");
  assert.match(await by("notice").innerText(),/approved/);
  await go("clear");
  await by("state").selectOption("eligible");await ready();
  const pick=()=>p.locator("[data-case]").first().check();
  await pick();await p.getByRole("button",{name:"Next",exact:true}).click();await ready();await pick();
  assert.match(await by("selected").innerText(),/2 selected/);
  await go("approval");await proof("12-cross-page");
  assert.equal(await by("main").locator(".metrics strong").first().innerText(),"2");
  await go("approve");
  assert.equal(await by("main").locator(".metrics strong").first().innerText(),"2");
  await p.locator('#steps [data-id="2"]').click();await ready();
  await go("clear");
  async function preview(status) {
    await by("suggest").selectOption("pending");
    await by("status").fill(status);
    await go("preview");await wait("#affected tbody");
  }
  for(const edit of [false,true]) {
    await preview("400");
    const other=await context.newPage();
    await other.goto(origin+"/api-testing");
    p=other;
    await wait("#uploadFile");
    const current=await main.locator('[data-do="open"]').first().getAttribute("data-id");
    await p.locator('button[data-id="'+current+'"]').click();await go("suite");
    if(edit) {
      await go("pending");await go("inspect");await go("editStep");
      await by("override").fill("422");await go("saveEdit");
    } else {
      await preview("422");
      p=main;await go("apply");await wait("dialog #error:not([hidden])");p=other;
      await go("exclude");await go("apply");
    }
    await other.close();p=main;
    await go("apply");await wait("dialog #error:not([hidden])");
    await proof(edit?"14-stale-edit":"13-stale-preview");
    const revision=(await store.list()).find(e=>e.id===current).revision;
    if(edit) await go("close");else await p.keyboard.press("Escape");
    await ready();await by("modal").waitFor({state:"hidden"});
    assert.match(await text(),new RegExp("Revision "+revision));
    assert.equal((await store.list()).find(e=>e.id===current).revision,revision);
  }
  await go("home");await go("warehouse");
  await go("noneOps");
  await p.locator('.op[value="POST /inventory"]').check();
  await by("limit").fill("1");await by("complete").uncheck();
  for(const el of await p.locator("#strategies input").all()) if(await el.getAttribute("id")!=="pick-boundary") await el.uncheck();
  await go("generate");assert.equal(await p.locator('[data-do="approval"]').count(),0);
  await p.locator('#steps [data-id="3"]').click();await ready();
  assert.match(await text(),/Empty plan/);
  assert.ok(await p.locator('[data-do="approve"]').isDisabled());
  await proof("14a-empty-plan");
  // Test-only response padding on this exact synthetic listener. No product switch or network grant.
  await go("home");await go("warehouse");
  const base=await by("base").inputValue();
  await by("limit").fill("570");
  await go("generate");
  await by("suggest").selectOption("pending");
  await by("status").fill("400");await go("preview");await go("apply");
  await approve();
  const historyBefore=await store.listRuns();
  const events=channel("http.server.request.start");
  let padded=0;
  const pad=({request,response})=>{
    if("http://127.0.0.1:"+request.socket.localPort!==base) return;
    const end=response.end.bind(response);
    response.end=()=>{
      padded++;
      return end(JSON.stringify({note:"x".repeat(65000)}));
    };
  };
  events.subscribe(pad);
  try {
    await dispatch();
    await wait("#progress");
    await go("home");
    await by("returnRun").click();
    await wait("#progress");
    await p.locator("main").getByText(/Evidence exceeded 32 MiB/).waitFor({timeout:40000});
    assert.ok(padded>450&&padded<570);
    assert.ok((await text()).includes(padded+" of 570 requests dispatched"));
    assert.deepEqual(await store.listRuns(),historyBefore);
    assert.equal(await p.locator('[data-do="cancel"]').count(),0);
    await proof("15-evidence-limit",{padded});
  } finally {events.unsubscribe(pad);}
  await go("home");await go("items");await go("builder");
  await template("GET /items/{id}");
  await by("params").fill('[{"in":"path","name":"id","value":500}]');
  let unsaved=false;
  p.once("dialog",async d=>{unsaved=d.message().includes("Discard");await d.dismiss();});
  await go("home");
  assert.ok(unsaved);
  const guard=p.waitForEvent("dialog").then(async prompt=>{
    await prompt.dismiss();
    assert.equal(prompt.type(),"beforeunload");
  });
  await Promise.all([guard,by("nav-discovery").click({noWaitAfter:true})]);
  assert.match(await by("params").inputValue(),/500/);
  await go("saveRequest");
  await by("scenario").selectOption("valid");
  await by("allow").check();await go("observe");
  assert.match(await by("observed").innerText(),/High/);
  await proof("16-server-error");
  await by("params").fill('[{"in":"path","name":"id","value":408}]');
  await p.getByText("Advanced transport",{exact:true}).click();
  await by("timeout").fill("100");
  await go("saveRequest");await by("allow").check();await go("observe");
  assert.match(await by("observed").innerText(),/No HTTP status/);
  await p.getByText("Advanced transport",{exact:true}).click();
  await by("timeout").fill("3000");await go("saveRequest");await by("allow").check();
  const sent=p.waitForRequest(r=>r.url().endsWith("/api/workbench")&&r.postDataJSON().action==="observe");
  await p.locator('[data-do="observe"]').click();await sent;
  await p.locator('[data-do="stopObservation"]').click();await ready();
  assert.match(await by("notice").innerText(),/cancelled/);
  assert.equal(await by("allow").isChecked(),false);
  await proof("17-observation-cancelled");
  await by("expected").fill("404");
  await p.locator(".bodyForm summary").click();
  await by("builderkind").selectOption("empty");await go("createTest");
  await go("inspect");assert.match(await by("modal").innerText(),/Empty response/);
  await go("close");
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log("Retest complete",JSON.stringify({calls,errors,external}));
} catch(error) {
  console.log("Retest stopped",p.url(),(await p.locator("body").innerText()).slice(0,440));
  await proof("stopped");
  throw error;
} finally {
  await writeFile(out+"/journal.json",JSON.stringify({journal,calls,errors,external},null,2));
  await browser.close();server.closeAllConnections();
  await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});
}
