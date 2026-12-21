import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {fixture,expectation,status} from "../fixtures/api/fixture.mjs";
import {importSpecification} from "../../dist/api/import.js";
import {buildRequest,createTest} from "../../dist/api/requests.js";
import {configurationFor} from "../../dist/api/generation/config.js";
import {generate} from "../../dist/api/generation/generator.js";
import {requestSchema,workspaceRecord} from "../../dist/api/contracts.js";
import {createApiStore} from "../../dist/api/store.js";
import {reviewer} from "../../dist/api/review.js";
import {evaluate,suggestions} from "../../dist/api/assertions.js";
import {restrictedOperation,executeApproved} from "../../dist/api/execution.js";

const config=configurationFor({name:"Review",limit:1000,seed:27,variance:"high",techniques:"complete",combinations:"pairwise"});
const settings={policy:{scope:"application",revision:1,invalid:"either",schema:"partial",multiple:"documented",missing:"conventional"},operations:[]};
const json=schema=>({"application/json":{schema}});
const success={200:{description:"OK",content:json({type:"object"})}};
const get=(parameters=[],responses=success)=>({get:{parameters,responses}});
const post=schema=>({post:{requestBody:{required:true,content:json(schema)},responses:success}});
const query=(description,name="key")=>({name,in:"query",description,schema:{type:"string"}});
async function load(t,paths,extras={}){
  const f=await fixture(t);
  const bytes=Buffer.from(JSON.stringify({openapi:"3.0.3",info:{title:"Controlled",version:"1"},paths,...extras}));
  const {workspace:w}=await importSpecification(f.store,{kind:"file",name:"review.json",bytes},{baseUrl:f.access.origin});
  const spec=w.specifications[0],batch=generate(spec,config,settings);
  w.requests=batch.requests;w.suites=[batch.suite];w.configurations=[config];
  return {...f,w,spec,...batch};
}
test("430 · exact operation identity survives safe display labelling and reopening",async t=>{
  const f=await load(t,{"/bearer":get(),"/basic":get(),"/nested/bearer":get()});
  assert.deepEqual(generate(f.spec,config,settings).suite,f.suite);
  assert.equal(f.requests.length,3);
  for(const [i,item] of f.suite.tests.entries()){
    const req=f.requests[i];
    assert.equal(req.operation.key,"GET "+req.path);
    assert.equal(item.generated.operation.path,req.path);
    assert.ok(item.name.includes(req.operation.key));
    assert.equal(item.chain[0].requestId,req.id);
  }
  const saved=await f.store.save(f.w,1);
  await f.store.nameSuite(f.w.id,2,0,"save","Routes");
  assert.deepEqual(await createApiStore(f.root).open(f.w.id),saved);
  for(const scheme of ["Bearer","Basic"]){
    const unsafe=scheme+" synthetic-marker";
    for(const fields of [{name:unsafe},{body:{text:unsafe}},{parameters:[{in:"query",name:"note",value:unsafe}]}])
      assert.equal(requestSchema.safeParse({...f.requests[0],...fields}).success,false);
    const rejected=structuredClone(saved);
    rejected.workspace.suites[0].tests[0].name=unsafe;
    assert.equal(workspaceRecord.safeParse(rejected).success,false);
  }
});
test("431 · documented secrets, ordinary keys, ambiguous text, annotations and apiKey references",async t=>{
  const f=await load(t,{
    "/ordinary":get([query("Business sorting key")]),
    "/secret":get([query("Base32 secret or otpauth:// URI.")]),
    "/unclear":get([query("Possibly private")]),
    "/possible":get([query("May hold a credential")]),
    "/secured":get([query("Parameter","client")]),
    "/array":post({type:"object",properties:{entries:{type:"array",items:{type:"object",required:["key"],
      properties:{key:{$ref:"#/components/schemas/Credential"},title:{type:"string"}}}}}}),
    "/optional":post({type:"object",properties:{code:{format:"password",type:"string",default:"synthetic-marker"},key:{type:"string"}}}),
    "/values":post({type:"object",properties:{codes:{type:"array",items:{type:"string",format:"password"}}}})
  },{components:{securitySchemes:{auth:{type:"apiKey",in:"query",name:"client"}},
    schemas:{Credential:{type:"string",description:"API key",example:"synthetic-marker",enum:["synthetic-marker"]}}}});
  const op=p=>f.spec.catalogue.operations.find(x=>x.path===p);
  assert.equal(op("/ordinary").parameters[0].name,"key");
  assert.equal(op("/secret").review.protectedInput,false);
  assert.equal(op("/secret").review.omissions[0].source,"documentation");
  assert.equal(op("/secured").review.protectedInput,true);
  assert.equal(op("/unclear").review.protectedInput,true);
  assert.equal(op("/possible").review.protectedInput,true);
  assert.deepEqual(op("/array").review.omissions[0].path,["entries",null,"key"]);
  assert.deepEqual(op("/array").body.schema.properties.entries.items.required,["key"]);
  assert.equal(op("/values").review.omissions[0].source,"annotation");
  assert.deepEqual(buildRequest(f.spec,"POST /optional").body,{key:"sample"});
  const review=reviewer(f.w);
  for(let p of ["/array","/optional","/secret","/unclear"]){
    const rows=f.suite.tests.filter(x=>x.generated.operation.path===p);
    assert.ok(rows.length);
    for(const row of rows){
      assert.ok(review.inspect(row).notices.some(n=>n.value==="omitted"&&n.level==="Medium"));
      assert.equal(review.inspect(row).reasonCodes.includes("protected"),["/array","/unclear"].includes(p));
    }
  }
  const saved=await f.store.save(f.w,1);
  const fresh=await createApiStore(f.root).open(f.w.id);
  assert.deepEqual(fresh,saved);
  assert.equal(fresh.workspace.specifications[0].retention.state,"sensitive");
  assert.ok(!JSON.stringify(fresh).includes("synthetic-marker"));
  for(const [path,fields] of [["/secret",{parameters:[{name:"key",in:"query",value:"synthetic-marker"}]}],
    ["/array",{body:{entries:[{}, {key:"synthetic-marker"}]}}],["/optional",{body:{code:"synthetic-marker"}}]]){
    const clone=structuredClone(saved),r=clone.workspace.requests.find(r=>r.path===path);
    Object.assign(r,fields);
    assert.ok(restrictedOperation(clone.workspace,r));
    assert.equal(workspaceRecord.safeParse(clone).success,false);
  }
});
const mixed={200:{description:"HTML or JSON",content:{...json({type:"object",required:["ok"],properties:{ok:{type:"boolean"}}}),"text/html":{schema:{type:"string"}}}}};
const conditional=get([query("When present, returns JSON. When omitted, returns the HTML tool page.")],mixed);
test("432 · documented media and input condition take precedence over policy or observation",async t=>{
  const f=await load(t,{"/choice":conditional,"/unclear":get([],mixed),"/other":get([],{
    200:{description:"number",content:json({type:"integer"})},201:{description:"text",content:json({type:"string"})}})});
  const at=(p,present)=>f.suite.tests.find((x,i)=>x.generated.operation.path===p&&!!f.requests[i].parameters.length===present&&!x.generated.rule.invalid);
  const html=at("/choice",false),data=at("/choice",true),amb=at("/unclear",false);
  assert.ok(html&&data&&amb);
  assert.deepEqual(html.chain[0].assertions.map(a=>a.check.kind),["status","representation"]);
  assert.deepEqual(data.chain[0].assertions.map(a=>a.check.kind),["status","schema"]);
  assert.equal(html.generated.rule.source,"documented");
  assert.equal(amb.reviewRequired,true);
  assert.ok(reviewer(f.w).inspect(amb).reasonCodes.includes("schema"));
  function check(row,type,body,code=200){
    const req=f.requests.find(r=>r.id===row.chain[0].requestId);
    return evaluate(row.chain[0].assertions[1],{status:code,body:Buffer.from(body),headers:type?[["Content-Type",type]]:[]},null,req,f.spec);
  }
  assert.equal(check(amb,"application/json",'{"ok":true}').outcome,"unverified");
  assert.equal(check(html,"text/html; charset=utf-8","<p>OK</p>").passed,true);
  assert.equal(check(html,"application/json","{}").outcome,"failed");
  assert.equal(check(data,"application/json",'{"ok":true}').passed,true);
  assert.equal(check(data,"application/json","{}").passed,false);
  assert.equal(check(data,"application/json","{").passed,false);
  assert.equal(check(data,"text/html","{}").passed,false);
  assert.equal(check(data,undefined,"{}").passed,false);
  const other=at("/other",false);
  assert.equal(check(other,"application/json","3").passed,true);
  assert.equal(check(other,"application/json","3",201).passed,false);
  assert.equal(check(other,"application/json",'"ok"',201).passed,true);
  const r=f.requests.find(x=>x.id===html.chain[0].requestId);
  assert.ok(!suggestions(r,f.spec,{status:200,body:Buffer.from("{}"),headers:[]}).some(x=>x.check?.kind==="schema"));
});
test("432 · Swagger produces uses operation before document",async t=>{
  const f=await load(t,{"/page":{get:{produces:["text/html"],responses:{200:{description:"Page"}}}},
    "/data":{get:{responses:{200:{description:"Data",schema:{type:"string"}}}}}},
    {openapi:undefined,swagger:"2.0",produces:["application/json"]});
  const assertions=p=>f.suite.tests.find(x=>x.generated.operation.path===p).chain[0].assertions;
  assert.equal(assertions("/page")[1].check.kind,"representation");
  assert.equal(assertions("/data")[1].check.kind,"schema");
});
test("431 432 · approved loopback execution detects wrong media, missing media and malformed JSON with protected history",async t=>{
  const f=await load(t,{"/protected-fields":get([query("API key")],success)});
  f.server.removeAllListeners("request");
  let variant=0;
  const responses=[["application/json",'{"key":"synthetic-marker"}'],["text/html","{}"],[undefined,"{}"],["application/json","{"]];
  f.server.on("request",(_,res)=>{
    const [type,text]=responses[variant++];
    if(type) res.setHeader("Content-Type",type);
    res.end(text);
  });
  const req=buildRequest(f.spec,"GET /protected-fields");
  assert.equal(req.parameters.length,0);
  const item=createTest("Media probe",[{request:req,assertions:[status(200),expectation({kind:"schema",pointer:"",specificationId:f.spec.id})]}]);
  item.reviewRequired=false;
  const suite={id:randomUUID(),name:"Local",tests:[item]};
  f.w.requests=[req];f.w.suites=[suite];
  const saved=await f.store.save(f.w,1);
  const approval=await f.store.approve(f.w.id,saved.revision,suite.id,[item.id]);
  for(const expected of ["passed","assertion-failed","assertion-failed","assertion-failed"]){
    const run=await executeApproved(f.store,f.access,approval.id,f.permit());
    assert.equal(run.results[0].outcome,expected);
    const history=await createApiStore(f.root).history(run.id);
    assert.ok(!JSON.stringify(history).includes("synthetic-marker"));
    if(expected==="passed"){
      assert.equal(JSON.parse(run.results[0].steps[0].response.bodyText).key,"[redacted]");
      const forged=structuredClone(run);
      forged.id=randomUUID();
      forged.results[0].steps[0].response.bodyText=JSON.stringify({key:"synthetic-marker"});
      await assert.rejects(f.store.recordRun(forged),/sensitive/);
    }
  }
  assert.equal(variant,4);
});
