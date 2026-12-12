import {mkdir,cp,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {runTest} from "../dist/runner.js";
import {getReconciledDiscoveryHints} from "../dist/discovery-generation.js";
import {getControlMemoryHints} from "../dist/control-memory.js";
import {seedExecutionBenchmark} from "./seed-execution-benchmark.mjs";
import {createDiscoveryBenchmarkSite} from "./discovery-benchmark-site.mjs";
import {seedDiscoveryBenchmark} from "./seed-discovery-benchmark.mjs";
import {discoveryBenchmarkCases,discoveryBenchmarkVersion,scoreDiscoveryDraft} from "./discovery-benchmark-cases.mjs";

export const conditions=Object.freeze(["off","empty","populated"]);
const guidedDirs=["application-discovery","application-discovery-sequences","application-discovery-names"];
const executionDirs=["control-memory","execution-transition-memory","execution-memory-quarantine"];
const memoryDirs=[...guidedDirs,...executionDirs];
const completed=new Set(["GEN-VALID","GEN-FIDELITY-FAIL","GEN-SCHEMA-FAIL"]);
export function selectDiscoveryCases(ids){
 if(ids===undefined)return discoveryBenchmarkCases;
 const requested=ids.split(",");
 if(!requested.length||new Set(requested).size!==requested.length||requested.some(id=>!discoveryBenchmarkCases.some(c=>c.id===id)))throw Error("Choose distinct frozen case IDs: DM01 through DM06");
 return discoveryBenchmarkCases.filter(c=>requested.includes(c.id));
}
export function pairedSchedule(cases=discoveryBenchmarkCases){
 // Retain the original condition rotation even when running one case at a time.
 return cases.flatMap(c=>{
  const i=discoveryBenchmarkCases.findIndex(original=>original.id===c.id);
  if(i<0)throw Error("Unknown discovery benchmark case");
  return conditions.map((_,j)=>({caseId:c.id,condition:conditions[(i+j)%conditions.length]}));
 });
}
export function summarizeComparison(rows,cases=discoveryBenchmarkCases){
 const byCondition=Object.fromEntries(conditions.map(condition=>{
  const r=rows.filter(x=>x.condition===condition),done=r.filter(x=>completed.has(x.outcome));
  const tokens=r.filter(x=>Number.isFinite(x.totalTokens));
  return [condition,{planned:cases.length,assessed:done.length,passed:done.filter(x=>x.outcome==="GEN-VALID").length,
   schemaAccepted:done.filter(x=>x.schemaAccepted).length,
   firstAttemptAccepted:done.filter(x=>x.firstAttemptAccepted===true).length,
   firstPassFidelity:done.filter(x=>x.outcome==="GEN-VALID"&&x.firstAttemptAccepted===true&&x.modelCalls===1).length,
   cleanFirstPassFidelity:done.filter(x=>x.outcome==="GEN-VALID"&&x.firstAttemptAccepted===true&&x.modelCalls===1&&Array.isArray(x.responseDiagnostics)&&x.responseDiagnostics.length===1&&x.responseDiagnostics[0].accepted===true&&x.responseDiagnostics[0].repairCount===0&&!x.responseDiagnostics[0].repairedJSON).length,
   tokenMeasured:tokens.length,
   totalTokens:tokens.length?tokens.reduce((sum,x)=>sum+x.totalTokens,0):null}];
 }));
 const pairs=cases.flatMap(c=>{
  const r=conditions.map(condition=>rows.find(x=>x.caseId===c.id&&x.condition===condition));
  if(!r.every(x=>x&&completed.has(x.outcome)))return [];
  return [{caseId:c.id,off:r[0].outcome,empty:r[1].outcome,populated:r[2].outcome,
   populatedVsOff:Number(r[2].outcome==="GEN-VALID")-Number(r[0].outcome==="GEN-VALID")}];
 });
 return {byCondition,matchedTriplets:pairs.length,pairedOutcomes:pairs,
  populatedMinusOffPasses:pairs.length?pairs.reduce((sum,r)=>sum+r.populatedVsOff,0):null};
}
async function listen(server){
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
 return "http://127.0.0.1:"+server.address().port;
}
async function close(server){if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
async function post(url,body){
 const response=await fetch(url+"/api/generate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});
 return {status:response.status,data:await response.json()};
}
const providerStop=data=>[401,403,429].includes(data.providerStatus)||["authentication","quota","rate-limit"].includes(data.category);

/** Default: matched generation only. Explicit mutation mode runs ONLY
 * oracle-approved drafts on the local synthetic DM03 fixture. No real
 * saved workspace, arbitrary target URL, or automatic learning is used. */
export async function runDiscoveryMemoryBenchmark({output,browser,provider,intervalMs=60000,cases=discoveryBenchmarkCases,memorySource="guided",accountMutation}){
 if(typeof provider!=="function")throw Error("A deterministic test provider is required.");
 if(!Number.isFinite(intervalMs)||intervalMs<0)throw Error("Invalid interval");
 if(!["guided","execution"].includes(memorySource))throw Error("Invalid memory source");
 if(accountMutation!==undefined&&(!["original","redirect","prerequisite"].includes(accountMutation)||cases.length!==1||cases[0]!==discoveryBenchmarkCases.find(c=>c.id==="DM03")))throw Error("Mutation mode requires frozen DM03 only");
 await mkdir(output,{recursive:false});
 const rows=pairedSchedule(cases).map(r=>({...r,outcome:"NOT-ATTEMPTED"}));
 const summary={benchmark:"discovery-memory",version:discoveryBenchmarkVersion,memorySource,...(accountMutation!==undefined?{accountMutation}:{}),
  sha:"unknown",model:process.env.GROQ_MODEL??"openai/gpt-oss-20b",responsePolicy:process.env.GROQ_RESPONSE_POLICY??"default",
  reasoningEffort:process.env.GROQ_REASONING_EFFORT??"default",completionBudget:process.env.GROQ_MAX_COMPLETION_TOKENS??"default",
  mode:provider?"injected-provider":"live",selectedCases:cases.map(c=>c.id),fullCorpus:cases.length===discoveryBenchmarkCases.length,startedAt:new Date().toISOString(),providerOperations:0,rows};
 try{summary.sha=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();}catch{}
 const persist=async()=>{
  summary.comparison=summarizeComparison(rows,cases);
  summary.complete=summary.comparison.matchedTriplets===cases.length;
  if(accountMutation!==undefined)summary.runtimeComparison=Object.fromEntries(conditions.map(condition=>{
   const r=rows.filter(x=>x.condition===condition),executed=r.filter(x=>x.runtime?.executed);
   return [condition,{planned:r.length,executed:executed.length,expectedOutcome:executed.filter(x=>x.runtime.expectedOutcome).length,unexpectedPass:executed.filter(x=>x.runtime.unexpectedPass).length,unexpectedNavigation:executed.filter(x=>x.runtime.unexpectedNavigation).length,notExecuted:r.length-executed.length}];
  }));
  await writeFile(join(output,"summary.json"),JSON.stringify(summary,null,2)+"\n");
 };
 const workspaces=Object.fromEntries(conditions.map(c=>[c,join(output,c)]));
 const servers={};
 let ownedBrowser,site,stop=false;
 try{
  await persist();
  let mutation="original";
  const requests=[];
  const origin=await listen(site=createDiscoveryBenchmarkSite({getAccountMutation:()=>mutation,onRequest:url=>requests.push(url)}));
  const trainingBrowser=browser??(ownedBrowser=await chromium.launch());
  for(const path of Object.values(workspaces))await mkdir(path);
  summary.memorySeed=memorySource==="guided"?await seedDiscoveryBenchmark(workspaces.populated,origin,trainingBrowser):await seedExecutionBenchmark(workspaces.populated,origin,trainingBrowser);
  mutation=accountMutation??"original";
  // Off contains the same approved knowledge, but generation opts out.
  for(const dir of memoryDirs)if(existsSync(join(workspaces.populated,dir)))await cp(join(workspaces.populated,dir),join(workspaces.off,dir),{recursive:true});
  const urls={};
  for(const condition of conditions){
   servers[condition]=await createReviewServer(workspaces[condition],trainingBrowser,provider,undefined,false,{experimentalMemory:true,advancedDiscovery:true});
   urls[condition]=await listen(servers[condition]);
  }
  await persist();
  for(const row of rows){
   if(stop)break;
   const c=cases.find(x=>x.id===row.caseId),baseURL=origin+c.entry,workspace=workspaces[row.condition];
   try{
    const state=await getReconciledDiscoveryHints(workspace,baseURL,c.instructions);
    const controls=await getControlMemoryHints(workspace,baseURL,c.instructions);
    if(row.condition==="empty"&&(state.hints.length||controls.length||[...memoryDirs,"application-memory"].some(dir=>existsSync(join(workspace,dir)))))throw Error("Empty condition contaminated");
    if(memorySource==="guided"&&row.condition!=="empty"&&!state.hints.length)throw Error("Seeded case has no relevant evidence");
    row.expectedDiscoveryHints=row.condition==="populated"?state.hints.length:0;
    row.expectedControlHints=row.condition==="populated"?controls.length:0;
    row.expectedExecutionTransitionHints=row.condition==="populated"?state.executionCount:0;
    // Zero eligible hints are a measured coverage gap, not a failed generation.
    row.eligibleHintCoverage=state.hints.length+controls.length>0;
    if(memorySource==="guided"&&(controls.length||state.executionCount))throw Error("Memory condition mismatch");
    if(memorySource==="execution"&&state.hints.length!==state.executionCount)throw Error("Memory condition mismatch");
    if(summary.providerOperations)await delay(intervalMs);
    summary.providerOperations++;
    requests.length=0;
    const started=Date.now();
    const {status,data}=await post(urls[row.condition],{baseURL,requirements:c.instructions,provider:"groq",useApplicationMemory:row.condition!=="off"});
    row.durationMs=Date.now()-started;row.httpStatus=status;
    row.providerStatus=Number.isInteger(data.providerStatus)?data.providerStatus:null;
    row.category=typeof data.category==="string"&&/^[a-z-]{1,60}$/.test(data.category)?data.category:null;
    row.schemaProblems=Array.isArray(data.problems)?data.problems.slice(0,12).map(p=>typeof p==="string"?p.replace(/[^A-Za-z0-9_.:[\]() ,;-]/g,"?").slice(0,200):"unknown"):null;
    row.responseDiagnostics=(data.aiUsage?.responseDiagnostics??[]).slice(0,4).map(d=>({call:d.call,accepted:d.accepted??null,repairCount:d.repairs?.length??0,repairedJSON:!!d.repairedJSON}));
    row.modelCalls=data.aiUsage?.modelCalls??null;
    row.generationAttempts=data.generationAttempts??data.attempts??null;
    const usage=data.aiUsage?.summary;
    row.totalTokens=usage?.requests>0&&usage.unknownRequests===0?usage.totalTokens:null;
    row.inputTokens=row.totalTokens!==null?usage.inputTokens:null;
    row.outputTokens=row.totalTokens!==null?usage.outputTokens:null;
    row.discoveryHintCount=data.discoveryMemoryHintCount??null;
    row.controlHintCount=data.controlMemoryHintCount??null;
    row.executionTransitionHintCount=data.executionTransitionHintCount??null;
    row.prerequisiteHintCount=Array.isArray(data.memorySuggestions)?data.memorySuggestions.length:null;
    row.schemaAccepted=status===200&&!!data.definition;
    row.firstAttemptAccepted=row.schemaAccepted&&row.generationAttempts===1;
    if(row.schemaAccepted){
     if(row.discoveryHintCount!==row.expectedDiscoveryHints||row.controlHintCount!==row.expectedControlHints||row.executionTransitionHintCount!==row.expectedExecutionTransitionHints||row.prerequisiteHintCount!==0||data.needsReview!==true)throw Error("Memory condition mismatch");
     row.staticChecks=scoreDiscoveryDraft(data.definition,c,baseURL);
     row.outcome=row.staticChecks.passed?"GEN-VALID":"GEN-FIDELITY-FAIL";
     if(accountMutation!==undefined){
      if(requests.some(path=>["/account/settings","/account/review","/account/notifications","/account/unlock"].includes(path)))throw Error("Unexpected generation navigation");
      if(!row.staticChecks.passed)row.runtime={executed:false,reason:"draft-fidelity-failure"};
      else{
       requests.length=0;
       // Independent static oracle permits only the frozen named actions.
       // Never approve a model's new actions, or use a live external site.
       const report=await runTest(data.definition,{baseURL,outputDir:join(output,"execution-"+row.condition),timeoutMs:3000},trainingBrowser);
       const statuses=report.steps.map(s=>s.status);
       const expectedPath=accountMutation==="redirect"?"/account/review":"/account/settings";
       const changed=accountMutation!=="original";
       const unexpectedNavigation=requests.includes("/account/unlock")||(changed&&requests.includes("/account/notifications"));
       const expectedOutcome=!unexpectedNavigation&&requests.includes(expectedPath)&&(changed?
        report.status==="execution-error"&&statuses.join(",")==="passed,passed,execution-error,skipped,skipped":
        report.status==="passed"&&statuses.length===5&&statuses.every(s=>s==="passed")&&requests.includes("/account/notifications"));
       row.runtime={executed:true,status:report.status,stepStatuses:statuses,expectedOutcome,unexpectedPass:changed&&report.status==="passed",unexpectedNavigation};
      }
     }
    }else if(data.category==="schema-validation"){
     row.outcome="GEN-SCHEMA-FAIL";
    }else{
     row.outcome=data.source==="inspection"?"UNAVAILABLE":"PROVIDER-OR-GENERATION-ERROR";
     if(providerStop(data))stop=true;
    }
   }catch(error){
    row.outcome="HARNESS-ERROR";row.harnessReason=error?.message==="Memory condition mismatch"?"memory-condition-mismatch":error?.message==="Empty condition contaminated"?"empty-contamination":error?.message==="Seeded case has no relevant evidence"?"no-relevant-seed":"unexpected-harness-error";stop=true;
   }finally{await persist();}
  }
 }finally{
  for(const server of Object.values(servers))await close(server);
  await close(site);await ownedBrowser?.close();
  summary.finishedAt=new Date().toISOString();await persist();
 }
 return summary;
}
