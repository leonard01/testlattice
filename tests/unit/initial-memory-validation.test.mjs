import {test} from "node:test";
import assert from "node:assert/strict";
import {filterInitialMemoryHints} from "../../dist/initial-memory-validation.js";
import {memoryTraceEntry} from "../../dist/generation-memory-trace.js";
const url="https://fixture.test/account",requirements="Click Open settings. Click Manage notifications.";
const initial={kind:"button",name:"Open settings"};
const controlHint=JSON.stringify({operation:"click",target:{by:"role",role:"button",name:"Open settings"},successfulRuns:1});
const laterHint=JSON.stringify({operation:"click",target:{by:"role",role:"button",name:"Manage notifications"},successfulRuns:1});
const guided=JSON.stringify({control:"Open settings",observedKind:"button",context:"historical entry state",provenance:"tester-approved-name"});
const transition=JSON.stringify({control:"Manage notifications",observedKind:"link",context:"historical observed subsequent state",previousControl:"Open settings",previousInteraction:"observed successful button click",provenance:"successful-run-observation"});
const context=(hints,kinds)=>({hints,trace:hints.map((h,i)=>memoryTraceEntry(kinds[i],h,[]))});
const control=context([controlHint,laterHint],["control","control"]),state=context([guided,transition],["guided-discovery","execution-transition"]);
const run=(controls,text=requirements,snapshotURL=url)=>filterInitialMemoryHints({url:snapshotURL,controls},url,text,control,state);
test("current first-click conflicts withhold stale hints and dependent paths without changing stored candidates",()=>{
 for(const controls of [[],[{...initial,kind:"checkbox"}],[{...initial,disabled:true}],[{...initial,hidden:true}],[initial,initial]]){
  const r=run(controls);
  assert.deepEqual(r.control.hints,[laterHint]);
  assert.deepEqual(r.control.trace,[control.trace[1]]);
  assert.deepEqual(r.state.hints,[]);
  assert.deepEqual(r.state.trace,[]);
  assert.equal(r.withheld,3);
 }
 assert.equal(control.hints.length,2);
 assert.equal(state.hints.length,2);
});
test("valid entry controls and data-only changes preserve hints; unknown later state is not treated as obsolete",()=>{
 const r=run([{...initial,currentText:"Changed"}]);
 assert.deepEqual(r.control,control);assert.deepEqual(r.state,state);assert.equal(r.withheld,0);
 assert.deepEqual(run([],"Verify the result.").control,control);
 assert.equal(run([initial],requirements,url+"/redirect").withheld,4);
});

test("first-click validation recognizes supported clause separators and Unicode names",()=>{
 for(const text of ["Click Open settings. Click Manage notifications.","Click Open settings, then click Manage notifications.","Click Open settings\nClick Manage notifications.","Click Open settings\r\nClick Manage notifications."]){
  assert.equal(run([],text).withheld,3,text);
  assert.equal(run([initial],text).withheld,0,text);
 }
 const unicode="Ouvrir paramètres";
 const h=JSON.stringify({operation:"click",target:{by:"role",role:"button",name:unicode},successfulRuns:1});
 const selected=filterInitialMemoryHints({url,controls:[]},url,"Click "+unicode+".",context([h],["control"]),context([],[]));
 assert.equal(selected.withheld,1);
});
