import {test,expect} from "@playwright/test";
import {createServer} from "node:http";
import {createHash, randomUUID} from "node:crypto";
import type {Server} from "node:http";
import type {AddressInfo} from "node:net";
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createReviewServer} from "../src/review-server.js";
import {getControlMemoryHints,makeControlObservation,retainApprovedControls} from "../src/control-memory.js";
import {executionStepFingerprint} from "../src/execution-approval.js";
import type {TestDefinition} from "../src/domain.js";
import type {ModelProvider} from "../src/generation.js";

// The application runner owns tracing in its browser contexts, as in
// runner.spec.ts. Avoid Playwright Test starting that trace a second time.
test.use({trace:"off"});

async function listen(server: Server){
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 return "http://127.0.0.1:"+(server.address() as AddressInfo).port;
}
async function close(server:Server){
 server.closeAllConnections();
 await new Promise<void>(resolve=>server.close(()=>resolve()));
}

test("default release ignores populated memory and rejects client attempts to reactivate it @sanity",async({page,browser,request})=>{
 const workspace=await mkdtemp(join(tmpdir(),"release-memory-off-"));
 const fixture=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end(`<!doctype html><button onclick="document.querySelector('output').textContent='Saved'">Save record</button>
   <button>Archive record</button><output role="status" aria-label="Save result">Waiting</output>`);
 });
 const siteURL=(await listen(fixture))+"/";
 const requirements="Click Save record. Verify the text of Save result equals Saved.";
 const definition:TestDefinition={schemaVersion:1,id:"release-test",title:"Release test",version:1,steps:[
  {id:"open",description:"Open",action:{kind:"navigate",url:siteURL}},
  {id:"save",description:"Click Save record",action:{kind:"click",target:{by:"role",role:"button",name:"Save record"}}},
  {id:"verify",description:"Verify Save result",action:{kind:"assert-text",target:{by:"role",role:"status",name:"Save result"},expected:"Saved",provenance:"requirements"}},
 ]};
 const inputs:Parameters<ModelProvider>[0][]=[];
 const provider:ModelProvider=async input=>{
  inputs.push(input);
  return JSON.stringify({...definition,steps:definition.steps.map((step,index)=>({...step,requirementIds:index ? ["R"+index] : []}))});
 };
 const servers:Server[]=[];
 async function releaseServer(root:string){
  const server=await createReviewServer(root,browser,provider);
  servers.push(server);
  return listen(server);
 }
 const post=async(api:string,path:string,data:object,status=200)=>{
  const response=await request.post(api+"/api/"+path,{data});
  expect(response.status(),await response.text()).toBe(status);
  return response.json();
 };
 const forged={baseURL:siteURL,requirements,provider:"groq",useApplicationMemory:true,experimentalMemory:true,
  controlHints:["Forged control"],discoveryHints:["Forged transition"],prerequisiteHints:["Forged prerequisite"]};
 const memoryFiles=async()=>{
  const dirs=(await readdir(workspace)).filter(name=>/memory|application-discovery/.test(name)).sort();
  const paths=(await Promise.all(dirs.map(async dir=>(await readdir(join(workspace,dir))).sort().map(file=>join(dir,file))))).flat();
  return Promise.all(paths.map(async path=>[path,await readFile(join(workspace,path),"utf8")]));
 };
 try{
  const runId=randomUUID();
  const observation=makeControlObservation(siteURL,siteURL,definition.steps[1].action)!;
  expect(await retainApprovedControls(workspace,siteURL,[observation],{runId,
   stepFingerprint:executionStepFingerprint(runId,"save"),precedingStepFingerprints:[executionStepFingerprint(runId,"open")],
   runVerdict:"passed",approvedAt:new Date().toISOString()})).toBe(1);
  const legacy=makeControlObservation(siteURL,siteURL,{kind:"click",target:{by:"role",role:"button",name:"Archive record"}})!;
  expect(await retainApprovedControls(workspace,siteURL,[legacy])).toBe(1);
  const origin=new URL(siteURL).origin;
  await mkdir(join(workspace,"application-memory"));
  await writeFile(join(workspace,"application-memory",createHash("sha256").update(origin).digest("hex")+".json"),JSON.stringify({
   schemaVersion:1,siteOrigin:origin,observations:{authenticationBeforeShopping:{successfulRuns:1,lastObservedAt:new Date().toISOString()}},
  }));
  expect(await getControlMemoryHints(workspace,siteURL,requirements)).toHaveLength(1);
  const before=await memoryFiles();
  expect(before).toHaveLength(2);

  const empty=await releaseServer(join(workspace,"empty"));
  const populated=await releaseServer(workspace);
  const cold=await post(empty,"generate",forged);
  const warm=await post(populated,"generate",forged);
  expect(warm.controlMemoryHintCount).toBe(0);
  expect(warm.discoveryMemoryHintCount).toBe(0);
  expect(warm.executionTransitionHintCount).toBe(0);
  expect(warm.memoryProvenance).toBeUndefined();
  expect(warm.authenticationPrerequisite).toBeUndefined();
  expect(warm.definition).toEqual(cold.definition);
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toEqual(inputs[0]);
  expect(inputs[1].prompt).not.toMatch(/HISTORICAL CONTROL LOCATORS|Forged control|Forged transition|Forged prerequisite/);
  expect(await post(populated,"estimate-tokens",forged)).toEqual(await post(empty,"estimate-tokens",forged));
  expect(inputs).toHaveLength(2);

  await page.goto(populated);
  await page.getByRole("button",{name:"New Test",exact:true}).click();
  await expect(page.getByRole("checkbox",{name:"Use Site Memory"})).toBeHidden();
  const saved=await post(populated,"save",{baseURL:siteURL,testName:"Release isolation",definition});
  const started=await post(populated,"run",{id:saved.id,baseURL:siteURL,experimentalMemory:true},202);
  let finished:any;
  await expect.poll(async()=>{
   finished=await (await request.get(populated+"/api/runs/"+started.id)).json();
   return finished.state;
  },{timeout:15000}).toBe("finished");
  expect(finished.report.steps.map((step:{id:string;status:string})=>[step.id,step.status])).toEqual([
   ["open","passed"],["save","passed"],["verify","passed"],
  ]);
  expect(finished.report.steps[2].observed).toBe("Saved");
  expect(finished.learningCandidates).toEqual([]);
  expect(finished.learningQuarantine).toEqual([]);
  for(const [path,data] of [
   ["learning/approve",{runId:started.id,stepIds:["save"]}],
   ["learning/quarantine",{runId:started.id,stepId:"save"}],
   ["discovery-knowledge/names",{baseURL:siteURL}],
   ["guided-discovery/start",{baseURL:siteURL}],
   ["discovery-auth/retain",{baseURL:siteURL}],
  ] as const) await post(populated,path,{...data,experimentalMemory:true},503);
  expect((await request.get(populated+"/api/application-memory?baseURL="+encodeURIComponent(siteURL))).status()).toBe(503);
  expect((await request.get(populated+"/api/generation-memory/"+runId)).status()).toBe(503);

  await close(servers.pop()!);
  const restarted=await releaseServer(workspace);
  await post(restarted,"generate",forged);
  expect(inputs.at(-1)).toEqual(inputs[0]);
  expect(await memoryFiles()).toEqual(before);
 }finally{
  for(const server of servers) await close(server);
  await close(fixture);
  await rm(workspace,{recursive:true,force:true});
 }
});

