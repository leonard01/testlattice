import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {fork} from "node:child_process";
import {openSuite} from "../dist/api/suite.js";
import {createHash} from "node:crypto";
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
import {createApiStore} from "../dist/api/store.js";

const policyJourney=process.argv.includes("--policies");
const live=process.argv.includes("--authorise-five-public-reads");
const catalogue=live||process.argv.includes("--documents-only");
if(live && process.argv.includes("--documents-only")) throw Error("Conflicting catalogue modes");
const out="qa-audit/api-workspace/"+(catalogue?"catalogue":policyJourney?"policies":"suites");
await mkdir(out,{recursive:true});
const journal=[],errors=[],external=[];
const root=await mkdtemp(join(tmpdir(),"api-review-"));
const store=createApiStore(root);
const browser=await chromium.launch();
let server,port=0;
async function launch(){
  server=fork(new URL("./suite-review-server.mjs",import.meta.url),[root,String(port)]);
  const [started]=await once(server,"message");port=started.port;
  journal.push({checkpoint:"server-ready",pid:server.pid,port});
}
async function stop(){
  const done=once(server,"exit");server.send("stop");
  assert.equal((await done)[0],0);
  journal.push({checkpoint:"server-exited",pid:server.pid});
}
await launch();
const origin="http://127.0.0.1:"+port;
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
const go=async action=>{
  await ready();
  await p.locator('[data-do="'+action+'"]:visible').first().click();
  await ready();
};
const wait=selector=>p.locator(selector).first().waitFor();
const text=()=>by("main").innerText();
const proof=async(name,details={})=>{
  await p.screenshot({path:out+"/"+name+".png"});
  journal.push({checkpoint:name,...details,at:new Date().toISOString()});
  console.log("Shell",name,JSON.stringify(details));
};
const choose=async(key,v)=>{await by(key).selectOption(v);await ready();};
const click=async locator=>{await locator.click();await ready();};
const counts=async id=>{
  const {workspace:w,revision}=await store.open(id);
  const s=w.suites.at(-1),m=await openSuite(store,id,s.id);
  const f=m.facets();
  return {revision,total:f.total,unresolved:f.unresolved,ready:f.total-f.unresolved-f.approved,approved:f.approved,
    reasons:Object.fromEntries(m.suggestions().categories.map(r=>[r.code,r.count])),digest:digest(w)};
};
const pick=async id=>{await choose("named",id);await go("openNamed");await wait("#complete");};
const save=async()=>{
  await go("saveSuite");
  assert.match(await by("suiteState").innerText(),/Saved/);
};
const first=p.locator("#cases [data-case]").first();
const response=accept=>p.once("dialog",async d=>{
  journal.push({dialog:d.message(),accept});
  if(accept) await d.accept();else await d.dismiss();
});
const landing=async()=>{
  await wait("#named");await ready();
  assert.equal(await by("named").inputValue(),"");
  assert.equal(await p.locator("#cases,#results,#suiteBar,dialog[open]").count(),0);
  assert.ok(await p.locator('[data-do="openNamed"]').isDisabled());
};
const inspectStore=async id=>{
  const {workspace:w}=await store.open(id);
  return openSuite(store,id,w.suites.at(-1).id);
};
async function existingSuiteJourney(){
  await p.goto(origin+"/api-testing");await landing();
  if(await by("welcome-dismiss").isVisible()) await by("welcome-dismiss").click();
  await go("newSuite");await by("newName").fill("Petstore review");await proof("01-name");
  await by("uploadFile").setInputFiles("examples/api-specifications/public/petstore-v3.json");
  await p.locator("summary").filter({hasText:/^Override base URL$/}).click();
  await by("base").fill("https://petstore3.swagger.io/api/v3");
  await go("upload");await wait("#complete");
  const [{id:pet}]=await store.list();
  await go("generate");await wait("#policy-invalid");
  await choose("policy-invalid","manual");await choose("policy-schema","strict");await choose("policy-multiple","manual");
  await choose("policy-missing","manual");await go("savePolicy");await wait("#cases tbody");
  const before=await counts(pet);
  assert.equal((await store.applicationPolicy()).invalid,"manual");
  assert.equal(before.total,1000);assert.equal(before.reasons.invalid,522);
  const original=await store.open(pet);
  const spec=original.workspace.specifications[0],generation=original.workspace.suites[0].generation;
  assert.equal(spec.digest,"00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82");
  await proof("02-petstore",{...before,spec:spec.digest,settings:generation.configuration,operations:generation.selected});
  await click(p.locator('[data-do="reason"][data-id="invalid"]'));
  await choose("endpoint","/store/order");
  await by("filters").scrollIntoViewIfNeeded();await proof("03-filter");
  const initial=await inspectStore(pet);
  const groups=initial.decisions({endpoint:"/store/order",reason:"invalid"}).groups;
  assert.ok(groups[0].ids.length>1);
  const ids=groups[0].ids;
  await go("configureCases");await wait("#groupStatus");await proof("04-group",{label:groups[0].label,size:ids.length,groups:groups.length});
  await click(p.locator('[data-do="groupChoice"][data-id$="-400"]'));
  await go("groupPreview");await wait("#affected tbody");
  assert.equal(await p.locator("#modal .metrics strong").nth(1).innerText(),String(ids.length));
  await proof("05-preview");await go("exclude");
  assert.equal(await p.locator("#modal .metrics strong").nth(1).innerText(),String(ids.length-1));
  await go("discard");assert.deepEqual(await counts(pet),before);
  await go("configureCases");await click(p.locator('[data-do="groupChoice"][data-id$="-400"]'));
  await go("groupPreview");await go("apply");await go("clear");
  const after=await counts(pet),updated=await inspectStore(pet);
  assert.equal(after.reasons.invalid,before.reasons.invalid-ids.length);
  assert.equal(after.ready,before.ready+ids.length);
  for(const code of Object.keys(before.reasons).filter(x=>x!=="invalid")) assert.equal(after.reasons[code],before.reasons[code]);
  for(const id of ids) assert.equal(updated.inspect(id).context[0].authored,400);
  assert.deepEqual((await store.open(pet,before.revision)).workspace,original.workspace);
  for(const g of groups.slice(1)) for(const id of g.ids) assert.equal(updated.inspect(id).context[0].authored,undefined);
  await proof("06-updated",after);
  await go("approval");await proof("07-mixed-setup");await go("approve");
  await wait('[data-do="stage"][data-id="2"]');
  assert.equal(await p.locator('[data-do="start"]').count(),0);
  await click(p.locator('#steps [data-id="2"]'));await save();
  const approvedPet=await counts(pet);
  assert.equal(approvedPet.approved,after.ready);
  await proof("08-saved",approvedPet);
  await go("home");await landing();
  await go("newSuite");await by("newName").fill("Warehouse");await go("warehouse");await wait("#complete");
  const warehouse=(await store.list()).find(x=>x.id!==pet).id;
  await go("generate");await wait("#cases tbody");
  response(false);await go("home");await wait("#cases tbody");
  assert.equal((await counts(warehouse)).unresolved,544);
  for(const [key,v] of Object.entries({endpoint:"/reservations",method:"GET",state:"unresolved"})) await choose(key,v);
  await first.check();const single=await first.getAttribute("data-case");
  assert.equal(await p.locator('[data-do="approval"]').count(),0);
  await proof("09-selected");await go("configureCases");
  await wait("#override");assert.equal(await by("override").inputValue(),"");
  await proof("10-suggestions");
  const conventional=p.locator('[data-do="choose"][data-id="inferred-400"]');
  await conventional.focus();await p.keyboard.press("Enter");await ready();
  assert.equal(await by("override").inputValue(),"400");
  response(true);await go("close");
  await choose("state","eligible");await first.check();
  assert.match(await by("selected").innerText(),/2 selected.*1 ready.*1 need/);
  await go("approval");await proof("11-mixed");
  await go("resolve");await wait("#override");await go("close");
  assert.match(await by("selected").innerText(),/2 selected/);
  await go("approval");await go("backReview");assert.ok(await first.isChecked());
  await click(p.getByRole("button",{name:"Next",exact:true}));
  await first.check();await go("approval");
  assert.deepEqual(await p.locator("main .metrics strong").allInnerTexts(),["2","1","2"]);
  await go("backReview");assert.ok(await first.isChecked());
  await proof("11b-across-pages");
  await go("clear");await by("search").fill("no-such-test-425");
  await p.locator("#runAction").getByText("No matching tests").waitFor();
  await go("clear");
  assert.equal((await store.listAudits()).length,0);
  await choose("suggest","pending");await by("status").fill("400");await go("queue");
  await by("status").fill("422");await go("preview");
  assert.equal(await by("modalTitle").innerText(),"Conflicting expectations");
  await proof("12-conflict");await go("discard");
  const option=await by("suggest").locator("option").evaluateAll(list=>list.find(o=>/^e\d+$/.test(o.value)&&o.textContent.startsWith("POST /shipments")).value);
  for(const [group,status,left] of [[option,"422",453],["pending","400",0]]) {
    await choose("suggest",group);await by("status").fill(status);await go("preview");await go("apply");
    assert.equal((await counts(warehouse)).unresolved,left);
  }
  await save();await proof("13-warehouse",await counts(warehouse));
  await go("approval");await go("approve");await wait("#allow");
  assert.deepEqual(await store.listAudits(),[]);assert.deepEqual(await store.listRuns(),[]);
  await go("start");await wait("#notice:not([hidden])");assert.deepEqual(await store.listRuns(),[]);
  await by("allow").check();await by("post").check();await go("start");await wait("#progress");
  await p.reload();await landing();await proof("14-active");
  await click(by("returnRun"));
  await p.locator("#results tbody").waitFor({timeout:40000});
  const [run]=await store.listRuns(),history=await store.history(run);
  assert.equal(history.run.results.filter(r=>r.outcome==="passed").length,1000);
  await proof("15-results",{run,passed:1000});
  await go("repeat");await choose("mode","defects");await by("allow").check();await by("post").check();await go("start");
  await p.locator("#results tbody").waitFor({timeout:40000});
  const defectId=(await store.listRuns()).find(x=>x!==run);
  const faults=await store.history(defectId);
  assert.equal(faults.run.results.filter(r=>r.outcome==="passed").length,847);
  assert.equal(faults.run.results.filter(r=>r.outcome==="assertion-failed").length,153);
  assert.equal(history.approval.id,faults.approval.id);
  await proof("15b-defects",{run:defectId,passed:847,detected:153});
  const pins=await Promise.all((await store.listApprovals()).map(id=>store.approval(id)));
  const wh=await counts(warehouse);
  await stop();await launch();await p.reload();await landing();await proof("16-restarted");
  for(const [id,snapshot] of [[pet,approvedPet],[warehouse,wh]]) {
    await pick(id);
    assert.equal(await p.locator('main [data-do="plan"]').count(),1);
    await go("suite");assert.deepEqual(await counts(id),snapshot);
    assert.equal(await p.locator("main .metrics strong").nth(4).innerText(),String(snapshot.approved));
    await proof(id===pet?"17-pet-reopened":"18-warehouse-reopened",snapshot);
    await go("suiteHistory");
    assert.equal(await p.locator('main [data-do="results"]').count(),id===pet?0:2);
    await go("home");
  }
  assert.deepEqual(await store.history(run),history);
  await pick(warehouse);await go("renameSuite");await by("suiteName").fill("Stock checks");await go("confirmName");
  assert.equal(await by("suiteTitle").innerText(),"Stock checks");
  response(false);await go("deleteSuite");await proof("19-renamed");
  response(true);await go("deleteSuite");await landing();
  assert.equal(await by("named").locator("option").count(),2);
  await go("history");await click(p.locator('[data-do="results"][data-id="'+run+'"]'));await wait("#results tbody");await proof("20-historical");
  assert.deepEqual(await store.history(run),history);
  for(const pin of pins) assert.deepEqual(await store.approval(pin.id),pin);
  assert.equal((await store.listRuns()).length,2);
  await go("home");await go("warehouse");await by("limit").fill("100");await go("generate");
  response(true);await go("home");await landing();await go("open");await wait("#complete");
  await go("saveSuite");await by("suiteName").fill("Recovered");await go("confirmName");
  await go("suite");await go("pending");await choose("appearance","light");
  const exact=await first.getAttribute("data-case");
  await go("configureRow");await by("override").fill("409");await proof("21-custom");
  await go("saveApprove");await wait('[data-do="approveOne"]');await proof("22-confirm");
  await go("approveOne");assert.match(await by("notice").innerText(),/approved/);
  const recovered=[...(await store.directory()).latest.values()].find(r=>r.name==="Recovered");
  const item=(await inspectStore(recovered.apiId)).inspect(exact);
  assert.equal(item.context[0].authored,409);
  assert.equal(item.test.chain[0].assertions[0].decision.kind,"individual");
  const a=(await Promise.all((await store.listApprovals()).map(id=>store.approval(id)))).find(a=>a.apiId===recovered.apiId);
  assert.deepEqual(a.testIds,[exact]);assert.equal(a.revision,(await store.open(recovered.apiId)).revision);
  assert.equal((await store.listRuns()).length,2);
  await save();await proof("23-recovered",{revision:a.revision,source:"individual",single});
  await go("clear");
  // A second tab changes the working copy while the first holds a preview.
  const beforeRace=await store.open(recovered.apiId);
  for(const individual of [true,false]){
    await choose("suggest","pending");await by("status").fill("400");await go("preview");
    p=await context.newPage();await p.goto(origin+"/api-testing");await landing();
    if(individual) await pick(recovered.apiId);else await go("open");
    await go("suite");
    if(individual){
      await go("pending");await go("configureRow");
      await click(p.locator('[data-do="choose"][data-id$="-422"]'));await go("saveEdit");
    }else{
      await choose("suggest","pending");await by("status").fill("422");await go("preview");
      const second=p;p=main;await go("apply");await wait("dialog #error:not([hidden])");p=second;
      await go("exclude");await go("apply");
    }
    await p.close();p=main;
    const newer=await store.open(recovered.apiId);
    await go("apply");await wait("dialog #error:not([hidden])");
    await proof(individual?"24-stale-edit":"25-stale-preview",{revision:newer.revision});
    if(individual) await go("close");else await p.keyboard.press("Escape");
    await ready();await by("modal").waitFor({state:"hidden"});
    assert.deepEqual(await store.open(recovered.apiId),newer);
    assert.match(await text(),new RegExp("Revision "+newer.revision));
  }
  response(true);await go("home");await landing();response(true);await pick(recovered.apiId);
  assert.deepEqual((await store.open(recovered.apiId)).workspace,beforeRace.workspace);
  await save();await go("home");
  await go("items");await go("builder");await choose("template","oPOST /items");
  await by("body").fill('{"name":"review"}');await go("saveRequest");await choose("scenario","creation");
  await by("expected").fill("200");await go("createTest");await go("inspect");
  await go("approveOne");await wait("dialog #error:not([hidden])");
  assert.match(await by("error").innerText(),/Acknowledge/);
  await proof("26-acknowledgement");await by("singleAck").check();await go("approveOne");
  assert.match(await by("notice").innerText(),/approved/);
  assert.equal((await store.listRuns()).length,2);
  assert.deepEqual(await store.history(defectId),faults);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
}
try {
  if(catalogue){
    const {catalogueChecks}=await import("./check-api-catalogue.mjs");
    await catalogueChecks({origin,p,store,go,by,landing,wait,save,proof,stop,launch,pick,ready,out,live});
  }else if(policyJourney){
    const {checkPolicies}=await import("./check-api-policies.mjs");
    await checkPolicies({origin,p,store,go,choose,by,landing,wait,save,proof,stop,launch,pick,ready,text,out});
  }else await existingSuiteJourney();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
} catch(e) {
  console.error("Journey",errors,external,await by("notice").innerText(),(await text()).slice(0,500));
  await proof("stopped");
  throw e;
} finally {
  await writeFile(out+"/journal.json",JSON.stringify(journal,null,2));
  await browser.close();if(server.connected) await stop();await rm(root,{recursive:true,force:true});
}
