import {isDeepStrictEqual} from "node:util";
import {sensitiveKey,confidentialResponseKey} from "./spec-model.js";
import type {ApiExecutionEvidence} from "./contracts.js";

export const hidden = "[redacted]";
export function privateField(name:string,extra:string[]=[]) {
  return sensitiveKey(name) || name.split("/").some(token =>
    confidentialResponseKey(token) || extra.some(key => token.toLowerCase() === key.toLowerCase()));
}
export function protect(value:unknown,depth=0,extra:string[]=[]):unknown {
  if (depth > 24) return hidden;
  if (typeof value === "string" && (sensitiveKey(value) || /\b(basic|bearer)\s+|https?:\/\/[^/]*@/i.test(value))) return hidden;
  if (Array.isArray(value)) return value.map(v => protect(v,depth+1,extra));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,privateField(k,extra) ? hidden : protect(v,depth+1,extra)]));
  return value;
}
export function omitBody(body:unknown,extra:string[]){
  return extra.includes("") || (extra.length>0 && typeof body==="string");
}
function safeText(text:string,extra:string[]=[],body=false):boolean {
  if (text === hidden) return true;
  let value:unknown;
  try { value = JSON.parse(text); } catch { value = text; }
  if(body && text && omitBody(value,extra)) return false;
  return isDeepStrictEqual(value,protect(value,0,extra));
}

// The store also accepts evidence from trusted adapters. Enforce the same
// exclusions when publishing or reopening a result from another producer.
export function safeEvidence(step:ApiExecutionEvidence,authenticated:boolean,extra:string[]=[]) {
  if (step.response) {
    const {bodyText,headers} = step.response;
    if (authenticated ? bodyText !== hidden : !safeText(bodyText,extra,true)) return false;
    for (const [key,value] of Object.entries(headers)) {
      if ((authenticated || privateField(key,extra)) ? value !== hidden : !safeText(value,extra)) return false;
    }
  }
  return step.assertions.every(({expected,actual,reason}) =>
    (reason === undefined || safeText(reason,extra)) &&
    (expected === undefined || safeText(expected,extra)) &&
    (actual === undefined || (authenticated ? actual === hidden : safeText(actual,extra))));
}
