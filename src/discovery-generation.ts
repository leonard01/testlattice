import {readDiscoveryKnowledge} from "./discovery-knowledge.js";
import {createHash} from "node:crypto";
import {getExecutionTransitionContext} from "./execution-transition-memory.js";
import {memoryTraceEntry,memoryTraceSource,type MemoryTraceEntry} from "./generation-memory-trace.js";

const MAX_AGE=30*86400000;
const MAX_HINTS=4;
const MAX_HOPS=3,MAX_PATHS=256;
const fresh=(date:string,now:number)=>Date.parse(date)<=now&&now-Date.parse(date)<=MAX_AGE;
const kinds=new Set(["button","link","checkbox","radio","combobox","select","textbox","input","textarea","heading","status","searchbox","tab","switch"]);
type Knowledge=Awaited<ReturnType<typeof readDiscoveryKnowledge>>;
type State=Knowledge["states"][number];
function positions(text:string,name:string){
 const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
 return [...text.matchAll(new RegExp("(?<![\\p{L}\\p{N}_])"+escaped+"(?![\\p{L}\\p{N}_])","gu"))].map(m=>m.index!);
}
function subjects(state:State,requirements:string,now:number){
 return state.approvedNames.flatMap(n=>{
  if(!fresh(n.approvedAt,now))return [];
  const matches=state.controls.filter(c=>c.visible&&!c.disabled&&c.nameFingerprint===n.nameFingerprint);
  const control=matches.length===1&&matches[0].index===n.controlIndex?matches[0]:undefined;
  if(!control||!kinds.has(control.kind))return [];
  const locations=positions(requirements,n.name);
  return locations.length?[{name:n.name,index:n.controlIndex,kind:control.kind,fingerprint:n.nameFingerprint,locations}]:[];
 });
}

/** Bounded advisory context, not executable locators or inferred steps.
 * Entry observations and up to three consecutive, tester-attested relationships
 * from a single capture sequence. Never stitch separate demonstrations.
 * Names must already occur exactly in the current tester instructions.
 * No raw URL, state fingerprint, arbitrary DOM content or assertion value.
 */
