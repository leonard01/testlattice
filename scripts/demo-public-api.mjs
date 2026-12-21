import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

// Manual only. This is not part of the deterministic regression suite.
if(process.env.TESTLATTICE_FAKEREST!=="1" || process.argv[2]!=="--authorise-author-read-and-simulated-post")
  throw Error("Requires explicit provider permission and separate opt-in for the synthetic echo.");
const out="qa-audit/api-workspace/public";
await mkdir(out,{recursive:true});
const journal=[],errors=[],external=[];
const root=await mkdtemp(join(tmpdir(),"api-review-"));
const store=createApiStore(root);
const browser=await chromium.launch();
const server=await createReviewServer(root,browser);
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
const context=await browser.newContext({viewport:{width:1536,height:1050},recordVideo:{dir:root,size:{width:1536,height:1050}}});
context.setDefaultTimeout(15000);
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
  await p.waitForTimeout(1150); // Hold the real UI briefly for the demonstration video.
  await p.screenshot({path:out+"/"+name+".png"});
  journal.push({checkpoint:name,...details,at:new Date().toISOString()});
  console.log("Public",name,JSON.stringify(details));
};

const video=p.video() ,evidence={commit:process.env.GITHUB_SHA,runs:[],observations:[]};
const base="https://fakerestapi.azurewebsites.net";
const url=base+"/swagger/v1/swagger.json",read="GET /api/v1/Authors/{id}",write="POST /api/v1/Authors";
const author={id:1,idBook:1,firstName:"Test",lastName:"Lattice"};
const template=async key=>{
  await by("template").selectOption("o"+key);
  await ready();
  await p.waitForFunction(key=>document.querySelector("#requestName").value===key,key);
};
async function open() {
  const [entry]=await store.list();
  return (await store.open(entry.id,entry.revision)).workspace;
}
async function run(post) {
  const label=post?"post":"get";
  await go("builder");
  await template(post?write:read);
  if(post) await by("body").fill(JSON.stringify(author));
  else await by("params").fill(JSON.stringify([{in:"path",name:"id",value:1}]));
  await go("saveRequest");
  await by("scenario").selectOption(post?"creation":"valid");
  await by("allow").check();
  if(post) await by("post").check();
  await go("observe");
  await by("observed").evaluate(e=>e.scrollIntoView({block:"center"}));
  await proof(label+"-observation");
  const observation=await by("observed").innerText();
  assert.match(observation,/HTTP 200/);
  assert.equal(await by("allow").isChecked(),false);
  if(post) {
    assert.equal(await by("post").isChecked(),false);
    assert.match(observation,/Outside conventional statuses/);
  }
  await p.locator('[data-do="suggestion"]').filter({hasText:"observed · exists /id"}).first().click();
  await by("expected").fill("200");
  await p.locator(".bodyForm summary").click();
  await by("builderkind").selectOption(post?"string":"number");
  await by("builderpointer").fill(post?"/firstName":"/id");
  await by("buildervalue").fill(post?"Test":"1");
  await proof(label+"-expectations");
  await go("createTest");
  await go("approval");await proof(label+"-approval");
  await go("approve");await wait("#allow");
  assert.equal(await by("allow").isChecked(),false);
  await by("allow").check();
  if(post) await by("post").check();
  await proof(label+"-authorise");
  await go("start");await wait("#results tbody");
  const entry=(await store.executionHistory()).items[0];
  const {run,tests,workspace,audits,approval}=await store.history(entry.id);
  const test=tests[0],step=test.chain[0],request=workspace.requests.find(x=>x.id===step.requestId);
  const result=run.results[0],actual=result.steps[0];
  evidence.runs.push({label,request,step,run,audits,approval});
  evidence.observations.push(await store.audit(step.observation.auditId));
  await go("evidence");await wait("dialog[open]");
  await p.getByText("Redacted response",{exact:true}).click();
  await proof(label+"-evidence",{status:actual.statusCode,bytes:actual.responseBytes,outcome:result.outcome});
  assert.equal(actual.statusCode,200);
  assert.equal(result.outcome,"passed");
  assert.equal(actual.assertions.length,3);
  assert.ok(actual.assertions.every(a=>a.passed));
  assert.equal(step.assertions.filter(x=>x.suggestedFrom==="observed").length,1);
  const response=JSON.parse(actual.response.bodyText);
  if(post) assert.deepEqual(response,author);
  else assert.equal(response.id,1);
  await go("close");
}

