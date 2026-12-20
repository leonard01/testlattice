import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {cpus} from "node:os";
import {fixture,upload} from "../fixtures/api/fixture.mjs";
import {capacityFile} from "../fixtures/api/generation-capacity.mjs";
import {executeApproved} from "../../dist/api/execution.js";
import {violations} from "../../dist/api/generation/coverage.js";
import {reviewer,classify,conventional} from "../../dist/api/review.js";
import {openSuite} from "../../dist/api/suite.js";
import {importSpecification} from "../../dist/api/import.js";
import {saveConfiguration} from "../../dist/api/generation/config.js";
import {generateSaved,generate} from "../../dist/api/generation/generator.js";

async function sample(t,file,options={}) {
  const f = await fixture(t);
  const {workspace:w} = await importSpecification(f.store,file,{baseUrl:f.access.origin});
  const {config,revision} = await saveConfiguration(f.store,w.id,1,{
    name:"Sample",seed:27,limit:90,techniques:"complete",variance:"high",combinations:"pairwise",...options,
  });
  const batch = await generateSaved(f.store,w.id,revision,w.specifications[0].id,config.id);
  const open = () => openSuite(f.store,w.id,batch.suite.id);
  return {...f,w,batch,config,open};
}

test("Scoped review separates definitions, inherited access, overrides, inputs, schemas and resource evidence",async t=>{
  const ok={description:"Success",content:{"application/json":{schema:{type:"string"}}}};
  const get=(extra={})=>({get:{responses:{200:ok},...extra}});
  const security=[{token:[]}];
  const doc={openapi:"3.0.3",info:{title:"Scoped review",version:"1"},
    components:{securitySchemes:{token:{type:"http",scheme:"bearer"}}},
    paths:{"/public":get(),"/private":get({security}),"/optional":get({security:[...security,{}]}),
      "/override":get({security:[]}),"/uncertain":get({security:[],parameters:[
        {in:"query",name:"mode",required:true,schema:{type:"string",oneOf:[{type:"string"}]}}]}),
      "/lookup/{id}":get({security:[],parameters:[{in:"path",name:"id",required:true,schema:{type:"integer"}}],
        responses:{200:ok,404:{description:"Absent"}}}),
      "/ambiguous":get({security:[],responses:{200:ok,202:ok}}),
      "/schema":get({security:[],responses:{200:{description:"Complex",content:{
        "application/json":{schema:{type:"string",oneOf:[{type:"string"}]}}}}}})}};
  const file=()=>({kind:"file",name:"scope.json",bytes:Buffer.from(JSON.stringify(doc))});
  const f=await sample(t,file(),{techniques:["happy"]});
  const model=await f.open();
  const one=(m,endpoint)=>m.view({endpoint}).page[0];
  assert.ok(f.w.specifications[0].catalogue.warnings.some(x=>x.startsWith("Security definitions")));
  for(const endpoint of ["/public","/override","/optional"]) {
    const row=one(model,endpoint);
    assert.equal(row.state,"eligible");
    assert.deepEqual(model.inspect(row.id).test.chain[0].assertions.map(a=>a.check.kind),["status","schema"]);
  }
  for(const [path,reason] of [["/private","access"],["/ambiguous","ambiguous"],["/schema","schema"],
    ["/lookup/{id}","resource"],["/uncertain","uncertain"]])
    assert.deepEqual(one(model,path).reasonCodes,[reason]);
  const issue=one(model,"/uncertain");
  assert.match(issue.reasons[0],/query\/mode/);
  await model.edit(issue.id,{checks:[{kind:"status",op:"eq",expected:200}]}).apply();
  const after=await f.open();
  assert.deepEqual(one(after,"/uncertain").reasonCodes,["uncertain"]);
  await assert.rejects(after.approval({ids:[issue.id]}).approve(),/resolved/);
  const id=one(after,"/lookup/{id}").id;
  assert.throws(()=>after.edit(id,{checks:[{kind:"status",op:"eq",expected:200}]}),/documented/);
  await after.edit(id,{confirmResource:true}).apply();
  const confirmed=await f.open();
  assert.deepEqual(confirmed.approval({ids:[id]}).ids,[id]);
  const pinned=await confirmed.approval({ids:[id]}).approve();
  const request=confirmed.inspect(id).requests[0];
  assert.throws(()=>confirmed.edit(id,{request:{...request,operation:undefined}}),/original specification/);
  request.parameters[0].value=91;
  await confirmed.edit(id,{request}).apply();
  assert.deepEqual(one(await f.open(),"/lookup/{id}").reasonCodes,["resource"]);
  const old=await f.store.approved(pinned.id);
  assert.equal(old.tests[0].chain[0].resourceConfirmation.requestId,request.id);
  doc.security=security;
  const inherited=await (await sample(t,file(),{techniques:["happy"]})).open();
  assert.deepEqual(one(inherited,"/public").reasonCodes,["access"]);
  for(const path of ["/optional","/override"]) assert.equal(one(inherited,path).state,"eligible");
  assert.deepEqual(f.calls,[]);
});