async function collectGuidedContext(workspace:string,siteURL:string,requirements:string){
 const unavailable={hints:[] as string[],trace:new Map<string,MemoryTraceEntry>(),contexts:new Map<string,Set<State>>(),unavailable:true};
 let knowledge:Knowledge;
 try{knowledge=await readDiscoveryKnowledge(workspace,siteURL);}catch{return unavailable;}
 // A truncated view can conceal conflicting evidence; fail closed.
 if(knowledge.truncated||knowledge.invalid)return unavailable;
 const now=Date.now(),source=requirements.slice(0,12000);
 const states=knowledge.states.filter(s=>fresh(s.observedAt,now)&&s.status==="observed");
 const byId=new Map(states.map(s=>[s.id,s]));
 const initial=new Set(knowledge.initialGuidedStates),subsequent=new Set(knowledge.subsequentGuidedStates);
 // A known later-only state is not an entry observation, even at the same URL.
 const entryCandidate=(s:State)=>s.entryPage&&(!subsequent.has(s.id)||initial.has(s.id));
 const bySubject=new Map(states.map(s=>[s.id,subjects(s,source,now)]));
 const candidates:Array<{key:string;context:string;fingerprint:string;kind:string;hint:string;order:number;sourceIds:string[]}>=[];
 const contexts=new Map<string,Set<State>>();
 function observeContext(key:string,state:State){
  const observations=contexts.get(key)??new Set<State>();
  observations.add(state);contexts.set(key,observations);
 }
 for(const state of states.filter(entryCandidate)){
  observeContext("entry",state);
  for(const n of bySubject.get(state.id)??[]){
   candidates.push({key:"entry:"+n.name,context:"entry",fingerprint:n.fingerprint,kind:n.kind,order:n.locations[0],sourceIds:[state.id],hint:JSON.stringify({
    control:n.name,observedKind:n.kind,context:"historical entry state",provenance:"tester-approved-name"
   })});
  }
 }
 // Capture IDs and original statuses prevent joining separate sessions or
 // promoting an earlier partial observation after a later clean recapture.
 const edges=knowledge.relationships.filter(e=>e.interaction&&e.fromStatus==="observed"&&e.toStatus==="observed"&&
  fresh(e.observedAt,now)&&fresh(e.fromObservedAt,now)&&Date.parse(e.fromObservedAt)<=Date.parse(e.observedAt)&&byId.has(e.from)&&byId.has(e.to));
 type Edge=typeof edges[number];
 const byCapture=new Map<string,Edge[]>();
 for(const edge of edges){
  const key=edge.sequenceId+":"+edge.fromCapture;
  byCapture.set(key,[...(byCapture.get(key)??[]),edge]);
 }
 let explored=0,overflow=false;
 function walk(edge:Edge,afterPosition:number,history:string[],visited:Set<string>,sourceIds:string[]){
  if(overflow||history.length>=MAX_HOPS||visited.has(edge.to))return;
  if(++explored>MAX_PATHS){overflow=true;return;}
  const trigger=bySubject.get(edge.from)?.find(n=>n.index===edge.interaction!.controlIndex&&n.kind===edge.interaction!.controlKind);
  if(!trigger)return;
  // Match the earliest non-overlapping occurrence after the previous trigger.
  const position=trigger.locations.find(i=>i>=afterPosition);
  if(position===undefined)return;
  const nextPosition=position+trigger.name.length,chain=[...history,trigger.name];
  const context="after:"+JSON.stringify(chain);
  const sources=[...sourceIds,edge.from,edge.to,edge.sequenceId+":"+edge.fromCapture+":"+edge.toCapture];
  observeContext(context,byId.get(edge.to)!);
  for(const n of bySubject.get(edge.to)??[]){
   const order=n.locations.find(i=>i>=nextPosition);
   if(n.name===trigger.name||order===undefined)continue;
   const hint=JSON.stringify({control:n.name,observedKind:n.kind,context:"historical subsequent state",
    previousControl:trigger.name,previousInteraction:"tester-attested click",provenance:"tester-approved-name",
    ...(chain.length>1?{precedingControls:chain.slice(0,-1)}:{})});
   // Never truncate a JSON hint in the prompt.
   if(hint.length<=500)candidates.push({key:"after:"+JSON.stringify([chain,n.name]),context,fingerprint:n.fingerprint,kind:n.kind,order,hint,sourceIds:sources});
  }
  const nextVisited=new Set(visited);nextVisited.add(edge.to);
  const successors=byCapture.get(edge.sequenceId+":"+edge.toCapture)??[];
  // Multiple edges for the same capture pair are inconsistent evidence.
  if(successors.length===1&&successors[0].from===edge.to)walk(successors[0],nextPosition,chain,nextVisited,sources);
 }
 for(const edge of edges){
  const root=byId.get(edge.from);
  if(!root||!entryCandidate(root)||edge.fromCapture!==1)continue;
  if((byCapture.get(edge.sequenceId+":"+edge.fromCapture)?.length??0)!==1)continue;
  walk(edge,0,[],new Set([edge.from]),[]);
 }
 if(overflow)return unavailable;
 const groups=new Map<string,typeof candidates>();
 for(const item of candidates)groups.set(item.key,[...(groups.get(item.key)??[]),item]);
 // An unapproved observation can contradict an approved name without being
 // eligible to supply a name itself. Check the original fingerprints across
 // states reached in the same context, not merely approved candidates.
 function consistent(item:typeof candidates[number]){
  for(const state of contexts.get(item.context)??[]){
   const matching=state.controls.filter(c=>c.nameFingerprint===item.fingerprint);
   if(!matching.length)continue;
   const visible=matching.filter(c=>c.visible);
   if(visible.length!==1||visible[0].disabled||visible[0].kind!==item.kind)return false;
  }
  return true;
 }
 const selected=[...groups.values()].filter(items=>new Set(items.map(i=>i.kind)).size===1&&items.every(consistent))
  .sort((a,b)=>a[0].order-b[0].order||a[0].key.localeCompare(b[0].key)).slice(0,MAX_HINTS);
 const hints=selected.map(items=>items[0].hint);
 const trace=new Map<string,MemoryTraceEntry>();
 for(const items of selected){
  const hint=items[0].hint;
  // Trace the selected candidate's actual observed path, not every competing context.
  trace.set(hint,memoryTraceEntry("guided-discovery",hint,[...new Set(items[0].sourceIds)].map(id=>memoryTraceSource(id))));
 }
 return {hints,trace,contexts,unavailable:false};
}

