import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createVisualStorage} from "../../dist/visual-storage.js";
import {orderedBlocks, visualGraph} from "../../dist/visual-graph.js";
import {compileVisual} from "../../dist/visual-compiler.js";
import {inspectGraph} from "../../demo/visual-graph.js";
import {websiteDirectory} from "../../dist/site-storage.js";

const suiteId = randomUUID(), page = "http://127.0.0.1:3203/", destination = page+"catalog";
const sources = {pages:[page,destination],flows:[]};
const verify = (i,fields) => ({key:"item-"+i,kind:"Verification",page,...fields});
const graph = {
  schemaVersion:1,suiteId,name:"Catalog",description:"Synthetic",page,
  blocks:[
    verify(4,{page:destination,assertion:"assert-url",expected:"/catalog"}),
    verify(2,{assertion:"assert-text",by:"css",locator:"#result",scope:"target",match:"exact",expected:"",empty:true}),
    {key:"item-3",kind:"Page transition",page,destination,mode:"navigate"},
    verify(1,{assertion:"assert-count",by:"role",role:"button",expected:"0"}),
    verify(5,{assertion:"assert-text",by:"id",locator:"name",scope:"target",match:"exact",expected:"  a  "}),
  ],
  links:["start","item-1","item-5","item-2","item-3","item-4"].map((from,i) =>
    ({from,to:["item-1","item-5","item-2","item-3","item-4","end"][i]})),
  expanded:[],closedVisits:["visit:item-1"],grouping:true,moved:[["item-4",{x:32.5,y:-2}]],
};
const input = {suiteId,graph};
const compile = g => compileVisual(g,sources,randomUUID(),1);

test("3D-T02/T11 edge order is authoritative, preserving zero, whitespace, empty and explicit navigation",async () => {
  const {definition} = await compile(visualGraph.parse(graph));
  assert.deepEqual(definition.steps.map(s => s.action.kind),["navigate","assert-count","assert-text","assert-text","navigate","assert-url"]);
  assert.deepEqual(definition.steps.slice(1,4).map(s=>s.action.expected),[0,"  a  ",""]);
  assert.equal(definition.steps[4].action.url,destination);
});

test("3D-T08/T09/T12 graph parity, invalid targets, removed pages, links and interaction review",async () => {
  for (const links of [[...graph.links,graph.links[0]], [{from:"item-1",to:"item-2"},{from:"item-2",to:"item-1"}],
    [{from:"start",to:"item-9"}],[{from:"start",to:"end"},{from:"start",to:"item-1"}],
    [{from:"item-1",to:"end"},{from:"item-2",to:"end"}]]) {
    assert.ok(inspectGraph(graph.blocks.map(b=>b.key),links).error);
    assert.throws(()=>orderedBlocks({...graph,links}));
  }
  await assert.rejects(compile({...graph,links:graph.links.slice(1)}),/Connect/);
  for (const edit of [{mode:"interaction"},{destination:page+"removed"}]) {
    const data = structuredClone(graph);
    Object.assign(data.blocks[2],edit);
    await assert.rejects(compile(data),/preceding|destination/);
  }
  for (const replacement of [{assertion:"assert-new-text",afterKey:"item-2",expected:"done"},
    {assertion:"assert-count",by:"id",locator:"target",expected:"-1"},
    {assertion:"assert-url",expected:"https://other.invalid/"},
    {assertion:"assert-text",by:"css",locator:"#result",match:"exact",scope:"target",expected:""}]) {
    const data = structuredClone(graph);
    data.blocks[3] = verify(1,replacement);
    await assert.rejects(compile(data));
  }
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),"visual-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store = createVisualStorage(root,async () => sources,async () => {});
  return {root,...store};
}

