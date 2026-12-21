import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {openSuite} from "../dist/api/suite.js";
import {publicWire,extraExamples,fakeDocument,syntheticAuthor} from "../dist/api/transport.js";
import {reviewer} from "../dist/api/review.js";
import {restrictedOperation} from "../dist/api/execution.js";
import {fakeBase,petstoreBase} from "../dist/api/policy.js";

const eq=(pointer,expected)=>({kind:"body",op:"eq",pointer,expected});
const exists=pointer=>({kind:"exists",pointer,expected:true});
const path=name=>[{in:"path",name,value:1}];
const examples=[
  {id:"petstore",base:petstoreBase,document:petstoreBase+"/openapi.json",get:"/store/order/{orderId}",designPost:"/store/order",
    params:path("orderId"),read:eq("/id",1)},
  {id:"fake",base:fakeBase,document:fakeDocument,get:"/api/v1/Authors/{id}",post:"/api/v1/Authors",
    params:path("id"),read:eq("/id",1),body:syntheticAuthor,write:eq("/firstName","Test")},
  {...extraExamples[0],id:"dummy",read:eq("/status","ok"),status:201,write:eq("/title","TestLattice")},
  {...extraExamples[1],id:"bin",read:exists("/slideshow/title"),write:eq("/json/message","TestLattice")},
  {...extraExamples[2],id:"expand",read:eq("/success",true),write:{kind:"body",op:"contains",pointer:"/echoed",expected:"TestLattice"}},
];

