import {createApiStore} from "../dist/api/store.js";
import {importSpecification} from "../dist/api/import.js";
import {workspaceRecord,needsReview} from "../dist/api/contracts.js";
import {generate,semanticKey} from "../dist/api/generation/generator.js";
import {saveConfiguration} from "../dist/api/generation/config.js";
import {reviewer} from "../dist/api/review.js";
import {publicWire,publicGrant} from "../dist/api/transport.js";
import {restrictedOperation} from "../dist/api/execution.js";
import {openSuite} from "../dist/api/suite.js";
import {entries,bytesFor,temp,out,save,candidate,hash} from "./qa-validation-430.mjs";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {fork} from "node:child_process";
import {once} from "node:events";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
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
    await writeFile(out+"/"+e.name+".jsonl",rows.map(r=>JSON.stringify(r)).join("\n")+"\n");
    await save(e.name+"-source",{catalogue:spec.catalogue,policy:options,config:cfg,generation:suite.generation});
    // Real persistence. No alteration of a rejected name, request or assertion.
    assert.equal(new Set(rows.map(r=>r.test.id)).size,rows.length);
    assert.equal(new Set(rows.map(r=>r.test.name)).size,rows.length);
    assert.equal(m.distinctInputs,rows.length);
    for(const r of rows){
      assert.equal(r.request.operation.key,r.review.operation);
      assert.equal(r.request.operation.specificationId,spec.id);
      assert.equal(r.test.generated.operation.path,r.request.path);
      assert.equal(r.test.generated.operation.method,r.request.method);
    }
    m.referencesVerified=rows.length;
    const stored=await store.appendGeneration(id,revision,suite,requests);
    const name="Complete "+e.name;
    const named=await store.nameSuite(id,stored.revision,0,"save",name);
    const editor=await openSuite(store,id,suite.id);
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
const browser=await chromium.launch();
const beforeServer=fork(new URL("./suite-review-server.mjs",import.meta.url),[root,"0"]);
const [initial]=await once(beforeServer,"message");
try{
  const bin=results.find(r=>r.name==="bin");
  if(bin.saved){
    const page=await browser.newPage();
    const url="http://127.0.0.1:"+initial.port+"/api-testing";
    await page.route("**/*",route=>new URL(route.request().url()).origin===new URL(url).origin?route.continue():route.abort());
    await page.goto(url);await page.locator("#named").waitFor();
    if(await page.locator("#welcome-dismiss").isVisible())await page.locator("#welcome-dismiss").click();
    await page.locator("#named").selectOption(bin.id);await page.locator('[data-do="openNamed"]').click();
    await page.locator("#complete").waitFor();
    assert.equal(await page.locator("#base").inputValue(),bin.base);
    await page.screenshot({path:out+"/bin-before-restart.png"});
    await page.close();bin.beforeRestart=true;bin.initialServer=beforeServer.pid;
  }
}finally{const done=once(beforeServer,"exit");beforeServer.send("stop");await done;await serial()}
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
