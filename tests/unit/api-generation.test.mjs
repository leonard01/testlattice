import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {cpus} from "node:os";
import {fixture,upload} from "../fixtures/api/fixture.mjs";
import {capacityFile} from "../fixtures/api/generation-capacity.mjs";
import {createApiStore} from "../../dist/api/store.js";
import {importSpecification,selectEndpoints} from "../../dist/api/import.js";
import {configurationFor,selection,saveConfiguration} from "../../dist/api/generation/config.js";
import {generate,generateSaved,semanticKey,oracle} from "../../dist/api/generation/generator.js";
import {combinations} from "../../dist/api/generation/strategies.js";
import {executeApproved} from "../../dist/api/execution.js";

const defaults = {name:"Sample",seed:27,limit:1000,techniques:"complete",variance:"high",combinations:"pairwise"};
const config = overrides => configurationFor({...defaults,...overrides});
const all = ["happy","negative","happy-variance","negative-variance","boundary","status","focused-negative"];
const tags = test => test.generated.variations.map(v => v.technique);
const source = async (t,name="stock.yaml") => {
  const f = await fixture(t);
  const {workspace:w} = await importSpecification(f.store,await upload(name),{baseUrl:f.access.origin});
  return {...f,w,spec:w.specifications[0]};
};

test("API E CFG-01/02 complete mode, independently selectable techniques and configuration boundaries",async t => {
  const {spec} = await source(t);
  assert.deepEqual(selection(config()),{individualDisabled:true,enabled:all});
  for (const technique of all) {
    const c = config({techniques:[technique]});
    assert.deepEqual(selection(c),{individualDisabled:false,enabled:[technique]});
    const {suite} = generate(spec,c);
    assert.ok(suite.tests.length > 0,technique);
    for (const item of suite.tests) assert.deepEqual([...new Set(tags(item))],[technique]);
  }
  for (const input of [{limit:0},{limit:5001},{limit:1.5},{seed:-1},{variance:"random"},
    {techniques:[]},{techniques:["happy","happy"]},{techniques:["unknown"]},{profile:"retail"}])
    assert.throws(() => config(input));
  assert.deepEqual(config({techniques:["happy","negative"]}),config({techniques:["negative","happy"]}));
});

test("API E CFG-03 standalone strategies cover every documented pair and finite product without padding",async t => {
  const {spec} = await source(t);
  const [op] = spec.catalogue.operations;
  selectEndpoints(spec.catalogue,[op.key]);
  op.parameters = [];
  op.body = {required:true,schema:{type:"object",required:["a","b","c"],properties:
    Object.fromEntries(["a","b","c"].map(k => [k,{type:"string",enum:["x","y"]}]))}};
  for (const mode of ["pairwise","exhaustive"]) {
    const {requests,report} = generate(spec,config({techniques:["happy-variance"],combinations:mode}));
    const rows = requests.map(r => r.body);
    assert.equal(rows.length,mode === "pairwise" ? 7 : 8);
    assert.equal(new Set(rows.map(r => [r.a,r.b,r.c].join(""))).size,rows.length);
    assert.equal(report.truncated,false);
    for (const [x,y] of [["a","b"],["a","c"],["b","c"]]) {
      assert.deepEqual(new Set(rows.map(row => row[x]+row[y])),new Set(["xx","xy","yx","yy"]));
    }
  }
});

