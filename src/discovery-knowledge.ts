import { createHash, randomUUID } from "node:crypto";
import { open, readdir, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ensureAllowedNavigation } from "./inspect.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const timestamp=z.string().max(32).refine(v=>Number.isFinite(Date.parse(v)));
const knownKinds=new Set(["button","link","checkbox","radio","combobox","listbox","option","textbox","searchbox","slider","spinbutton","switch","tab","tabpanel","menu","menuitem","tree","treeitem","grid","gridcell","row","list","listitem","article","group","dialog","alertdialog","status","alert","tooltip","heading","progressbar","navigation","region","img","table","input","select","textarea","summary","details","editable","output","progress","meter"]);
const controlSchema=z.object({
 index:z.number().int().min(0).max(199),kind:z.string().max(128).transform(v=>knownKinds.has(v)?v:"other"),
 visible:z.boolean(),disabled:z.boolean(),editable:z.boolean(),
 nameFingerprint:fingerprint.optional(),optionCount:z.number().int().nonnegative().optional(),
 link:z.object({scope:z.enum(["same-origin","external","unsupported"]),destinationFingerprint:fingerprint.optional()}).optional(),
});
const observationSchema=z.object({
 schemaVersion:z.literal(1),siteOrigin:z.string(),source:z.enum(["read-only-dom-observation","guided-dom-observation"]),
 pageFingerprint:fingerprint,stateFingerprint:fingerprint.optional(),requestedPageFingerprint:fingerprint,
 observedAt:timestamp,status:z.enum(["observed","partial"]),controls:z.array(controlSchema).max(200),
 scannedNodes:z.number().int().min(0).max(2000),
});
const stateRef=z.object({pageFingerprint:fingerprint,stateFingerprint:fingerprint});
const captureNumber=z.number().int().min(1).max(20);
const sequenceSchema=z.object({
 schemaVersion:z.literal(1),source:z.literal("guided-capture-order"),siteOrigin:z.string(),
 evidenceId:z.string().regex(/^[a-f0-9-]{36}$/),
 captures:z.array(stateRef.extend({capture:captureNumber,status:z.enum(["observed","partial"]),observedAt:timestamp})).max(20),
 relationships:z.array(z.object({
  from:stateRef,to:stateRef,fromCapture:captureNumber,toCapture:captureNumber,
  kind:z.enum(["same-url-structural-change","different-url-observed"]),evidence:z.literal("consecutive-human-captures"),
  interaction:z.object({kind:z.literal("click"),controlIndex:z.number().int().min(0).max(199),controlKind:z.enum(["button","link"]),
   nameFingerprint:fingerprint,provenance:z.literal("tester-attested")}).optional(),
  recordedClick:z.object({kind:z.literal("click"),controlIndex:z.number().int().min(0).max(199),controlKind:z.enum(["button","link"]),nameFingerprint:fingerprint,provenance:z.literal("browser-reported-click")}).optional(),
 })).max(19),
});
const stableName=z.string().min(1).max(80).refine(name=>
 name.trim()===name&&name.split(/\s+/).length<=8&&/^[\p{L}][\p{L}\p{N} _'-]*(?:[?!:])?$/u.test(name));
const approvedNameSchema=z.object({
 controlIndex:z.number().int().min(0).max(199),nameFingerprint:fingerprint,
 name:stableName,provenance:z.literal("tester-approved-name"),approvedAt:timestamp,
});
const nameFileSchema=z.object({
 schemaVersion:z.literal(1),siteOrigin:z.string(),stateId:z.string().regex(/^[a-f0-9]{64}(?:-guided-[a-f0-9]{64})?$/),
 stateFingerprint:fingerprint,names:z.array(approvedNameSchema).max(200),
});
type ApprovedName=z.infer<typeof approvedNameSchema>;
type KnowledgeState=z.infer<typeof observationSchema> & {id:string;entryPage:boolean;approvedNames:ApprovedName[]};
const MAX_FILES=100,MAX_FILE_BYTES=256*1024;
const namesDirectory=(workspace:string,origin:string)=>join(workspace,"application-discovery-names",hash(origin));
async function readBounded(folder:string,pattern:RegExp){
 let names:string[];
 try{names=(await readdir(folder,{withFileTypes:true})).filter(e=>e.isFile()&&pattern.test(e.name)).map(e=>e.name).sort();}
 catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return {rows:[],truncated:false,invalid:0};throw error;}
 const rows:Array<{name:string;data:unknown}>=[];
 let invalid=0;
 for(const name of names.slice(0,MAX_FILES)){
  try{
   // Only bounded regular files, never follow symlinks where supported.
   const fd=await open(join(folder,name),constants.O_RDONLY|(constants.O_NOFOLLOW??0));
   try{
    const stat=await fd.stat();
    if(!stat.isFile()||stat.size>MAX_FILE_BYTES)throw Error("Invalid observation file");
    const buffer=Buffer.alloc(MAX_FILE_BYTES+1);
    const {bytesRead}=await fd.read(buffer,0,buffer.length,0);
    if(bytesRead>MAX_FILE_BYTES)throw Error("Observation too large");
    rows.push({name,data:JSON.parse(buffer.subarray(0,bytesRead).toString("utf8"))});
   }finally{await fd.close();}
  }catch{invalid++;}
 }
 return {rows,truncated:names.length>MAX_FILES,invalid};
}

/** Read-only, bounded, origin-scoped projection. Never return raw stored
 * objects, arbitrary page text, browser session information or file paths.\n * Only explicitly approved, fingerprint-matched names can be returned.
 * Existing fingerprints are pseudonymous identifiers, not anonymisation.
 */
export async function readDiscoveryKnowledge(workspace:string,baseURL:string){
 const base=ensureAllowedNavigation(baseURL,new URL(baseURL));
 const scope=hash(base.origin);
 const [observations,sequences,names]=await Promise.all([
  readBounded(join(workspace,"application-discovery",scope),/^[a-f0-9]{64}(?:-guided-[a-f0-9]{64})?\.json$/),
  readBounded(join(workspace,"application-discovery-sequences",scope),/^[a-f0-9-]{36}\.json$/),
  readBounded(namesDirectory(workspace,base.origin),/^[a-f0-9]{64}(?:-guided-[a-f0-9]{64})?\.json$/),
 ]);
 let invalid=observations.invalid+sequences.invalid+names.invalid,unavailableRelationships=0;
 const states:KnowledgeState[]=[];
 for(const row of observations.rows){
  const parsed=observationSchema.safeParse(row.data);
  if(!parsed.success){invalid++;continue;}
  const v=parsed.data;
  const guided=v.source==="guided-dom-observation";
  const expected=guided?v.pageFingerprint+"-guided-"+v.stateFingerprint+".json":v.pageFingerprint+".json";
  if(v.siteOrigin!==base.origin||v.requestedPageFingerprint!==v.pageFingerprint||row.name!==expected||
     (guided&&!v.stateFingerprint)||new Set(v.controls.map(c=>c.index)).size!==v.controls.length){invalid++;continue;}
  states.push({...v,id:row.name.slice(0,-5),entryPage:v.pageFingerprint===hash(base.href),approvedNames:[]});
 }
 const statesById=new Map(states.map(v=>[v.id,v]));
 let unavailableNames=0;
 for(const row of names.rows){
  const parsed=nameFileSchema.safeParse(row.data);
  if(!parsed.success||parsed.data.siteOrigin!==base.origin||row.name!==parsed.data.stateId+".json"){invalid++;continue;}
  const n=parsed.data,state=statesById.get(n.stateId);
  if(!state||state.stateFingerprint!==n.stateFingerprint){unavailableNames+=n.names.length;continue;}
  if(new Set(n.names.map(v=>v.controlIndex)).size!==n.names.length){invalid++;continue;}
  for(const name of n.names){
   const control=state.controls.find(c=>c.index===name.controlIndex);
   if(!control||!control.visible||control.nameFingerprint!==name.nameFingerprint||
      hash(base.origin+"\0"+name.name)!==name.nameFingerprint){unavailableNames++;continue;}
   state.approvedNames.push(name);
  }
 }
 const byState=new Map(states.filter(v=>v.source==="guided-dom-observation").map(v=>[v.pageFingerprint+"-guided-"+v.stateFingerprint,v]));
 const key=(r:z.infer<typeof stateRef>)=>r.pageFingerprint+"-guided-"+r.stateFingerprint;
 const relationships:Array<{from:string;to:string;kind:"same-url-structural-change"|"different-url-observed";evidence:"consecutive-human-captures";observedAt:string;fromObservedAt:string;sequenceId:string;fromCapture:number;toCapture:number;fromStatus:"observed"|"partial";toStatus:"observed"|"partial";interaction?:{kind:"click";controlIndex:number;controlKind:"button"|"link";nameFingerprint:string;provenance:"tester-attested"};recordedClick?:{kind:"click";controlIndex:number;controlKind:"button"|"link";nameFingerprint:string;provenance:"browser-reported-click"}}>=[];
 let validSequences=0;
 // Entry URL equality alone does not identify the initial state of an SPA.
 // Preserve whether a guided state was ever the first or a subsequent capture.
 const initialGuidedStates=new Set<string>(),subsequentGuidedStates=new Set<string>();
 for(const row of sequences.rows){
  const parsed=sequenceSchema.safeParse(row.data);
  if(!parsed.success||parsed.data.siteOrigin!==base.origin||row.name!==parsed.data.evidenceId+".json"){invalid++;continue;}
  const s=parsed.data;
  if(s.captures.some((c,i)=>i>0&&c.capture<=s.captures[i-1].capture)){invalid++;continue;}
  validSequences++;
  for(const capture of s.captures){
   const id=key(capture);
   if(!byState.has(id))continue;
   if(capture.capture===1&&capture.status==="observed")initialGuidedStates.add(id);
   else if(capture.capture>1)subsequentGuidedStates.add(id);
  }
  for(const edge of s.relationships){
   const from=key(edge.from),to=key(edge.to),before=byState.get(from),after=byState.get(to);
   const first=s.captures.find(c=>c.capture===edge.fromCapture),second=s.captures.find(c=>c.capture===edge.toCapture);
   if(!before||!after||!first||!second||key(first)!==from||key(second)!==to||edge.toCapture!==edge.fromCapture+1||from===to||
     edge.kind!==(edge.from.pageFingerprint===edge.to.pageFingerprint?"same-url-structural-change":"different-url-observed")){
    unavailableRelationships++;continue;
   }
   const interaction=edge.interaction;
   if(interaction&&!before.controls.some(c=>c.index===interaction.controlIndex&&c.kind===interaction.controlKind&&
    c.nameFingerprint===interaction.nameFingerprint&&c.visible&&!c.disabled)){
    unavailableRelationships++;continue;
   }
   const recordedClick=edge.recordedClick&&before.controls.some(c=>c.index===edge.recordedClick!.controlIndex&&c.kind===edge.recordedClick!.controlKind&&c.nameFingerprint===edge.recordedClick!.nameFingerprint&&c.visible&&!c.disabled)?edge.recordedClick:undefined;
   relationships.push({from,to,kind:edge.kind,evidence:edge.evidence,observedAt:second.observedAt,fromObservedAt:first.observedAt,sequenceId:s.evidenceId,fromCapture:edge.fromCapture,toCapture:edge.toCapture,fromStatus:first.status,toStatus:second.status,...(interaction?{interaction}:{}),...(recordedClick?{recordedClick}:{})});
  }
 }
 states.sort((a,b)=>b.observedAt.localeCompare(a.observedAt)||a.id.localeCompare(b.id));
 return {siteOrigin:base.origin,states,relationships,validSequences,invalid,unavailableRelationships,
  initialGuidedStates:[...initialGuidedStates].sort(),subsequentGuidedStates:[...subsequentGuidedStates].sort(),
  unavailableNames,truncated:observations.truncated||sequences.truncated||names.truncated,limitPerFileType:MAX_FILES};
}

/** Local opt-in semantic annotation. Exact control name only, never a guessed
 * purpose, arbitrary description, value, or verified locator. Bind to the
 * captured structural identity so an overwritten read-only page cannot reuse it.
 * A null name removes an annotation; the original fingerprint remains.
 */
const nameEditSchema=z.object({controlIndex:z.number().int().min(0).max(199),name:stableName.nullable()});
const batchNameSchema=z.object({stateId:nameFileSchema.shape.stateId,stateFingerprint:fingerprint,
 edits:z.array(nameEditSchema).min(1).max(200),confirmed:z.literal(true)});

/** Validate every edit before performing a single atomic write. */
export async function updateDiscoveryNames(workspace:string,baseURL:string,input:unknown){
 const request=batchNameSchema.safeParse(input);
 if(!request.success)throw Error("Select captured controls and explicitly approve short exact UI labels or removals.");
 const data=request.data;
 if(new Set(data.edits.map(e=>e.controlIndex)).size!==data.edits.length)throw Error("Duplicate control edits.");
 const knowledge=await readDiscoveryKnowledge(workspace,baseURL);
 if(knowledge.truncated)throw Error("Discovery knowledge exceeds the review limit. No annotations were changed.");
 const state=knowledge.states.find(v=>v.id===data.stateId);
 if(!state||state.stateFingerprint!==data.stateFingerprint)throw Error("The saved state changed or is unavailable. Refresh discovery knowledge.");
 const approvedNames=state.approvedNames.filter(n=>!data.edits.some(e=>e.controlIndex===n.controlIndex));
 for(const edit of data.edits){
  const control=state.controls.find(c=>c.index===edit.controlIndex);
  if(!control||!control.visible||!control.nameFingerprint)throw Error("Select a visible named control in this captured state.");
  if(edit.name!==null){
   if(hash(knowledge.siteOrigin+"\0"+edit.name)!==control.nameFingerprint)
    throw Error("The name does not match the captured control fingerprint.");
   approvedNames.push({controlIndex:control.index,nameFingerprint:control.nameFingerprint,name:edit.name,
    provenance:"tester-approved-name",approvedAt:new Date().toISOString()});
  }
 }
 const folder=namesDirectory(workspace,knowledge.siteOrigin);
 const path=join(folder,state.id+".json");
 if(!approvedNames.length){await unlink(path).catch(error=>{if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;});return {approvedNames};}
 await mkdir(folder,{recursive:true});
 const temporary=path+"."+randomUUID()+".tmp";
 try{
  await writeFile(temporary,JSON.stringify({schemaVersion:1,siteOrigin:knowledge.siteOrigin,stateId:state.id,
   stateFingerprint:state.stateFingerprint,names:approvedNames},null,2)+"\n",{mode:0o600});
  await rename(temporary,path);
 }finally{await unlink(temporary).catch(()=>{});}
 return {approvedNames};
}
export async function updateDiscoveryName(workspace:string,baseURL:string,input:unknown){
 const data=z.object({stateId:nameFileSchema.shape.stateId,stateFingerprint:fingerprint,
  controlIndex:z.number().int().min(0).max(199),name:stableName.nullable(),confirmed:z.literal(true)}).safeParse(input);
 if(!data.success)throw Error("Select a captured control and enter a short exact UI label, or explicitly remove it.");
 const {controlIndex,name,...scope}=data.data;
 return updateDiscoveryNames(workspace,baseURL,{...scope,edits:[{controlIndex,name}]});
}
