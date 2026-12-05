import {createHash} from "node:crypto";
import type {BrowserContext, Page} from "playwright";
import type {ApplicationDiscovery} from "./application-discovery.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export interface RecordedClick {
 kind:"click";controlIndex:number;controlKind:"button"|"link";nameFingerprint:string;
 provenance:"browser-reported-click";
}
type Interval={before:ApplicationDiscovery;count:number;candidate?:RecordedClick};

/** Only one candidate per capture interval. Other reported interactions
 * invalidate it. No event history, input values, keys, or raw names stored.
 * A page can fabricate or suppress binding calls; this is advisory evidence,
 * not a trusted audit log or proof of causality.
 */
export function createClickInterval(){
 let interval:Interval|undefined;
 return {
  arm(before:ApplicationDiscovery){interval={before,count:0};},
  take(){const previous=interval;interval=undefined;return previous?.count===1?previous.candidate:undefined;},
  receive(url:string,payload:unknown){
   const current=interval;if(!current)return;
   current.count=Math.min(2,current.count+1);
   if(current.count!==1){current.candidate=undefined;return;}
   const before=current.before;
   if(before.status!=="observed"||hash(url)!==before.pageFingerprint||!payload||typeof payload!=="object")return;
   const event=payload as Record<string,unknown>;
   if(event.kind!=="click"||(event.controlKind!=="button"&&event.controlKind!=="link")||
      typeof event.name!=="string"||!event.name.trim()||event.name.length>180)return;
   const fingerprint=hash(before.siteOrigin+"\0"+event.name.trim().replace(/\s+/g," "));
   const controls=before.controls.filter(c=>c.visible&&!c.disabled&&c.nameFingerprint===fingerprint&&(c.kind==="button"||c.kind==="link"));
   if(controls.length!==1||controls[0].kind!==event.controlKind)return;
   current.candidate={kind:"click",controlIndex:controls[0].index,controlKind:event.controlKind,nameFingerprint:fingerprint,provenance:"browser-reported-click"};
  }
 };
}
export type ClickInterval=ReturnType<typeof createClickInterval>;

/** Installed only for explicitly opted-in guided sessions. Listen in the
 * capture phase, before normal application click handlers. Other interactions
 * invalidate the interval without transmitting details. Native and explicit
 * role buttons/links only; closed shadow roots, frames, programmatic clicks
 * and events suppressed by the application are not supported.
 */
export async function installGuidedClickRecorder(context:BrowserContext,page:Page,origin:string,interval:ClickInterval){
 const binding="__guidedDiscoveryInteraction";
 await context.exposeBinding(binding,(source,payload:unknown)=>{
  if(source.page!==page||source.frame!==page.mainFrame())return;
  const url=source.frame.url();
  try{if(new URL(url).origin!==origin)return;}catch{return;}
  interval.receive(url,payload);
 });
 await context.addInitScript(({binding,origin})=>{
  if(window.top!==window||location.origin!==origin)return;
  const send=(payload:unknown)=>{
   const callback=(window as unknown as Record<string,(payload:unknown)=>Promise<unknown>>)[binding];
   if(typeof callback==="function")void callback(payload).catch(()=>{});
  };
  const invalidate=(event:Event)=>{if(event.isTrusted)send({kind:"other"});};
  window.addEventListener("input",invalidate,true);
  window.addEventListener("change",invalidate,true);
  window.addEventListener("keydown",invalidate,true);
  window.addEventListener("click",event=>{
   if(!event.isTrusted)return;
   const target=event.target instanceof Element?event.target.closest("button,a[href],area[href],[role=button],[role=link],input[type=button],input[type=submit],input[type=reset],input[type=image]"):null;
   if(!(target instanceof HTMLElement)||target.matches(":disabled,[aria-disabled=true]")){send({kind:"other"});return;}
   const role=(target.getAttribute("role")??"").split(/\s+/)[0];
   const kind=role==="button"||role==="link"?role:target.matches("a[href],area[href]")?"link":"button";
   const referenced=(target.getAttribute("aria-labelledby")??"").split(/\s+/).slice(0,8).map(id=>document.getElementById(id)?.textContent??"").join(" ");
   const associated=Array.from((target as HTMLInputElement).labels??[]).slice(0,4).map(l=>{
    const copy=l.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("input,select,textarea,button,output").forEach(n=>n.remove());
    return copy.textContent??"";
   }).join(" ");
   const name=(referenced||target.getAttribute("aria-label")||associated||target.getAttribute("placeholder")||
    (target.matches("button,a[href]")?target.textContent:"")||"").trim().replace(/\s+/g," ").slice(0,180);
   if(!name){send({kind:"other"});return;}
   send({kind:"click",controlKind:kind,name});
  },true);
 },{binding,origin});
}
