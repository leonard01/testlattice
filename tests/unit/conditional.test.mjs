import {test} from "node:test";
import assert from "node:assert/strict";
import {branchPlan,conditionProblem} from "../../demo/conditional-graph.js";
import {evaluateCondition,matchesCondition,reach} from "../../dist/conditional-evaluation.js";
import {compileVisual} from "../../dist/visual-compiler.js";
import {visualGraph} from "../../dist/visual-graph.js";
import {parseTestDefinition} from "../../dist/schema.js";

const page="http://127.0.0.1:3204/", url={type:"URL matches",expected:"/"};
const and=(...children)=>({op:"AND",children}), or=(...children)=>({op:"OR",children});
const gate=(tree,timeoutMs=0)=>({tree,page,timeoutMs,id:"item-1",probes:[]});
const sample=(tree,values)=>evaluateCondition(gate(tree),async()=>values.shift());
const yes={type:"exists"};

test("G5-T05 exact observations preserve whitespace, empty strings and zero",()=>{
  for (const [type,expected,good,bad] of [
    ["text equals"," a "," a ","a"],["text contains"," b","a b","ab"],["text excludes","xx","x","xxx"],
    ["input value","",""," "],["URL matches","/",page,page+"other"],
    ...["visible","exists","enabled","checked"].map(t=>[t,undefined,true,false]),
    ...["not visible","not exists","disabled","unchecked"].map(t=>[t,undefined,false,true])
  ]) {
    assert.equal(matchesCondition({type,expected},good,page),true,type);
    assert.equal(matchesCondition({type,expected},bad,page),false,type);
  }
  for (const [compare,n,good,bad] of [["=",0,0,1],["!=",1,0,1],["<",1,0,1],["<=",1,1,2],[">",0,1,0],[">=",1,1,0]]) {
    const leaf={type:"count",expected:String(n),compare};
    assert.ok(matchesCondition(leaf,good,page));
    assert.ok(!matchesCondition(leaf,bad,page));
  }
});

test("G5-T06–09 all truth tables, compound precedence and explicit short circuit",async()=>{
  for (const a of [true,false]) for (const b of [true,false]) {
    const both=await sample(and(yes,yes),[a,b]), either=await sample(or(yes,yes),[a,b]);
    assert.equal(both.outcome,a&&b?"TRUE":"FALSE");
    assert.equal(either.outcome,a||b?"TRUE":"FALSE");
    assert.equal(both.leaves[1].outcome==="not evaluated",!a);
    assert.equal(either.leaves[1].outcome==="not evaluated",a);
  }
  const nested=await sample(and(or(yes,and(yes,yes)),yes),[false,true,false,true]);
  assert.equal(nested.outcome,"FALSE");
  assert.deepEqual(nested.leaves.map(l=>l.outcome),["FALSE","TRUE","FALSE","not evaluated"]);
});

test("G5-T10–11,24 one deadline, immediate, incomplete, technical error and cancellation",async()=>{
  let calls=0;
  const tree=and(yes,yes);
  const immediate=await evaluateCondition(gate(tree),async()=>{calls++;return false;});
  assert.equal(immediate.outcome,"FALSE");
  assert.equal(calls,1);
  const slow=async()=>{await new Promise(done=>setTimeout(done,65));return true;};
  assert.equal((await evaluateCondition(gate(tree,100),slow)).outcome,"ERROR");
  const valid=await evaluateCondition(gate(tree,120),async()=>false);
  assert.equal(valid.outcome,"FALSE");
  assert.ok(valid.durationMs>=119);
  const broken=await evaluateCondition(gate(tree),async()=>{throw Error("untrusted DOM text");});
  assert.equal(broken.outcome,"ERROR");
  assert.equal(broken.leaves[1].outcome,"not evaluated");
  assert.ok(!JSON.stringify(broken).includes("untrusted"));
  const controller=new AbortController();
  const pending=evaluateCondition(gate(tree,10000),async()=>false,controller.signal);
  setTimeout(()=>controller.abort(),10);
  await assert.rejects(pending,{name:"AbortError"});
});

function program(depth,sequential=false) {
  const blocks=[],links=[];
  let serial=0;
  function fork(edge,n) {
    const key="item-"+ ++serial,join="item-"+ ++serial;
    blocks.push({key,kind:"IF",page,join,condition:and(url),timeoutMs:0},{key:join,kind:"Join"});
    links.push({...edge,to:key},{from:key,arm:"FALSE",to:join});
    const left={from:key,arm:"TRUE"};
    links.push({...(n>1 && !sequential?fork(left,n-1):left),to:join});
    return n>1 && sequential ? fork({from:join},n-1) : {from:join};
  }
  const last=fork({from:"start"},depth);
  links.push({...last,to:"item-500"},{from:"item-500",to:"end"});
  blocks.push({key:"item-500",kind:"Verification",assertion:"assert-url",page,expected:"/"});
  return {schemaVersion:2,blocks,links,page,grouping:false,moved:[],expanded:[],closedVisits:[],name:"Review",description:"",
    suiteId:"6b314222-4803-4fdc-9f1f-84502e34cf22"};
}
const compile=g=>compileVisual(visualGraph.parse(g),{pages:[page,page+"other"],targets:async()=>({elements:[]}),
  recall:async()=>({elements:[]})},"test",1);

test("G5-T18–21 validate arms, convergence, structure, limits and non-exponential sequential IFs",async()=>{
  const g=program(3);
  assert.ok(branchPlan(g.blocks,g.links).complete);
  assert.equal((await compile(program(80,true))).definition.steps.length,2);
  await assert.rejects(compile(program(4)),/three nested/);
  const cycle=program(1);
  cycle.links.push({from:"item-88",to:"item-88"});
  cycle.blocks.push({key:"item-88",kind:"Action"});
  await assert.rejects(compile(cycle),/Unreachable/);
  const bad=program(1);
  bad.links[1].arm="TRUE";
  await assert.rejects(compile(bad),/FALSE/);
  const empty=program(1);
  empty.links.find(e=>e.arm==="TRUE").to="item-500";
  empty.links.find(e=>e.from==="item-500").to="item-2";
  empty.links.find(e=>e.from==="item-2").to="end";
  await assert.rejects(compile(empty),/assertion/);
  empty.blocks[2]={key:"item-500",kind:"Page transition",page,mode:"navigate",destination:page+"other"};
  await assert.rejects(compile(empty),/same reviewed page/);
  g.blocks[0].condition=and(and(and(and(url))));
  assert.ok(!visualGraph.safeParse(g).success);
  g.blocks[0].condition=or(and(...Array(6).fill(url)),and(...Array(5).fill(url)));
  await assert.rejects(compile(g),/ten observations/);
  for (const timeoutMs of [0,1000,3000,5000,10000]) assert.equal(conditionProblem({page,timeoutMs,condition:and(url)}),"");
  assert.ok(conditionProblem({page,timeoutMs:1000,condition:and()}));
  assert.ok(!visualGraph.safeParse({...program(1),schemaVersion:1}).success);
  assert.throws(()=>parseTestDefinition({...program(1),steps:[]}));
});

test("G5-T26 an unresolved choice never proves its alternative was taken",()=>{
  const scope=[{id:"a",arm:"TRUE"},{id:"b",arm:"FALSE"}];
  assert.equal(reach(scope,[{id:"a",outcome:"ERROR"}]),"unknown");
  assert.equal(reach(scope,[{id:"a",outcome:"FALSE"}]),"not taken");
  assert.equal(reach(scope,[{id:"a",outcome:"TRUE"}]),"unknown");
});
