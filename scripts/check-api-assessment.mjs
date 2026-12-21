import {createApiStore} from "../dist/api/store.js";
import {importSpecification} from "../dist/api/import.js";
import {workspaceRecord,needsReview} from "../dist/api/contracts.js";
import {generate,semanticKey} from "../dist/api/generation/generator.js";
import {saveConfiguration} from "../dist/api/generation/config.js";
import {reviewer} from "../dist/api/review.js";
import {publicWire,publicGrant} from "../dist/api/transport.js";
import {restrictedOperation} from "../dist/api/execution.js";
import {openSuite} from "../dist/api/suite.js";
import {evaluate,safeResponse} from "../dist/api/assertions.js";
import {safeEvidence} from "../dist/api/redaction.js";
import {protectedFields} from "../dist/api/contracts.js";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {fork} from "node:child_process";
import {once} from "node:events";
import {join} from "node:path";
import {createHash} from "node:crypto";

import {writeFile,mkdir,readFile} from "node:fs/promises";

import {publicSpecifications} from "../dist/api/transport.js";
const entries=[
  {
    "name": "petstore",
    "source": "https://petstore3.swagger.io/api/v3/openapi.json",
    "base": "https://petstore3.swagger.io/api/v3",
    "sha": "00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82"
  },
  {
    "name": "fake",
    "source": "https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json",
    "base": "https://fakerestapi.azurewebsites.net",
    "sha": "c0367244f8cee7dd83856af17c4aa2027112cf77bc282047d613914804c32aa4"
  },
  {
    "name": "dummy",
    "source": "https://dummyjson.com/openapi.json",
    "base": "https://dummyjson.com",
    "sha": "5e704f33a5591f161d3d3db67cac407ab63bb0847382614a8be3206f816a80ce"
  },
  {
    "name": "bin",
    "source": "https://httpbin.org/spec.json",
    "base": "https://httpbin.org",
    "sha": "f31c8befba8bf58b24782b66c4aefacd889014cb4f00a822380d6ebfafdbedab"
  },
  {
    "name": "expand",
    "source": "https://practice.expandtesting.com/api/api-docs/swagger-ui-init.js",
    "base": "https://practice.expandtesting.com/api",
    "sha": "9ec1fba13d5a83d3da95a1a7f12421973729fa9705c18a3043310429d7284f65"
  }
];
const baseline="51dd01981a2a674af01136d66e9380217646fa08";
const temp=join(process.env.RUNNER_TEMP,"isolated-external");
const candidate=process.env.GITHUB_SHA;
const out="qa-audit/api-workspace/assessment";
const hash=b=>createHash("sha256").update(b).digest("hex");
const save=(key,d)=>writeFile(out+"/"+key+".json",JSON.stringify(d,null,2));
const bytesFor=async e=>{
  const bytes=await readFile(join(temp,e.name+".json"));
  assert.equal(hash(bytes),e.sha);
  return bytes;
};
{
  await mkdir(out,{recursive:true});await mkdir(temp,{recursive:true});
  const read=publicSpecifications(entries.map(e=>e.source));
  const receipts=[];
  for(const e of entries){
    // Licensed, byte-identical local Petstore file reduces external traffic.
    const bytes=e.name==="petstore"?await readFile("examples/api-specifications/public/petstore-v3.json"):await read(e.source);
    const digest=hash(bytes);
    receipts.push({...e,digest,time:new Date().toISOString(),localSnapshot:e.name==="petstore"});
    await save("receipts",receipts);
    assert.equal(digest,e.sha,"Specification changed");
    await writeFile(join(temp,e.name+".json"),bytes);
    console.log("Confirmed",e.name,digest);
  }
}