test("API F warehouse preparation, explicit choices, conflicts, cancel, undo and immutable decisions",async () => {
  const {stdout} = await promisify(execFile)(process.execPath,["scripts/demo-api-suite.mjs"]);
  console.log(stdout.trim());
});

test("API warning severity uses applicable mappings independently of the verdict",()=>{
  for(const [codes,scenario,value,level] of [
    [["201","400"],"creation",200,"High"],[["200"],"valid",500,"High"],
    [["200","201"],"creation",200,"Warning"],[["200","202"],"processing",202,"Info"],
    [["2XX"],"processing",200,""],[["200","default"],"valid",500,"Warning"],
    [["201","400"],"invalid",201,"Warning"],[["201","400"],"invalid",422,"Info"],
    [[],"missing",400,"Warning"],[[],"conflict",409,"Info"],[[],"unknown",200,"Info"]
  ]) assert.equal(classify(codes,scenario,"POST",value).level,level);
  assert.deepEqual(conventional("invalid","POST"),[400,422]);
  assert.deepEqual(conventional("creation","POST"),[201]);
  assert.deepEqual(conventional("valid","GET"),[200]);
});

test("API review ambiguous success, incomplete schema and legacy uncertainty remain distinct",async t=>{
  const {w,batch}=await sample(t,await upload("generation.yaml"));
  w.requests=batch.requests;
  const item=batch.suite.tests.find(t=>!t.reviewRequired);
  const r=w.requests.find(r=>r.id===item.chain[0].requestId);
  const op=w.specifications[0].catalogue.operations.find(o=>o.key===r.operation.key);
  item.generated.oracle="review";item.generated.rationale="No unique documented success selector.";
  item.chain[0].assertions=[];
  op.responses={"200":{},"201":{}};
  assert.match(reviewer(w).inspect(item).reasons.join(" "),/unique/);
  assert.deepEqual(reviewer(w).inspect(item,0,undefined,200).reasons,[]);
  op.responses["200"].schema={type:"object",unsupported:["oneOf"]};
  assert.match(reviewer(w).inspect(item,0,undefined,200).reasons.join(" "),/schema/);
  delete item.generated.rationale;
  assert.match(reviewer(w).inspect(item).reasons.join(" "),/legacy/);
});

test("API bulk checks preserve protection and decision IDs, block differing bodies and undo together",async t=>{
  const {open}=await sample(t,await upload("generation.yaml"));
  const model=await open();
  const scope={state:"unresolved"},extra=[{kind:"exists",pointer:"/error",expected:true}];
  const rule={scope,status:400,extra};
  const conflict=model.expectations([rule,{...rule,extra:[{...extra[0],expected:false}]}]);
  assert.ok(conflict.conflicts.length);
  await assert.rejects(conflict.apply(),/conflicting/);
  const change=model.expectations([rule]);
  const applied=await change.apply();
  const next=await open();
  const checks=next.inspect(change.ids[0]).test.chain[0].assertions;
  assert.deepEqual(checks.map(a=>a.check.kind),["status","exists"]);
  assert.deepEqual(checks[1].decision.rules,checks[0].decision.rules);
  await applied.undo();
  assert.equal((await open()).inspect(change.ids[0]).test.chain[0].assertions.length,0);
});

