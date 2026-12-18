import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {createVisualStorage} from "../../dist/visual-storage.js";
import {reviewVisual} from "../../dist/visual-review.js";
import {visualGraph} from "../../dist/visual-graph.js";
import {sensitiveDraft} from "../../demo/visual-model.js";

const page = "http://127.0.0.1:3203/", suiteId = randomUUID();
const sources = {pages:[page,page+"catalog"],flows:[]};
const base = count => {
  const blocks = Array.from({length:count},(_,i)=>({key:"item-"+(i+1),page,kind:"Verification",assertion:"assert-url",expected:"/"}));
  return {schemaVersion:1,suiteId,name:"Inspect",description:"",page,blocks,grouping:false,expanded:[],closedVisits:[],moved:[],
    links:[...blocks.map((b,i)=>({from:blocks[i-1]?.key ?? "start",to:b.key})),{from:blocks.at(-1).key,to:"end"}]};
};
async function store(t) {
  const root = await mkdtemp(join(tmpdir(),"visual-review-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return createVisualStorage(root,async ()=>sources,async ()=>{});
}

test("3E-T01 aggregate independent errors, exact edge identity and severity",async t=>{
  const {handle} = await store(t), graph = base(4);
  graph.blocks[0].expected = "";
  graph.blocks[1] = {kind:"Action",key:"item-2",page};
  graph.blocks[2] = {kind:"Verification",key:"item-3",page,assertion:"assert-visible",by:"xpath",locator:"//main"};
  graph.blocks[3].page = page+"catalog";
  await assert.rejects(handle("validate",{suiteId,graph}),e=>{
    assert.deepEqual(e.issues.map(i=>i.severity),["error","error","warning","error","info"]);
    assert.deepEqual(e.issues.find(i=>i.code==="page.continuity").edge,{from:"item-3",to:"item-4"});
    assert.deepEqual(e.issues.slice(0,2).map(i=>i.node),["item-1","item-2"]);
    return true;
  });
  graph.links.pop();
  await assert.rejects(handle("validate",{suiteId,graph}),e=>e.issues.some(i=>i.code==="path.outgoing" && i.node==="item-4"));
  graph.links.push(graph.links[0]);
  await assert.rejects(handle("validate",{suiteId,graph}),e=>e.issues[0].code==="path.invalid");
});

test("3E-T03 review acknowledgement is mandatory and ticket specific, expiring and single use",async t=>{
  const {handle} = await store(t), graph = base(1);
  graph.blocks[0] = {key:"item-1",page,kind:"Verification",assertion:"assert-count",by:"xpath",locator:"//aside",expected:"0"};
  const input = {suiteId,graph}, check = () => handle("validate",input);
  const {ticket,review} = await check();
  assert.ok(review);
  await assert.rejects(handle("approve",{...input,ticket}),/acknowledge/);
  await assert.rejects(handle("approve",{...input,ticket,review}),/Validate again/);
  const another = await check();
  await assert.rejects(handle("approve",{...input,ticket:another.ticket,review}),/acknowledge/);
  const expired = await check(), now = Date.now();
  const clock = t.mock.method(Date,"now",()=>now+601000);
  try {
    await assert.rejects(handle("approve",{...input,ticket:expired.ticket,review:expired.review}),/Validate again/);
  } finally { clock.mock.restore(); }
  const valid = await check();
  await assert.rejects(handle("approve",{...input,ticket:valid.ticket,review:valid.review,validated:true}),/Invalid/);
  const result = await handle("approve",{...input,ticket:valid.ticket,review:valid.review});
  assert.equal(result.definition.steps[1].action.expected,0);
});

test("3E-T08 draft and approval boundaries remain independent",async t=>{
  const {handle} = await store(t);
  assert.equal((await handle("validate",{suiteId,graph:base(99)})).definition.steps.length,100);
  for(const count of [100,250,500]) {
    const graph = base(count);
    await assert.rejects(handle("validate",{suiteId,graph}),e=>e.issues.some(i=>i.code==="definition.capacity"));
    const {record:r} = await handle("save",{suiteId,graph});
    assert.equal(r.status,"Incomplete");
    assert.deepEqual((await handle("open",{suiteId,testId:r.testId,stamp:r.stamp})).graph,graph);
  }
  assert.equal(visualGraph.safeParse(base(501)).success,false);
});

test("3E-T10 sensitive labels, bearer values, credentials and session data are excluded",()=>{
  for(const description of ["password=synthetic","Authorization: Bearer synthetic","api_key: synthetic",
    "https://tester:synthetic@invalid.example/","sessionid=synthetic","REPLACE_WITH_YOUR_PASSWORD",
    JSON.stringify({password:"synthetic"}),"session_id=synthetic","session-id: synthetic","Basic c3ludGhldGlj"]) {
    const data = {...base(1),description};
    assert.ok(sensitiveDraft(data));
    assert.equal(visualGraph.safeParse(data).success,false);
  }
  const graph = base(1);
  graph.blocks[0] = {key:"item-1",kind:"Action",action:"fill",description:"One-time password",value:"synthetic",page};
  assert.ok(sensitiveDraft(graph));
  assert.equal(visualGraph.safeParse({...base(1),cookies:[]}).success,false);
});

test("3E-T01/T11 no derived page mismatch for an unavailable pin or unknown exit",async ()=>{
  const graph = base(3);
  graph.blocks[1] = {key:"item-2",kind:"Reusable flow",reference:{id:randomUUID(),url:page,name:"Missing"}};
  graph.blocks[2].page = page+"catalog";
  await assert.rejects(reviewVisual(graph,sources,randomUUID(),1),e=>{
    assert.deepEqual(e.issues.filter(i=>i.severity==="error").map(i=>i.code),["source.unavailable"]);
    return true;
  });
});
