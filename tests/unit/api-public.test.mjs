import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import https from "node:https";
import {syncBuiltinESMExports} from "node:module";
import {EventEmitter} from "node:events";
import {randomUUID as id} from "node:crypto";
import {readFile} from "node:fs/promises";
import {lab} from "../fixtures/api/safety.mjs";
import {status} from "../fixtures/api/fixture.mjs";
import {variations} from "../../dist/api/generation/values.js";
import {createTest} from "../../dist/api/requests.js";
import {importSpecification} from "../../dist/api/import.js";
import {executeApproved,inspectRequest} from "../../dist/api/execution.js";
import {fakeBase as target,petstoreBase} from "../../dist/api/policy.js";
import {authorisePlan,publicGrant,settingsFor} from "../../dist/api/transport.js";

test("API public int32 probes are fixed representation boundaries, including both out-of-range values",()=>{
  const field={location:"path",name:"id",label:"path.id",trail:[],required:true,base:1,schema:{type:"integer",format:"int32"}};
  const axis=variations(field,27,10,assert.fail);
  assert.deepEqual(axis.bounds.map(x=>[x.value,x.invalid]),[
    [-2147483648,false],[-2147483649,true],[2147483647,false],[2147483648,true]]);
});

const get={id:id(),name:"Author",method:"GET",path:"/api/v1/Authors/{id}",parameters:[{in:"path",name:"id",value:1}]};
const post={id:id(),name:"Echo",method:"POST",path:"/api/v1/Authors",parameters:[],
  body:{id:1,idBook:1,firstName:"Test",lastName:"Lattice"}};
const permit={target,count:1,allowPublic:true,allowPost:false};
function enable(t) {
  const prior=process.env.TESTLATTICE_FAKEREST;
  t.after(()=>{if(prior===undefined) delete process.env.TESTLATTICE_FAKEREST; else process.env.TESTLATTICE_FAKEREST=prior;});
  delete process.env.TESTLATTICE_FAKEREST;
  assert.throws(()=>publicGrant(target));
  process.env.TESTLATTICE_FAKEREST="1";
  return publicGrant(target);
}
test("API public preflight restricts host, verb, numeric IDs, synthetic echo, permissions and exact budget",t=>{
  const grant=enable(t);
  const plan=(r=get,p={},base=target)=>authorisePlan(grant,base,[r],{...permit,...p},()=>{});
  assert.equal(settingsFor(grant).concurrency,1);
  assert.equal(settingsFor(grant).rps,1);
  assert.equal(typeof plan(),"function");
  assert.equal(typeof plan(post,{allowPost:true}),"function");
  assert.throws(()=>plan(post));
  for(const fake of [target+"/",target+".invalid",petstoreBase,"http://127.0.0.1:80"]) {
    assert.throws(()=>plan(get,{target:fake},fake));
    assert.throws(()=>plan(get,{target:fake}));
  }
  for(const p of [{count:0},{count:2},{allowPublic:false}]) assert.throws(()=>plan(get,p));
  for(const value of [0,"1",1.5,11,{captureId:id()}]) assert.throws(()=>plan({...get,parameters:[{...get.parameters[0],value}]}));
  for(const patch of [{path:"/api/v1/Users/{id}"},{path:"/api/v1/Authors/1"},{body:null},
    {parameters:[...get.parameters,{in:"header",name:"X-Example",value:"demo"}]},
    {auth:{kind:"basic",credentialId:id(),revision:1}}]) assert.throws(()=>plan({...get,...patch}));
  for(const patch of [{method:"PUT"},{path:"/api/v1/Books"},{body:{...post.body,more:0}},
    {body:{...post.body,firstName:"unreviewed"}},{body:undefined,malformedJson:"{"},
    {parameters:[{in:"query",name:"a",value:1}]}]) assert.throws(()=>plan({...post,...patch},{allowPost:true}));
});