test("3D-T01/T05/T09 incomplete save, strict schema, stale updates, suite scope and safe deletion",async t => {
  const {handle,list} = await fixture(t);
  const incomplete = {...graph,links:[],blocks:[{key:"item-1",kind:"Action",page}]};
  const {record:r} = await handle("save",{suiteId,graph:incomplete});
  assert.equal(r.status,"Incomplete");
  const addr = {suiteId,testId:r.testId,stamp:r.stamp};
  assert.deepEqual((await handle("open",addr)).graph,incomplete);
  for (const bad of [{approved:true},{steps:[]},{schemaVersion:2},{blocks:[{kind:"Script",key:"item-1"}]},
      {name:"password=synthetic"},{page:"https://x:y@a.test/"}])
    await assert.rejects(handle("save",{suiteId,graph:{...graph,...bad}}));
  for (const bad of [{testId:"../test"},{testId:randomUUID()},{stamp:randomUUID()},{suiteId:randomUUID()},{definition:{}}])
    await assert.rejects(handle("save",{...addr,graph,...bad}));
  const {record:next} = await handle("save",{...addr,graph});
  await assert.rejects(handle("save",{...addr,graph}),/stale/);
  await assert.rejects(handle("delete",addr),/stale/);
  await handle("delete",{...addr,stamp:next.stamp});
  assert.deepEqual(await list(suiteId),[]);
});

