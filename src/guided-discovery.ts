import { randomUUID } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { browserRequestDecision } from "./browser-request-policy.js";
import { ensureAllowedNavigation } from "./inspect.js";
import { captureGuidedDiscovery, saveApplicationDiscovery, discoveryNameReview, type DiscoveryNameCandidate, type ApplicationDiscovery } from "./application-discovery.js";
import { newDiscoverySequence, appendDiscoveryCapture, attestDiscoveryClick, attachRecordedClick, confirmRecordedClick, saveDiscoverySequence, MAX_GUIDED_CAPTURES, type DiscoverySequence } from "./discovery-sequence.js";

import { createClickInterval, installGuidedClickRecorder, type ClickInterval } from "./guided-click-recorder.js";

const SESSION_MS=15*60*1000;
const MAX_CAPTURES=MAX_GUIDED_CAPTURES;
interface Session {
 id:string; origin:string; browser:Browser; ownsBrowser:boolean; context:BrowserContext; page:Page;
 timer:ReturnType<typeof setTimeout>; captures:number; sequence:DiscoverySequence; recorder?:ClickInterval; previous?:ApplicationDiscovery; pendingAttestation?:{before:ApplicationDiscovery;fromCapture:number;toCapture:number}; response?:{url:string;status:number};
}

/** A single short-lived browser session for explicit human navigation.
 * No credentials, browser storage, network bodies, or traces are exported.
 * Same-origin writes are permitted for manual login; this is not read-only
 * exploration or a network sandbox. External identity providers unsupported.
 */
export function createGuidedDiscovery(workspace:string,suppliedBrowser?:Browser){
 let session:Session|undefined;
 let busy=false;
 async function close(id?:string){
  const current=session;
  if(!current||id!==undefined&&id!==current.id)return false;
  session=undefined;
  clearTimeout(current.timer);
  try{await current.context.close();}catch{}
  if(current.ownsBrowser)try{await current.browser.close();}catch{}
  return true;
 }
 async function start(baseURL:string,recordClicks=false){
  if(busy||session)throw Error("Close the existing guided discovery session first.");
  const entry=ensureAllowedNavigation(baseURL,new URL(baseURL));
  busy=true;
  let browser:Browser|undefined,context:BrowserContext|undefined;
  try{
   browser=suppliedBrowser??await chromium.launch({headless:false});
   context=await browser.newContext({serviceWorkers:"block",acceptDownloads:false});
   await context.route("**/*",route=>{
    if(browserRequestDecision(route.request(),entry.origin)==="blocked")return route.abort("blockedbyclient");
    return route.fallback();
   });
   const page=await context.newPage();
   const id=randomUUID();
   const timer=setTimeout(()=>{void close(id);},SESSION_MS);
   timer.unref();
   const current:Session={id,origin:entry.origin,browser,ownsBrowser:!suppliedBrowser,context,page,timer,captures:0,sequence:newDiscoverySequence(entry.origin)};
   session=current;
   if(recordClicks){
    current.recorder=createClickInterval();
    await installGuidedClickRecorder(context,page,entry.origin,current.recorder);
   }
   page.on("close",()=>{void close(id);});
   context.on("page",popup=>{if(popup!==page)void popup.close().catch(()=>{});});
   page.on("framenavigated",frame=>{
    if(frame!==page.mainFrame())return;
    try{ensureAllowedNavigation(frame.url(),entry);}
    catch{void close(id);}
   });
   page.on("response",response=>{
    try{
     const request=response.request();
     if(request.isNavigationRequest()&&request.frame()===page.mainFrame())
      current.response={url:response.url(),status:response.status()};
    }catch{}
   });
   await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:10000});
   if(session!==current||page.isClosed())throw Error("Guided browser left the application or was closed.");
   return {id,expiresAt:new Date(Date.now()+SESSION_MS).toISOString(),maxCaptures:MAX_CAPTURES,recordClicks};
  }catch{
   if(session)await close(session.id);
   else{await context?.close().catch(()=>{});if(!suppliedBrowser)await browser?.close().catch(()=>{});}
   throw Error("Could not open the guided browser. Use an authorised same-origin application.");
  }finally{busy=false;}
 }
 async function capture(id:string,reviewNames=false){
  if(busy)throw Error("A guided operation is already running.");
  const current=session;
  if(!current||current.id!==id||current.page.isClosed())throw Error("Guided discovery session is closed or expired.");
  if(current.captures>=MAX_CAPTURES)throw Error("Capture limit reached. Close this session and start another.");
  busy=true;
  try{
   current.pendingAttestation=undefined;
   const recorded=current.recorder?.take();
   const url=current.page.url();
   const status=current.response?.url===url.split("#")[0]?current.response.status:null;
   const candidates:DiscoveryNameCandidate[]=[];
   const discovery=await captureGuidedDiscovery(current.page,current.origin,status,reviewNames?candidates:undefined);
   if(session!==current)throw Error("Guided discovery session closed during capture.");
   current.captures++;
   const saved=discovery.status==="observed"||discovery.status==="partial";
   let sequenceSaved=false;
   if(saved){
    await saveApplicationDiscovery(workspace,discovery);
    let next=appendDiscoveryCapture(current.sequence,discovery,current.captures);
    if(recorded&&current.previous)next=attachRecordedClick(next,current.previous,current.captures,recorded);
    try{
     await saveDiscoverySequence(workspace,next);
     const edge=next.relationships.at(-1);
     if(current.previous&&edge?.toCapture===current.captures)
      current.pendingAttestation={before:current.previous,fromCapture:edge.fromCapture,toCapture:edge.toCapture};
     current.sequence=next;current.previous=discovery;sequenceSaved=true;
     current.recorder?.arm(discovery);
    }catch{
     // The observation exists, but a failed sequence write creates a gap.
    }
   }
   return {discovery,saved,nameReview:saved&&reviewNames?discoveryNameReview(discovery,candidates):undefined,captures:current.captures,maxCaptures:MAX_CAPTURES,sequenceSaved,
    observedRelationships:current.sequence.relationships.length,
    recordedClick:current.pendingAttestation?current.sequence.relationships.at(-1)?.recordedClick:undefined,
    attestation:current.pendingAttestation?{fromCapture:current.pendingAttestation.fromCapture,toCapture:current.pendingAttestation.toCapture}:undefined};
  }finally{busy=false;}
 }
 async function attest(id:string,fromCapture:unknown,toCapture:unknown,controlName:unknown,confirmRecorded=false){
  if(busy)throw Error("A guided operation is already running.");
  const current=session;
  if(!current||current.id!==id||current.page.isClosed())throw Error("Guided discovery session is closed or expired.");
  const pending=current.pendingAttestation;
  if(!pending||pending.fromCapture!==fromCapture||pending.toCapture!==toCapture)
   throw Error("Capture the next distinct state before annotating its relationship.");
  busy=true;
  try{
   const next=confirmRecorded?confirmRecordedClick(current.sequence,pending.before,pending.fromCapture,pending.toCapture):
    attestDiscoveryClick(current.sequence,pending.before,pending.fromCapture,pending.toCapture,controlName);
   await saveDiscoverySequence(workspace,next);
   current.sequence=next;current.pendingAttestation=undefined;
   return {saved:true,provenance:"tester-attested"};
  }finally{busy=false;}
 }
 return {start,capture,attest,close,isOpen:()=>!!session||busy};
}