test("API E GEN-01 independent positive oracle for patterns, decimal steps, nested formats and arrays",async t => {
  const {spec} = await source(t,"generation.yaml");
  const c = config({techniques:["happy","happy-variance"],limit:5000});
  const {requests,suite} = generate(spec,c);
  const post = path => requests.filter(r => r.method === "POST" && r.path === path).map(r => r.body);
  const items = post("/inventory"), shipments = post("/shipments"), reservations = post("/reservations");
  assert.ok(items.length > 5 && shipments.length > 5 && reservations.length > 5);
  for (const item of items) {
    assert.match(item.sku,/^[A-Z]{3}[0-9]{3}$/);
    assert.ok(Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 50);
    assert.ok(["north","east","west","south"].includes(item.zone));
    if ("price" in item) assert.ok(item.price > 0 && item.price <= 100 && Number.isInteger(item.price*4));
  }
  for (const shipment of shipments) {
    assert.ok(["EU","US","NZ"].includes(shipment.destination.region));
    if (shipment.destination.contact !== undefined) assert.match(shipment.destination.contact,/^[^@]+@example\.invalid$/);
  }
  for (const row of reservations) {
    assert.ok(row.slots.length >= 1 && row.slots.length <= 4);
    assert.ok(row.slots.every(slot => ["am","pm","evening"].includes(slot)));
    assert.ok(row.duration >= 15 && row.duration <= 90 && row.duration%15 === 0);
  }
  assert.ok(suite.tests.every(item => item.chain[0].assertions.every(a => a.origin === "documented")));
});

test("API E GEN-04 changing a business-looking label cannot manufacture an error or success rule",async t => {
  const {spec} = await source(t);
  selectEndpoints(spec.catalogue,["POST /items"]);
  const op = spec.catalogue.operations[0];
  op.responses = {default:{}};
  op.body.schema = {type:"object",properties:{discount:{type:"number"},email:{type:"string"}}};
  const headerCases = generate(spec,config({techniques:["boundary"]})).suite.tests;
  assert.equal(headerCases.length,6);
  assert.ok(headerCases.every(c => c.generated.variations.every(v => v.field === "header/X-Client")));
  op.parameters = [];
  const batch = generate(spec,config({techniques:["happy","negative","boundary"]}));
  assert.ok(batch.requests.length > 0);
  assert.ok(batch.suite.tests.every(item => item.reviewRequired && !item.chain[0].assertions.length));
  assert.equal(batch.requests[0].body.email,"sample");
  assert.equal(batch.report.distribution.boundary,undefined);
  assert.equal(batch.report.review,batch.requests.length);
});

test("API E GEN-01/02 required fields, optional omission, types, enum, bounds and focused negatives",async t => {
  const {spec,calls} = await source(t);
  selectEndpoints(spec.catalogue,["POST /items"]);
  const {requests,suite,report} = generate(spec,config({combinations:"representative"}));
  const bodies = requests.map(r => r.body);
  assert.ok(bodies.some(b => b?.name === "sample" && b.quantity === 2 && b.colour === "green"));
  assert.ok(bodies.some(b => b && !Object.hasOwn(b,"quantity")));
  assert.ok(bodies.some(b => b?.colour === "blue"));
  assert.ok(bodies.some(b => b?.name && !Object.hasOwn(b,"colour")));
  for (const n of [1,2,9,10]) assert.ok(bodies.some(b => b?.quantity === n),String(n));
  assert.ok(bodies.some(b => typeof b?.name === "boolean"));
  assert.ok(requests.some(r => !Object.hasOwn(r,"body")));
  assert.ok(requests.some(r => r.body === null));
  assert.notEqual(semanticKey({...requests[0],body:undefined},[]),semanticKey({...requests[0],body:null},[]));
  assert.ok(requests.some(r => !r.parameters.some(p => p.name === "source")));
  assert.ok(requests.every(r => r.path === "/items" && r.method === "POST"));
  const happy = suite.tests.find(item => tags(item).includes("happy"));
  assert.deepEqual(happy.chain[0].assertions.map(a => a.check.kind),["status","schema"]);
  assert.ok(tags(happy).includes("status"));
  assert.ok(report.duplicates > 0);
  assert.equal(report.covered,1);
  for (const item of suite.tests.filter(item => tags(item).includes("focused-negative"))) {
    assert.equal(item.reviewRequired,true);
    assert.equal(item.generated.oracle,"review");
    assert.ok(item.generated.rationale.length);
    assert.equal(item.chain[0].assertions.length,0);
  }
  assert.equal(calls.length,0);
});

