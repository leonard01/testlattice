import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {fixture} from "../fixtures/api/fixture.mjs";
import {importSpecification} from "../../dist/api/import.js";
import {configurationFor} from "../../dist/api/generation/config.js";
import {generate} from "../../dist/api/generation/generator.js";
import {openSuite} from "../../dist/api/suite.js";
import {inspectRequest} from "../../dist/api/execution.js";
import {petstoreBase} from "../../dist/api/policy.js";
import {publicWire} from "../../dist/api/transport.js";

const settings={name:"Complete run",seed:27,variance:"high",combinations:"pairwise",limit:1000,techniques:"complete"};
const success={200:{description:"OK"}};
const get=(options={})=>({get:{responses:success,...options}});
const source=(paths,options={})=>({kind:"file",name:"example.json",bytes:Buffer.from(JSON.stringify({
  openapi:"3.0.3",info:{title:"Local",version:"1"},paths,
  components:{securitySchemes:{Key:{type:"apiKey",in:"header",name:"X-Key"}}},...options,
}))});
async function design(t,file,config={},target) {
  const f=await fixture(t);
  const {workspace:w}=await importSpecification(f.store,file,{baseUrl:target??f.access.origin});
  const spec=w.specifications[0];
  w.configurations=[configurationFor({...settings,...config})];
  const {suite,requests,report}=generate(spec,w.configurations[0]);
  w.suites=[suite];w.requests=requests;
  await f.store.save(w,1);
  const open=()=>openSuite(f.store,w.id,suite.id);
  return {...f,spec,w,suite,report,open};
}
test("API scoped review rejects a protected operation before an observation can be sent",async t=>{
  const f=await design(t,source({"/items/{id}":get({security:[{Key:[]}],parameters:[
    {in:"path",name:"id",required:true,schema:{type:"integer"}}]})}),{techniques:["happy"]});
  const [request]=f.w.requests;
  assert.deepEqual((await f.open()).approval({}).ids,[]);
  await assert.rejects(inspectRequest(f.store,f.access,{apiId:f.w.id,revision:2,requestId:request.id},
    f.permit(1,false)),/Unauthorised/);
  assert.equal(f.calls.length,0);
});

test("API scoped review keeps unsupported response media and unresolved references blocked",async t=>{
  const f=await design(t,source({
    "/binary":get({responses:{200:{description:"Binary",content:{"application/octet-stream":{}}}}}),
    "/unresolved":get({responses:{200:{$ref:"#/components/responses/Unknown"}}}),
    "/empty":get({responses:{204:{description:"No content"}}}),
    "/negative":get({parameters:[{in:"query",required:true,name:"size",schema:{type:"integer",minimum:2}}],
      responses:{...success,400:{description:"Invalid",content:{"application/json":{schema:{type:"string",oneOf:[]}}}}}}),
  }));
  const model=await f.open();
  for(const endpoint of ["/binary","/unresolved"]) {
    const row=model.view({endpoint}).page[0];
    assert.deepEqual(row.reasonCodes,["schema"]);
    assert.equal(model.inspect(row.id).context[0].authored,200);
  }
  assert.equal(model.approval({endpoint:"/empty"}).ids.length,1);
  const ids=model.view({endpoint:"/negative",state:"unresolved"}).page.map(r=>r.id);
  assert.ok(ids.length);
  await model.expectations([{scope:{ids},status:400}]).apply();
  assert.deepEqual((await f.open()).approval({ids}).ids,[]);
});

test("API scoped review distinguishes an omitted optional parameter from an unsupported supplied value",async t=>{
  const f=await design(t,source({"/optional":get({parameters:[
    {in:"query",name:"optional",schema:{type:"string",oneOf:[{type:"string"}]}}]})}));
  const model=await f.open(),rows=model.view({}).page;
  assert.ok(rows.some(r=>r.state==="eligible" && !model.inspect(r.id).requests[0].parameters.length));
  assert.ok(rows.some(r=>r.reasonCodes.includes("uncertain") && r.reasons.join(" ").includes("query/optional · oneOf")));
});

