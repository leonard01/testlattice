import {randomUUID} from "node:crypto";
import type {Browser} from "playwright";
import {z} from "zod";
import {runVerification,type RunProgress} from "./runner.js";
import type {RunReport,StepResult} from "./domain.js";
import {reach,type Decision} from "./conditional-evaluation.js";
import {check} from "./visual-graph.js";
import {prepareVerification,type VerifyPlan,type VerifySources} from "./verification-plan.js";

const lifetime=60*60*1000;
const session=z.string().uuid();
const request=z.object({session,source:z.unknown(),scope:z.unknown(),receipt:session.optional(),
  confirm:z.literal(true).optional(),id:z.string().uuid().optional()}).strict();
type Evidence={id:string;state:string;durationMs?:number;observed?:string;error?:string;details?:Decision["leaves"];timeoutMs?:number};
type LocationEvidence={count:number;partial:boolean;region?:import("./discovery-text-region.js").SavedTextRegion};
type Attempt={location?:LocationEvidence;id:string;started:number;durationMs?:number;verdict:string;plan:VerifyPlan;results:Evidence[];error?:string};
type Workspace={expires:number;attempts:Attempt[];pending?:{receipt:string;snapshot:string;expires:number}};
type Lock=(id:string)=>()=>void;

// Only bounded, displayable evidence. Never return raw browser exceptions,
// DOM dumps, repair candidates, screenshots, traces or entered values.
function publicText(value?:string) {
  if (value===undefined || value.length>2000 ||
      /bearer\s|password|passcode|secret|token|api.?key|authorization|session.?id|cookie|@|\d{12}|https?:\/\/\S*[?#]/i.test(value)) return;
  return value;
}
function evidence(plan:VerifyPlan,steps:StepResult[],decisions:Decision[],active?:string,report?:RunReport) {
  const results=new Map(steps.map(s=>[s.id,s]));
  const observations=new Map(decisions.map(d=>[d.id,d]));
  return plan.rows.map((row):Evidence=>{
    const id=row.id,step=results.get(id),choice=observations.get(id);
    const path=reach(row.branch,decisions);
    const fallback=path==="not taken" ? path : !report ? (id===active?"running":"pending") :
      path==="unknown" ? "unknown" : "skipped";
    if (choice) return {id,state:choice.reach==="selected"?choice.outcome:choice.reach,
      durationMs:choice.durationMs,error:publicText(choice.error),
      details:choice.leaves.map(l=>({...l,observed:typeof l.observed==="string"?publicText(l.observed):l.observed}))};
    if (!step || step.status==="skipped") return {id,state:step?.reach ?? fallback};
    return {id,state:report?.cancelled && step.status==="execution-error"?"cancelled":step.status,
      durationMs:step.durationMs,timeoutMs:step.timeoutMs,error:publicText(step.error),
      observed:publicText(step.observed ?? step.transition?.actualUrl ??
        (step.flowText?.evidence ? JSON.stringify(step.flowText.evidence) : undefined))};
  });
}

export function verificationVerdict(plan:VerifyPlan,results:Evidence[],report:RunReport) {
  if (report.cancelled) return "cancelled";
  if (report.evidenceErrors.length || results.some(r=>r.state==="ERROR")) return "execution error";
  const target=results.find(r=>r.id===plan.targetId);
  if (report.status!=="passed") {
    if (target && ["skipped","unknown"].includes(target.state) &&
        results.some(r=>r.state==="assertion-failed" || r.state==="execution-error")) return "prerequisite failed";
    return report.status==="assertion-failed"?"assertion failed":"execution error";
  }
  if (results.length!==plan.rows.length || plan.targetId && !target) return "incomplete";
  if (target?.state==="not taken") return "target not reached";
  if (results.some(r=>!["TRUE","FALSE","passed","not taken"].includes(r.state))) return "incomplete";
  return "scope passed";
}

// Session capabilities never enter URLs, local storage or the permanent job
// catalogue. A server restart discards all workspaces. There are no files to
// sweep and no need to access the approved run directory.
export function createVerificationSessions(sources:VerifySources,browser:Browser|undefined,lock:Lock,now=Date.now) {
  const sessions=new Map<string,Workspace>();
  let running:{workspace:Workspace;attempt:Attempt;controller:AbortController}|undefined;
  function sweep() {
    for (const [key,workspace] of sessions) if (workspace.expires<=now()) {
      sessions.delete(key);
      if (running?.workspace===workspace) running.controller.abort();
    }
  }
  const timer=setInterval(sweep,30_000);
  timer.unref();
  function close() {clearInterval(timer);sessions.clear();running?.controller.abort();}
  async function handle(operation:string,input:unknown) {
    const data=request.parse(input);
    sweep();
    let workspace=sessions.get(data.session);
    if (!workspace && operation==="plan") {
      check(sessions.size<32,"Temporary capacity reached. Clear unused Verify results or wait for expiry.");
      workspace={expires:now()+lifetime,attempts:[]};
      sessions.set(data.session,workspace);
    }
    if (!workspace && operation==="list") return {attempts:[],expired:true};
    check(workspace,"This verification session has expired. Review the scope again.");
    if (operation==="clear") {
      check(running?.workspace!==workspace,"Cancel and wait for the active verification before clearing results.");
      sessions.delete(data.session);
      return {attempts:[]};
    }
    if (operation==="cancel") {
      check(running && running.workspace===workspace && running.attempt.id===data.id,"This verification is no longer active.");
      running.controller.abort();
      return {requested:true};
    }
    if (operation==="list") {
      // Polling cannot keep an abandoned workspace alive. Only deliberate
      // inspection (with a source) renews it and revalidates live bindings.
      const attempts=workspace.attempts.slice();
      const current:string[]=[],changed:string[]=[];
      if (data.source) {
        workspace.expires=now()+lifetime;
        for (const attempt of attempts) {
          const fresh=await prepareVerification(data.source,attempt.plan.scope,sources).catch(()=>undefined);
          if (fresh?.plan.snapshot===attempt.plan.snapshot) current.push(attempt.id);
          else if (fresh && fresh.plan.working!==attempt.plan.working) changed.push(attempt.id);
        }
      }
      sweep();
      check(sessions.get(data.session)===workspace,"Temporary results expired.");
      return {attempts,current,changed,expires:workspace.expires};
    }
    check(operation==="plan" || operation==="start","Invalid verification operation.");
    const previous=workspace.pending;
    workspace.pending=undefined;
    if (operation==="start") check(data.confirm && previous && previous.receipt===data.receipt && previous.expires>now(),
      "Review the temporary scope and confirm its side effects.");
    const {plan,prepared}=await prepareVerification(data.source,data.scope,sources);
    sweep();
    check(sessions.get(data.session)===workspace,"Review expired. Choose a scope again.");
    workspace.expires=now()+lifetime;
    if (operation==="plan") {
      const receipt=randomUUID();
      workspace.pending={receipt,snapshot:plan.snapshot,expires:now()+120_000};
      return {plan,receipt,expires:workspace.expires};
    }
    check(previous?.snapshot===plan.snapshot && previous.expires>now(),"Draft or dependencies changed. Review the scope again.");
    check(!running,"Finish the current verification first.");
    const id=randomUUID(),release=lock(id),controller=new AbortController();
    const attempt:Attempt={id,started:now(),verdict:"running",plan,results:evidence(plan,[],[])};
    running={workspace,attempt,controller};
    workspace.attempts.unshift(attempt);
    workspace.attempts.length=Math.min(5,workspace.attempts.length);
    const live=()=>sessions.get(data.session)===workspace && workspace.expires>now() && running?.attempt===attempt;
    const progress=(event:RunProgress)=>{
      if (!live() || controller.signal.aborted) return;
      const results=evidence(plan,event.results,event.decisions ?? [],event.active);
      if (Buffer.byteLength(JSON.stringify(results))<=512*1024) attempt.results=results;
    };
    const {definition,baseURL,bindings}=prepared;
    // Retain only the exact count and a unique, safe area. Never store the page inventory.
    let location:LocationEvidence|undefined;
    const locateText=prepared.locate && plan.targetId ? {
      id:plan.targetId,
      observe(observation:import("./discovery-visible-text.js").DiscoveryTextObservation) {
        const expected=observation.expectation;
        if (!expected) return;
        const entry=observation.entries.find(e=>e.text===expected.text.replace(/\s+/g," ").trim());
        const region=entry?.areas?.length===1 ? entry.areas[0].region : undefined;
        location={count:expected.after,partial:observation.truncated};
        if (!location.partial && location.count===1 && region && publicText(region.alias) && publicText(region.locator.value))
          location.region=region;
      }
    } : undefined;
    void runVerification(definition,baseURL,browser,{signal:controller.signal,progress,locateText},bindings)
      .then(report=>{
        if (!live()) return;
        attempt.results=evidence(plan,report.steps,report.decisions ?? [],undefined,report);
        attempt.durationMs=report.durationMs;
        attempt.verdict=verificationVerdict(plan,attempt.results,report);
        if (location && ["scope passed","assertion failed"].includes(attempt.verdict)) attempt.location=location;
        if (report.evidenceErrors.length) attempt.error="Evidence or context cleanup failed.";
        else if (report.cancelled) attempt.error="Cancelled. Remaining steps did not run.";
        else if (report.error) attempt.error="Execution stopped. Review the scoped steps and page.";
        if (Buffer.byteLength(JSON.stringify(attempt.results))>512*1024) {
          attempt.results=[];
          attempt.error="Temporary evidence limit exceeded. Verify a shorter scope.";
          attempt.verdict="execution error";
        }
      }).catch(()=>{
        if (!live()) return;
        attempt.durationMs=now()-attempt.started;
        attempt.verdict=controller.signal.aborted?"cancelled":"execution error";
        attempt.error="Verification could not finish. Evidence unavailable.";
      }).finally(()=>{
        if (running?.attempt===attempt) running=undefined;
        release();
      });
    return {id};
  }
  return {handle,close,sweep};
}
