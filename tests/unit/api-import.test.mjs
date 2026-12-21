import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {fixture,upload} from "../fixtures/api/fixture.mjs";
import {importSpecification,selectEndpoints} from "../../dist/api/import.js";
import {publicAddress,publicSpecifications} from "../../dist/api/transport.js";
import {buildRequest} from "../../dist/api/requests.js";
import {createApiStore} from "../../dist/api/store.js";

const file = text => ({kind:"file",name:"sample.json",bytes:Buffer.from(text)});
const sample = async () => JSON.parse((await upload("catalog.json")).bytes);

test("Swagger empty version and bearer path retain warnings without accepting credentials",async t=>{
  const {store}=await fixture(t);
  const doc={swagger:"2.0",info:{title:"Echo",version:""},paths:{"/bearer":{get:{
    parameters:[{in:"header",name:"Authorization",type:"string"}],responses:{200:{description:"OK"}}}}}};
  const result=await importSpecification(store,file(JSON.stringify(doc)));
  const {catalogue}=result.workspace.specifications[0];
  assert.equal(catalogue.version,"");
  assert.ok(catalogue.warnings.some(w=>w.includes("Blank Swagger version")));
  assert.ok(catalogue.warnings.some(w=>w.includes("protected parameter")));
  assert.equal(catalogue.operations[0].review.protectedInput,true);
  assert.deepEqual(catalogue.operations[0].parameters,[]);
  doc.info.title="Bearer deliberately-invalid";
  await assert.rejects(importSpecification(store,file(JSON.stringify(doc))),/Invalid or unsupported field/);
});
test("Dual-stack examples still pin public IPv4 and reject the entire set for any unsafe answer",()=>{
  const host="httpbin.org",v4="8.8.8.8",v6="2606:4700:4700::1111";
  assert.equal(publicAddress([v6,v4],host),v4);
  assert.throws(()=>publicAddress([v6],host));
  assert.throws(()=>publicAddress([v6,v4],"other.invalid"));
  for(const ip of ["::","::1","::ffff:127.0.0.1","fe80::1","fc00::1","ff01::1","2001:db8::1",
    "2002:7f00:1::","3fff::1","64:ff9b::1","127.0.0.1","168.63.129.16","10.0.0.1","wrong"])
    assert.throws(()=>publicAddress([v4,v6,ip],host),/public/);
});

test("API B01 B02 Swagger JSON and independent OpenAPI YAML URL imports survive restart without operations",async t => {
  const f = await fixture(t);
  const input = await upload("catalog.json");
  const first = await importSpecification(f.store,input);
  const second = await importSpecification(f.store,f.source,{baseUrl:f.access.origin});
  const reopened = createApiStore(f.root);
  assert.equal((await reopened.list()).length,2);
  assert.deepEqual(await reopened.open(first.workspace.id),first);
  assert.deepEqual(await reopened.open(second.workspace.id),second);
  const spec = first.workspace.specifications[0];
  assert.equal(spec.digest,createHash("sha256").update(input.bytes).digest("hex"));
  assert.equal(spec.dialect,"swagger-2.0");
  assert.deepEqual(spec.catalogue.bases,["https://catalog.example.invalid/v2","http://catalog.example.invalid/v2"]);
  const [read,write] = spec.catalogue.operations;
  assert.equal(read.parameters[0].schema.minimum,5);
  assert.equal(read.responses["200"].schema.items.properties.name.maxLength,20);
  assert.deepEqual(write.body.schema.required,["name"]);
  assert.deepEqual(buildRequest(spec,"POST /rows").body,{name:"sample",kind:"a"});
  const imported = second.workspace.specifications[0];
  assert.equal(imported.source.url,f.source.url);
  assert.equal(imported.catalogue.version,"1.0");
  assert.equal(imported.dialect,"openapi-3.0");
  const [post,get,del] = imported.catalogue.operations;
  assert.equal(post.operationId,"createItem");
  assert.deepEqual(post.parameters.map(p => [p.in,p.name,p.required]),[["query","source",true],["header","X-Client",false]]);
  assert.deepEqual(post.body.schema.properties.colour.enum,["green","blue"]);
  assert.equal(post.body.schema.properties.name.pattern,"^[a-z]+$");
  assert.equal(post.body.schema.properties.quantity.maximum,9);
  assert.deepEqual(Object.keys(post.responses),["201","400"]);
  assert.equal(get.parameters[0].schema.format,"int32");
  assert.equal(get.responses["200"].schema.properties.id.minimum,1);
  assert.equal(del.supported,false);
  assert.equal(del.selected,false);
  assert.match(imported.catalogue.warnings.join(" "),/unsupported method/);
  assert.deepEqual(f.calls.map(c => [c.method,c.path]),[["GET","/stock.yaml"]]);
});

