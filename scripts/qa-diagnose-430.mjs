import {channel} from "node:diagnostics_channel";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {entries,bytesFor,temp,save,candidate,hash} from "./qa-validation-430.mjs";
import {publicGrant,publicWire} from "../dist/api/transport.js";
import {importSpecification} from "../dist/api/import.js";
import {createApiStore} from "../dist/api/store.js";
import {createTest} from "../dist/api/requests.js";
import {executeApproved} from "../dist/api/execution.js";
import {decode,evaluate,fieldAt,missing} from "../dist/api/assertions.js";
import {protect} from "../dist/api/redaction.js";

const diagnostic={candidate,qa:process.env.GITHUB_SHA,records:[],controls:[]};
const bodyCheck={kind:"body",op:"contains",pointer:"/echoed",expected:"TestLattice"};
for(const [body,expected] of [[{echoed:"TestLattice"},true],[{echoed:"other"},false],[{name:"TestLattice"},false],[{echoed:{name:"TestLattice"}},false]]){
  const response={status:200,headers:[],body:Buffer.from(JSON.stringify(body))};
  const result=evaluate({id:randomUUID(),origin:"human-confirmed",check:bodyCheck},response,decode(response),{});
  assert.equal(result.passed,expected);
  diagnostic.controls.push({body,result});
}
const records=[];
for(const name of ["petstore","expand"]){
  const e=entries.find(x=>x.name===name),bytes=await bytesFor(e),raw=JSON.parse(bytes);
  const post=name==="expand";
  const method=post?"POST":"GET",path=post?"/echo":"/store/order/{orderId}",key=method+" "+path;
  const definition=raw.paths[path][method.toLowerCase()];
  const reference=post?definition.responses["200"].content["application/json"].schema:definition.responses["404"];
  if(post)assert.equal(reference.properties.echoed.type,"string");
  else assert.match(reference.description,/not found/i);
  const folder=join(temp,"diagnosis-"+name),store=createApiStore(folder);
  const {workspace:w}=await importSpecification(store,{kind:"file",name:name+".json",bytes},{baseUrl:e.base,selected:[key]});
  const request={id:randomUUID(),name:key,method,path,parameters:post?[]:[{in:"path",name:"orderId",value:1}],
    operation:{specificationId:w.specifications[0].id,key},...(post?{body:{name:"TestLattice"}}:{})};
  const checks=[{kind:"status",op:"eq",expected:post?200:404},...(post?[bodyCheck]:[])];
  const test=createTest(post?"Original documented echo probe":"Independent absent-order scenario",
    [{request,assertions:checks.map(check=>({check,id:randomUUID(),origin:"human-confirmed"}))}]);
  test.chain[0].scenario=post?"valid":"missing";test.reviewRequired=false;
  const suite={name:test.name,id:randomUUID(),tests:[test]};
  w.requests.push(request);w.suites.push(suite);
  await store.save(w,1);
  const approval=await store.approve(w.id,2,suite.id,[test.id]);
  assert.deepEqual(await store.listAudits(),[]);
  const wire=publicWire(e.base,request);
  assert.equal(wire.path,post?"/api/echo":"/api/v3/store/order/1");
  if(post){
    assert.equal(wire.headers["content-type"],"application/json");
    assert.deepEqual(JSON.parse(wire.body),{name:"TestLattice"});
  }
  const item={name,source:e.source,specHash:e.sha,reference,wire,request,checks,approval};
  diagnostic.records.push(item);
  records.push({store,folder,e,post,request,item,approval});
}
await save("diagnostic",diagnostic);
assert.equal(process.argv[2],"--one-missing-read-and-one-echo");
const starts=[];
for(const {store,folder,e,post,request,item,approval} of records){
  const packets=[];
  const trace=channel("http.client.request.start");
  const listen=({request:req})=>{
    const packet={method:req.method,path:req.path,host:req.getHeader("host"),type:req.getHeader("content-type"),length:req.getHeader("content-length")};
    packets.push(packet);
    req.once("response",res=>{
      packet.contentType=res.headers["content-type"];
      const chunks=[];let size=0;
      res.on("data",chunk=>{size+=chunk.length;if(size<=65536)chunks.push(chunk);});
      res.on("end",()=>{if(size<=65536)packet.raw=Buffer.concat(chunks);});
    });
  };
  trace.subscribe(listen);
  let run;
  try {
    run=await executeApproved(store,publicGrant(e.base),approval.id,
      {target:e.base,count:1,allowPublic:true,allowPost:post,allowBulk:false});
  }finally{trace.unsubscribe(listen);}
  const h=await store.history(run.id),other=await createApiStore(folder).history(run.id);
  assert.deepEqual(other,h);
  const result=run.results[0],step=result.steps[0];
  Object.assign(item,{runId:run.id,verdict:result.outcome,status:step.statusCode,assertions:step.assertions,
    bytes:step.responseBytes,error:step.error,audits:h.audits,reopened:true});
  starts.push(...h.audits.flatMap(x=>x.events.filter(y=>y.type==="dispatched")));
  if(packets.length===1){
    const {raw,...packet}=packets[0];
    item.measured=packet;
    if(raw){
      const text=new TextDecoder("utf8",{fatal:true}).decode(raw);
      let value;
      try{value=JSON.parse(text);}catch{value=text;}
      const parsed=decode({body:raw});
      const safe=protect(value);
      item.responseSHA256=hash(raw);
      // Evidence includes the shape, with no arbitrary server text, identifiers or headers.
      function shape(v){
        if(typeof v==="string")return v==="TestLattice" || /^order not found[.!]?$/i.test(v)?v:
          {type:"string",length:v.length,containsSubmittedName:v.includes("TestLattice")};
        if(Array.isArray(v))return v.slice(0,3).map(shape);
        if(v && typeof v==="object")return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,shape(x)]));
        return typeof v;
      }
      item.responseShape=shape(safe);
      item.retainedShape=shape(JSON.parse(step.response.bodyText));
      item.independentParseAgrees=JSON.stringify(value)===JSON.stringify(parsed);
      item.retentionMatches=step.response.bodyText===JSON.stringify(safe);
      if(post){
        const present=value!==null && typeof value==="object" && Object.hasOwn(value,"echoed");
        item.independent={present,match:present && typeof value.echoed==="string" && value.echoed.includes("TestLattice"),
          engineFound:fieldAt(parsed,"/echoed")!==missing};
      }
    }
  }
  console.log("Diagnostic",e.name,item.status,item.verdict,item.bytes,item.retentionMatches);
  await save("diagnostic",diagnostic);
}
assert.equal(starts.length,2);
assert.ok(starts.every((event,i)=>event.active===1 && event.rollingStarts===1 && (!i || event.monotonicMs-starts[i-1].monotonicMs>=1000)));
for(const item of diagnostic.records){
  assert.equal(item.measured.method,item.wire.method);assert.equal(item.measured.path,item.wire.path);
  assert.ok(item.independentParseAgrees && item.retentionMatches);
  if(item.independent) {
    assert.equal(item.measured.type,"application/json");assert.equal(item.measured.length,"22");
    assert.equal(item.independent.present,item.independent.engineFound);
    assert.equal(item.independent.match,item.assertions[1].passed);
  }
}
console.log("Investigation completed. Provider verdicts retained separately from diagnostic checks.");
