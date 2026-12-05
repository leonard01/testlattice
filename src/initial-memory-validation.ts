import type {PageSnapshot} from "./inspect.js";
import type {MemoryTraceEntry} from "./generation-memory-trace.js";
type Context={hints:string[];trace:MemoryTraceEntry[]};
const parse=(raw:string):any=>{try{return JSON.parse(raw);}catch{return null;}};
// A bounded entry snapshot cannot prove the state of a later page. Only
// validate an explicit first click; never infer later-step absence from it.
// Withholding is per-generation, not permanent invalidation of the store.
export function filterInitialMemoryHints(snapshot:PageSnapshot,baseURL:string,requirements:string,control:Context,state:Context){
 const first=requirements.trim().split(/\r?\n|(?<=[.!?])\s+|,\s*then\s+/i)[0]?.trim().replace(/\.$/,"")??"";
 const subject=/^Click ([\p{L}][\p{L}\p{N} _'-]{0,79})$/iu.exec(first)?.[1];
 const retain=(context:Context,predicate:(raw:string)=>boolean):Context=>{
  const hints:string[]=[],trace:MemoryTraceEntry[]=[];
  for(const [index,raw] of context.hints.entries())if(predicate(raw)){
   hints.push(raw);if(context.trace[index])trace.push(context.trace[index]);
  }
  return {hints,trace};
 };
 // A redirect is not evidence about the originally requested page.
 if(snapshot.url!==new URL(baseURL).href)return {control:{hints:[],trace:[]},state:{hints:[],trace:[]},withheld:control.hints.length+state.hints.length};
 if(!subject)return {control,state,withheld:0};
 const matches=snapshot.controls.filter(c=>c.name===subject||c.visibleText===subject).filter(c=>!c.hidden);
 const current=matches.length===1&&!matches[0].disabled?matches[0]:undefined;
 const compatible=(kind:string)=>!!current&&(current.kind===kind||(kind==="combobox"&&current.kind==="select"));
 const controlResult=retain(control,raw=>{
  const h=parse(raw);
  return !(h?.operation==="click"&&h.target?.by==="role"&&h.target.name===subject)||compatible(h.target.role);
 });
 const entry=state.hints.map(parse).filter(h=>h?.control===subject&&h.context==="historical entry state"&&!h.previousControl);
 const anchorOK=!!current&&entry.every(h=>compatible(h.observedKind));
 const stateResult=retain(state,raw=>{
  const h=parse(raw);
  if(!h)return false;
  if(h.control===subject&&!h.previousControl&&h.context==="historical entry state")return compatible(h.observedKind);
  if((h.precedingControls?.[0]??h.previousControl)!==subject)return true;
  if(!anchorOK)return false;
  return h.provenance!=="successful-run-observation"||compatible("button");
 });
 return {control:controlResult,state:stateResult,withheld:control.hints.length+state.hints.length-controlResult.hints.length-stateResult.hints.length};
}