test("API B04 invalid path declarations and duplicate parameters cannot replace saved assets",async t => {
  const f = await fixture(t);
  const saved = await importSpecification(f.store,await upload("catalog.json"));
  const existing = {id:saved.workspace.id,revision:1};
  const doc = await sample();
  doc.paths["/search/{id}"] = doc.paths["/search"];
  delete doc.paths["/search"];
  await assert.rejects(importSpecification(f.store,file(JSON.stringify(doc)),{existing}),/path parameter/i);
  const params = doc.paths["/search/{id}"].get.parameters;
  params.push({name:"id",in:"path",type:"integer",required:true});
  params.push({...params[0]});
  await assert.rejects(importSpecification(f.store,file(JSON.stringify(doc)),{existing}),/duplicate parameter/i);
  assert.deepEqual(await f.store.open(existing.id),saved);
});

test("API B03 OpenAPI JSON selection, overrides, reimport and stale writer isolation",async t => {
  const f = await fixture(t);
  const source = file(JSON.stringify({openapi:"3.0.1",info:{title:"JSON",version:"1"},
    paths:{"/items":{get:{responses:{200:{description:"ok"}}},post:{responses:{201:{description:"ok"}}}}}}));
  const first = await importSpecification(f.store,source,{selected:["GET /items"],baseUrl:f.access.origin});
  const spec = first.workspace.specifications[0];
  assert.equal(first.workspace.baseUrl,f.access.origin);
  assert.equal(buildRequest(spec,"GET /items").operation.specificationId,spec.id);
  assert.throws(() => buildRequest(spec,"POST /items"),/included/);
  assert.throws(() => selectEndpoints(spec.catalogue,["DELETE /items"]),/Select/);
  const existing = {id:first.workspace.id,revision:1};
  const updated = await importSpecification(f.store,source,{existing});
  assert.deepEqual(updated.workspace.specifications.map(s => s.revision),[1,2]);
  assert.notEqual(updated.workspace.specifications[1].id,spec.id);
  await assert.rejects(importSpecification(f.store,source,{existing}),/already exists/);
  assert.deepEqual(await f.store.open(existing.id,1),first);
  assert.deepEqual(await f.store.open(existing.id),updated);
  assert.equal(f.calls.length,0);
});

test("API B04 unsupported constraints and unresolved, cyclic and external references are visible without fetching",async t => {
  const f = await fixture(t);
  const doc = await sample();
  Object.assign(doc.definitions.Row.properties,{
    variant:{oneOf:[{type:"integer"}]}, remote:{$ref:f.access.origin+"/items/17"},
    lost:{$ref:"#/definitions/Absent"}, cycle:{$ref:"#/definitions/Row"},
  });
  const {workspace} = await importSpecification(f.store,file(JSON.stringify(doc)));
  const {warnings,operations} = workspace.specifications[0].catalogue;
  for (const word of ["oneOf","external reference disabled","unresolved reference","recursive"]) {
    assert.ok(warnings.some(w => w.includes(word)),word);
  }
  assert.equal(operations[0].parameters[0].schema.maximum,19);
  assert.equal(f.calls.length,0);
});

test("API B04 B05 malformed, invalid, oversized, aliased and deeply nested inputs preserve existing revisions",async t => {
  const f = await fixture(t);
  const first = await importSpecification(f.store,await upload("stock.yaml"));
  const existing = {id:first.workspace.id,revision:1};
  const doc = await sample();
  doc.paths["/rows"].post.responses = {};
  for (const invalid of [file("{"),file("{}"),file('{"swagger":"2.0","swagger":"2.0"}'),
    file(JSON.stringify(doc)),file("[".repeat(56)+"0"+"]".repeat(56)),file("x".repeat(1048577)),
    {...file("a: &a [b]\nc: *a"),name:"bad.yaml"}]) {
    await assert.rejects(importSpecification(f.store,invalid,{existing}),/Malformed|Swagger|Invalid|responses|nesting|MiB|aliases/);
  }
  assert.deepEqual(await f.store.open(existing.id),first);
  assert.equal(f.calls.length,0);
});

test("API B05 dedicated fixture paths, redirect refusal, explicit HTTPS list and all-answer address screening",async t => {
  const f = await fixture(t);
  await assert.rejects(f.access.readSpecification(f.access.origin+"/items/17"),/Unauthorised/);
  await assert.rejects(f.access.readSpecification(f.access.origin+"/redirect"),/redirect/);
  assert.deepEqual(f.calls.map(c => c.path),["/redirect"]);
  for (const url of ["http://example.invalid/spec","https://127.0.0.1/doc","https://meta.internal/doc",
    "https://user@example.invalid/doc","https://example.invalid/doc?key=x","https://example.invalid:8443/"]) {
    await assert.rejects(publicSpecifications([url])(url),/Authorise/);
  }
  await assert.rejects(publicSpecifications([])("https://example.org/doc"),/Authorise/);
  for (const ip of ["127.0.0.1","10.0.0.1","169.254.169.254","::1","192.168.0.1","168.63.129.16","100.64.0.1"]) {
    assert.throws(() => publicAddress(["8.8.8.8",ip]),/public/);
  }
  assert.equal(publicAddress(["8.8.8.8"]),"8.8.8.8");
});