// Synthetic probes only. The archived evaluator sees the same generated
// request, status and declared alternatives. It predates format metadata.
const old=await import("../qa-audit/assessed/dist/api/assertions.js");
const previous=await import("../qa-audit/assessed/dist/api/redaction.js");
const designs=[];
async function probe(name,rows,spec){
  const candidates=rows.filter(r=>!r.unresolved && r.request.method==="GET" &&
    (name==="dummy"?["/icon/{hash}/{size}","/image/{size}"].includes(r.request.path):name==="bin"&&r.request.path==="/image"));
  const negatives=candidates.filter(r=>r.test.generated.rule.invalid);
  assert.equal(negatives.length,name==="dummy"?12:name==="bin"?3:0);
  for(const {test} of negatives){
    assert.deepEqual(test.generated.rule.selectors,["400","422"]);
    assert.deepEqual(test.chain[0].assertions.map(a=>a.check.kind),["status-set"]);
  }
  // Only the 48 success designs assert image media. The other 15
  // exercise validation errors on the same paths.
  for(const {test,request,review} of candidates.filter(r=>!r.test.generated.rule.invalid)){
    const icon=request.path.startsWith("/icon/");
    const expected=icon?(request.parameters.find(p=>p.name==="type")?.value==="svg"?"image/svg+xml":"image/png"):undefined;
    const alternatives=icon?["image/png","image/svg+xml"]:["image/png","image/jpeg","image/webp",
      ...name==="bin"?["image/svg+xml","image/gif"]:[]];
    const assertion=test.chain[0].assertions.find(a=>a.check.kind==="representation");
    assert.ok(assertion && review.notices.some(n=>n.reason.includes("contents remain unverified")));
    const check=(engine,types)=>engine.evaluate(assertion,{status:200,body:Buffer.from("placeholder"),
      headers:types.map(type=>["Content-Type",type])},null,request,spec);
    const results=alternatives.map(type=>{
      const before=check(old,[type]),after=check({evaluate},[type]);
      assert.equal(before.outcome,"unverified");
      assert.equal(after.outcome,!expected||expected===type?"passed":"failed");
      return {type,before:before.outcome,after:after.outcome,reason:after.reason};
    });
    const controls=[["text/plain"],[],["image/*"],[alternatives[0],alternatives[0]],alternatives.slice(0,2)].map(types=>{
      const after=check({evaluate},types).outcome;
      assert.equal(after,"failed");
      return {types,after};
    });
    designs.push({name,id:test.id,path:request.path,parameters:request.parameters,expected,results,controls,notices:review.notices});
  }
  if(name==="dummy"){
    const row=rows.find(r=>r.request.path==="/2fa"&&!r.request.parameters.some(p=>p.name==="key"));
    assert.ok(!row.shape);
    const extra=protectedFields({specifications:[spec]},row.request).fields;
    assert.ok(extra.includes("totp"));
    const marker="synthetic-private-431",body={totp:marker},response={headers:[["content-type","application/json"]]};
    const raw=old.safeResponse(response,body,false,["key"]);
    const masked=safeResponse(response,body,false,extra);
    const before=previous.safeEvidence({response:raw,assertions:[]},false,["key"]);
    const after=safeEvidence({response:raw,assertions:[]},false,extra);
    assert.ok(before&&!after&&raw.bodyText.includes(marker)&&!masked.bodyText.includes(marker));
    await save("privacy",{baseline,candidate,publicOperationAllowed:row.shape,rawAcceptedBefore:before,rawAcceptedAfter:after,masked});
  }
}

