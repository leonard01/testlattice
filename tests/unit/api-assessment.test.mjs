import test from "node:test";
import assert from "node:assert/strict";
import {fixture} from "../fixtures/api/fixture.mjs";
import {importSpecification} from "../../dist/api/import.js";
import {configurationFor} from "../../dist/api/generation/config.js";
import {generate} from "../../dist/api/generation/generator.js";
import {createApiStore} from "../../dist/api/store.js";
import {evaluate,safeResponse} from "../../dist/api/assertions.js";
import {executeApproved} from "../../dist/api/execution.js";

const config=configurationFor({name:"Review",limit:1000,seed:27,variance:"high",techniques:"complete",combinations:"pairwise"});
const settings={policy:{scope:"application",revision:1,invalid:"either",schema:"partial",multiple:"documented",missing:"conventional"},operations:[]};
const json=schema=>({"application/json":{schema}});
const success={200:{description:"OK",content:json({type:"object"})}};
const get=(parameters=[],responses=success)=>({get:{parameters,responses}});
async function load(t,paths,extras={}){
  const f=await fixture(t);
  const bytes=Buffer.from(JSON.stringify({openapi:"3.0.3",info:{title:"Controlled",version:"1"},paths,...extras}));
  const {workspace:w}=await importSpecification(f.store,{kind:"file",name:"review.json",bytes},{baseUrl:f.access.origin});
  const spec=w.specifications[0],batch=generate(spec,config,settings);
  w.requests=batch.requests;w.suites=[batch.suite];w.configurations=[config];
  return {...f,w,spec,...batch};
}
import {openSuite} from "../../dist/api/suite.js";
import {openReport} from "../../dist/api/report.js";
import {hidden,safeEvidence} from "../../dist/api/redaction.js";
import {ambiguous,mediaWarning} from "../../dist/api/representation.js";

const endpoint="/protected-fields";
const media=(...types)=>({200:{description:"OK",content:Object.fromEntries(types.map(type=>[type,{}]))}});
const evidence=types=>({status:200,headers:types.map(type=>["Content-Type",type]),body:Buffer.from("synthetic")});
const warning=x=>assert.ok(JSON.stringify(x).includes(mediaWarning));
async function approved(f,t){
  const saved=await f.store.save(f.w,1);
  const approval=await f.store.approve(f.w.id,saved.revision,f.suite.id,[t.id]);
  return async expected=>{
    const run=await executeApproved(f.store,f.access,approval.id,f.permit());
    assert.equal(run.results[0].outcome,expected);
    const reopened=createApiStore(f.root);
    const report=await openReport(reopened,run.id);
    return {run,history:await reopened.history(run.id),detail:report.inspect(t.id),exported:report.exportResults()};
  };
}
test("432 · selected types, defaults, Accept, alternatives, wildcard and invalid evidence",async t=>{
  const f=await load(t,{
    "/icon":get([{name:"type",in:"query",schema:{type:"string",enum:["png","svg"],default:"png"}}],
      media("image/png","image/svg+xml")),
    "/image":get([],media("image/png","image/*")),
    "/mixed":get([],{200:{description:"mixed",content:{...json({type:"integer"}),"application/xml":{}}}}),
  });
  function probe(path,types,parameters=[],body="synthetic"){
    const row=f.suite.tests.find(x=>x.generated.operation.path===path&&!x.generated.rule.invalid);
    const request=f.requests.find(x=>x.id===row.chain[0].requestId);
    return evaluate(row.chain[0].assertions[1],{...evidence(types),body:Buffer.from(body)},null,{...request,parameters},f.spec).outcome;
  }
  const svg=[{name:"type",in:"query",value:"svg"}];
  const png=[{name:"Accept",in:"header",value:"image/png"}];
  assert.equal(probe("/icon",["image/png"]),"passed");
  assert.equal(probe("/icon",["image/svg+xml"]),"failed");
  assert.equal(probe("/icon",["image/svg+xml"],svg),"passed");
  assert.equal(probe("/icon",["image/png"],svg),"failed");
  assert.equal(probe("/icon",["image/png"],[...svg,...png]),"failed");
  assert.equal(probe("/image",["image/gif"]),"passed");
  assert.equal(probe("/image",["image/gif"],png),"failed");
  assert.equal(probe("/image",["IMAGE/PNG; charset=UTF-8"],png),"passed");
  for(const types of [[],["image/*"],["image/"],["image/png; garbage"],["image/png, image/webp"],
    ["image/png","image/png"],["image/png","image/jpeg"],["text/plain"]])
    assert.equal(probe("/image",types),"failed");
  assert.ok(ambiguous({media:["image/png","image/jpeg"]},undefined,false));
  assert.equal(probe("/mixed",["application/xml"]),"passed");
  assert.equal(probe("/mixed",["application/xml"],[{name:"Accept",in:"header",value:"application/json"}]),"failed");
  assert.equal(probe("/mixed",["application/json"],[],"3"),"passed");
  for(const body of ["{","false"]) assert.equal(probe("/mixed",["application/json"],[],body),"failed");
});