export async function getDiscoveryGenerationHints(workspace:string,siteURL:string,requirements:string):Promise<string[]>{
 return (await collectGuidedContext(workspace,siteURL,requirements)).hints;
}

/** Reconcile the shared first-hop context without joining observations into
 * invented workflows. An absent/ambiguous/disabled/differently typed control
 * in a complete competing state is reason to withhold, not to choose a winner.
 * Preserve distinct provenance; execution-only evidence stays advisory.
 */
export async function getReconciledDiscoveryHints(workspace:string,siteURL:string,requirements:string,includeGuided=true){
 const [guided,execution]=await Promise.all([
  includeGuided ? collectGuidedContext(workspace,siteURL,requirements) : {hints:[],trace:new Map<string,MemoryTraceEntry>(),contexts:new Map<string,Set<State>>(),unavailable:false},
  getExecutionTransitionContext(workspace,siteURL,requirements)
 ]);
 if(guided.unavailable||execution.unavailable)return {hints:[] as string[],executionCount:0,trace:[] as MemoryTraceEntry[]};
 const fingerprint=(name:string)=>createHash("sha256").update(new URL(siteURL).origin+"\0"+name).digest("hex");
 type Control={nameFingerprint?:string;visible:boolean;disabled:boolean;kind:string};
 function supports(controls:Control[],name:string,kind:string){
  const matches=controls.filter(c=>c.nameFingerprint===fingerprint(name)&&c.visible);
  return matches.length===1&&!matches[0].disabled&&matches[0].kind===kind;
 }
 // The first executed click is also evidence about the entry state. A
 // contradictory observed trigger cannot safely anchor either source's
 // downstream hints. Unrelated entry states without that name are not a
 // positive contradiction; preserve the existing historical-state boundary.
 const triggerConflict=execution.trigger!==null&&[...(guided.contexts.get("entry")??[])].some(state=>
  state.controls.some(c=>c.nameFingerprint===fingerprint(execution.trigger!))&&
  !supports(state.controls,execution.trigger!,"button"));
 const retained=guided.hints.filter(raw=>{
  const hint=JSON.parse(raw);
  if(!execution.trigger)return true;
  if(!hint.previousControl){
   return execution.observations.every(t=>
    !t.before.controls.some(c=>c.nameFingerprint===fingerprint(hint.control))||
    supports(t.before.controls,hint.control,hint.observedKind));
  }
  if(triggerConflict&&(hint.precedingControls?.[0]??hint.previousControl)===execution.trigger)return false;
  if(hint.previousControl!==execution.trigger||hint.precedingControls?.length)return true;
  return execution.observations.every(t=>supports(t.after.controls,hint.control,hint.observedKind));
 });
 const additions=execution.hints.filter(raw=>{
  if(triggerConflict)return false;
  const hint=JSON.parse(raw);
  const context=guided.contexts.get("after:"+JSON.stringify([hint.previousControl]));
  if(context&&![...context].every(state=>supports(state.controls,hint.control,hint.observedKind)))return false;
  // Do not reintroduce a withheld reviewed candidate from the same context.
  // If guided observations support this kind but did not approve the name,
  // execution provenance may supply it only as advisory context.
  if(retained.some(item=>{
   const existing=JSON.parse(item);
   return existing.control===hint.control&&existing.previousControl===hint.previousControl&&!existing.precedingControls?.length;
  }))return false;
  return true;
 });
 const hints=[...retained,...additions].slice(0,MAX_HINTS);
 const trace=hints.map(hint=>guided.trace.get(hint)??memoryTraceEntry("execution-transition",hint,execution.observations.map(t=>
  memoryTraceSource(JSON.stringify([t.before.page,t.before.state,t.control,t.after.page,t.after.state]),t.approval))));
 return {hints,trace,executionCount:hints.filter(raw=>JSON.parse(raw).provenance==="successful-run-observation").length};
}