test("API review status cannot clear a simultaneous uncertain input and missing mapping",async t=>{
  const {w,config,store}=await sample(t,await upload("generation.yaml"),{techniques:["negative"]});
  const spec=w.specifications[0];
  spec.catalogue.warnings.push("Security definitions need explicit review");
  const {suite,requests}=generate(spec,config);
  w.requests=requests;
  w.suites=[suite];
  w.configurations=[config];
  await store.save(w,3);
  const editor=await openSuite(store,w.id,suite.id);
  const proposal=editor.expectations([{scope:{},status:400}]);
  assert.ok(proposal.count>0);
  await proposal.apply();
  const guarded=await openSuite(store,w.id,suite.id);
  assert.equal(guarded.approval({}).ids.length,0);
  await assert.rejects(guarded.approval({}).approve(),/resolved/);
});

test("API adding a body check retains individual status and timing checks",async t=>{
  const {open}=await sample(t,await upload("generation.yaml"));
  const model=await open();
  const {id}=model.view({state:"unresolved"}).page[0];
  await model.edit(id,{checks:[{kind:"status",op:"eq",expected:400},{kind:"response-time",maximumMs:2000}]}).apply();
  const next=await open();
  await next.edit(id,{checks:[{kind:"exists",pointer:"/error",expected:true}]}).apply();
  assert.deepEqual((await open()).inspect(id).test.chain[0].assertions.map(a=>a.check.kind),["status","response-time","exists"]);
});

test("API F wrong array type is distinct from minimum and maximum item counts",() => {
  const slots = {location:"body",trail:["slots"],required:true,
    schema:{type:"array",minItems:1,maxItems:4,items:{type:"string"}}};
  for (const [value,expected] of [["wrong-type",["type"]],[[],["minItems"]],
    [Array(5).fill("am"),["maxItems"]],[["am"],[]]]) {
    assert.deepEqual(violations({body:{slots:value}},slots),expected);
  }
});

test("API F generated field-specific decisions undo in order, reproduce and execute only the filtered approval",async t => {
  const f = await sample(t,await upload("stock.yaml"),{techniques:["negative"]});
  const scope = {method:"POST",endpoint:"/items",technique:"negative",violation:"required omission"};
  const choice = field => ({scope:{...scope,field:"body/"+field},status:400});
  const editor = await f.open();
  const first = await editor.expectations([choice("quantity")]).apply();
  const second = await (await f.open()).expectations([choice("name")]).apply();
  await assert.rejects(first.undo(),/newer/);
  await second.undo();
  await first.undo();
  const clean = await f.open();
  assert.equal(clean.view().unresolved,editor.view().unresolved);
  const input = [choice("quantity"),choice("name")];
  const preview = clean.expectations(input);
  assert.deepEqual(preview.ids,editor.expectations(input).ids);
  assert.equal(preview.count,2);
  await preview.apply();
  const resolved = await f.open();
  const selection = resolved.approval({...scope,ids:preview.ids});
  const approval = await selection.approve();
  const run = await executeApproved(f.store,f.access,approval.id,{...f.permit(selection.count,true),allowBulk:true});
  assert.equal(f.calls.length,2);
  assert.equal(f.items.size,0);
  assert.deepEqual(run.results.map(r => r.outcome),["passed","passed"]);
  assert.deepEqual(run.results.map(r => r.steps[0].statusCode),[400,400]);
  const saved = await f.store.history(run.id);
  assert.ok(saved.tests.every(x => x.chain[0].assertions[0].decision.kind === "bulk"));
  assert.equal(saved.audits.length,2);
});