test("432 · media warning survives generation, individual and bulk review, approval, live fixture, history and export",async t=>{
  const f=await load(t,{[endpoint]:get([],media("image/png","image/webp"))});
  const row=f.suite.tests[0];
  warning(row.generated);
  const next=await approved(f,row);
  const editor=await openSuite(f.store,f.w.id,f.suite.id);
  warning(editor.inspect(row.id));
  warning(editor.expectations([{scope:{ids:[row.id]},status:200}]).deviations);
  warning(editor.approval({ids:[row.id]}).deviations);
  f.server.removeAllListeners("request");
  let i=0;
  const types=["image/png",["image/png","image/png"],["image/webp","image/png"],"text/plain"];
  f.server.on("request",(_,r)=>{
    const type=types[i++];
    r.setHeader("Content-Type",type);
    r.end(type==="text/plain"?"wrong":Buffer.from([0xff,0x00,0xaa]));
  });
  const good=await next("passed");
  assert.equal(good.run.results[0].steps[0].responseBytes,3);
  assert.equal(good.run.results[0].steps[0].response.bodyText,hidden);
  for(const value of Object.values(good)) warning(value);
  for(let j=1;j<types.length;j++){
    const bad=await next("assertion-failed");
    warning(bad.detail);warning(bad.exported);
  }
  assert.equal(i,types.length);
});

test("431 · confidential response evidence is independent of verdict, schema support and media",async t=>{
  const schema={type:"object",required:["totp"],properties:{totp:{type:"string"},records:{type:"array",
    items:{$ref:"#/components/schemas/Member"}},statusCode:{type:"integer"}}};
  const f=await load(t,{[endpoint]:get([],{200:{description:"OK",content:json(schema)},
    403:{description:"other",content:json({oneOf:[{type:"object",properties:{proof:{type:"string",description:"One-time authentication code"}}}]})}})},
    {components:{schemas:{Member:{type:"object",properties:{challenge:{type:"string",description:"Recovery code"}}}}}});
  const row=f.suite.tests[0],marker="synthetic-private-431";
  const extra=f.spec.catalogue.operations[0].review.privateResponse;
  assert.ok(["totp","challenge","proof"].every(k=>extra.includes(k)));
  const payload={totp:marker,statusCode:7,period:30,code:"stock",key:"catalogue",records:[{ChALLenge:marker,
    PROOF:marker,recovery_codes:[marker],OTP:marker,oneTimePassword:marker,accessToken:marker,
    refresh_token:marker,credentialSecret:marker}]};
  const raw={headers:{},bodyText:JSON.stringify(payload)};
  assert.equal(safeEvidence({response:raw,assertions:[]},false),false);
  assert.equal(safeResponse(evidence([]),payload,true,extra).bodyText,hidden);
  assert.equal(safeResponse(evidence([]),marker,false,extra).bodyText,hidden);
  const next=await approved(f,row);
  f.server.removeAllListeners("request");
  let i=0;
  const variants=[[200,"application/json",payload],[200,"application/json",{...payload,totp:12}],
    [403,"application/json",payload],[418,"text/plain",payload],[200,"text/html",marker]];
  f.server.on("request",(_,r)=>{
    const [status,type,body]=variants[i++];
    r.writeHead(status,{"Content-Type":type});r.end(typeof body==="string"?body:JSON.stringify(body));
  });
  for(let j=0;j<variants.length;j++){
    const result=await next(j?"assertion-failed":"passed");
    assert.ok(!JSON.stringify(result).includes(marker));
    const step=result.run.results[0].steps[0];
    assert.equal(step.statusCode,variants[j][0]);
    if(j===4) assert.equal(step.response.bodyText,hidden);
    else {
      const body=JSON.parse(step.response.bodyText);
      assert.deepEqual([body.statusCode,body.period,body.code,body.key,body.totp],[7,30,"stock","catalogue",hidden]);
      assert.ok(Object.values(body.records[0]).every(x=>x===hidden));
    }
  }
  assert.equal(i,variants.length);
});