try {
  await p.goto(origin);
  if(await by("welcome-dismiss").isVisible()) await by("welcome-dismiss").click();
  await by("nav-api").click();await wait("#uploadFile");
  await by("byUrl").check();
  await by("url").selectOption(url);
  await proof("01-online-import");
  await go("upload");await wait("#provenance");
  const spec=(await open()).specifications[0];
  const ops=spec.catalogue.operations;
  evidence.source={...spec.source,digest:spec.digest,version:spec.catalogue.version,
    retrieved:new Date().toISOString(),operations:ops.map(x=>x.key),warnings:spec.catalogue.warnings};
  assert.equal(spec.source.url,url);
  assert.equal(spec.digest,"c0367244f8cee7dd83856af17c4aa2027112cf77bc282047d613914804c32aa4","Review changed provider document before sending");
  assert.equal((await open()).baseUrl,base);
  assert.deepEqual(await store.listAudits(),[]);
  assert.deepEqual(await store.listApprovals(),[]);
  await p.locator("#provenance summary").click();
  await go("noneOps");
  for(const key of [read,write]) {
    const op=ops.find(o=>o.key===key);
    assert.ok(op.responses["200"].schema.properties.id);
    await p.locator('.op[value="'+key+'"]').check();
  }
  await by("limit").fill("48");
  await p.evaluate(()=>scrollTo(0,0));
  await proof("02-operations",{operations:ops.length,digest:spec.digest});
  await go("generate");await wait("#cases tbody");await ready();
  const design=await open(),suite=design.suites[0],summary=suite.generation;
  const {review,distribution}=summary;
  evidence.generation={generated:suite.tests.length,...summary};
  await proof("03-generation",{count:suite.tests.length,review,distribution});
  assert.ok(review>0 && distribution.happy && distribution.negative && distribution.boundary);
  await go("pending");await go("inspect");await proof("04-unresolved");
  await go("close");
  await go("open");
  // Show a design-only discrepancy without ever approving or sending it.
  await go("builder");await template(write);await by("body").fill(JSON.stringify(author));
  await go("saveRequest");await by("scenario").selectOption("creation");
  await by("expected").fill("201");await go("createTest");await go("inspect");
  await proof("05-contract-warning");
  assert.match(await by("modal").innerText(),/High/);
  await go("close");await go("open");
  assert.deepEqual(await store.listAudits(),[]);
  await run(false);
  await go("home");await go("open");
  await run(true);
  const events=[...evidence.observations,...evidence.runs.flatMap(r=>r.audits)]
    .flatMap(a=>a.events).filter(e=>e.type==="dispatched").sort((a,b)=>a.monotonicMs-b.monotonicMs);
  assert.equal(events.length,4);
  assert.ok(events.every((e,i)=>e.active===1 && (!i || e.monotonicMs-events[i-1].monotonicMs>=1000)));
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log("Public walkthrough complete",events.map(e=>e.monotonicMs));
} catch(error) {
  console.log("Public stopped",(await by("notice").innerText()).slice(0,240));
  await proof("stopped");
  throw error;
} finally {
  await writeFile(out+"/evidence.json",JSON.stringify({...evidence,journal,errors,external},null,2));
  await context.close();await video.saveAs(out+"/public-demo.webm");
  await browser.close();server.closeAllConnections();
  await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});
}
