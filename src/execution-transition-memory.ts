import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,rename,unlink,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import type {ApplicationDiscovery} from "./application-discovery.js";
import type {RunReport} from "./domain.js";
import type {LearningStatus} from "./control-memory.js";
import {executionApprovalSchema,type ExecutionApproval} from "./execution-approval.js";
import {readExecutionQuarantine,isExecutionQuarantined} from "./execution-memory-quarantine.js";
import {websiteOrigin} from "./site-storage.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const time=z.string().max(32).refine(s=>Number.isFinite(Date.parse(s)));
const stateSchema=z.object({page:fingerprint,state:fingerprint,observedAt:time,
 controls:z.array(z.object({index:z.number().int().min(0).max(199),kind:z.string().regex(/^[a-z-]{1,40}$/),
 visible:z.boolean(),disabled:z.boolean(),nameFingerprint:fingerprint.optional()})).max(200)});
const transitionSchema=z.object({before:stateSchema,after:stateSchema,control:fingerprint,
 provenance:z.literal("successful-run-observation"),approval:executionApprovalSchema.optional()});
const storeSchema=z.object({schemaVersion:z.literal(1),siteOrigin:z.string(),transitions:z.array(transitionSchema).max(32)});
export type ExecutionTransition=z.infer<typeof transitionSchema>;
const project=(r:ApplicationDiscovery)=>({page:r.pageFingerprint,state:r.stateFingerprint,observedAt:r.observedAt,
 controls:r.controls.map(c=>({index:c.index,kind:c.kind,visible:c.visible,disabled:c.disabled,...(c.nameFingerprint?{nameFingerprint:c.nameFingerprint}:{})}))});
/** Structural observations bracketing one exact button click. No inferred
 * causality, assertions, data values, raw URLs, names or executable paths.
 * Both captures must be complete and from the same approved origin.
 */
export function makeExecutionTransition(before:ApplicationDiscovery,after:ApplicationDiscovery,origin:string,name:string):ExecutionTransition|null{
 if(before.source!=="execution-dom-observation"||after.source!=="execution-dom-observation"||before.siteOrigin!==origin||after.siteOrigin!==origin||before.status!=="observed"||after.status!=="observed"||
    before.requestedPageFingerprint!==before.pageFingerprint||after.requestedPageFingerprint!==after.pageFingerprint||
    (before.pageFingerprint===after.pageFingerprint&&before.stateFingerprint===after.stateFingerprint)||
    Date.parse(before.observedAt)>Date.parse(after.observedAt)||!name||name.length>80)return null;
 const control=hash(origin+"\0"+name);
 const matches=before.controls.filter(c=>c.nameFingerprint===control&&c.visible&&!c.disabled);
 if(matches.length!==1||matches[0].kind!=="button")return null;
 const parsed=transitionSchema.safeParse({before:project(before),after:project(after),control,provenance:"successful-run-observation"});
 return parsed.success?parsed.data:null;
}
const key=(t:ExecutionTransition)=>JSON.stringify([t.before.page,t.before.state,t.control,t.after.page,t.after.state]);
/** Classify only against the same exact before-state and trigger.
 * Alternative destinations may be legitimate, but require review. */
export async function classifyTransitionObservation(workspace:string,siteURL:string,observation:ExecutionTransition):Promise<LearningStatus>{
 const origin=websiteOrigin(siteURL);
 try{
  const quarantine=await readExecutionQuarantine(workspace,siteURL);
  const raw=await readFile(join(workspace,"execution-transition-memory",hash(origin)+".json"),"utf8");
  if(raw.length>2_000_000)return "unavailable";
  const parsed=storeSchema.safeParse(JSON.parse(raw));
  if(!parsed.success||parsed.data.siteOrigin!==origin)return "unavailable";
  const matching=parsed.data.transitions.filter(t=>t.before.page===observation.before.page&&t.before.state===observation.before.state&&t.control===observation.control);
  const now=Date.now();
  const fresh=matching.filter(t=>!!t.approval&&!isExecutionQuarantined(quarantine,t.approval)&&[t.before.observedAt,t.after.observedAt].every(date=>Date.parse(date)<=now&&now-Date.parse(date)<=30*86400000));
  if(fresh.some(t=>key(t)!==key(observation)))return "conflict";
  if(fresh.some(t=>key(t)===key(observation)))return "known";
  return matching.some(t=>key(t)===key(observation))?"stale":"new";
 }catch(error){return (error as NodeJS.ErrnoException).code==="ENOENT"?"new":"unavailable";}
}
/** Only publish after the entire approved run passes. Keep evidence separate
 * from human-attested discovery.
 */