test("API E GEN-03 representative, pairwise and exhaustive products include exactly the requested levels",() => {
  const axes = ["a","b","c"].map(label => ({field:{label},valid:[{value:1},{value:2}]}));
  for (const [mode,n] of [["representative",6],["pairwise",18],["exhaustive",26]]) {
    const rows = [...combinations(axes,mode)].map(row => Object.fromEntries(row.map(e => [e.field.label,e.change.value])));
    assert.equal(rows.length,n);
    assert.equal(new Set(rows.map(row => JSON.stringify(row))).size,n);
    if (mode === "pairwise") for (const [x,y] of [["a","b"],["a","c"],["b","c"]]) {
      const pairs = new Set([{},...rows].map(row => [row[x] ?? 0,row[y] ?? 0].join("-")));
      assert.equal(pairs.size,9);
    }
  }
});

test("API E CFG-03 field variance, stable seeded order and semantic deduplication",async t => {
  const {spec} = await source(t,"generation.yaml");
  const batches = ["low","medium","high"].map(variance =>
    generate(spec,config({techniques:["happy-variance"],variance,combinations:"representative"})));
  assert.ok(batches[0].requests.length < batches[1].requests.length);
  assert.ok(batches[1].requests.length < batches[2].requests.length);
  const settings = config({limit:100});
  const one = generate(spec,settings);
  const two = generate(structuredClone(spec),structuredClone(settings));
  assert.deepEqual(one.suite,two.suite);
  assert.deepEqual(one.requests,two.requests);
  const other = generate(spec,config({limit:100,seed:28}));
  assert.notDeepEqual(one.requests.map(r => [r.body,r.parameters]),other.requests.map(r => [r.body,r.parameters]));
  const a = {method:"POST",path:"/x",parameters:[{in:"header",name:"X-A",value:1},
    {in:"query",name:"q",value:true}],body:{a:1,b:2}};
  const b = {...a,body:{b:2,a:1},parameters:[a.parameters[1],{in:"header",name:"x-a",value:"1"}]};
  const check = {kind:"status",op:"eq",expected:200};
  assert.equal(semanticKey(a,[check]),semanticKey(b,[check,check]));
  assert.notEqual(semanticKey(a,[check]),semanticKey(b,[]));
  assert.notEqual(semanticKey(a,[]),semanticKey({...b,body:{a:"1",b:2}},[]));
});

test("API E GEN-04 no inferred business status, unsupported constraints and sparse input remain visible",async t => {
  const {spec} = await source(t);
  const [op] = spec.catalogue.operations;
  for (const responses of [{default:{}},{"200":{},"201":{}},{"404":{}}]) {
    const result = oracle({...op,responses},spec.id,false,false);
    assert.equal(result.review,true);
    assert.deepEqual(result.checks,[]);
  }
  assert.deepEqual(oracle(op,spec.id,true,false).checks,[]);
  const changed = {...op,path:"/payments",key:"POST /payments"};
  const expectation = endpoint => oracle(endpoint,spec.id,false,false).checks.map(c => [c.kind,c.expected,c.responseCode]);
  assert.deepEqual(expectation(op),expectation(changed));
  assert.deepEqual(oracle(changed,spec.id,true,false).checks,[]);
  selectEndpoints(spec.catalogue,[op.key]);
  op.parameters[0].schema.unsupported = ["oneOf"];
  const batch = generate(spec,config());
  assert.ok(batch.report.gaps.some(g => g.includes("constraint review")));
  assert.ok(batch.suite.tests.length && batch.suite.tests.every(item => item.reviewRequired));
  op.parameters = [];
  delete op.body;
  const sparse = generate(spec,config());
  assert.equal(sparse.requests.length,1);
  assert.equal(sparse.report.truncated,false);
  assert.ok(sparse.report.gaps.length);
});