test("API design original Petstore complete and happy-only generations, immutable input and policy",async t=>{
  const bytes=await readFile("examples/api-specifications/public/petstore-v3.json");
  const f=await design(t,{kind:"file",name:"petstore-v3.json",bytes},{},petstoreBase);
  const m=await f.open(), initial=m.facets();
  assert.equal(f.spec.digest,"00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82");
  assert.equal(initial.total,1000);
  assert.ok(initial.unresolved>0 && initial.unresolved<1000);
  assert.equal(initial.unresolved,f.report.review);
  assert.deepEqual(generate(f.spec,f.w.configurations[0]).suite,f.suite);
  console.log("Petstore reasons",m.suggestions().reasons);
  const happy=generate(f.spec,configurationFor({...settings,techniques:["happy"]}));
  assert.ok(happy.report.review<happy.requests.length);
  const sample=endpoint=>m.inspect(m.view({method:"GET",endpoint,technique:"happy"}).page[0].id);
  const pet=sample("/pet/{petId}"),login=sample("/user/login");
  assert.equal(pet.requests[0].parameters[0].value,1);
  assert.equal(pet.context[0].authored,200);
  assert.deepEqual(pet.context[0].codes,["200","400","404","default"]);
  assert.deepEqual(pet.context[0].reasonCodes,["access","resource"]);
  assert.deepEqual(login.requests[0].parameters.map(p=>p.name),["username"]);
  assert.deepEqual(login.context[0].reasonCodes,["protected"]);
  for(const detail of [pet,login]) assert.throws(()=>publicWire(petstoreBase,detail.requests[0]));
  assert.equal(publicWire(petstoreBase,sample("/store/order/{orderId}").requests[0]).path,"/api/v3/store/order/1");
  await m.edit(pet.test.id,{confirmResource:true}).apply();
  const next=await f.open();
  assert.deepEqual(next.inspect(pet.test.id).context[0].reasonCodes,["access"]);
  assert.equal(next.approval({ids:[pet.test.id]}).ids.length,0);
  assert.deepEqual((await f.store.open(f.w.id,2)).workspace.suites[0],f.suite);
  assert.deepEqual(await f.store.listAudits(),[]);
  assert.deepEqual(await f.store.listRuns(),[]);
});

test("Status groups combine matching field violations within one operation and preserve narrower choices",async t=>{
  const body=fields=>({post:{responses:success,requestBody:{required:true,content:{"application/json":{schema:{
    type:"object",properties:Object.fromEntries(fields.map(k=>[k,{type:"string",maxLength:8}])),required:fields
  }}}}}});
  const f=await design(t,source({"/routes":body(["north","south","east"]),"/rates":body(["low","high"])}));
  const editor=await f.open();
  const {groups}=editor.decisions({reason:"invalid"});
  const ids=groups.flatMap(g=>g.ids);
  assert.equal(ids.length,new Set(ids).size);
  for(const path of ["/routes","/rates"]){
    const group=groups.find(g=>g.parts && g.label.startsWith("POST "+path+" ") && g.label.includes("body type"));
    assert.ok(group);
    assert.equal(group.parts.length,path==="/routes"?3:2);
    assert.deepEqual(group.ids,group.parts.flatMap(p=>p.ids));
    assert.ok(group.ids.every(id=>editor.inspect(id).context[0].operation==="POST "+path));
    assert.deepEqual(editor.decisions({ids:group.parts[0].ids}).groups,[group.parts[0]]);
    assert.equal(editor.expectations([{scope:{ids:group.ids},status:422}]).matched,group.ids.length);
  }
});
test("Decision groups respect exact scope, success alternatives and overlapping blockers",async t=>{
  const f=await design(t,source({"/products":get({responses:{...success,202:{description:"Accepted"}},
    parameters:[{in:"query",name:"units",required:true,schema:{type:"integer",minimum:2,maximum:7}}]})}));
  const m=await f.open();
  const ambiguous=m.decisions({reason:"ambiguous"});
  const negative=m.decisions({reason:"invalid"});
  assert.ok(ambiguous.groups.length && negative.groups.length);
  assert.deepEqual(m.inspect(ambiguous.first).context[0].codes,["200","202"]);
  assert.equal(m.decisions({ids:[ambiguous.first],reason:"invalid"}).unresolved,0);
  const ids=negative.groups.flatMap(g=>g.ids);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(!ids.includes(ambiguous.first));
  assert.deepEqual(m.decisions({ids:[ids[0]]}).groups[0].ids,[ids[0]]);
  const change=m.expectations([{scope:{ids:ambiguous.groups[0].ids},status:202}]);
  await change.apply();
  const next=await f.open();
  assert.equal(next.inspect(ambiguous.groups[0].ids[0]).context[0].authored,202);
  assert.deepEqual(next.decisions({reason:"invalid"}),negative);
});
