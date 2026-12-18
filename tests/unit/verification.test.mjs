import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {prepareVerification} from "../../dist/verification-plan.js";
import {createVerificationSessions,verificationVerdict} from "../../dist/verification-session.js";
import {parseTestDefinition} from "../../dist/schema.js";
import {compileVisual} from "../../dist/visual-compiler.js";

const page="http://127.0.0.1:3204/";
const sample=JSON.parse(await readFile("examples/add-task.json","utf8"));
const source={definition:sample,baseURL:page};
const scope={kind:"through",target:"add"};
const catalogue={pages:[page],recall:async()=>({elements:[]}),targets:async()=>({elements:[]})};
const sources={graphical:async()=>catalogue};
const prepare=(data,s=scope)=>prepareVerification(data,s,sources);

test("G6-T04–07 valid working prefix tolerates an unfinished suffix, approval remains strict",async()=>{
  const data=structuredClone(source);
  data.definition.steps.splice(4,100,{id:"unfinished"});
  const {plan,prepared}=await prepare(data);
  assert.deepEqual(plan.outside,["unfinished"]);
  assert.equal(plan.targetId,"add");
  assert.equal(prepared.definition.steps.length,4);
  await assert.rejects(prepare(data,{kind:"entire"}));
  await assert.rejects(prepare(data,{kind:"step",target:"add"}),/Isolation/);
  await assert.rejects(prepare(data,{kind:"through",target:"missing"}));
  await assert.rejects(prepare(data,{kind:"flow",target:"add"}));
  await assert.rejects(prepare(data,{kind:"entire",target:"open"}));
  const first=await prepare(data,{kind:"step",target:"open"});
  assert.throws(()=>parseTestDefinition(first.prepared.definition));
  data.definition.steps[4].id="open";
  await assert.rejects(prepare(data),/unique/);
});

test("G6-T04,11,21–22 prefix stops at IF, full approval still needs assertions and presentation is ignored",async()=>{
  const graph={schemaVersion:2,page,grouping:false,moved:[],expanded:[],closedVisits:[],name:"Review",description:"",
    suiteId:randomUUID(),blocks:[
      {key:"item-1",kind:"IF",page,join:"item-2",condition:{op:"AND",children:[{type:"URL matches",expected:"/"}]},timeoutMs:0},
      {key:"item-2",kind:"Join"},{key:"item-3",kind:"Verification"}],
    links:[{from:"start",to:"item-1"},{from:"item-1",arm:"FALSE",to:"item-2"},
      {from:"item-1",arm:"TRUE",to:"item-2"},{from:"item-2",to:"item-3"},{from:"item-3",to:"end"}]};
  const prefix=async()=> (await prepare({graph},{kind:"through",target:"item-1"})).plan;
  const before=await prefix();
  assert.deepEqual(before.rows.map(r=>r.id),["start","item-1"]);
  await assert.rejects(prepare({graph},{kind:"entire"}));
  graph.moved=[["item-1",{x:7,y:10}]];
  graph.expanded=["item-1"];
  assert.equal((await prefix()).snapshot,before.snapshot);
  graph.blocks[0].timeoutMs=3000;
  const changed=await prefix();
  assert.notEqual(changed.snapshot,before.snapshot);
  graph.blocks[0].condition.children[0].expected="/other";
  assert.notEqual((await prefix()).snapshot,changed.snapshot);
  graph.blocks.pop();
  graph.links.splice(3,2,{from:"item-2",to:"end"});
  await assert.rejects(compileVisual(graph,catalogue,"demo",1),/assertion/);
  await assert.rejects(prepare({graph},{kind:"step",target:"item-2"}));
});

test("G6-T20,25 single-use confirmation binds exact draft, scope, session and expiry",async()=>{
  let now=1,acquired=0;
  const workspace=createVerificationSessions(sources,undefined,()=>{acquired++;throw Error("unexpected browser");},()=>now);
  const {handle}=workspace,session=randomUUID();
  const body={session,source,scope},review=async()=>({...body,receipt:(await handle("plan",body)).receipt,confirm:true});
  try {
    const first=await review();
    await assert.rejects(handle("start",{...first,session:randomUUID()}));
    await assert.rejects(handle("start",{...first,confirm:undefined}));
    await assert.rejects(handle("start",first));
    await assert.rejects(handle("start",{...await review(),scope:{kind:"entire"}}),/changed/);
    const changed=structuredClone(source);
    changed.definition.steps[1].action.expected="1 task";
    await assert.rejects(handle("start",{...await review(),source:changed}),/changed/);
    const late=await review();
    now+=120001;
    await assert.rejects(handle("start",late));
    now+=3600000;
    assert.ok((await handle("list",{session})).expired);
    assert.equal(acquired,0);
  } finally {workspace.close();}
});

test("G6-T27 invalid navigation, credentials and unsupported formats fail before execution",async()=>{
  for (const change of [
    d=>d.steps[0].action.url="https://outside.invalid/",
    d=>d.steps[2].action.target.value="Password",
    d=>d.steps[2].action.value="REPLACE_WITH_YOUR_USERNAME",
    d=>d.steps[2].action.target.value="Username",
    d=>d.schemaVersion=2,
    d=>d.steps.push(...Array(100).fill({id:"extra"}))
  ]) {
    const data=structuredClone(source);
    change(data.definition);
    await assert.rejects(prepare(data));
  }
  await assert.rejects(prepare({...source,baseURL:"file:///tmp/"}));
});

test("G6-T12,14,16,31 reachability never overrides cancellation, failure or missing evidence",()=>{
  const plan={targetId:"target",rows:[{id:"target"}]};
  const verdict=(state,status="passed",extra={})=>verificationVerdict(plan,[{id:"target",state}],{status,evidenceErrors:[],...extra});
  assert.equal(verdict("not taken"),"target not reached");
  assert.equal(verdict("unknown","execution-error"),"execution error");
  for (const [state,expected] of [["assertion-failed","prerequisite failed"],["ERROR","execution error"]])
    assert.equal(verificationVerdict(plan,[{id:"earlier",state},{id:"target",state:"skipped"}],
      {status:"execution-error",evidenceErrors:[]}),expected);
  assert.equal(verdict("pending"),"incomplete");
  assert.equal(verdict("passed","passed",{evidenceErrors:["cleanup"]}),"execution error");
  assert.equal(verdict("passed","passed",{cancelled:true}),"cancelled");
});