test("API E CFG-04/05 configuration and batch reopen, replay safely, protect edits and use approval gates",async t => {
  const f = await source(t);
  const saved = await saveConfiguration(f.store,f.w.id,1,defaults);
  const fresh = createApiStore(f.root);
  const args = [f.w.id,saved.revision,f.spec.id,saved.config.id];
  const first = await generateSaved(fresh,...args);
  const second = await generateSaved(fresh,f.w.id,first.revision,f.spec.id,saved.config.id);
  assert.equal(second.reused,true);
  assert.equal(first.revision,second.revision);
  assert.deepEqual(second.requests,first.requests);
  await assert.rejects(generateSaved(fresh,...args),/already exists/);
  const {workspace} = await fresh.open(f.w.id);
  const suite = workspace.suites[0];
  assert.deepEqual(suite.generation.configuration,saved.config);
  assert.equal(suite.generation.sourceDigest,f.spec.digest);
  assert.equal(suite.generation.specificationRevision,1);
  assert.equal(suite.generation.generatorVersion,"1.0.0");
  const pending = suite.tests.find(item => item.reviewRequired);
  await assert.rejects(fresh.approve(f.w.id,first.revision,suite.id,[pending.id]),/Review/);
  assert.equal(f.calls.length,0);
  assert.deepEqual(await fresh.listApprovals(),[]);
  const happy = suite.tests.find(item => tags(item).includes("happy") && item.generated.operation.method === "POST");
  const approval = await fresh.approve(f.w.id,first.revision,suite.id,[happy.id]);
  const run = await executeApproved(fresh,f.access,approval.id,f.permit(1,true));
  assert.equal(run.results[0].outcome,"passed");
  assert.deepEqual(f.items.get(17),{id:17,name:"sample",quantity:2,colour:"green"});
  assert.equal(f.calls.length,1);
  workspace.requests[0].name = "Manual correction";
  const edit = await fresh.save(workspace,first.revision);
  await assert.rejects(generateSaved(fresh,f.w.id,edit.revision,f.spec.id,saved.config.id),/edited/);
  assert.equal((await fresh.open(f.w.id)).workspace.requests[0].name,"Manual correction");
  assert.deepEqual((await fresh.history(run.id)).tests[0],happy);
});

test("API E GEN-05 bounded selection shares endpoints and techniques before expanding",async t => {
  const {spec} = await source(t,"generation.yaml");
  const {suite,report,requests} = generate(spec,config({limit:6}));
  assert.equal(requests.length,6);
  assert.equal(report.covered,6);
  assert.equal(report.truncated,true);
  assert.ok(new Set(suite.tests.flatMap(tags)).size >= 5);
  assert.ok(report.gaps.length > 0);
});

test("API E flagship offline generation, distribution and independent uniqueness after restart",async () => {
  const {stdout} = await promisify(execFile)(process.execPath,["scripts/demo-api-generation.mjs"]);
  console.log(stdout);
  assert.match(stdout,/"uniqueRequests":1000/);
  assert.match(stdout,/"runs":0/);
});

test("API E capacity from documented Cartesian states includes atomic persistence",async t => {
  console.log("Generation host",process.version,cpus()[0].model,cpus().length,"logical CPUs");
  for (const limit of [100,1000,2500,5000]) {
    const f = await fixture(t);
    const {workspace:w} = await importSpecification(f.store,capacityFile());
    const options = {...defaults,limit,techniques:["happy-variance"],combinations:"exhaustive"};
    const saved = await saveConfiguration(f.store,w.id,1,options);
    const result = await generateSaved(f.store,w.id,saved.revision,w.specifications[0].id,saved.config.id);
    const {workspace} = await createApiStore(f.root).open(w.id);
    const tuples = new Set(workspace.requests.map(r => {
      const values = Object.values(r.body);
      assert.equal(values.length,6);
      assert.ok(values.every(v => /^[A-E]$/.test(v)));
      return values.join("");
    }));
    assert.equal(tuples.size,limit);
    assert.equal(workspace.suites[0].tests.length,limit);
    assert.ok(workspace.suites[0].tests.every(item => !item.reviewRequired && item.generated.rationale));
    assert.equal(f.calls.length,0);
    console.log("Generation capacity",limit,"unique",tuples.size,"generateAndPersistMs",result.elapsedMs,
      "seed",options.seed,"source",w.specifications[0].digest);
  }
});
