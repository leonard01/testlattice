import type { Page } from "playwright";
import {setTimeout as delay} from "node:timers/promises";
import type {Arm,Scope} from "../demo/conditional-graph.js";
import {readPinnedDiscoveryIdentity} from "./application-discovery.js";
import type {ConditionLeaf,Group} from "./visual-graph.js";

export type Probe = {selector:string; identity:string; source?:string};
export type Gate = {id:string;scope:Scope;offset:number;page:string;timeoutMs:number;tree:Group;probes:(Probe|null)[]};
export type Program = {gates:Gate[]; steps:Map<string,{scope:Scope;page:string;owner:string}>};
type Outcome = Arm|"ERROR"|"not evaluated";
type Observation = {path:string;type:string;expected?:string;observed?:string|number|boolean;outcome:Outcome;durationMs:number};
export type Decision = {id:string;outcome:Outcome;durationMs:number;leaves:Observation[];
  reach:"selected"|"not taken"|"unknown"|"skipped"; error?:string};
type Value = string|number|boolean;
type Observe = (leaf:ConditionLeaf,probe:Probe|null)=>Promise<Value>;

export function reach(scope:Scope, decisions:Decision[]) {
  for (const {id,arm} of scope) {
    const choice = decisions.find(d=>d.id===id)?.outcome;
    if (choice!=="TRUE" && choice!=="FALSE") return "unknown";
    if (choice!==arm) return "not taken";
  }
  return "selected";
}

export function unobserved(gate:Gate, state:Decision["reach"]):Decision {
  const leaves:Observation[]=[];
  function collect(group:Group,path:string) {
    group.children.forEach((child,i)=>{
      const key=path+"."+(i+1);
      if ("children" in child) collect(child,key);
      else leaves.push({path:key,type:child.type,expected:child.expected,outcome:"not evaluated",durationMs:0});
    });
  }
  collect(gate.tree,"1");
  return {id:gate.id,reach:state,outcome:"not evaluated",durationMs:0,leaves};
}

class ObservationError extends Error {}
function requireObservation(ok:unknown,message:string):asserts ok {
  if (!ok) throw new ObservationError(message);
}

export function matchesCondition(leaf:ConditionLeaf, actual:Value, page:string) {
  const {type,expected,compare}=leaf;
  switch(type) {
    case "URL matches": return actual===new URL(expected!,page).href;
    case "text equals": case "input value": return actual===expected;
    case "text contains": return String(actual).includes(expected!);
    case "text excludes": return !String(actual).includes(expected!);
    case "count": {
      const n=Number(expected),count=Number(actual);
      return {"=":count===n,"!=":count!==n,"<":count<n,"<=":count<=n,">":count>n,">=":count>=n}[compare!];
    }
    case "exists": case "visible": case "enabled": case "checked": return actual===true;
    case "not exists": case "not visible": case "disabled": case "unchecked": return actual===false;
    default: throw new ObservationError("Unsupported observation.");
  }
}

