import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApplicationDiscovery } from "./application-discovery.js";
import type { RecordedClick } from "./guided-click-recorder.js";

const fingerprint=/^[a-f0-9]{64}$/;
export const MAX_GUIDED_CAPTURES=20;

interface StateReference {
 pageFingerprint:string;
 stateFingerprint:string;
}
interface CaptureReference extends StateReference {
 capture:number;
 observedAt:string;
 status:"observed"|"partial";
}
interface ConfirmedInteraction {
 kind:"click";
 controlIndex:number;
 controlKind:"button"|"link";
 nameFingerprint:string;
 provenance:"tester-attested";
}
interface ObservedRelationship {
 from:StateReference;
 to:StateReference;
 fromCapture:number;
 toCapture:number;
 kind:"same-url-structural-change"|"different-url-observed";
 evidence:"consecutive-human-captures";
 /** Tester-attested interaction, not replayed or verified causality. */
 interaction?:ConfirmedInteraction;
 /** Untrusted browser-reported click candidate, never verified causality. */
 recordedClick?:RecordedClick;
}
export interface DiscoverySequence {
 schemaVersion:1;
 source:"guided-capture-order";
 siteOrigin:string;
 /** Random evidence identifier; never the live browser session ID. */
 evidenceId:string;
 captures:CaptureReference[];
 relationships:ObservedRelationship[];
}
export function newDiscoverySequence(siteOrigin:string):DiscoverySequence{
 const url=new URL(siteOrigin);
 if(!["http:","https:"].includes(url.protocol)||url.origin!==siteOrigin||url.username||url.password)
  throw Error("Invalid application scope.");
 return {schemaVersion:1,source:"guided-capture-order",siteOrigin,evidenceId:randomUUID(),captures:[],relationships:[]};
}
const ref=(r:StateReference):StateReference=>({pageFingerprint:r.pageFingerprint,stateFingerprint:r.stateFingerprint});

/** Only persisted, explicitly captured observations qualify. A failed or
 * unsaved capture creates a gap (capture numbers must be consecutive).
 * This records order, NOT a causal action, direct transition, or runnable path.
 * Multiple unobserved states/actions may have occurred between captures.
 */
export function appendDiscoveryCapture(sequence:DiscoverySequence,report:ApplicationDiscovery,capture:number):DiscoverySequence{
 if(report.source!=="guided-dom-observation"||report.siteOrigin!==sequence.siteOrigin||
    !["observed","partial"].includes(report.status)||
    !fingerprint.test(report.pageFingerprint)||!fingerprint.test(report.stateFingerprint??"")||
    !Number.isInteger(capture)||capture<1||capture>MAX_GUIDED_CAPTURES||
    !Number.isFinite(Date.parse(report.observedAt)))
  throw Error("Invalid guided observation reference.");
 const previous=sequence.captures.at(-1);
 if(previous&&capture<=previous.capture)throw Error("Capture order must increase.");
 const next:CaptureReference={pageFingerprint:report.pageFingerprint,stateFingerprint:report.stateFingerprint!,
   capture,observedAt:report.observedAt,status:report.status as CaptureReference["status"]};
 const relationships=[...sequence.relationships];
 if(previous&&previous.capture+1===capture&&
    (previous.pageFingerprint!==next.pageFingerprint||previous.stateFingerprint!==next.stateFingerprint)){
  relationships.push({from:ref(previous),to:ref(next),fromCapture:previous.capture,toCapture:capture,
   kind:previous.pageFingerprint===next.pageFingerprint?"same-url-structural-change":"different-url-observed",
   evidence:"consecutive-human-captures"});
 }
 return {...sequence,captures:[...sequence.captures,next],relationships};
}

/** Attach a bounded candidate only to the exact consecutive capture pair.
 * Manual attestation remains separate and is required for generation hints.
 */
export function attachRecordedClick(sequence:DiscoverySequence,before:ApplicationDiscovery,capture:number,click:RecordedClick):DiscoverySequence{
 const edge=sequence.relationships.at(-1);
 if(!edge||edge.toCapture!==capture||sequence.captures.at(-1)?.capture!==capture||
    before.siteOrigin!==sequence.siteOrigin||before.pageFingerprint!==edge.from.pageFingerprint||
    before.stateFingerprint!==edge.from.stateFingerprint||before.status!=="observed")return sequence;
 const matches=before.controls.filter(c=>c.visible&&!c.disabled&&c.nameFingerprint===click.nameFingerprint&&(c.kind==="button"||c.kind==="link"));
 if(matches.length!==1||matches[0].index!==click.controlIndex||matches[0].kind!==click.controlKind||
    click.provenance!=="browser-reported-click"||click.kind!=="click")return sequence;
 return {...sequence,relationships:[...sequence.relationships.slice(0,-1),{...edge,recordedClick:{
   kind:"click",controlIndex:click.controlIndex,controlKind:click.controlKind,nameFingerprint:click.nameFingerprint,provenance:"browser-reported-click"
 }}]};
}

