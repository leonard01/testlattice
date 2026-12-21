import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {evaluate} from "../../dist/api/assertions.js";
import {expectation} from "../fixtures/api/fixture.mjs";

const body = {text:"stock",n:4,flag:false,object:{a:1},list:[1,"2"],empty:[],nil:null,"a/b":{"~":0}};
const response = {status:201,headers:[["X-Value","Alpha beta"]],durationMs:17};
const request = {method:"POST",path:"/items"};
const run = (check,actual=body,spec) => evaluate(expectation(check),{...response,body:Buffer.from(JSON.stringify(actual))},actual,request,spec);
const pair = (kind,base,yes,no) => [{kind,...base,expected:yes},{kind,...base,expected:no}];
const cases = [
  pair("status",{op:"eq"},201,200),pair("status",{op:"ne"},200,201),
  [{kind:"status-range",min:200,max:201},{kind:"status-range",min:202,max:299}],
  pair("body",{op:"eq",pointer:"/object"},{a:1},{a:"1"}),
  pair("body",{op:"contains",pointer:"/text"},"toc","TOC"),
  pair("body",{op:"eq",pointer:"/a~1b/~0"},0,false),
  pair("exists",{pointer:"/nil"},true,false),pair("exists",{pointer:"/absent"},false,true),
  ...Object.entries({text:"string",n:"number",flag:"boolean",object:"object",list:"array",nil:"null"})
    .map(([key,type]) => pair("type",{pointer:"/"+key},type,"string" === type ? "array" : "string")),
  ...[["eq",4,"4"],["ne",5,4],["gt",3,4],["lt",5,4],["gte",4,5],["lte",4,3]]
    .map(([op,yes,no]) => pair("number",{op,pointer:"/n"},yes,no)),
  [{kind:"number-range",pointer:"/n",min:4,max:5},{kind:"number-range",pointer:"/n",min:-1,max:3}],
  pair("length",{op:"eq",pointer:"/list"},2,3),pair("length",{op:"eq",pointer:"/empty"},0,1),
  pair("body",{op:"array-contains",pointer:"/list"},"2",2),
  pair("header-exists",{name:"x-Value"},true,false),
  pair("header",{name:"X-VALUE",op:"eq"},"Alpha beta","alpha beta"),
  pair("header",{name:"x-value",op:"contains"},"beta","gamma"),
  [{kind:"response-time",maximumMs:17},{kind:"response-time",maximumMs:16}],
];
for (const [yes,no] of cases) {
  test("API C04 paired "+JSON.stringify(yes),() => {
    for (const [check,expected] of [[yes,true],[no,false]]) {
      const result = run(check);
      assert.equal(result.passed,expected);
      assert.ok(result.actual.length && result.expected.length);
    }
  });
}

test("API C04 missing is distinct from null, inherited keys, wrong types and array metadata",() => {
  for (const path of ["/absent","/toString","/list/length","/list/00"]) {
    const result = run({kind:"body",pointer:path,op:"eq",expected:null});
    assert.equal(result.passed,false);
    assert.equal(result.actual,"<missing>");
  }
  assert.equal(run({kind:"body",pointer:"/nil",op:"eq",expected:null}).passed,true);
  assert.equal(run({kind:"number",pointer:"/text",op:"ne",expected:4}).passed,false);
});

test("API C04 a malformed JSON response cannot satisfy a string schema",() => {
  const specificationId = randomUUID();
  const spec = {id:specificationId,catalogue:{operations:[{key:"POST /items",responses:{201:{schema:{type:"string"}}}}]}};
  const check = expectation({kind:"schema",specificationId,pointer:""});
  for (const [text,valid] of [['"red"',true],['red',false]]) {
    const actual = {...response,body:Buffer.from(text)};
    assert.equal(evaluate(check,actual,"red",request,spec).passed,valid);
  }
});

test("API C04 pinned schema rejects incorrect types, enums, bounds, missing fields, unsupported rules and wrong source",() => {
  const specificationId = randomUUID();
  const schema = {type:"object",required:["count","name","tags"],additionalProperties:false,properties:{
    count:{type:"integer",minimum:2,maximum:7},name:{type:"string",pattern:"^[a-z]+$",minLength:2,maxLength:6},
    tags:{type:"array",items:{type:"string",enum:["a","b"]},minItems:1,maxItems:2},
  }};
  const spec = {id:specificationId,catalogue:{operations:[{key:"POST /items",responses:{201:{schema}}}]}};
  const check = {kind:"schema",pointer:"",specificationId,responseCode:"201"};
  const good = {count:3,name:"red",tags:["a"]};
  assert.equal(run(check,good,spec).passed,true);
  for (const bad of [{count:1},{count:8},{count:"3"},{count:3.5},{name:"RED"},{name:"a"},{name:null},
    {name:"toolong"},{tags:["x"]},{tags:[]},{tags:["a","b","a"]},{extra:true}]) {
    assert.equal(run(check,{...good,...bad},spec).passed,false);
  }
  assert.equal(run(check,{count:3},spec).passed,false);
  assert.equal(run({...check,specificationId:randomUUID()},good,spec).passed,false);
  assert.equal(run({...check,responseCode:"200"},good,spec).passed,false);
  schema.unsupported = ["oneOf"];
  assert.equal(run(check,good,spec).passed,false);
});