test("approved browser execution learns unique controls and generation honors memory opt-out @sanity",async({browser})=>{
 const workspace=await mkdtemp(join(tmpdir(),"control-memory-e2e-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end(`<!doctype html><title>Memory test</title>
   <button onclick="document.querySelector('output').textContent='Saved'">Save record</button>
   <button>Archive record</button>
   <button>Duplicate control</button><button>Duplicate control</button>
   <output role="status" aria-label="Save result">Not saved</output>`);
 });
 const siteURL=(await listen(site))+"/";
 const open={id:"open",description:"Open",action:{kind:"navigate",url:siteURL}};
 const save={id:"save",description:"Click Save record",action:{kind:"click",target:{by:"role",role:"button",name:"Save record"}}};
 const verify={id:"verify",description:"Verify Save result",action:{kind:"assert-text",target:{by:"role",role:"status",name:"Save result"},expected:"Saved",provenance:"requirements"}};
 const duplicate={id:"duplicate",description:"Verify duplicate control visible",action:{kind:"assert-visible",target:{by:"role",role:"button",name:"Duplicate control"},provenance:"requirements"}};
 const prompts:string[]=[];
 const definition={schemaVersion:1,id:"memory-test",title:"Memory test",version:1,steps:[open,save,verify,duplicate]};
 const server=await createReviewServer(workspace,browser,async request=>{
  prompts.push(request.prompt);
  return JSON.stringify({...definition,steps:[{...open,requirementIds:[]},{...save,requirementIds:["R1"]},{...verify,requirementIds:["R2"]}]});
 },undefined,false,{experimentalMemory:true});
 const api=await listen(server);
 const post=async(path:string,body:unknown,status=200)=>{
  const response=await fetch(api+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();
  expect(response.status,JSON.stringify(data)).toBe(status);
  return data;
 };
 const generate=(useApplicationMemory:boolean)=>post("/api/generate",{baseURL:siteURL,requirements:"Click Save record. Verify the text of Save result equals Saved.",provider:"groq",useApplicationMemory});
 const run=async(testName:string,steps:unknown[],verdict:string)=>{
  const saved=await post("/api/save",{baseURL:siteURL,testName,definition:{...definition,steps}});
  const job=await post("/api/run",{id:saved.id,baseURL:siteURL,timeoutMs:1000},202);
  let result:any;
  await expect.poll(async()=>{
   result=await (await fetch(api+"/api/runs/"+job.id)).json();
   return result.state;
  },{timeout:20000}).toBe("finished");
  // Local synthetic fixture only: surface the real failing step and runner error.
  expect(result.report.status,JSON.stringify({error:result.report.error,steps:result.report.steps?.map((step:any)=>({id:step.id,status:step.status,error:step.error,observed:step.observed}))})).toBe(verdict);
  return {id:job.id,candidates:result.learningCandidates};
 };
 try{
  const cold=await generate(true);
  expect(cold.controlMemoryHintCount).toBe(0);
  expect(prompts.at(-1)).not.toContain("HISTORICAL CONTROL LOCATORS");
  const failedRun=await run("Failed learning test",[open,{...save,action:{kind:"click",target:{by:"role",role:"button",name:"Archive record"}}},verify],"assertion-failed");
  expect(await getControlMemoryHints(workspace,siteURL,"Click Archive record.")).toEqual([]);
  expect(failedRun.candidates.map((c:{stepId:string})=>c.stepId)).toEqual(["save"]);
  expect(failedRun.candidates[0]).toEqual(expect.objectContaining({targetLabel:"Archive record",precedingStepIds:["open"],controlEvidence:{operation:"click",strategy:"role",role:"button"}}));
  await post("/api/learning/approve",{runId:failedRun.id,stepIds:["save"]});
  expect((await getControlMemoryHints(workspace,siteURL,"Click Archive record.")).map(raw=>JSON.parse(raw))).toEqual([{operation:"click",target:{by:"role",role:"button",name:"Archive record"},successfulRuns:1}]);
  const passing=await run("Successful learning test",definition.steps,"passed");
  expect(await getControlMemoryHints(workspace,siteURL,"Click Save record.")).toEqual([]);
  await post("/api/learning/approve",{runId:passing.id,stepIds:["save","verify"]});
  await post("/api/learning/approve",{runId:passing.id,stepIds:["save","verify"]});
  const hints=(await getControlMemoryHints(workspace,siteURL,"Click Save record. Verify Save result.")).map(x=>JSON.parse(x));
  expect(hints).toEqual(expect.arrayContaining([
   {operation:"click",target:save.action.target,successfulRuns:1},
   {operation:"assert-text",target:verify.action.target,successfulRuns:1}
  ]));
  expect(await getControlMemoryHints(workspace,siteURL,"Verify Duplicate control is visible.")).toEqual([]);
  const disabled=await generate(false);
  expect(disabled.controlMemoryHintCount).toBe(0);
  expect(prompts.at(-1)).not.toContain("HISTORICAL CONTROL LOCATORS");
  const warm=await generate(true);
  expect(warm.controlMemoryHintCount).toBe(2);
  expect(disabled.memoryProvenance.entries).toEqual([]);
  expect(warm.memoryProvenance.stored).toBe(true);
  expect(warm.memoryProvenance.entries.filter((e:any)=>e.kind==="control")).toHaveLength(2);
  expect(warm.memoryProvenance.entries.filter((e:any)=>e.kind==="control").every((e:any)=>e.sources[0].approval.runId===passing.id)).toBe(true);
  const trace=await (await fetch(api+"/api/generation-memory/"+warm.memoryProvenance.operationId)).json();
  expect(trace.entries).toEqual(warm.memoryProvenance.entries);
  expect(JSON.stringify(trace)).not.toContain("Save record");
  expect(prompts.at(-1)).toContain("HISTORICAL CONTROL LOCATORS");
  expect(prompts.at(-1)).toContain(JSON.stringify({operation:"click",target:save.action.target,successfulRuns:1}));
  expect(warm.needsReview).toBe(true);
  const repeat=await run("Repeat learned test",definition.steps,"passed");
  expect(repeat.candidates).toEqual(expect.arrayContaining([
   expect.objectContaining({stepId:"save",status:"known"}),
   expect.objectContaining({stepId:"verify",status:"known"})
  ]));
  await post("/api/learning/approve",{runId:repeat.id,stepIds:["save","verify"]});
  // Generation is not evidence: the count must remain unchanged.
  expect((await getControlMemoryHints(workspace,siteURL,"Click Save record.")).map(x=>JSON.parse(x))[0].successfulRuns).toBe(1);
  // The earlier navigation has no retained locator, but its execution context
  // is part of both approved observations. A false positive here must suppress both.
  await post("/api/learning/quarantine",{runId:passing.id,stepId:"open"});
  await post("/api/learning/quarantine",{runId:passing.id,stepId:"open"});
  const quarantined=await (await fetch(api+"/api/runs/"+passing.id)).json();
  expect(quarantined.learningCandidates).toEqual(expect.arrayContaining([
   expect.objectContaining({stepId:"save",status:"quarantined"}),
   expect.objectContaining({stepId:"verify",status:"quarantined"})
  ]));
  expect(quarantined.learningQuarantine).toEqual(expect.arrayContaining([
   {stepId:"open",quarantined:true},{stepId:"save",quarantined:true}
  ]));
  await post("/api/learning/approve",{runId:passing.id,stepIds:["save"]},409);
  expect(await getControlMemoryHints(workspace,siteURL,"Click Save record. Verify Save result.")).toEqual([]);
  expect((await getControlMemoryHints(workspace,siteURL,"Click Archive record.")).length).toBe(1);
  const afterQuarantine=await generate(true);
  expect(afterQuarantine.controlMemoryHintCount).toBe(0);
  expect(prompts.at(-1)).not.toContain("HISTORICAL CONTROL LOCATORS");
 }finally{
  await close(server);await close(site);await rm(workspace,{recursive:true,force:true});
 }
});

test("passed steps in failed repaired runs teach only after explicit learning approval @sanity",async({browser})=>{
 const workspace=await mkdtemp(join(tmpdir(),"repair-memory-e2e-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end(`<!doctype html><title>Repair memory</title>
   <button onclick="document.querySelector('output').textContent='Saved'">Save record</button>
   <button onclick="document.querySelector('output').textContent='Published'">Publish record</button>
   <output role="status" aria-label="Record result">Pending</output>`);
 });
 const siteURL=(await listen(site))+"/";
 let server:Server|undefined;
 try{
  server=await createReviewServer(workspace,browser,undefined,undefined,false,{experimentalMemory:true});
  const api=await listen(server);
  const post=async(path:string,body:unknown,status=200)=>{
   const response=await fetch(api+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const data=await response.json();
   expect(response.status,JSON.stringify(data)).toBe(status);
   return data;
  };
  const definition={schemaVersion:1,id:"repair-memory",title:"Repair memory",version:1,steps:[
   {id:"open",description:"Open",action:{kind:"navigate",url:siteURL}},
   {id:"save",description:"Click Save record",action:{kind:"click",target:{by:"role",role:"checkbox",name:"Save record"}}},
   {id:"publish",description:"Click Publish record",action:{kind:"click",target:{by:"role",role:"checkbox",name:"Publish record"}}},
   {id:"verify",description:"Verify Record result",action:{kind:"assert-text",target:{by:"role",role:"status",name:"Record result"},expected:"Published",provenance:"requirements"}}
  ]};
  const requirements="Click Save record. Click Publish record. Verify Record result.";
  const hints=async()=> (await getControlMemoryHints(workspace,siteURL,requirements)).map(raw=>JSON.parse(raw));
  const run=async(id:string,verdict:string)=>{
   const job=await post("/api/run",{id,baseURL:siteURL,timeoutMs:1000},202);
   let result:any;
   await expect.poll(async()=>{
    result=await (await fetch(api+"/api/runs/"+job.id)).json();
    return result.state;
   },{timeout:20000}).toBe("finished");
   expect(result.report.status,JSON.stringify(result.report.steps)).toBe(verdict);
   return {id:job.id,report:result.report};
  };
  const repair=async(result:Awaited<ReturnType<typeof run>>,stepId:string,name:string)=>{
   const failed=result.report.steps.find((s:any)=>s.id===stepId);
   expect(failed.status).toBe("execution-error");
   const candidates=failed.locatorAlternatives.candidates;
   const index=candidates.findIndex((c:any)=>c.name===name&&c.role==="button");
   expect(index).toBeGreaterThanOrEqual(0);
   const corrected=await post("/api/repair-target",{runId:result.id,stepId,candidateIndex:index},201);
   expect(corrected.approvedTarget).toEqual({by:"role",role:"button",name});
   expect(await hints()).toEqual([]);
   return corrected.id;
  };
  const saved=await post("/api/save",{baseURL:siteURL,testName:"Repair memory",definition});
  const failed=await run(saved.id,"execution-error");
  expect(await hints()).toEqual([]);
  const firstCorrection=await repair(failed,"save","Save record");
  const partial=await run(firstCorrection,"execution-error");
  expect(partial.report.steps.find((s:any)=>s.id==="save").status).toBe("passed");
  expect(await hints()).toEqual([]);
  await post("/api/learning/approve",{runId:partial.id,stepIds:["publish"]},400);
  const secondCorrection=await repair(partial,"publish","Publish record");
  const passing=await run(secondCorrection,"passed");
  expect(await hints()).toEqual([]);
  await post("/api/learning/approve",{runId:passing.id,stepIds:["save","publish","verify"]});
  const learned=await hints();
  expect(learned).toEqual(expect.arrayContaining([
   {operation:"click",target:{by:"role",role:"button",name:"Save record"},successfulRuns:1},
   {operation:"click",target:{by:"role",role:"button",name:"Publish record"},successfulRuns:1},
   {operation:"assert-text",target:{by:"role",role:"status",name:"Record result"},successfulRuns:1}
  ]));
  expect(learned).toHaveLength(3);
 }finally{
  if(server)await close(server);
  await close(site);
  await rm(workspace,{recursive:true,force:true});
 }
});

test("approved memory survives data-only changes but cannot hide a changed result or replace an absent control @sanity",async({browser})=>{
 test.setTimeout(120000);
 const workspace=await mkdtemp(join(tmpdir(),"mutation-memory-"));
 const empty=await mkdtemp(join(tmpdir(),"mutation-empty-"));
 let variant:"original"|"data"|"structure"|"role"|"disabled"|"duplicate"="original";
 let unintendedRequests=0;
 const site=createServer((req,res)=>{
  if(req.url==="/unintended"){unintendedRequests++;res.writeHead(200).end("Unexpected interaction");return;}
  res.writeHead(200,{"Content-Type":"text/html","Cache-Control":"no-store"});
  const label=variant==="structure"?"Commit record":"Save record";
  const result=variant==="data"?"Rejected":"Saved";
  const action="document.querySelector('output').textContent='"+result+"'";
  const button='<button '+(variant==="disabled"?"disabled ":"")+'onclick="'+action+'">'+label+'</button>';
  const control=variant==="role"?'<label><input type="checkbox" onchange="fetch(\'/unintended\')">Save record</label>':variant==="duplicate"?button+'<button onclick="fetch(\'/unintended\')">Save record</button>':button;
  res.end(`<!doctype html><title>Versioned memory test</title>
   ${control}
   <button onclick="fetch('/unintended')">Delete record</button>
   <output role="status" aria-label="Save result">Pending</output>`);
 });
 const siteURL=(await listen(site))+"/";
 const definition=(label="Save record")=>({schemaVersion:1,id:"mutation-case",title:"Mutation case",version:1,steps:[
  {id:"open",description:"Open",action:{kind:"navigate",url:siteURL}},
  {id:"save",description:"Click "+label,action:{kind:"click",target:{by:"role",role:"button",name:label}}},
  {id:"verify",description:"Verify Save result equals Saved",action:{kind:"assert-text",target:{by:"role",role:"status",name:"Save result"},expected:"Saved",provenance:"requirements"}}
 ]});
 const requirements="Click Save record. Verify the text of Save result equals Saved.";
 // Frozen injected response: memory cannot change the fixture's assertion.
 // This validates deterministic boundaries, not a live model's behavior.
 const provider=async()=>JSON.stringify({...definition(),steps:definition().steps.map(s=>({...s,requirementIds:s.id==="save"?["R1"]:s.id==="verify"?["R2"]:[]}))});
 const warmServer=await createReviewServer(workspace,browser,provider,undefined,false,{experimentalMemory:true});
 const coldServer=await createReviewServer(empty,browser,provider,undefined,false,{experimentalMemory:true});
 const api=await listen(warmServer),cold=await listen(coldServer);
 const post=async(url:string,path:string,body:unknown,status=200)=>{
  const response=await fetch(url+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();expect(response.status,JSON.stringify(data)).toBe(status);return data;
 };
 const run=async(url:string,testName:string,script:unknown,verdict:string)=>{
  const draft=script as ReturnType<typeof definition>&{instructionCoverage?:{proceedAccepted?:boolean}};
  // Deliberate tester approval of a known failing draft, preserving the
  // original mappings and warnings; never silently change its actions.
  const reviewed=draft.instructionCoverage?{...draft,instructionCoverage:{...draft.instructionCoverage,proceedAccepted:true}}:draft;
  const saved=await post(url,"/api/save",{baseURL:siteURL,testName,definition:reviewed});
  const job=await post(url,"/api/run",{id:saved.id,baseURL:siteURL,timeoutMs:1000},202);
  let result:any;
  await expect.poll(async()=>{result=await(await fetch(url+"/api/runs/"+job.id)).json();return result.state;},{timeout:20000}).toBe("finished");
  expect(result.report.status,JSON.stringify(result.report.steps)).toBe(verdict);
  return result;
 };
 const generate=(url:string,useApplicationMemory:boolean)=>post(url,"/api/generate",{baseURL:siteURL,requirements,provider:"groq",useApplicationMemory});
 const folder=join(workspace,"control-memory");
 try{
  const baseline=await run(api,"Original application",definition(),"passed");
  await post(api,"/api/learning/approve",{runId:baseline.id,stepIds:["save","verify"]});
  const file=join(folder,(await readdir(folder))[0]);
  const frozen=await readFile(file,"utf8");
  expect(frozen).not.toContain("Saved");
  expect((await generate(api,true)).controlMemoryHintCount).toBe(2);
  variant="data";
  for(const [condition,url,enabled] of [["off",api,false],["empty",cold,true],["populated",api,true]] as const){
   const draft=await generate(url,enabled);
   expect(draft.controlMemoryHintCount).toBe(condition==="populated"?2:0);
   expect(draft.withheldMemoryHintCount).toBe(0);
   expect(draft.definition.steps.find((s:any)=>s.id==="verify").action).toMatchObject({expected:"Saved",provenance:"requirements"});
   const result=await run(url,"Changed data "+condition,draft.definition,"assertion-failed");
   expect(result.report.steps.find((s:any)=>s.id==="save").status).toBe("passed");
   expect(result.report.steps.find((s:any)=>s.id==="verify").status).toBe("assertion-failed");
  }
  expect(await readFile(file,"utf8")).toBe(frozen);
  for(const change of ["role","disabled","duplicate","structure"] as const){
   variant=change;
   for(const [condition,url,enabled] of [["off",api,false],["empty",cold,true],["populated",api,true]] as const){
    const stale=await generate(url,enabled);
    // Withhold the stale first click and any transition anchored by it;
    // the unrelated status locator remains advisory, and storage is intact.
    expect(stale.controlMemoryHintCount).toBe(condition==="populated"?1:0);
    expect(stale.withheldMemoryHintCount).toBeGreaterThanOrEqual(condition==="populated"?1:0);
    if(condition==="populated")expect(stale.memoryProvenance.entries.filter((e:any)=>e.kind==="control")).toHaveLength(1);
    const failed=await run(url,"Changed "+change+" "+condition,stale.definition,"execution-error");
    expect(failed.report.steps.find((s:any)=>s.id==="save").status).toBe("execution-error");
    expect(failed.report.steps.find((s:any)=>s.id==="verify").status).toBe("skipped");
    expect(unintendedRequests).toBe(0);
    expect(await readFile(file,"utf8")).toBe(frozen);
   }
  }
  await post(api,"/api/learning/quarantine",{runId:baseline.id,stepId:"save"});
  expect((await generate(api,true)).controlMemoryHintCount).toBe(0);
  const repaired=await run(api,"Explicit replacement control",definition("Commit record"),"passed");
  expect(await getControlMemoryHints(workspace,siteURL,"Click Commit record.")).toEqual([]);
  await post(api,"/api/learning/approve",{runId:repaired.id,stepIds:["save","verify"]});
  expect(await getControlMemoryHints(workspace,siteURL,"Click Save record.")).toEqual([]);
  expect((await getControlMemoryHints(workspace,siteURL,"Click Commit record.")).map(raw=>JSON.parse(raw))).toContainEqual({operation:"click",target:{by:"role",role:"button",name:"Commit record"},successfulRuns:1});
  expect(unintendedRequests).toBe(0);
 }finally{await close(warmServer);await close(coldServer);await close(site);await rm(workspace,{recursive:true,force:true});await rm(empty,{recursive:true,force:true});}
});