/** Annotate the latest observed relationship only. Match a unique, visible,
 * enabled named button/link in the exact saved before-state. The name is
 * supplied by the tester and used only for matching, never persisted here.
 */
export function attestDiscoveryClick(sequence:DiscoverySequence,before:ApplicationDiscovery,fromCapture:number,toCapture:number,controlName:unknown):DiscoverySequence{
 const edge=sequence.relationships.at(-1),latest=sequence.captures.at(-1);
 if(!edge||!latest||edge.fromCapture!==fromCapture||edge.toCapture!==toCapture||
    latest.capture!==toCapture||edge.interaction)throw Error("The latest state relationship is unavailable or already annotated.");
 if(before.source!=="guided-dom-observation"||before.siteOrigin!==sequence.siteOrigin||
    before.pageFingerprint!==edge.from.pageFingerprint||before.stateFingerprint!==edge.from.stateFingerprint)
  throw Error("The preceding captured state is unavailable.");
 if(typeof controlName!=="string"||!controlName.trim()||controlName.length>180)
  throw Error("Enter the exact visible control name (up to 180 characters).");
 const name=controlName.trim().replace(/\s+/g," ");
 const nameFingerprint=createHash("sha256").update(sequence.siteOrigin+"\0"+name).digest("hex");
 const matches=before.controls.filter(c=>c.nameFingerprint===nameFingerprint&&c.visible&&!c.disabled&&
   (c.kind==="button"||c.kind==="link"));
 if(matches.length!==1)throw Error("The name must match one visible, enabled button or link in the preceding captured state.");
 const control=matches[0];
 const interaction:ConfirmedInteraction={kind:"click",controlIndex:control.index,controlKind:control.kind as "button"|"link",
  nameFingerprint,provenance:"tester-attested"};
 return {...sequence,relationships:[...sequence.relationships.slice(0,-1),{...edge,interaction}]};
}

/** Explicit human confirmation of the latest recorded candidate, without
 * retyping or retaining its label. Browser-reported evidence remains distinct.
 */
export function confirmRecordedClick(sequence:DiscoverySequence,before:ApplicationDiscovery,fromCapture:number,toCapture:number):DiscoverySequence{
 const edge=sequence.relationships.at(-1),click=edge?.recordedClick;
 if(!edge||!click||edge.interaction||edge.fromCapture!==fromCapture||edge.toCapture!==toCapture||
    sequence.captures.at(-1)?.capture!==toCapture||before.siteOrigin!==sequence.siteOrigin||
    before.pageFingerprint!==edge.from.pageFingerprint||before.stateFingerprint!==edge.from.stateFingerprint)
  throw Error("The recorded relationship is unavailable or already confirmed.");
 const matches=before.controls.filter(c=>c.visible&&!c.disabled&&c.nameFingerprint===click.nameFingerprint&&(c.kind==="button"||c.kind==="link"));
 if(matches.length!==1||matches[0].index!==click.controlIndex||matches[0].kind!==click.controlKind)
  throw Error("The recorded control is not uniquely identifiable.");
 const interaction:ConfirmedInteraction={kind:"click",controlIndex:click.controlIndex,controlKind:click.controlKind,
  nameFingerprint:click.nameFingerprint,provenance:"tester-attested"};
 return {...sequence,relationships:[...sequence.relationships.slice(0,-1),{...edge,interaction}]};
}

/** One bounded, atomically replaced evidence file per guided sequence.
 * Kept separate from individual page observations and generation memory.
 */
export async function saveDiscoverySequence(workspace:string,sequence:DiscoverySequence):Promise<void>{
 if(!/^[a-f0-9-]{36}$/.test(sequence.evidenceId))throw Error("Invalid discovery evidence ID.");
 const scope=createHash("sha256").update(sequence.siteOrigin).digest("hex");
 const folder=join(workspace,"application-discovery-sequences",scope);
 await mkdir(folder,{recursive:true});
 const path=join(folder,sequence.evidenceId+".json"),temporary=path+"."+randomUUID()+".tmp";
 try{await writeFile(temporary,JSON.stringify(sequence,null,2)+"\n",{mode:0o600});await rename(temporary,path);}
 finally{await unlink(temporary).catch(()=>{});}
}
