import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { TestAction, RunReport } from "./domain.js";
import { websiteOrigin } from "./site-storage.js";
import {executionApprovalSchema,type ExecutionApproval} from "./execution-approval.js";
import {readExecutionQuarantine,isExecutionQuarantined} from "./execution-memory-quarantine.js";
import {memoryTraceEntry,memoryTraceSource,type MemoryTraceEntry} from "./generation-memory-trace.js";

// First bounded locator-memory slice. Persist fingerprints, not raw page
// URLs, control names, test instructions, fill values or assertion text.
// A fingerprint is not encryption; the local workspace must remain private.
const operations = ["click","fill","check","uncheck","select-option","press","hover","assert-visible","assert-text"] as const;
const roles = ["button","textbox","checkbox","radio","combobox","heading","status","listitem"] as const;
type Operation = typeof operations[number];
type Role = typeof roles[number];
type Strategy = "role" | "label" | "placeholder";
export interface ControlObservation {
  page: string;
  subject: string;
  operation: Operation;
  strategy: Strategy;
  role?: Role;
}
interface ControlRecord extends ControlObservation {
  successfulRuns: number;
  lastObservedAt: string;
  approval?: ExecutionApproval;
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const pageKey = (url: string) => hash(new URL(url).href);
const subjectKey = (origin: string, name: string) => hash(origin + "\0" + name);
const dir = (workspace: string) => join(workspace,"control-memory");
const file = (workspace: string,origin: string) => join(dir(workspace),hash(origin)+".json");
const stableName = (name: unknown): name is string => typeof name === "string" && name.length <= 80 &&
  /^[\p{L}][\p{L}\p{N} _'-]*(?:[?!:])?$/u.test(name) && name.trim()===name &&
  name.split(/\s+/).length<=8;
const key = (r: ControlObservation) => JSON.stringify([r.page,r.subject,r.operation,r.strategy,r.role??null]);

// Call before the action, with a unique visible locator verified by the
// runner. Only publish the observation after the action succeeds.
export function makeControlObservation(baseURL: string,pageURL: string,action: TestAction): ControlObservation | null {
  if (!operations.includes(action.kind as Operation) || !("target" in action)) return null;
  const origin=websiteOrigin(baseURL);
  if(websiteOrigin(pageURL)!==origin)return null;
  if(action.kind==="assert-text"&&action.scope==="search-results")return null;
  const t=action.target;
  let name: unknown;
  let strategy: Strategy;
  let role: Role | undefined;
  if(t.by==="role" && Object.keys(t).every(k=>["by","role","name"].includes(k)) && roles.includes(t.role)){
    name=t.name; strategy="role"; role=t.role;
  }else if(t.by==="label"||t.by==="placeholder"){
    name=t.value; strategy=t.by;
  }else return null;
  if(!stableName(name))return null;
  return {page:pageKey(pageURL),subject:subjectKey(origin,name),operation:action.kind as Operation,strategy,...(role?{role}:{})};
}
/** A resolved intent is eligible only when the observed role and name
 * exactly match the original request. The caller must independently verify
 * that the canonical locator uniquely identifies the actual live target.
 * This records a locator observation, never an expected outcome.
 */
export function resolvedIntentLocator(action:TestAction,evidence:{method:string;intent:string;name:string;role:string}){
 if(!("target" in action)||action.target.by!=="intent"||evidence.method!=="live-dom"||
    evidence.intent!==action.target.value||evidence.name!==action.target.value||
    !stableName(evidence.name)||!roles.includes(evidence.role as Role)||
    (action.target.role!==undefined&&action.target.role!==evidence.role))return null;
 return {by:"role" as const,role:evidence.role as Role,name:evidence.name};
}
function validObservation(value: unknown): value is ControlObservation {
  if(!value||typeof value!=="object")return false;
  const r=value as ControlObservation;
  return fingerprint(r.page)&&fingerprint(r.subject)&&operations.includes(r.operation)&&
    ((r.strategy==="role"&&r.role!==undefined&&roles.includes(r.role))||
     ((r.strategy==="label"||r.strategy==="placeholder")&&r.role===undefined));
}
async function records(workspace: string,origin: string,strict=false): Promise<ControlRecord[]> {
  try{
    const raw=JSON.parse(await readFile(file(workspace,origin),"utf8"));
    if(raw.schemaVersion!==1||raw.siteOrigin!==origin||!Array.isArray(raw.records)||raw.records.length>128){if(strict)throw new Error('Invalid control memory');return [];}
    const result: ControlRecord[]=[];
    for(const r of raw.records){
      if(!validObservation(r)){if(strict)throw new Error('Invalid control observation');continue;}
      const record=r as ControlRecord;
      if(!Number.isInteger(record.successfulRuns)||record.successfulRuns<1||record.successfulRuns>1000000||
          typeof record.lastObservedAt!=="string"||!Number.isFinite(Date.parse(record.lastObservedAt))){if(strict)throw new Error("Invalid observation metadata");continue;}
      const approval=record.approval===undefined?undefined:executionApprovalSchema.safeParse(record.approval);
      if(approval&&!approval.success){if(strict)throw new Error("Invalid approval provenance");continue;}
      // Reconstruct, never forward unrecognized data from storage.
      result.push({page:record.page,subject:record.subject,operation:record.operation,strategy:record.strategy,
        ...(record.role?{role:record.role}:{}),successfulRuns:record.successfulRuns,lastObservedAt:record.lastObservedAt,...(approval?.success?{approval:approval.data}:{})});
    }
    return result;
  }catch(error){if(strict&&(error as NodeJS.ErrnoException).code!=="ENOENT")throw error;return [];}
}
export type LearningStatus="new"|"known"|"stale"|"conflict"|"unavailable";
export async function classifyControlObservation(workspace:string,siteURL:string,observation:ControlObservation):Promise<LearningStatus>{
  try{
    const now=Date.now();
    const quarantine=await readExecutionQuarantine(workspace,siteURL);
    const matches=(await records(workspace,websiteOrigin(siteURL),true)).filter(r=>r.page===observation.page&&r.subject===observation.subject&&r.operation===observation.operation);
    const fresh=matches.filter(r=>!!r.approval&&!isExecutionQuarantined(quarantine,r.approval)&&Date.parse(r.lastObservedAt)<=now&&now-Date.parse(r.lastObservedAt)<=30*86400000);
    if(fresh.some(r=>key(r)!==key(observation)))return "conflict";
    if(fresh.some(r=>key(r)===key(observation)))return "known";
    return matches.some(r=>key(r)===key(observation))?"stale":"new";
  }catch{return "unavailable";}
}
export async function recordVerifiedControls(workspace: string,siteURL: string,report: RunReport,observations: ControlObservation[]): Promise<number> {
  if(report.status!=="passed"||!report.steps.length||report.steps.some(s=>s.status!=="passed"))return 0;
  return retainApprovedControls(workspace,siteURL,observations);
}
/** Call only after verifying passed-step evidence and explicit approval. */
export async function retainApprovedControls(workspace:string,siteURL:string,observations:ControlObservation[],approval?:ExecutionApproval):Promise<number>{
  const origin=websiteOrigin(siteURL);
  const unique=new Map<string,ControlObservation>();
  for(const o of observations.slice(0,128))if(validObservation(o))unique.set(key(o),o);
  if(!unique.size)return 0;
  const reviewed=approval===undefined?undefined:executionApprovalSchema.parse(approval);
  if(reviewed&&isExecutionQuarantined(await readExecutionQuarantine(workspace,siteURL),reviewed))return 0;
  const previous=new Map((await records(workspace,origin,!!reviewed)).map(r=>[key(r),r]));
  const lastObservedAt=new Date().toISOString();
  for(const [k,o] of unique){
    // Legacy writers cannot overwrite explicitly reviewed evidence.
    if(!reviewed&&previous.get(k)?.approval)continue;
    previous.set(k,{page:o.page,subject:o.subject,operation:o.operation,strategy:o.strategy,...(o.role?{role:o.role}:{}),
      successfulRuns:Math.min(1000000,(reviewed&&!previous.get(k)?.approval?0:previous.get(k)?.successfulRuns??0)+1),lastObservedAt,
      ...(reviewed?{approval:reviewed}:{})});
  }
  const latest=[...previous.values()].sort((a,b)=>b.lastObservedAt.localeCompare(a.lastObservedAt)).slice(0,128);
  await mkdir(dir(workspace),{recursive:true});
  const target=file(workspace,origin), temporary=target+"."+randomUUID()+".tmp";
  try{
    await writeFile(temporary,JSON.stringify({schemaVersion:1,siteOrigin:origin,records:latest})+"\n",{mode:0o600});
    await rename(temporary,target);
  }finally{await unlink(temporary).catch(()=>{});}
  return unique.size;
}

// Recover only exact subject spans already supplied by the tester. No raw
// historical label is retrieved or introduced. Case and punctuation matter.
function requestSubjects(requirements: string): string[] {
  const source=requirements.slice(0,12000);
  const words=[...source.matchAll(/[\p{L}\p{N}_'-]+/gu)].slice(0,800);
  const result=new Set<string>();
  for(let i=0;i<words.length;i++){
    const start=words[i].index!;
    for(let j=i;j<Math.min(i+8,words.length);j++){
      const end=words[j].index!+words[j][0].length;
      const span=source.slice(start,end);
      if(span.length>80)break;
      if(stableName(span))result.add(span);
      if(/[?!:]/.test(source.charAt(end))&&stableName(span+source.charAt(end)))result.add(span+source.charAt(end));
    }
  }
  return [...result];
}
export async function getControlMemoryContext(workspace: string,siteURL: string,requirements: string): Promise<{hints:string[];trace:MemoryTraceEntry[]}> {
  const origin=websiteOrigin(siteURL);
  const page=pageKey(siteURL);
  const now=Date.now();
  let quarantine:ReadonlySet<string>;
  try{quarantine=await readExecutionQuarantine(workspace,siteURL);}catch{return {hints:[],trace:[]};}
  const stored=(await records(workspace,origin)).filter(r=>!!r.approval&&!isExecutionQuarantined(quarantine,r.approval)&&r.page===page&&Date.parse(r.lastObservedAt)<=now&&now-Date.parse(r.lastObservedAt)<=30*86400000);
  if(!stored.length)return {hints:[],trace:[]};
  const names=new Map(requestSubjects(requirements).map(n=>[subjectKey(origin,n),n]));
  const groups=new Map<string,ControlRecord[]>();
  for(const r of stored){
    if(!names.has(r.subject))continue;
    const k=r.subject+"|"+r.operation;
    groups.set(k,[...(groups.get(k)??[]),r]);
  }
  const hints:string[]=[],trace:MemoryTraceEntry[]=[];
  for(const group of groups.values()){
    // Conflicting strategies/roles are withheld rather than silently chosen.
    if(group.length!==1)continue;
    const r=group[0],name=names.get(r.subject)!;
    const target=r.strategy==="role"?{by:"role",role:r.role,name}:{by:r.strategy,value:name};
    const hint=JSON.stringify({operation:r.operation,target,successfulRuns:r.successfulRuns});
    hints.push(hint);
    trace.push(memoryTraceEntry("control",hint,[memoryTraceSource(key(r),r.approval)]));
    if(hints.length===4)break;
  }
  return {hints,trace};
}
export async function getControlMemoryHints(workspace:string,siteURL:string,requirements:string):Promise<string[]>{
  return (await getControlMemoryContext(workspace,siteURL,requirements)).hints;
}
