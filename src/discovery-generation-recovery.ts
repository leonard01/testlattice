import type {PageSnapshot} from "./inspect.js";
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const simpleTarget=(v:unknown):string|undefined=>{
 if(!object(v))return;
 if(v.by==="role"&&Object.keys(v).every(k=>["by","role","name"].includes(k)))return typeof v.name==="string"?v.name:undefined;
 if(v.by==="intent"&&Object.keys(v).every(k=>["by","role","value"].includes(k)))return typeof v.value==="string"?v.value:undefined;
 if(v.by==="text"&&Object.keys(v).every(k=>["by","value"].includes(k)))return typeof v.value==="string"?v.value:undefined;
};
/** Correct a named click on a historically observed link only when the
 * requested click prefix and draft click prefix both exactly match a
 * tester-attested path or a single approved execution transition with
 * a uniquely visible current trigger. Role-free intent re-resolves live.
 * Never add steps, force a historical locator, or change explicit roles.
 */
export function recoverDiscoveryLinkRoles(value:unknown,requirements:string,snapshot:PageSnapshot,hints:readonly string[]){
 if(!object(value)||!Array.isArray(value.steps)||!hints.length)return {value,repairs:[] as string[]};
 // Do not automatically relax a role when the request contains explicit
 // negative or conditional action constraints, even after the click prefix.
 // This deliberately withholds some otherwise safe repairs rather than
 // interpreting arbitrary natural language as authorization.
 if(/\b(?:do not|don\u2019t|don\x27t|never|must not|should not|unless|only if|except|instead of|without)\b/i.test(requirements))return {value,repairs:[] as string[]};
 const steps=value.steps,first=steps[0];
 if(!object(first)||!object(first.action)||first.action.kind!=="navigate"||first.action.url!==snapshot.url)return {value,repairs:[] as string[]};
 // Deliberately accept only a prefix of simple positive click imperatives.
 // Compound/scoped/negative requests, omitted clicks and changed paths
 // remain advisory-only. Match full clause text against known names below.
 const clauses=requirements.trim().split(/\r?\n|(?<=[.!?])\s+|,\s*then\s+/i).map(s=>s.trim().replace(/\.$/,""));
 const requested:string[]=[];
 for(const clause of clauses){
  const match=/^(?:Click|click) (.+)$/.exec(clause);
  if(!match)break;
  requested.push(match[1]);
 }
 const evidence=hints.flatMap(raw=>{
  try{const h:unknown=JSON.parse(raw);return object(h)&&typeof h.control==="string"&&["tester-approved-name","successful-run-observation"].includes(String(h.provenance))?[h]:[];}catch{return [];}
 });
 const repairs:string[]=[];
 const prefix:string[]=[];
 let eligible=true;
 const updated=steps.map((step:unknown,i:number)=>{
  if(i===0||!eligible)return step;
  if(!object(step)||!object(step.action)||step.action.kind!=="click"){eligible=false;return step;}
  const action=step.action,target=action.target,name=simpleTarget(target);
  if(!name||requested[i-1]!==name){eligible=false;return step;}
  const history=[...prefix];prefix.push(name);
  if(!history.length||!object(target)||!(target.by==="role"||target.by==="intent")||
     typeof target.role!=="string")return step;
  // If the name already occurs on the initial page, current DOM evidence
  // may conflict with historical later-state knowledge. Leave unchanged.
  if(snapshot.controls.some(c=>c.name===name||c.visibleText===name))return step;
  const matches=evidence.filter(h=>{
    if(h.control!==name||h.previousControl!==history.at(-1)||
       JSON.stringify(h.precedingControls??[])!==JSON.stringify(history.slice(0,-1)))return false;
    if(h.provenance==="tester-approved-name")return h.context==="historical subsequent state"&&h.previousInteraction==="tester-attested click";
    // Execution retrieval has already excluded unapproved, stale, conflicting
    // and quarantined transitions. Never stitch execution-derived hops.
    if(h.provenance!=="successful-run-observation"||h.context!=="historical observed subsequent state"||
       h.previousInteraction!=="observed successful button click"||history.length!==1)return false;
    const trigger=history[0];
    const current=snapshot.controls.filter(c=>c.name===trigger||c.visibleText===trigger);
    if(current.length!==1||current[0].kind!=="button"||current[0].hidden||current[0].disabled)return false;
    const prior=steps[1];
    if(!object(prior)||!object(prior.action)||!object(prior.action.target))return false;
    const t=prior.action.target;
    return (t.by==="role"&&t.role==="button")||(t.by==="intent"&&(t.role===undefined||t.role==="button"));
  });
  if(matches.length!==1||matches[0].observedKind!=="link")return step;
  // Links are not in the supported role enum. Resolve the approved name
  // at runtime rather than preserving a guessed (or invalid) role.
  repairs.push("discovery-link-intent:steps["+i+"].action.target");
  return {...step,action:{...action,target:{by:"intent",value:name}}};
 });
 return {value:repairs.length?{...value,steps:updated}:value,repairs};
}
