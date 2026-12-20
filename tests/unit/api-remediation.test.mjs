import test from "node:test";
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