// Intercept the Node boundary in this isolated test process. No external DNS or sockets.
test("API public controlled wires, all-or-nothing selection, shared observation rate, audit and no retries",async t=>{
  const f=await lab(t),grant=enable(t),calls=[];
  let active=0,peak=0,ip="192.168.0.1",code=200;
  t.mock.method(dns,"lookup",async()=>[{address:ip,family:4}]);
  t.mock.method(https,"request",(opts,receive)=>{
    const req=new EventEmitter();
    req.destroy=()=>{};
    req.end=body=>{
      calls.push({opts,body,at:performance.now()});
      peak=Math.max(peak,++active);
      setTimeout(()=>{
        const response=Object.assign(new EventEmitter(),{headers:{"content-type":"application/json"},statusCode:code});
        receive(response);
        response.emit("data",Buffer.from(body??'{"id":1}'));
        active--;
        response.emit("end");
      },15);
    };
    return req;
  });
  syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  const make=()=>authorisePlan(grant,target,[get],permit,()=>{});
  await assert.rejects(make()(new Map()));
  assert.equal(calls.length,0);
  ip="8.8.8.8";
  let revision=0;
  async function selection(requests) {
    const w=f.w;
    w.baseUrl=target;
    w.requests=requests.map(r=>({...r,id:id()}));
    const tests=w.requests.map(request=>({...createTest(request.name,[{request,assertions:[status(200)]}]),reviewRequired:false}));
    const suite={id:id(),name:"Example",tests};
    w.suites=[suite];
    await f.store.save(w,revision++);
    const approved=await f.store.approve(w.id,revision,suite.id,tests.map(x=>x.id));
    return (changes={},options={})=>executeApproved(f.store,grant,approved.id,
      {...permit,count:requests.length,allowBulk:true,allowPost:true,...changes},options);
  }
  await assert.rejects((await selection(Array(21).fill(get)))(),/Unauthorised/);
  await assert.rejects((await selection([get,{...post,body:{}}]))(),/Unauthorised/);
  const run=await selection([get,post]);
  for(const change of [{count:1},{allowPost:false},{allowPublic:false},{allowBulk:false}])
    await assert.rejects(run(change),/Unauthorised/);
  assert.equal(calls.length,0);
  const [result,seen]=await Promise.all([run(),inspectRequest(f.store,grant,
    {apiId:f.w.id,revision,requestId:f.w.requests[0].id},permit)]);
  assert.equal(seen.status,200);
  assert.equal(result.results.length,2);
  assert.equal(calls.length,3);
  assert.equal(peak,1);
  const history=await f.store.history(result.id);
  assert.equal(history.audits.length,2);
  const dispatched=[...history.audits,await f.store.audit(seen.auditId)].flatMap(a=>a.events).filter(e=>e.type==="dispatched").map(e=>e.monotonicMs).sort((a,b)=>a-b);
  assert.equal(dispatched.length,3);
  for(let i=1;i<3;i++) assert.ok(dispatched[i]-dispatched[i-1]>=1000);
  for(const {opts,body} of calls) {
    assert.equal(opts.hostname,ip);
    assert.equal(opts.servername,"fakerestapi.azurewebsites.net");
    assert.equal(opts.headers.host,opts.servername);
    assert.equal(opts.port,443);
    assert.equal(opts.path,opts.method==="POST"?post.path:"/api/v1/Authors/1");
    if(opts.method==="POST") assert.deepEqual(JSON.parse(body),post.body);
    else assert.equal(body,undefined);
  }
  assert.equal(calls.filter(c=>c.opts.method==="POST").length,1);
  code=302;
  const once=make();
  await assert.rejects(once(new Map()),e=>e.code==="redirect");
  await assert.rejects(once(new Map()),e=>e.code==="budget");
  assert.equal(calls.length,4);
});

test("Petstore design eligibility cannot authorise login, pet lookups or arbitrary orders",t=>{
  const prior=process.env.TESTLATTICE_PETSTORE_READ;
  t.after(()=>{if(prior===undefined) delete process.env.TESTLATTICE_PETSTORE_READ; else process.env.TESTLATTICE_PETSTORE_READ=prior;});
  delete process.env.TESTLATTICE_PETSTORE_READ;
  assert.throws(()=>publicGrant(petstoreBase));
  process.env.TESTLATTICE_PETSTORE_READ="1";
  const grant=publicGrant(petstoreBase);
  // Preflight only. Never invoke the returned dispatch function.
  const plan=(request,extra={})=>authorisePlan(grant,petstoreBase,[request],{...permit,target:petstoreBase,...extra},()=>{});
  const order={...get,path:"/store/order/{orderId}",parameters:[{in:"path",name:"orderId",value:1}]};
  assert.equal(typeof plan(order),"function");
  for(const extra of [{allowPublic:false},{allowPost:true},{allowBulk:true},{count:2}])
    assert.throws(()=>plan(order,extra));
  for(const request of [
    {...order,parameters:[{...order.parameters[0],value:2}]},
    {...get,path:"/user/login",parameters:[{in:"query",name:"username",value:"sample"}]},
    {...get,path:"/user/logout",parameters:[]},
    {...get,path:"/pet/{petId}",parameters:[{in:"path",name:"petId",value:1}]},
    {...post,path:"/store/order"}
  ]) assert.throws(()=>plan(request));
});

test("API public original Petstore snapshot and provider-versioned JSON keep source and shape",async t=>{
  const {store}=await lab(t);
  const bytes=await readFile("examples/api-specifications/public/petstore-v3.json");
  const {workspace:w}=await importSpecification(store,{kind:"file",name:"petstore-v3.json",bytes},{baseUrl:petstoreBase});
  const spec=w.specifications[0];
  assert.equal(spec.digest,"00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82");
  assert.ok(spec.catalogue.operations.some(o=>o.key==="GET /store/order/{orderId}"&&o.supported));
  const content={"application/json; v=1.0":{schema:{type:"integer"}}};
  const example={openapi:"3.0.1",info:{title:"Synthetic",version:"v1"},paths:{"/example":{post:{
    requestBody:{content},responses:{200:{description:"Test",content}}}}}};
  const r=await importSpecification(store,{kind:"file",name:"fixture.json",bytes:Buffer.from(JSON.stringify(example))});
  const op=r.workspace.specifications[0].catalogue.operations[0];
  assert.equal(op.body.schema.type,"integer");
  assert.equal(op.responses["200"].schema.type,"integer");
  assert.equal((await store.listAudits()).length,0);
});
