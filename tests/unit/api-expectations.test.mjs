import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {protect} from "../../dist/api/redaction.js";
import {requestSchema} from "../../dist/api/contracts.js";
import {fixture} from "../fixtures/api/fixture.mjs";
import {createApiStore} from "../../dist/api/store.js";
import {generate,inputIssues} from "../../dist/api/generation/generator.js";
import {configurationFor} from "../../dist/api/generation/config.js";
import {resolveExpectation} from "../../dist/api/generation/expectations.js";
import {importSpecification} from "../../dist/api/import.js";
import {reviewer,severity} from "../../dist/api/review.js";
import {evaluate} from "../../dist/api/assertions.js";
import {workbench} from "../../dist/api/workbench.js";
import {openSuite} from "../../dist/api/suite.js";
import {petstoreBase} from "../../dist/api/policy.js";
import {restrictedOperation} from "../../dist/api/execution.js";
import {publicWire} from "../../dist/api/transport.js";

const defaults={invalid:"either",multiple:"documented",missing:"conventional",schema:"partial"};
const snapshot=(changes={},operations=[])=>({policy:{scope:"application",revision:1,...defaults,...changes},operations});
const op={key:"POST /action",path:"/action",method:"POST",responses:{201:{}}};
const request={method:"POST",path:"/action",parameters:[]};
const solve=(responses,invalid=false,settings=snapshot(),uncertain=false)=>resolveExpectation({...op,responses},"spec",invalid,uncertain,settings);
function run(checks,responses,status,body){
  const spec={id:"spec",catalogue:{operations:[{...op,responses}]}};
  return checks.map(check=>evaluate({check,id:"check"},{status,body:Buffer.from(JSON.stringify(body)),headers:[]},body,request,spec));
}
test("Unique documented mapping precedes operation, suite and application policies",()=>{
  const settings=snapshot({scope:"suite",invalid:"422"},[{key:op.key,purpose:"asynchronous",invalid:"400"}]);
  const documented=solve(op.responses,false,settings);
  assert.equal(documented.rule.source,"documented");
  assert.equal(documented.checks[0].expected,201);
  assert.equal(documented.rule.severity,undefined);
  assert.equal(solve(op.responses,true,settings).checks[0].expected,400);
  assert.equal(solve(op.responses,true,settings).rule.source,"operation");
  assert.equal(solve(op.responses,true,snapshot({scope:"suite",invalid:"422"})).checks[0].expected,422);
  assert.equal(solve(op.responses,true,snapshot({invalid:"manual"})).review,true);
  const uncertain=solve(op.responses,true,settings,true);
  assert.ok(uncertain.review);assert.deepEqual(uncertain.checks,[]);
  const either=solve(op.responses,true);
  assert.equal(either.rule.severity,"Low");
  for(const code of [400,422,409,401,500,200])
    assert.equal(run(either.checks,op.responses,code,{})[0].passed,[400,422].includes(code));
});
test("Success alternatives select the actual status schema, never a union or a failure response",()=>{
  const responses={200:{schema:{type:"string"}},201:{schema:{type:"integer"}},202:{},400:{}};
  const d=solve(responses);
  assert.deepEqual(d.rule.selectors,["200","201","202"]);
  assert.equal(d.rule.severity,"Low");
  for(const [code,body,ok] of [[200,"yes",true],[200,1,false],[201,1,true],[201,"yes",false],[202,{},true],[400,{},false],[204,{},false]])
    assert.equal(run(d.checks,responses,code,body).every(a=>a.passed),ok);
  const conventional=snapshot({multiple:"conventional"},[{key:op.key,purpose:"creation"}]);
  assert.equal(solve(responses,false,conventional).checks[0].expected,201);
  assert.equal(solve(responses,false,snapshot({multiple:"manual"})).review,true);
  assert.equal(solve(responses,false,snapshot({multiple:"conventional"})).review,true);
  assert.equal(solve({}).review,true);
  for(const [purpose,expected] of [["retrieval",200],["creation",201],["asynchronous",202]]){
    const rule=solve({},false,snapshot({},[{key:op.key,purpose}]));
    assert.equal(rule.checks[0].expected,expected);assert.equal(rule.rule.severity,"Low");
    assert.equal(solve({},false,snapshot({missing:"manual"},[{key:op.key,purpose}])).review,true);
  }
});
test("Supported response checks survive partial verification and strict mode blocks incomplete contracts",()=>{
  const responses={200:{schema:{type:"integer",minimum:4,unsupported:["oneOf"]}}};
  const partial=solve(responses);
  assert.equal(partial.rule.severity,"Medium");assert.equal(partial.review,false);
  assert.equal(run(partial.checks,responses,200,3)[1].passed,false);
  const good=run(partial.checks,responses,200,4)[1];
  assert.ok(good.passed);assert.match(good.reason,/oneOf/);
  const strict=solve(responses,false,snapshot({schema:"strict"}));
  assert.equal(strict.review,true);
  assert.equal(run(strict.checks,responses,200,4)[1].outcome,"unverified");
});
test("Warning levels track semantic divergence",()=>{
  for(const [value,level] of [[400,"Low"],[422,"Low"],[409,"Medium"],[201,"High"],[500,"High"]])
    assert.equal(severity(["201"],"invalid","POST",value).level,level);
  assert.equal(severity(["201"],"creation","POST",200).level,"High");
});
test("Application policy survives reopening and rejects stale writes",async t=>{
  const f=await fixture(t);
  assert.equal(await f.store.applicationPolicy(),undefined);
  const policy=await f.store.saveApplicationPolicy(0,defaults);
  await assert.rejects(f.store.saveApplicationPolicy(0,defaults));
  const reopened=createApiStore(f.root);
  assert.deepEqual(await reopened.applicationPolicy(),policy);
  const next=await reopened.saveApplicationPolicy(1,{...defaults,invalid:"manual"});
  assert.equal(next.revision,2);assert.equal(policy.invalid,"either");
});
test("First-use enforcement and stale policy edits fail before generation or dispatch",async t=>{
  const f=await fixture(t),api=workbench(f.root);
  t.after(()=>api.close());
  const {workspace:w}=await importSpecification(f.store,f.source,{baseUrl:f.access.origin});
  const request={api:w.id,revision:1};
  const prior=await f.store.open(w.id);
  await assert.rejects(api.handle({...request,action:"generate"}),/Confirm expectation policies/);
  const change={...request,action:"savePolicy",mode:"application",applicationRevision:0,settings:defaults};
  await api.handle(change);
  await assert.rejects(api.handle(change),/Policies changed/);
  await assert.rejects(api.handle({...request,action:"generate",policyScope:"application",policyRevision:0}),/policies changed/);
  assert.deepEqual(await f.store.open(w.id),prior);
  assert.deepEqual(await f.store.listAudits(),[]);assert.deepEqual(await f.store.listApprovals(),[]);
});
for(const mode of ["optional","nested","items","required","conditional","composition","unresolved"]){
  test("Protected body omission · "+mode,async t=>{
    const {store}=await fixture(t);
    const sentinel="value-not-to-be-stored";
    const field={type:"string",example:sentinel,default:sentinel,enum:[sentinel]};
    let schema={type:"object",properties:{label:{type:"string"},password:field}};
    if(mode==="required") schema.required=["password"];
    if(mode==="conditional") schema.dependentRequired={label:["password"]};
    if(mode==="composition") schema.allOf=[{required:["password"]}];
    if(mode==="unresolved") schema.properties.password={$ref:"#/notFound"};
    if(mode==="nested") schema={type:"object",properties:{person:schema}};
    if(mode==="items") schema={type:"array",items:schema};
    const body={required:true,content:{"application/json":{schema}}};
    const bytes=Buffer.from(JSON.stringify({openapi:"3.0.3",info:{title:"Bodies",version:"1"},paths:{
      "/action":{post:{requestBody:body,responses:{201:{description:"Created"}}}}}}));
    const imported=await importSpecification(store,{kind:"file",name:"test.json",bytes});
    const {workspace:w}=await store.open(imported.workspace.id);
    const spec=w.specifications[0],record=spec.catalogue.operations[0].review;
    assert.equal(spec.retention.state,"sensitive");
    if(mode==="required") assert.deepEqual(spec.catalogue.operations[0].body.schema.required,["password"]);
    assert.deepEqual(record.omissions,[{path:mode==="nested"?["person","password"]:mode==="items"?[null,"password"]:["password"],
      type:mode==="unresolved"?"unknown":"string",required:mode==="required"}]);
    const config=configurationFor({name:"Bodies",seed:27,limit:20,variance:"high",combinations:"pairwise",techniques:"complete"});
    const batch=generate(spec,config,snapshot());
    assert.ok(batch.requests.length);
    assert.doesNotMatch(JSON.stringify(batch.requests),/password|value-not-to-be-stored/);
    assert.equal(requestSchema.safeParse({...batch.requests[0],body:{password:sentinel}}).success,false);
    assert.deepEqual(protect([{password:sentinel}]),[{password:"[redacted]"}]);
    w.configurations.push(config);w.suites.push(batch.suite);w.requests.push(...batch.requests);
    await store.save(w,1);
    assert.equal(JSON.stringify(await store.open(w.id)).includes(sentinel),false);
    const review=reviewer(w),blocked=!["optional","items","nested"].includes(mode);
    for(const [i,test] of batch.suite.tests.entries()){
      const row=review.inspect(test);
      assert.ok(row.notices.some(n=>n.source==="Coverage" && n.reason.includes("password")));
      assert.equal(row.reasonCodes.includes("protected"),blocked);
      assert.equal(restrictedOperation(w,batch.requests[i]),blocked);
    }
    const editor=await openSuite(store,w.id,batch.suite.id);
    assert.equal(editor.approval({}).ids.length===0,blocked);
    assert.ok(editor.coverage().omitted.some(x=>x.includes("password")));
    assert.doesNotMatch(JSON.stringify(batch.suite.tests.map(t=>t.generated.variations)),/password/);
    assert.deepEqual(await store.listAudits(),[]);
  });
}
test("Unmodified Petstore, identical generation inputs, explicit policy with no execution grants",async t=>{
  const f=await fixture(t);
  const bytes=await readFile("examples/api-specifications/public/petstore-v3.json");
  const {workspace:w}=await importSpecification(f.store,{kind:"file",name:"petstore-v3.json",bytes},{baseUrl:petstoreBase});
  const spec=w.specifications[0];
  assert.equal(spec.digest,"00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82");
  const config=configurationFor({name:"Complete run",seed:27,limit:1000,variance:"high",combinations:"pairwise",techniques:"complete"});
  const baseline=generate(spec,config),after=generate(spec,config,snapshot());
  assert.deepEqual(after.suite,generate(spec,config,snapshot()).suite);
  assert.deepEqual(after.requests.map(({id,...x})=>x),baseline.requests.map(({id,...x})=>x));
  w.configurations=[config];w.suites=[baseline.suite,after.suite];w.requests=[...baseline.requests,...after.requests];
  await f.store.save(w,1);
  const inspector=reviewer(w);
  for(const [phase,batch] of [["before",baseline],["after",after]]){
    const editor=await openSuite(f.store,w.id,batch.suite.id);
    const facets=editor.facets(),plan=editor.approval({});
    assert.equal(facets.total,1000);assert.equal(facets.unresolved,batch.report.review);
    if(phase==="before") assert.equal(plan.ids.length,81);
    else {
      const rows=batch.suite.tests.map(t=>inspector.inspect(t));
      // Re-evaluate the old uncertainty rule on the exact same requests.
      // Empty arrays and absent optional bodies were already exempt.
      const matching=rows.filter(r=>r.notices.some(n=>n.source==="Coverage" && n.reason.includes("/password")));
      const affected=rows.filter((r,i)=>{
        if(!matching.includes(r)) return false;
        const request=batch.requests[i],operation=spec.catalogue.operations.find(o=>o.key===request.operation.key);
        return inputIssues(operation,spec,true,request,false).some(issue=>issue.endsWith(" · sensitive property"));
      });
      assert.equal(matching.length,355);
      assert.equal(affected.filter(r=>r.operation==="POST /user").length,179);
      assert.equal(affected.filter(r=>r.operation==="POST /user/createWithList").length,173);
      assert.equal(affected.length,352);
      assert.ok(affected.every(r=>!r.reasonCodes.includes("uncertain")));
      assert.ok(plan.ids.length>559);
      assert.ok(affected.every(r=>!r.reasonCodes.length));
      const {fields,constraints,omitted}=editor.coverage();
      const overlaps=Object.create(null);
      for(const row of rows) if(row.reasonCodes.length){
        const key=row.reasonCodes.join("+");overlaps[key]=(overlaps[key]??0)+1;
      }
      console.log("Omissions",JSON.stringify({matching:matching.length,count:affected.length,overlaps,fields,constraints,
        excluded:omitted.filter(s=>s.includes("/password"))}));
    }
    const ready=new Set(plan.ids);
    let wireCompatible=0;
    for(const [i,test] of batch.suite.tests.entries()){
      const info=inspector.inspect(test),req=batch.requests[i];
      if(info.reasons.length) assert.ok(!ready.has(test.id));
      if(test.generated.rule?.uncertain) assert.ok(!ready.has(test.id));
      if(test.chain[0].assertions.some(a=>a.origin==="policy")) assert.ok(info.warning);
      if(!ready.has(test.id) || restrictedOperation(w,req)) continue;
      try {publicWire(petstoreBase,req);wireCompatible++;} catch {}
    }
    console.log("Benchmark",JSON.stringify({phase,documented:facets.documented,policy:facets.policy,
      severity:facets.severity,mandatory:facets.unresolved,eligible:ready.size,restricted:facets.restricted,
      wireCompatible,executionEnabled:0,reasons:editor.suggestions().categories.map(r=>[r.code,r.count])}));
  }
  assert.deepEqual(await f.store.listAudits(),[]);assert.deepEqual(await f.store.listRuns(),[]);
});
