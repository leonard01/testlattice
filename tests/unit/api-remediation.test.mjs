import test from "node:test";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import assert from "node:assert/strict";
import {fixture,stock,upload,expectation,status} from "../fixtures/api/fixture.mjs";
import {buildRequest} from "../../dist/api/requests.js";
import {executeApproved} from "../../dist/api/execution.js";
import {importSpecification} from "../../dist/api/import.js";
import {createApiStore} from "../../dist/api/store.js";
import {authoriseFixture} from "../../dist/api/transport.js";
import {suggestions,decideSuggestion} from "../../dist/api/assertions.js";

function sample(schema) {
  const op = {key:"POST /sample",path:"/sample",method:"POST",selected:true,supported:true,
    parameters:[],body:{schema}};
  return buildRequest({id:"00000000-0000-4000-8000-000000000001",catalogue:{operations:[op]}},op.key).body;
}

test("API AC-F01 fractional exclusive bounds yield a valid number",() => {
  const value = sample({type:"number",minimum:0,maximum:0.5,exclusiveMinimum:true,exclusiveMaximum:true});
  assert.ok(value > 0 && value < 0.5,"Actual representative "+value);
});

test("API AC-F01 deterministic integer, decimal, enum, unbounded and unsatisfiable cases",() => {
  for (const [schema,check] of [
    [{type:"integer",minimum:1.4,maximum:2.9},n => n === 2],
    [{type:"integer",maximum:-1.1},n => n <= -2 && Number.isInteger(n)],
    [{type:"integer",minimum:2,maximum:4,exclusiveMinimum:true,exclusiveMaximum:true},n => n === 3],
    [{type:"number",minimum:-0.011,maximum:-0.01,exclusiveMinimum:true,exclusiveMaximum:true},n => n > -0.011 && n < -0.01],
    [{type:"number",minimum:0.001,maximum:0.0011},n => n >= 0.001 && n <= 0.0011],
    [{type:"number",minimum:0.3,maximum:0.3,multipleOf:0.1},n => n === 0.3],
    [{type:"integer",minimum:2,maximum:5,multipleOf:1.5},n => n === 3],
    [{type:"number",enum:[-2,3],minimum:1},n => n === 3],
    [{type:"number"},Number.isFinite],[{type:"integer"},Number.isSafeInteger],
  ]) {
    const n = sample(schema);
    assert.ok(check(n),JSON.stringify(schema));
    assert.equal(sample(schema),n);
  }
  for (const schema of [{type:"number",minimum:1,maximum:1,exclusiveMinimum:true},
    {type:"integer",minimum:1.1,maximum:1.9},{type:"number",minimum:0.31,maximum:0.39,multipleOf:0.1},
    {type:"number",multipleOf:0},{type:"number",unsupported:["anyOf"]}])
    assert.throws(() => sample(schema),/Unsatisfiable|reliably/);
});

test("API AC-F02 confirmed violations win over unknown rules",async t => {
  const f = await stock(t);
  const shape = f.spec.catalogue.operations[0].responses["201"].schema;
  shape.unsupported = ["oneOf"];
  shape.properties.quantity.multipleOf = 3;
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  assert.equal(run.results[0].outcome,"assertion-failed");
  assert.equal(run.results[0].steps[0].assertions[1].outcome,"failed");
  assert.match(run.results[0].steps[0].assertions[1].reason,/oneOf/);
});

test("API AC-F03 reimport preserves originals and withholds sensitive examples",async t => {
  const f = await fixture(t);
  const file = await upload("stock.yaml");
  const first = await importSpecification(f.store,file);
  const id = first.workspace.id;
  const changed = {...file,bytes:Buffer.concat([file.bytes,Buffer.from("\n# revised\n")])};
  await importSpecification(f.store,changed,{existing:{id,revision:1}});
  const sensitive = {...file,bytes:Buffer.concat([file.bytes,Buffer.from("\nx-example: synthetic-marker\n")])};
  const third = await importSpecification(f.store,sensitive,{existing:{id,revision:2}});
  const [a,b,c] = third.workspace.specifications;
  const fresh = createApiStore(f.root);
  assert.equal(a.retention.format,"yaml");
  assert.deepEqual(await fresh.original(id,3,a.id),file.bytes);
  assert.deepEqual(await fresh.original(id,3,b.id),changed.bytes);
  assert.equal(c.retention.state,"sensitive");
  await assert.rejects(fresh.original(id,3,c.id),/not retained/);
  assert.ok(!JSON.stringify(third).includes("synthetic-marker"));
});