test("graphical draft moves retain identity, check dependencies and cannot move signed lineage",async t=>{
  const root=await mkdtemp(join(tmpdir(),"visual-move-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const target=randomUUID(),other=randomUUID();
  const {handle,list,listDrafts}=createVisualStorage(root,async id=>id===other ?
    {pages:[page],flows:[]} : sources, async()=>{});
  const {record}=await handle("save",input);
  const {testId,stamp}=record;
  const move={suiteId,testId,stamp,destination:target};
  assert.equal((await listDrafts())[0].testId,testId);
  await assert.rejects(handle("move",{...move,stamp:randomUUID()}),/stale/);
  await assert.rejects(handle("move",{...move,destination:other}),/referenced pages/);
  await assert.rejects(handle("move",{...move,graph}));
  assert.deepEqual(await list(suiteId),[record]);
  const saved={...input,testId,stamp};
  const old=await handle("validate",saved);
  const moved=await handle("move",move);
  assert.equal(moved.record.testId,testId);
  assert.notEqual(moved.record.stamp,stamp);
  assert.deepEqual(moved.graph,{...graph,suiteId:target});
  assert.deepEqual(await list(suiteId),[]);
  assert.deepEqual(await list(target),[moved.record]);
  await assert.rejects(handle("approve",{...saved,ticket:old.ticket}),/stale/);
  const data={suiteId:target,testId,stamp:moved.record.stamp,graph:moved.graph};
  const {ticket}=await handle("validate",data);
  const approved=await handle("approve",{...data,ticket});
  assert.deepEqual(await listDrafts(),[]);
  const working=await handle("save",{suiteId:target,testId,graph:moved.graph,base:approved.record.fileId});
  await assert.rejects(handle("move",{suiteId:target,testId,stamp:working.record.stamp,destination:suiteId}),/original suite/);
  assert.equal((await handle("open",{suiteId:target,testId,fileId:approved.record.fileId})).record.version,1);
});

test("3D-T06/T10/T13 validation binds edits, retries and history, without implicit writes",async t => {
  const {handle,list,root} = await fixture(t);
  const validate = async data => (await handle("validate",data)).ticket;
  const token = await validate(input);
  assert.deepEqual(await list(suiteId),[]);
  await assert.rejects(handle("approve",{...input,graph:{...graph,description:"edited"},ticket:token}),/changed/);
  const ticket = await validate(input);
  const {record:r,definition:first} = await handle("approve",{...input,ticket});
  await assert.rejects(handle("approve",{...input,ticket}),/Validate/);
  const saved = join(websiteDirectory(root,page),r.fileId);
  const original = await readFile(saved,"utf8");
  const next = {suiteId,testId:r.testId,base:r.fileId,graph:{...graph,name:"Second"}};
  const earlier = await validate(next);
  const {record:d} = await handle("save",next);
  await assert.rejects(handle("approve",{...next,ticket:earlier}),/stale/);
  const edited = {...next,stamp:d.stamp};
  const {definition:second} = await handle("approve",{...edited,ticket:await validate(edited)});
  assert.equal(second.version,2);
  assert.equal(second.id,first.id);
  assert.equal(first.title,"Catalog");
  assert.equal(await readFile(saved,"utf8"),original);
  await assert.rejects(handle("save",edited),/stale/);
  assert.deepEqual((await list(suiteId)).map(r=>r.version).sort(),[1,2]);
});

test("3D-T13 failure before approval publication leaves the draft intact",async t => {
  const {handle,root,list} = await fixture(t);
  const {record} = await handle("save",input);
  const data = {...input,testId:record.testId,stamp:record.stamp};
  const {ticket} = await handle("validate",data);
  await mkdir(join(root,"sites"));
  await writeFile(websiteDirectory(root,page),"unavailable");
  await assert.rejects(handle("approve",{...data,ticket}));
  assert.deepEqual(await list(suiteId),[record]);
  assert.deepEqual((await handle("open",{testId:record.testId,stamp:record.stamp,suiteId})).graph,graph);
});

test("3D-T07/T08/T10 pins and authoritative targets are resolved again on approval",async t => {
  const {root} = await fixture(t);
  const target = {id:randomUUID(),type:"textbox",name:"Project",targetIdentity:"9".repeat(64)};
  const pinned = {page,revision:1,...target};
  const data = {suiteId,graph:{...graph,blocks:[verify(1,{assertion:"assert-visible",by:"saved",target:pinned})],
    links:[{from:"start",to:"item-1"},{from:"item-1",to:"end"}]}};
  const catalogue = {url:page,elementRevision:1,elements:[{...target,selector:"#project",actions:[]}]};
  const {handle,list} = createVisualStorage(root,async () => ({
    ...sources,targets:async ()=>catalogue, foreignPages:new Set([page+"foreign"]),
  }),async ()=>{});
  const {ticket,definition} = await handle("validate",data);
  assert.deepEqual(definition.steps[1].action.target,{by:"css",value:"#project"});
  catalogue.elementRevision++;
  await assert.rejects(handle("approve",{...data,ticket}),/changed/);
  assert.deepEqual(await list(suiteId),[]);
  catalogue.elements = [];
  await assert.rejects(handle("validate",data),/Reselect/);
  const {record} = await handle("save",data);
  assert.equal(record.status,"Incomplete");
  await assert.rejects(handle("save",{suiteId,graph:{...graph,page:page+"foreign"}}),/current suite/);
});

test("3D-T13 failed replacement cannot consume the prior approval or a saved working draft",async t => {
  const {handle,root,list} = await fixture(t);
  const {ticket} = await handle("validate",input);
  const {record} = await handle("approve",{...input,ticket});
  const file = join(websiteDirectory(root,page),record.fileId);
  const original = await readFile(file,"utf8");
  const edit = {testId:record.testId,base:record.fileId,suiteId,graph:{...graph,name:"Changed"}};
  const {record:working} = await handle("save",edit);
  const {mock} = t;
  const fs = (await import("node:fs/promises")).default;
  const {syncBuiltinESMExports} = await import("node:module");
  const fail = mock.method(fs,"rename",async () => { throw Error("synthetic write failure"); });
  syncBuiltinESMExports();
  try {
    const data = {...edit,stamp:working.stamp};
    const validated = await handle("validate",data);
    await assert.rejects(handle("approve",{...data,ticket:validated.ticket}),/synthetic write failure/);
    await assert.rejects(handle("save",{...data,graph:{...graph,name:"Another edit"}}),/synthetic write failure/);
  } finally {
    fail.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(file,"utf8"),original);
  assert.deepEqual(await list(suiteId),[working,record]);
});