// Poll the whole expression. A partial last sample never replaces a completed
// FALSE sample. A technical failure observed before the deadline always wins.
export async function evaluateCondition(gate:Gate,observe:Observe,signal?:AbortSignal):Promise<Decision> {
  const start=performance.now(), deadline=start+(gate.timeoutMs || 1500);
  const elapsed=()=>Math.round(performance.now()-start);
  const expired=new ObservationError("No complete observation within the shared time limit.");
  let last:Decision|undefined;
  for (;;) {
    const sample=unobserved(gate,"selected");
    const indices=new Map(sample.leaves.map((l,i)=>[l.path,i]));
    async function evaluate(group:Group,path:string):Promise<boolean> {
      const and=group.op==="AND";
      for (const [i,child] of group.children.entries()) {
        const key=path+"."+(i+1);
        let pass:boolean;
        if ("children" in child) pass=await evaluate(child,key);
        else {
          const index=indices.get(key)!, evidence=sample.leaves[index], began=performance.now();
          signal?.throwIfAborted();
          if (began>=deadline) throw expired;
          const controller=new AbortController();
          const timer=delay(Math.max(1,Math.ceil(deadline-began)),undefined,
            {signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal}).then(()=>{throw expired;});
          try {
            const value=await Promise.race([observe(child,gate.probes[index]),timer]);
            signal?.throwIfAborted();
            if (performance.now()>deadline) throw expired;
            pass=matchesCondition(child,value,gate.page);
            evidence.observed=value;
            evidence.outcome=pass?"TRUE":"FALSE";
          } catch(error) {
            evidence.outcome="ERROR";
            throw error;
          } finally {
            controller.abort();
            evidence.durationMs=Math.round(performance.now()-began);
          }
        }
        if (pass!==and) return pass;
      }
      return and;
    }
    try {
      const pass=await evaluate(gate.tree,"1");
      sample.outcome=pass?"TRUE":"FALSE";
      last=sample;
      if (pass || !gate.timeoutMs) return {...sample,durationMs:elapsed()};
      const remaining=deadline-performance.now();
      if (remaining>0) await delay(Math.min(100,Math.ceil(remaining)),undefined,{signal});
      signal?.throwIfAborted();
      if (performance.now()>=deadline) return {...sample,durationMs:elapsed()};
    } catch(error) {
      signal?.throwIfAborted();
      if (error===expired && last) return {...last,durationMs:elapsed()};
      return {...sample,durationMs:elapsed(),outcome:"ERROR",
        error:error instanceof ObservationError ? error.message : "Browser, selector or page verification failed."};
    }
  }
}

export function observeCondition(page:Page,gate:Gate,check:()=>Promise<void>):Observe {
  return async ({type},probe)=>{
    await check();
    requireObservation(page.url()===gate.page,"The active page changed.");
    if (type==="URL matches") return gate.page;
    requireObservation(probe,"Missing observation binding.");
    // Native CSS lookup has no Playwright actionability or implicit locator waits.
    const amount=await page.evaluate(css=>document.querySelectorAll(css).length,probe.selector);
    if (type==="count") {
      await check();
      return amount;
    }
    const existence=type==="exists" || type==="not exists", visibility=type==="visible" || type==="not visible";
    if (!amount && (existence || visibility)) {
      await check();
      return false;
    }
    requireObservation(amount===1,amount?"Ambiguous saved element.":"Required element is missing.");
    const handle=await page.evaluateHandle(css=>document.querySelector(css)!,probe.selector);
    try {
      requireObservation(probe.identity && await readPinnedDiscoveryIdentity(page,handle,gate.page,probe.identity,probe.source)===probe.identity,
        "Saved element identity changed.");
      const value=await handle.evaluate((el,{type,selector})=>{
        if (!(el instanceof HTMLElement) || !el.isConnected || document.querySelectorAll(selector).length!==1 ||
            document.querySelector(selector)!==el || el.closest('input[type=password], [contenteditable=true]')) return;
        if (type==="exists" || type==="not exists") return true;
        if (type==="visible" || type==="not visible") {
          const rect=el.getBoundingClientRect();
          return rect.width>0 && rect.height>0 && getComputedStyle(el).visibility==="visible";
        }
        if (type==="enabled" || type==="disabled") return !el.matches(":disabled") && !el.closest('[aria-disabled=true],[inert]');
        if (type==="checked" || type==="unchecked") {
          if (el instanceof HTMLInputElement && el.type==="checkbox" && !el.indeterminate) return el.checked;
          if (el.matches('[role=checkbox][aria-checked=true],[role=checkbox][aria-checked=false]')) return el.getAttribute("aria-checked")==="true";
          return;
        }
        if (el.closest("form")?.querySelector("input[type=password]") ||
          /password|passcode|user.?name|secret|token|one.time|credit.card|cc-|login|email|otp/i.test(
            ["id","name","autocomplete","aria-label"].map(k=>el.getAttribute(k)).join(" "))) return;
        const text=type==="input value" ?
          (el instanceof HTMLInputElement && ["text","search"].includes(el.type) || el instanceof HTMLTextAreaElement ? el.value:undefined)
          : el.textContent;
        if (text!=null && text.length<=2000 && !/bearer\s|password|passcode|secret|token|api.?key|authorization|@|\d{12}/i.test(text)) return text;
      },{type,selector:probe.selector});
      await check();
      requireObservation(value!==undefined,"Unsupported, sensitive or unavailable observation.");
      return value;
    } finally { await handle.dispose(); }
  };
}