const config={name:"Complete run",seed:27,limit:1000,techniques:"complete",variance:"high",combinations:"pairwise"};
const root=join(temp,"generation-only");
const store=createApiStore(root);
const policy=await store.saveApplicationPolicy(0,{invalid:"either",multiple:"documented",missing:"conventional",schema:"partial"});
const options={policy,operations:[]};
const digest=v=>hash(JSON.stringify(v));
const results=[];
const serial=async()=>save("generation",{candidate,qa:process.env.GITHUB_SHA,policy,config,results});
const retained=new Map();
for(const e of entries){
  assert.throws(()=>publicGrant(e.base));
  const m={...e,started:new Date().toISOString(),saved:false};
  results.push(m);
  try{
    const imported=await importSpecification(store,{kind:"file",name:e.name+".json",bytes:await bytesFor(e)},{baseUrl:e.base});
    const id=imported.workspace.id;
    const {config:cfg,revision}=await saveConfiguration(store,id,imported.revision,config);
    const {workspace:w}=await store.open(id);
    const spec=w.specifications[0],ops=spec.catalogue.operations;
    const selected=ops.filter(o=>o.method==="GET"||o.method==="POST");
    assert.ok(selected.every(o=>o.selected&&o.supported));
    assert.equal(spec.digest,e.sha);
    const start=performance.now();
    const {suite,requests,report}=generate(spec,cfg,options);
    m.wallMs=performance.now()-start;
    assert.deepEqual([...report.selected].sort(),selected.map(o=>o.key).sort());
    Object.assign(m,{id,version:spec.catalogue.version,dialect:spec.dialect,revision,report,
      discovered:ops.map(o=>({key:o.key,method:o.method,selected:o.selected})),distinctInputs:new Set(requests.map(r=>semanticKey(r,[]))).size,
      represented:[...new Set(requests.map(r=>r.operation.key))].sort()});
    const shadow={...w,suites:[suite],requests};
    const record={schemaVersion:1,kind:"api-workspace",revision:revision+1,workspace:shadow};
    const parsed=workspaceRecord.safeParse(record);
    if(!parsed.success) m.validation=parsed.error.issues.map(x=>({code:x.code,path:x.path}));
    const info=reviewer(shadow),byId=new Map(requests.map(r=>[r.id,r]));
    const rows=suite.tests.map(test=>{
      const request=byId.get(test.chain[0].requestId),review=info.inspect(test);
      const blocked=restrictedOperation(shadow,request);
      const unresolved=needsReview(test)||review.reasonCodes.length>0;
      let shape=false;
      try {publicWire(e.base,request);shape=true;}catch{}
      return {test,request,review,unresolved,blocked,shape};
    });
    m.count=rows.length;
    m.ready=rows.filter(r=>!r.unresolved).length;
    m.review=rows.length-m.ready;
    m.blocked=rows.filter(r=>r.blocked).length;
    m.match=rows.filter(r=>!r.unresolved&&!r.blocked&&r.shape).length;
    m.semanticDistinct=new Set(rows.map(r=>semanticKey(r.request,r.test.chain[0].assertions.map(a=>a.check)))).size;
    assert.equal(m.semanticDistinct,rows.length);
    await probe(e.name,rows,spec);
    // Real persistence. No alteration of a rejected name, request or assertion.
    const stored=await store.appendGeneration(id,revision,suite,requests);
    const name="Complete "+e.name;
    const named=await store.nameSuite(id,stored.revision,0,"save",name);
    const editor=await openSuite(store,id,suite.id);
    const groups=editor.decisions({}).groups;
    m.grouping={groups:groups.length,decisions:groups.reduce((n,g)=>n+g.ids.length,0),
      priorGroups:groups.reduce((n,g)=>n+(g.parts?.length??1),0),largest:groups.slice(0,4).map(g=>({label:g.label,count:g.ids.length}))};
    m.facets=editor.facets();m.savedRevision=named.revision;
    const plan=editor.approval({});
    assert.equal(plan.ids.length,m.ready);
    assert.equal(m.facets.unresolved,m.review);
    m.saved=true;
    m.workspaceDigest=digest(stored);
    const rr=digest(suite.tests.map(t=>info.inspect(t)));
    m.reviewDigest=rr;
    retained.set(id,{m,named,rr,stored,before:suite.tests.map(t=>info.inspect(t))});
  }catch(err){m.error=err.message.slice(0,180);m.location=err.stack.split("\n").slice(1,5);}
  console.log("Generation",e.name,m.count,m.ready,m.review,m.match,m.represented?.length,m.saved,m.error??"");
  await serial();
}
assert.deepEqual(await store.listApprovals(),[]);
assert.deepEqual(await store.listRuns(),[]);
assert.deepEqual(await store.listAudits(),[]);
await save("media",{baseline,candidate,designs});
const browser=await chromium.launch();
const server=fork(new URL("./suite-review-server.mjs",import.meta.url),[root,"0"]);
const [ready]=await once(server,"message"),origin="http://127.0.0.1:"+ready.port;
const p=await browser.newPage({viewport:{width:1536,height:1050}});
const external=[];
await p.route("**/*",route=>{
  if(new URL(route.request().url()).origin!==origin){external.push("blocked");return route.abort();}
  return route.continue();
});
const idle=()=>p.locator("body[aria-busy=true]").waitFor({state:"detached"});
const go=async action=>{await idle();await p.locator('[data-do="'+action+'"]:visible').first().click();await idle();};
const reopened=createApiStore(root);
try{
  assert.deepEqual(await reopened.applicationPolicy(),policy);
  for(const [id,{m,named,rr,stored,before}] of [...retained].reverse()){
    try{
      await p.goto(origin+"/api-testing");
      await p.locator("#named").waitFor();await idle();
      if(await p.locator("#welcome-dismiss").isVisible())await p.locator("#welcome-dismiss").click();
      assert.equal(await p.locator("#named").inputValue(),"");
      assert.equal(await p.locator("#suiteBar,#cases,#results").count(),0);
      assert.ok(await p.locator('[data-do="openNamed"]').isDisabled());
      assert.equal(await p.locator("#named option").count(),retained.size+1);
      m.cleanLanding=true;
      if(!await p.locator("#named").inputValue()) await p.screenshot({path:out+"/landing.png"});
      await p.locator("#named").selectOption(id);await go("openNamed");
      await p.locator("#complete").waitFor();
      assert.equal(await p.locator("#base").inputValue(),m.base);
      assert.equal(await p.locator(".op:checked").count(),m.report.selected.length);
      const pin=(await reopened.directory()).latest.get(id);
      assert.deepEqual(pin,named);
      const rec=await reopened.open(id,pin.revision);
      assert.deepEqual(rec,stored);
      assert.equal(rec.workspace.specifications[0].digest,m.sha);
      const batch=rec.workspace.suites[0];
      assert.deepEqual(batch.generation.expectations,options);
      const rev=reviewer(rec.workspace);
      const after=batch.tests.map(t=>rev.inspect(t));
      m.afterReviewDigest=digest(after);
      m.byteIdenticalReview=m.afterReviewDigest===rr;
      const canonical=v=>JSON.stringify(v,(_,x)=>x && typeof x==="object" && !Array.isArray(x)
        ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
      m.canonicalReview=[hash(canonical(before)),hash(canonical(after))];
      assert.deepStrictEqual(JSON.parse(JSON.stringify(after)),JSON.parse(JSON.stringify(before)));
      assert.equal(m.canonicalReview[0],m.canonicalReview[1]);
      const again=await openSuite(reopened,id,batch.id);
      assert.deepEqual(again.facets(),m.facets);
      await go("suite");await p.locator("#cases tbody").waitFor();
      await p.screenshot({path:out+"/"+m.name+"-reopened.png"});
      if(m.grouping.priorGroups>m.grouping.groups){
        const groups=again.decisions({}).groups;
        const index=groups.findIndex(g=>g.parts?.length>1);
        await go("configureCases");
        const options=p.locator("#compatible");
        await options.selectOption(String(index));await idle();
        await p.locator("#groupDetail details[open]").first().waitFor();
        const detail=await p.locator("#groupDetail").innerText();
        assert.ok(detail.includes(groups[index].ids.length+" in this group"));
        assert.equal(await options.locator("option").count(),groups.length+groups.flatMap(g=>g.parts??[]).length);
        await p.screenshot({path:out+"/"+m.name+"-group.png"});
        const partIndex=groups.length+groups.slice(0,index).flatMap(g=>g.parts??[]).length;
        await options.selectOption(String(partIndex));await idle();
        assert.ok((await p.locator("#groupDetail").innerText()).includes(groups[index].parts[0].ids.length+" in this group"));
        assert.equal(await options.inputValue(),String(partIndex));
        await p.locator("#groupStatus").fill("422");
        const prompts=[];
        p.once("dialog",async dialog=>{prompts.push(dialog.message());await dialog.dismiss();});
        await options.selectOption(String(index));await idle();
        assert.deepEqual(prompts,["Discard this group’s pending choices?"]);
        assert.equal(await options.inputValue(),String(partIndex));
        assert.equal(await p.locator("#groupStatus").inputValue(),"422");
        p.once("dialog",dialog=>dialog.accept());
        await p.keyboard.press("Escape");await idle();
        assert.ok(!(await p.locator("#modal").isVisible()));
        m.grouping.browserChecked=true;
      }
      if(m.name==="dummy"){
        await p.locator("#endpoint").selectOption("/icon/{hash}/{size}");await idle();
        const id=designs.find(d=>d.name==="dummy"&&d.path.startsWith("/icon/")).id;
        await p.locator('[data-do="inspect"][data-id="'+id+'"]').click();await idle();
        assert.match(await p.locator("#modal").textContent(),/contents remain unverified/);
        await p.screenshot({path:out+"/media-review.png"});
        await p.keyboard.press("Escape");
      }
      m.reopened=true;
      m.afterDigest=digest(rec);
      console.log("Reopened",m.name,m.facets.total,m.facets.unresolved);
    }catch(err){m.reopenError=err.message.slice(0,210);console.log("Reopen failed",m.name,m.reopenError);}
    await serial();
  }
  assert.deepEqual(external,[]);
  assert.equal(new Set([...retained.values()].map(x=>x.m.sha)).size,retained.size);
  for(const [id,{stored}] of retained)assert.deepEqual(await reopened.open(id),stored);
  const counts={generatedApprovals:(await reopened.listApprovals()).length,runs:(await reopened.listRuns()).length,
    audits:(await reopened.listAudits()).length,externalBrowserCalls:external.length,saved:retained.size,
    reopened:results.filter(r=>r.reopened).length,serverPid:server.pid};
  await save("isolation",counts);
  assert.equal(counts.generatedApprovals+counts.runs+counts.audits,0);
}finally{
  await browser.close();const done=once(server,"exit");server.send("stop");await done;
  await serial();
}
assert.ok(results.every(m=>m.saved&&m.reopened),"One or more complete suites failed save or reopen. Preserve diagnostics.");


assert.deepEqual(["/icon/{hash}/{size}","/image/{size}","/image"].map(path=>designs.filter(d=>d.path===path).length),[13,28,7]);
assert.equal(designs.flatMap(d=>d.results).length,145);
console.log("Media probes",designs.length,designs.flatMap(d=>d.results).length,"controls",designs.flatMap(d=>d.controls).length);