// No traffic by default. Import-only rehearsals stop at approval. Live checks
// require separate host opt-ins, the explicit command and reviewed digests.
export async function catalogueChecks({origin,p,store,go,by,landing,wait,save,proof,stop,launch,pick,ready,out,live}){
  const pins={
    "petstore": "00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82",
    "fake": "c0367244f8cee7dd83856af17c4aa2027112cf77bc282047d613914804c32aa4",
    "dummy": "5e704f33a5591f161d3d3db67cac407ab63bb0847382614a8be3206f816a80ce",
    "bin": "f31c8befba8bf58b24782b66c4aefacd889014cb4f00a822380d6ebfafdbedab",
    "expand": "9ec1fba13d5a83d3da95a1a7f12421973729fa9705c18a3043310429d7284f65"
  };
  if(live) {
    assert.ok(process.argv.includes("--authorise-four-simulated-posts"));
    for(const flag of ["TESTLATTICE_PETSTORE_READ","TESTLATTICE_FAKEREST",...extraExamples.map(e=>e.flag)])
      assert.equal(process.env[flag],"1");
  }
  const evidence={commit:process.env.GITHUB_SHA,live,providers:[],dispatches:[]};
  const failures=[];
  const retained=[];
  const checkpoint=async()=>writeFile(out+"/matrix.json",JSON.stringify(evidence,null,2));
  const open=async id=>{await p.goto(origin+"/api-testing");await landing();await pick(id);};
  async function prepare(e,row) {
    await p.goto(origin+"/api-testing");await landing();
    if(await by("welcome-dismiss").isVisible()) await by("welcome-dismiss").click();
    await go("newSuite");await by("newName").fill("External "+e.id);
    await by("byUrl").check();await by("url").selectOption(e.document);
    await go("upload");await wait("#complete");
    assert.equal(await by("base").inputValue(),e.base);
    await go("noneOps");
    for(const key of ["GET "+e.get,"POST "+(e.post??e.designPost)]) await p.locator('.op[value="'+key+'"]').check();
    await by("limit").fill("60");
    await proof(e.id+"-import");
    await go("generate");
    if(await by("policy-invalid").isVisible()) await go("savePolicy");
    await wait("#cases tbody");await save();
    const named=[...(await store.directory()).latest.values()].find(x=>x.name==="External "+e.id);
    const id=named.apiId,saved=await store.open(id),w=saved.workspace,spec=w.specifications[0],batch=w.suites[0];
    const model=await openSuite(store,id,batch.id),f=model.facets(),review=reviewer(w);
    const requests=new Map(w.requests.map(r=>[r.id,r])),eligible=new Set(model.approval({}).ids);
    const compatible=[],warnings={},methods={GET:0,POST:0};
    for(const test of batch.tests) {
      const req=requests.get(test.chain[0].requestId),detail=review.inspect(test);
      methods[req.method]++;
      if(detail.warning) warnings[detail.warning]??=detail.notices;
      if(!eligible.has(test.id)||restrictedOperation(w,req)) continue;
      try { publicWire(w.baseUrl,req);compatible.push(test.id); }catch { /* design only */ }
    }
    const ops=spec.catalogue.operations;
    Object.assign(row,{apiId:id,version:spec.catalogue.version,dialect:spec.dialect,sha256:spec.digest,
      discovered:Object.fromEntries(["GET","POST"].map(m=>[m,ops.filter(o=>o.method===m).map(o=>o.key)])),
      selected:batch.generation.selected,methods,configuration:batch.generation.configuration,expectations:batch.generation.expectations,
      total:f.total,documented:f.documented,policy:f.policy,mandatory:f.unresolved,eligible:eligible.size,
      restricted:f.restricted,compatible:compatible.length,severity:f.severity,warnings,
      reasons:model.suggestions().categories.map(r=>[r.code,r.count]),coverage:model.coverage()});
    assert.equal(row.total,row.mandatory+row.eligible);
    assert.ok(methods.GET>0 && methods.POST>0);
    if(live) assert.equal(row.sha256,pins[e.id],"Provider document changed. Review before dispatch.");
    await proof(e.id+"-review",{methods,eligible:eligible.size,mandatory:f.unresolved});
    await open(id);
    assert.deepEqual(await store.open(id),saved);
    row.reopened=true;
    await proof(e.id+"-reopened");
    return id;
  }
  async function author(e,id,post,item) {
    await open(id);
    const key=post?"POST "+e.post:"GET "+e.get;
    const status=post?e.status??200:200,check=post?e.write:e.read;
    const label=e.id+(post?"-post":"-get");
    await go("builder");await by("template").selectOption("o"+key);await ready();
    await p.waitForFunction(key=>document.querySelector("#requestName").value===key,key);
    await by("params").fill(JSON.stringify(post?[]:e.params??[]));
    if(post) await by("body").fill(JSON.stringify(e.body));
    await go("saveRequest");await wait("#expected");
    await by("scenario").selectOption(status===201?"creation":"valid");
    await by("expected").fill(String(status));
    await p.locator("summary").filter({hasText:"additional assertions"}).click();
    await by("checks").fill(JSON.stringify([check]));
    await go("createTest");await wait("#cases tbody");await save();
    const count=(await store.listAudits()).length;
    await go("approval");
    assert.equal(await by("ack").count(),0);
    await go("approve");
    assert.equal((await store.listAudits()).length,count);
    const w=await store.open(id),suite=w.workspace.suites.at(-1);
    assert.equal(suite.tests.length,1);
    const request=w.workspace.requests.find(r=>r.id===suite.tests[0].chain[0].requestId);
    assert.equal(request.operation.key,key);publicWire(e.base,request);
    Object.assign(item,{key,status,check,revision:w.revision,requestId:request.id,
      path:request.path,parameters:request.parameters,body:request.body});
    await proof(label+"-plan");
    if(!live){assert.equal(await by("allow").count(),0);return;}
    await wait("#allow");
    assert.equal(await by("allow").isChecked(),false);await by("allow").check();
    if(post){assert.equal(await by("post").isChecked(),false);await by("post").check();}
    await go("start");await wait("#results tbody");
    const first=(await store.executionHistory(0,1,id)).items[0],history=await store.history(first.id);
    const {run,audits,approval:pin}=history;
    assert.equal(pin.suiteId,suite.id);assert.equal(run.results.length,1);
    const result=run.results[0],step=result.steps[0];
    Object.assign(item,{run:run.id,approval:pin.id,actual:step?.statusCode,bytes:step?.responseBytes,
      assertions:step?.assertions,error:step?.error,outcome:result.outcome,audits});
    if(e.id==="bin" && post && step?.response?.bodyText) {
      const echo=JSON.parse(step.response.bodyText);
      for(const field of ["origin","headers"]) if(Object.hasOwn(echo,field)) assert.equal(echo[field],"[redacted]");
    }
    retained.push({id:run.id,history,item});
    evidence.dispatches.push(...audits.flatMap(a=>a.events.filter(x=>x.type==="dispatched")));
    await checkpoint();
    await proof(label+"-results",{status:item.actual,outcome:item.outcome});
    assert.equal(audits.length,1);assert.equal(audits[0].count,1);assert.equal(audits[0].postAllowed,post);
    assert.equal(item.actual,status);assert.equal(result.outcome,"passed");
    assert.equal(step.assertions.length,2);assert.ok(step.assertions.every(a=>a.passed));
  }
  for(const e of examples) {
    const row={name:e.id,document:e.document,base:e.base,retrieved:new Date().toISOString(),plans:[]};
    evidence.providers.push(row);
    try {
      const id=await prepare(e,row);
      for(const post of e.post?[false,true]:[false]){
        const item={method:post?"POST":"GET"};row.plans.push(item);
        await author(e,id,post,item);await checkpoint();
      }
    } catch(error){
      row.stopped=(await by("notice").innerText().catch(()=>"")).slice(0,200);
      failures.push(e.id);console.log("Catalogue stopped",e.id,row.stopped,error.message.slice(0,160),error.stack.split("\n").filter(x=>x.includes("check-api-catalogue")).slice(0,2));
      await proof(e.id+"-stopped");
    }
    await checkpoint();
  }
  await stop();await launch();
  for(const {id,history,item} of retained){
    assert.deepEqual(await store.history(id),history);item.reopenedAfterRestart=true;
  }
  await checkpoint();
  assert.deepEqual(failures,[]);
  assert.equal(evidence.dispatches.length,live?9:0);
  assert.ok(evidence.dispatches.every((event,i,a)=>event.active===1 && (!i||event.monotonicMs-a[i-1].monotonicMs>=1000)));
}
