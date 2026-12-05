// Offline diagnostic: compare the actual production inspection payload
// across the combined and focused synthetic fixtures. No model requests.
import {createCapabilityServer} from "./capability-site.mjs";
import {inspectApplication} from "../dist/inspect.js";
import {chromium} from "playwright";
import assert from "node:assert/strict";
const server=createCapabilityServer();
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
const base="http://127.0.0.1:"+server.address().port;
let browser;
try{
 browser=await chromium.launch();
 const rows=[];
 const checks=[
  {id:"combined",path:"/"},
  {id:"locator",path:"/focused?module=locator",expectedControl:"Save record"},
  {id:"form",path:"/focused?module=form",expectedControl:"Subscribe"},
  {id:"scope",path:"/focused?module=scope",expectedControl:"Archive"},
  {id:"ambiguity",path:"/focused?module=ambiguity",expectedControl:"Duplicate action"},
  {id:"dynamic",path:"/focused?module=dynamic",expectedControl:"Reveal delayed control"},
  {id:"assertion",path:"/focused?module=assertion",expectedControl:"Search products"},
  {id:"workflow",path:"/focused?module=workflow",expectedControl:"Add task"},
  {id:"navigation",path:"/focused?module=navigation"},
  {id:"native",path:"/native",expectedControl:"Native single selection"},
  {id:"widgets",path:"/widgets",expectedControl:"Choose plan"}
 ];
 for(const c of checks){
  const snapshot=await inspectApplication(base+c.path,browser);
  assert.equal(snapshot.inspection?.mainDocumentStatus,200,c.id);
  assert.equal(snapshot.inspection?.pageErrors,0,c.id);
  if(c.expectedControl)assert.ok(snapshot.controls.some(x=>x.name===c.expectedControl),c.id+" must expose "+c.expectedControl);
  // Independent fixture requirements: check actual labels/values and scoped
  // identity, not merely presence of a control with a plausible name.
  if(c.id==="navigation"||c.id==="combined"){
    assert.ok(snapshot.controls.some(x=>x.kind==="link"&&x.name==="Open details page"),"link evidence missing");
  }
  if(c.id==="form"||c.id==="combined"){
    const select=snapshot.controls.find(x=>x.kind==="select"&&x.name==="Region");
    assert.deepEqual(select?.options,[{label:"Choose region",value:""},{label:"North",value:"north"},{label:"South",value:"south"}]);
    assert.equal(snapshot.controls.find(x=>x.name==="Full name")?.label,"Full name");
    const keyStatus=snapshot.controls.find(x=>x.kind==="status"&&x.currentText==="No key pressed");
    assert.equal(keyStatus?.name,"","mutable keyboard status text must not become a name");
  }
  if(c.id==="scope"||c.id==="combined"){
    for(const [name,role,anchor] of [["Archive","listitem","Project Beta"],["Bookmark","article","Article Beta"],["Inspect","row","Order Beta"],["Activate","group","Group Beta"]]){
      assert.ok(snapshot.controls.some(x=>x.name===name&&x.container?.role===role&&x.container.texts.includes(anchor)),name+" missing container "+anchor);
    }
  }
  if(c.id==="assertion"||c.id==="combined"){
    assert.ok(snapshot.sampleText.includes("Order confirmed"));
    assert.ok(snapshot.sampleText.includes("Order confirmed successfully"));
    assert.ok(!snapshot.sampleText.includes("Hidden confirmation"));
  }
  if(c.id==="locator"||c.id==="combined"){
    assert.ok(snapshot.sampleText.includes("Reference text"));
    assert.equal(snapshot.controls.find(x=>x.kind==="status"&&x.name==="Save result")?.currentText,"Not saved");
  }
  if(c.id==="native"){
    const select=snapshot.controls.find(x=>x.kind==="select"&&x.name==="Native single selection");
    assert.equal(select?.label,"Native single selection");
    assert.deepEqual(select?.options,[{label:"Red",value:"r"},{label:"Green",value:"g"},{label:"Blue unavailable",value:"b",disabled:true}]);
  }
  if(c.id==="widgets"){
    assert.ok(snapshot.controls.some(x=>x.kind==="tooltip"&&x.name==="Use synthetic data only"&&x.hidden));
    assert.ok(snapshot.controls.some(x=>x.kind==="option"&&x.name==="Professional"&&x.hidden));
    assert.equal(snapshot.controls.find(x=>x.currentText==="Selected plan: Basic")?.name,"");
  }
  // Bounded summaries of synthetic data only. Do not use with external sites.
  rows.push({module:c.id,controls:snapshot.controls.length,headings:snapshot.headings.length,
   statusText:snapshot.statusText.length,sampleText:snapshot.sampleText.length,
   jsonBytes:Buffer.byteLength(JSON.stringify(snapshot)),
   controlKinds:[...new Set(snapshot.controls.map(x=>x.kind))].sort(),
   linkPresent:snapshot.controls.some(x=>x.kind==="link"&&x.name==="Open details page"),
   region:snapshot.controls.find(x=>x.name==="Region")??null,
   containsProjectBeta:JSON.stringify(snapshot).includes("Project Beta"),
   containsOrderConfirmed:JSON.stringify(snapshot).includes("Order confirmed"),
   containsReferenceText:JSON.stringify(snapshot).includes("Reference text")
  });
 }
 console.log("Capability inspection diagnostic:");
 console.log(JSON.stringify(rows,null,2));
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