export async function recordExecutionTransitions(workspace:string,siteURL:string,report:RunReport,observations:ExecutionTransition[]):Promise<number>{
 if(report.status!=="passed"||!report.steps.length||report.steps.some(s=>s.status!=="passed"))return 0;
 return retainApprovedTransitions(workspace,siteURL,observations);
}
/** Call only after verifying passed-step evidence and explicit approval. */
export async function retainApprovedTransitions(workspace:string,siteURL:string,observations:ExecutionTransition[],approval?:ExecutionApproval):Promise<number>{
 const origin=websiteOrigin(siteURL),folder=join(workspace,"execution-transition-memory"),path=join(folder,hash(origin)+".json");
 const reviewed=approval===undefined?undefined:executionApprovalSchema.parse(approval);
 if(reviewed&&isExecutionQuarantined(await readExecutionQuarantine(workspace,siteURL),reviewed))return 0;
 const valid=observations.slice(0,4).flatMap(o=>{const r=transitionSchema.safeParse({...o,...(reviewed?{approval:reviewed}:{})});return r.success?[r.data]:[];});
 if(!valid.length)return 0;
 let old:ExecutionTransition[]=[];
 try{
  const raw=await readFile(path,"utf8");
  if(raw.length>2_000_000)return 0;
  const data=storeSchema.safeParse(JSON.parse(raw));
  if(!data.success||data.data.siteOrigin!==origin)return 0;
  old=data.data.transitions;
 }catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")return 0;}
 const merged=new Map(old.map(t=>[key(t),t]));
 for(const t of valid){if(!t.approval&&merged.get(key(t))?.approval)continue;merged.set(key(t),t);}
 const transitions=[...merged.values()].sort((a,b)=>b.after.observedAt.localeCompare(a.after.observedAt)).slice(0,32);
 await mkdir(folder,{recursive:true});
 const temporary=path+"."+randomUUID()+".tmp";
 try{await writeFile(temporary,JSON.stringify({schemaVersion:1,siteOrigin:origin,transitions})+"\n",{mode:0o600});await rename(temporary,path);}
 finally{await unlink(temporary).catch(()=>{});}
 return valid.length;
}


/** Conservative one-hop retrieval. Recover names only from the current
 * request, never from stored plaintext or an expected assertion result.
 * A single matching historical click is not proof of initial state.
 */
export async function getExecutionTransitionContext(workspace:string,siteURL:string,requirements:string):Promise<{trigger:string|null;observations:ExecutionTransition[];hints:string[];unavailable:boolean}>{
 const empty={trigger:null,observations:[] as ExecutionTransition[],hints:[] as string[],unavailable:false};
 const origin=websiteOrigin(siteURL),page=hash(new URL(siteURL).href);
 let transitions:ExecutionTransition[];
 try{
  const raw=await readFile(join(workspace,"execution-transition-memory",hash(origin)+".json"),"utf8");
  if(raw.length>2_000_000)return {...empty,unavailable:true};
  const data=storeSchema.safeParse(JSON.parse(raw));
  if(!data.success||data.data.siteOrigin!==origin)return {...empty,unavailable:true};
  transitions=data.data.transitions;
 }catch(error){return (error as NodeJS.ErrnoException).code==="ENOENT"?empty:{...empty,unavailable:true};}
 let quarantine:ReadonlySet<string>;
 try{quarantine=await readExecutionQuarantine(workspace,siteURL);}catch{return {...empty,unavailable:true};}
 const now=Date.now(),fresh=(s:string)=>Date.parse(s)<=now&&now-Date.parse(s)<=30*86400000;
 // No inference from negative, conditional, scoped or compound click clauses.
 if(requirements.length>12000||/\b(?:do not|don't|don’t|never|must not|unless|only if|except|instead of|without)\b/i.test(requirements))return empty;
 const clauses=requirements.trim().split(/\r?\n|(?<=[.!?])\s+|,\s*then\s+/i).map(s=>s.trim().replace(/\.$/,""));
 const first=/^Click ([\p{L}][\p{L}\p{N} _'-]{0,79})$/iu.exec(clauses[0]??"");
 if(!first)return empty;
 const trigger=first[1],control=hash(origin+"\0"+trigger);
 const evidence=transitions.filter(t=>!!t.approval&&!isExecutionQuarantined(quarantine,t.approval)&&t.before.page===page&&t.control===control&&fresh(t.before.observedAt)&&fresh(t.after.observedAt)&&
  Date.parse(t.before.observedAt)<=Date.parse(t.after.observedAt));
 if(!evidence.length)return empty;
 const kinds=new Set(["button","link","checkbox","radio","combobox","select","textbox","input","textarea","heading","status","searchbox","tab","switch"]);
 const result:string[]=[];
 // Consider only explicitly named subjects in the immediate next clause.
 // Never join independent execution observations into a multi-hop workflow.
 const next=clauses[1]??"";
 const words=[...next.matchAll(/[\p{L}\p{N}_'-]+/gu)].slice(0,100);
 const seen=new Set<string>();
 for(let i=0;i<words.length;i++)for(let j=i;j<Math.min(i+8,words.length);j++){
  const name=next.slice(words[i].index!,words[j].index!+words[j][0].length);
  if(name.length>80||name===trigger||seen.has(name))continue;
  seen.add(name);
  const subject=hash(origin+"\0"+name);
  const found=evidence.map(t=>{
   const buttons=t.before.controls.filter(c=>c.nameFingerprint===control&&c.visible&&!c.disabled);
   if(buttons.length!==1||buttons[0].kind!=="button")return null;
   // A later-state hint must actually describe a newly visible control.
   if(t.before.controls.some(c=>c.nameFingerprint===subject&&c.visible))return null;
   const matches=t.after.controls.filter(c=>c.nameFingerprint===subject&&c.visible);
   return matches.length===1&&!matches[0].disabled&&kinds.has(matches[0].kind)?matches[0].kind:null;
  });
  if(found.some(k=>k===null)||new Set(found).size!==1)continue;
  const hint=JSON.stringify({control:name,observedKind:found[0],context:"historical observed subsequent state",previousControl:trigger,
   previousInteraction:"observed successful button click",provenance:"successful-run-observation"});
  if(hint.length<=500)result.push(hint);
  if(result.length===2)return {trigger,observations:evidence,hints:result,unavailable:false};
 }
 return {trigger,observations:evidence,hints:result,unavailable:false};
}

/** Compatibility view for callers that only need advisory strings. */
export async function getExecutionTransitionHints(workspace:string,siteURL:string,requirements:string):Promise<string[]>{
 return (await getExecutionTransitionContext(workspace,siteURL,requirements)).hints;
}