test("API F exact selection across pages, protected documentation, stale previews and pinned history",async t => {
  const {open,batch,store,w,config} = await sample(t,await upload("generation.yaml"));
  const editor = await open();
  const again = generate(w.specifications[0],config);
  assert.deepEqual(again.suite,batch.suite);
  assert.deepEqual(again.report.coverage,batch.report.coverage);
  const all = editor.view({}, {limit:100});
  const pending = editor.view({state:"unresolved"},{limit:100}).page;
  assert.ok(pending.length > 1);
  const [x,y] = pending;
  const {technique,field} = x.tags[0];
  const scope = {technique,field,endpoint:x.endpoint,method:x.method,search:x.endpoint};
  assert.ok(editor.view(scope).page.some(r => r.id === x.id));
  assert.equal(editor.view(scope,{collapsed:[x.method+" "+x.endpoint]}).visible,0);
  assert.equal(editor.view({},{limit:1,offset:1}).page[0].id,all.page[1].id);
  assert.throws(() => editor.view({},{limit:201}));
  await assert.rejects(editor.approval({state:"unresolved"}).approve(),/resolved/);
  const documented = all.page.find(r => r.source === "documented");
  assert.throws(() => editor.edit(documented.id,{checks:[{kind:"status",op:"eq",expected:400}]}),/documented/);
  const stale = editor.remove({});
  const rule = {scope:{ids:[x.id,y.id,documented.id],exclude:[y.id]},status:422};
  const plan = editor.expectations([rule,rule]);
  assert.deepEqual(plan.ids,[x.id]);
  assert.deepEqual(plan.protectedIds,[documented.id]);
  assert.deepEqual(plan.ids,editor.expectations([rule]).ids);
  assert.throws(() => editor.edit(documented.id,{checks:[]}),/explicit/);
  const applied = await plan.apply();
  await assert.rejects(stale.apply(),/Stale/);
  const edited = await open();
  assert.deepEqual(edited.expectations([{scope:{ids:[x.id]},status:400}]).conflicts,[x.id]);
  const pinned = await edited.approval({ids:[x.id,y.id]}).approve();
  assert.deepEqual(pinned.testIds,[x.id]);
  await assert.rejects(applied.undo(),/approved/);
  const approved = await open();
  assert.equal(approved.view({state:"approved"}).total,1);
  const old = approved.inspect(x.id);
  const request = {...old.requests[0],timeoutMs:2500};
  await approved.edit(x.id,{request}).apply();
  const changed = await open();
  assert.equal(changed.inspect(x.id).requests[0].timeoutMs,2500);
  assert.equal(changed.approval({ids:[x.id]}).unresolved,1);
  await changed.remove({ids:[x.id]}).apply();
  assert.equal((await open()).view().total,all.total-1);
  assert.deepEqual((await store.approved(pinned.id)).tests[0],old.test);
});

test("API F pairwise accounting separates incomplete, complete and non-pairwise modes",async t => {
  const {batch,w,config} = await sample(t,capacityFile(),{limit:6,techniques:["happy","happy-variance"]});
  const c = batch.report.coverage;
  assert.equal(c.operations.covered,1);
  assert.equal(c.truncated,true);
  assert.equal(batch.report.budget.incomplete,true);
  assert.ok(batch.report.budget.omittedTechniques.includes("POST /options happy-variance"));
  assert.equal(c.pairwise.total,375);
  assert.equal(c.pairwise.state,"incomplete");
  assert.ok(c.pairwise.covered < 375 && c.pairwise.missing.length);
  const complete = generate(w.specifications[0],{...config,limit:1000});
  assert.equal(complete.report.coverage.pairwise.state,"complete");
  assert.equal(complete.report.coverage.pairwise.covered,375);
});

test("API F cold open and scoped read measurements across catalogues",async t => {
  for (const [name,file,options] of [
    ["stock",await upload("stock.yaml"),{combinations:"representative"}],
    ["warehouse",await upload("generation.yaml"),{limit:1000}],
    ["capacity",capacityFile(),{limit:5000,techniques:["happy-variance"],combinations:"exhaustive"}],
  ]) {
    const {batch,open} = await sample(t,file,options);
    const start = performance.now();
    const editor = await open();
    const loaded = performance.now();
    const filtered = editor.view({method:"POST",search:"post"},{limit:50});
    const filterMs = performance.now()-loaded;
    assert.ok(filtered.total && filtered.page.length <= 50);
    if (name === "capacity") {
      assert.equal(filtered.total,5000);
      assert.equal(batch.report.coverage.pairwise.state,"not-requested");
    }
    console.log("Suite timings",JSON.stringify({name,rows:batch.suite.tests.length,generatePersistMs:batch.elapsedMs,
      openMs:Math.round(loaded-start),filterMs:+filterMs.toFixed(2),cores:cpus().length}));
  }
});