test("API AC-F05 explicit status wins over range, range wins over default, all round-trip",async t => {
  const f = await stock(t);
  const file = await upload("stock.yaml");
  const modified = {...file,bytes:Buffer.from(file.bytes.toString().replace("        '400':",
    "        '2XX': {$ref: '#/components/responses/Found'}\n        default: {$ref: '#/components/responses/Found'}\n        '400':"))};
  const imported = await importSpecification(f.store,modified,{baseUrl:f.access.origin});
  const spec = imported.workspace.specifications[0];
  Object.assign(f.w,imported.workspace);
  const request = buildRequest(spec,"POST /items");
  const proposals = suggestions(request,spec,{status:201,headers:[],body:Buffer.from("{}")});
  const checks = ["201","2XX","default"].map(code => decideSuggestion(
    proposals.find(p => p.check?.kind === "schema" && p.check.responseCode === code),true));
  for (const selector of ["201","2XX","default"]) {
    const approval = await f.approve([{request,assertions:checks}]);
    const run = await executeApproved(f.store,f.access,approval.id,f.permit(1,true));
    const evidence = (await f.store.history(run.id)).run.results[0].steps[0].assertions;
    assert.deepEqual(evidence.map(a => a.passed),checks.map(a => a.check.responseCode === selector));
    assert.ok(evidence.every(a => a.selector === selector));
    delete spec.catalogue.operations[0].responses[selector];
  }
});

test("API AC-F02 unsupported response rules are unverified across restart and block the dependent GET",async t => {
  const f = await stock(t);
  f.spec.catalogue.operations[0].responses["201"].schema.unsupported = ["oneOf"];
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  const [result] = (await createApiStore(f.root).history(run.id)).run.results;
  assert.equal(result.outcome,"unverified");
  const observed = result.steps[0].assertions[1];
  assert.equal(observed.passed,false);
  assert.equal(observed.outcome,"unverified");
  assert.match(observed.reason,/oneOf/);
  assert.ok(result.blockedStepId);
  assert.equal(f.calls.length,2);
});

test("API AC-F03 recover exact file bytes by revision without embedding source in workspace",async t => {
  const f = await fixture(t);
  const file = await upload("catalog.json");
  const {workspace} = await importSpecification(f.store,file);
  const [spec] = workspace.specifications;
  assert.equal(spec.retention?.state,"retained");
  assert.equal(spec.retention.format,"json");
  const fresh = createApiStore(f.root);
  assert.deepEqual(await fresh.original(workspace.id,1,spec.id),file.bytes);
  const path = join(f.root,"api-workspaces","workspace-"+workspace.id+"-1.json");
  const record = JSON.parse(await readFile(path,"utf8"));
  record.originalBytes = Buffer.alloc(file.bytes.length,65).toString("base64");
  await writeFile(path,JSON.stringify(record));
  await assert.rejects(fresh.original(workspace.id,1,spec.id),/Invalid/);
  assert.ok(!JSON.stringify(workspace).includes(file.bytes.toString("base64")));
});

test("API AC-F04 observe 302 and Location, never follow it",async t => {
  const f = await stock(t);
  const access = authoriseFixture(f.server,[],["GET /redirect"]);
  const request = {...f.get,path:"/redirect",operation:undefined,parameters:[]};
  const approval = await f.approve([{request,assertions:[status(302),
    expectation({kind:"header",name:"location",expected:"/items/17"})]}]);
  const run = await executeApproved(f.store,access,approval.id,f.permit());
  assert.equal(run.results[0].outcome,"passed");
  assert.deepEqual(f.calls.map(c => c.path),["/stock.yaml","/redirect"]);
});

test("API AC-F05 documented wildcard suggestion survives approval and executes",async t => {
  const f = await stock(t);
  const responses = f.spec.catalogue.operations[0].responses;
  responses["2XX"] = responses["201"];
  delete responses["201"];
  const candidates = suggestions(f.post,f.spec,{status:201,headers:[],body:Buffer.from("{}")});
  const wildcard = candidates.find(p => p.check?.kind === "schema" && p.check.responseCode === "2XX");
  assert.ok(wildcard,"Missing documented 2XX schema");
  const approval = await f.approve([{request:f.post,assertions:[decideSuggestion(wildcard,true)]}]);
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(1,true));
  assert.equal(run.results[0].outcome,"passed");
});
