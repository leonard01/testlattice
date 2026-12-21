import {isDeepStrictEqual as equal} from "node:util";
import {randomUUID} from "node:crypto";
import {hidden,protect,privateField} from "./redaction.js";
import {validNumber} from "./numbers.js";
import {RE2JS} from "re2js";
import type {ApiAssertion, ApiExecutionEvidence, ApiRequest, ApiResponse, SpecificationRevision} from "./contracts.js";
import {sensitiveKey, type Shape} from "./spec-model.js";
import {ambiguous,bodyCheck,jsonMedia,representation} from "./representation.js";

export const missing = Symbol("missing");
export function fieldAt(body:unknown, pointer:string):unknown {
  let value = body;
  for (const token of pointer.split("/").slice(1)) {
    const key = token.replaceAll("~1","/").replaceAll("~0","~");
    if (!value || typeof value !== "object" || !Object.hasOwn(value,key) ||
        (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) return missing;
    value = (value as Record<string,unknown>)[key];
  }
  return value;
}
export function valueType(value:unknown) {
  return value === missing ? "missing" : value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}
function formatted(value:unknown,format:string):boolean {
  switch (format) {
    case "int32": return Number.isInteger(value) && Math.abs(Number(value)+0.5) <= 2147483647.5;
    case "int64": return Number.isSafeInteger(value);
    case "float": case "double": return Number.isFinite(value);
  }
  if (typeof value !== "string") return false;
  switch (format) {
    case "uuid": return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
    case "email": return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
    case "date": return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0,10) === value;
    case "date-time": return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)
      && formatted(value.slice(0,10),"date") && Number.isFinite(Date.parse(value));
    default: return false;
  }
}

function matches(value:unknown,s:Shape, budget:{left:number;unknown:Set<string>}):boolean {
  if (--budget.left < 0) { budget.unknown.add("validation budget"); return true; }
  for (const key of s.unsupported ?? []) budget.unknown.add(
    !sensitiveKey(key) && /^[a-z0-9 _-]{1,48}$/i.test(key) ? key : "unsupported keyword");
  if (value === missing) return false;
  if (s.enum && !s.enum.some(item => item === value)) return false;
  if (s.nullable && value === null) return true;
  if (s.type === "integer" ? !Number.isSafeInteger(value) : s.type && valueType(value) !== s.type) return false;
  if (!s.type && !s.enum && !s.properties) budget.unknown.add("incomplete schema");
  if (s.properties && valueType(value) !== "object") return false;
  if (s.format && !s.unsupported?.includes("format") && !formatted(value,s.format)) return false;
  if (typeof value === "number") return validNumber(value,s);
  if (typeof value === "string") {
    const size = [...value].length;
    return size >= (s.minLength ?? 0) && size <= (s.maxLength ?? Infinity) &&
      (!s.pattern || RE2JS.compile(s.pattern).matcher(value).find());
  }
  if (Array.isArray(value)) return value.length >= (s.minItems ?? 0) && value.length <= (s.maxItems ?? Infinity)
    && (!s.items || value.every(x => matches(x,s.items!,budget)));
  if (value && typeof value === "object") {
    if (s.required?.some(key => !Object.hasOwn(value,key))) return false;
    return Object.entries(value).every(([key,v]) => s.properties && Object.hasOwn(s.properties,key)
      ? matches(v,s.properties[key],budget) : s.additionalProperties !== false);
  }
  return !s.properties;
}

// Use the same supported constraints for response checks and offline samples.
export function checkShape(value:unknown,schema:Shape) {
  const budget = {left:20000,unknown:new Set<string>()};
  if (!matches(value,schema,budget)) return "invalid";
  return budget.unknown.size ? "unknown" : "valid";
}

export function decode(response:ApiResponse) {
  const text = Buffer.from(response.body).toString("utf8");
  if (!text.length) return missing;
  try { return JSON.parse(text) as unknown; } catch { return text; }
}
export function safeResponse(response:ApiResponse, body:unknown, authenticated:boolean,extra:string[]=[]) {
  const headers = Object.fromEntries(response.headers.map(([key,v]) =>
    [key,authenticated || privateField(key,extra) || (key === "location" && /[?#@]/.test(v)) ? hidden : String(protect(v)).slice(0,4096)]));
  const bodyText = authenticated ? hidden : body === missing ? "" : JSON.stringify(protect(body,0,extra));
  return {headers,bodyText:bodyText.length > 131072 ? hidden : bodyText};
}
function compare(value:unknown,op:string,expected:number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  switch (op) {
    case "eq": return value === expected;
    case "ne": return value !== expected;
    case "gt": return value > expected;
    case "gte": return value >= expected;
    case "lt": return value < expected;
    case "lte": return value <= expected;
    default: return false;
  }
}
function display(v:unknown) {
  return v === missing ? "<missing>" : JSON.stringify(protect(v)).slice(0,512);
}

export function evaluate(assertion:ApiAssertion, response:ApiResponse, body:unknown,
  request:ApiRequest, spec?:SpecificationRevision,extra:string[]=[]):ApiExecutionEvidence["assertions"][number] {
  const {check:c,id:assertionId} = assertion;
  const value = "pointer" in c ? fieldAt(body,c.pointer) : missing;
  const header = "name" in c ? response.headers.find(([k]) => k.toLowerCase() === c.name.toLowerCase())?.[1] : undefined;
  const sensitive = !!request.auth || ("pointer" in c && privateField(c.pointer,extra)) || ("name" in c && (privateField(c.name,extra) || (c.name.toLowerCase() === "location" && /[?#@]/.test(header ?? ""))));
  function result(passed:boolean,actual:unknown,expected:unknown) {
    return {assertionId,passed,outcome:passed ? "passed" as const : "failed" as const,expected:sensitive ? hidden : display(protect(expected,0,extra)),actual:sensitive ? hidden : display(protect(actual,0,extra))};
  }
  switch (c.kind) {
    case "status-set": return result(c.selectors.some(code=>code===String(response.status) ||
      code==="2XX" && response.status>=200 && response.status<300),response.status,c.selectors);
    case "status": return result(compare(response.status,c.op,c.expected),response.status,c);
    case "status-range": return result(response.status >= c.min && response.status <= c.max,response.status,c);
    case "exists": return result((value !== missing) === c.expected,value,c.expected);
    case "type": return result(valueType(value) === c.expected,valueType(value),c.expected);
    case "number": return result(compare(value,c.op,c.expected),value,c);
    case "number-range": return result(typeof value === "number" && value >= c.min && value <= c.max,value,c);
    case "length": {
      const length = Array.isArray(value) ? value.length : missing;
      return result(compare(length,c.op,c.expected),length,c);
    }
    case "body": return result(c.op === "eq" ? equal(value,c.expected) :
      c.op === "array-contains" ? Array.isArray(value) && value.some(v => equal(v,c.expected)) :
      typeof value === "string" && typeof c.expected === "string" && value.includes(c.expected),value,c);
    case "header": return result(c.op === "contains" ? !!header?.includes(c.expected) : header === c.expected,
      header ?? missing,c);
    case "header-exists": return result((header !== undefined) === c.expected,header ?? missing,c.expected);
    case "response-time": return result(response.durationMs <= c.maximumMs,response.durationMs,c);
    case "representation":
    case "documented-status":
    case "schema": {
      const key = request.method+" "+request.path;
      const op = spec?.catalogue?.operations.find(o => o.key === key);
      const code = String(response.status);
      const match = [code,code[0]+"XX","default"].find(k => op && Object.hasOwn(op.responses,k));
      const report = (outcome:"passed"|"failed"|"unverified",reason:string) => ({
        ...result(outcome === "passed",response.status,c),outcome,reason:reason.slice(0,512),selector:match,
      });
      if (spec?.id !== c.specificationId || !op || (c.operationKey && c.operationKey !== key))
        return report("unverified","Specification or operation unavailable");
      if (c.responseCode && c.responseCode !== match) return report("failed","Different documented status selector");
      if (c.kind === "documented-status") return report("passed","Documented status matched");
      const branch=match?op.responses[match]:undefined;
      const schema=branch?.schema;
      if(branch?.media?.length){
        const types=response.headers.filter(([k])=>k.toLowerCase()==="content-type");
        const actual=types.length===1?types[0][1].split(";")[0].trim().toLowerCase():"";
        const expected=representation(branch,request);
        if(!actual || !branch.media.some(m=>m===actual || m.endsWith("/*") && actual.startsWith(m.slice(0,-1))) ||
            expected && !expected.includes("*") && actual!==expected)
          return report("failed","Missing or unexpected response content type");
        if(ambiguous(branch,request)) return report("unverified","Unresolved documented representation");
        if(!jsonMedia(actual)){
          if(!expected || c.kind==="schema") return report("unverified","Documented alternative has no applicable JSON check");
          return report("passed","Documented media type matched. Body semantics not verified.");
        }
        if(!schema){
          try { JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(response.body)); }
          catch { return report("failed","Invalid JSON"); }
          return report("passed","Documented JSON media and syntax matched. No schema constraints checked.");
        }
      }
      if (!schema && c.byStatus && (!match || !op.responses[match]?.limitation || c.byStatus==="partial"))
        return report("passed","Status only for this response. No applicable schema assertion.");
      if (!schema) return report("unverified","No documented schema for this status");
      let json:unknown;
      try { json = JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(response.body)); }
      catch { return report("failed","Invalid JSON"); }
      const budget = {left:20000,unknown:new Set<string>()};
      const valid = matches(fieldAt(json,c.kind==="schema"?c.pointer:""),schema,budget);
      const detail = budget.unknown.size ? "Unsupported rules include "+[...budget.unknown].join(", ") : "";
      if (!valid) return report("failed",["Schema violation",detail].filter(Boolean).join(". "));
      if(detail && c.byStatus==="partial" && !budget.unknown.has("validation budget"))
        return report("passed","Supported constraints only. "+detail);
      return detail ? report("unverified",detail) : report("passed","Schema matched");
    }
  }
}

export type Proposal = {origin:"documented"|"observed"|"inferred"} &
  ({check:ApiAssertion["check"]} | {followUp:string; capturePointer:string});
export function suggestions(request:ApiRequest, spec:SpecificationRevision | undefined, response:ApiResponse,extra:string[]=[]):Proposal[] {
  const proposals:Proposal[] = [];
  const key = request.method+" "+request.path;
  const op = spec?.catalogue?.operations.find(o => o.key === key);
  if (op && spec) {
    for (const [code,definition] of Object.entries(op.responses)) {
      const source = {specificationId:spec.id,operationKey:key,responseCode:code};
      proposals.push({origin:"documented",check:/^\d{3}$/.test(code)
        ? {kind:"status",op:"eq",expected:Number(code)} : {kind:"documented-status",...source}});
      const kind=bodyCheck(definition,request);
      if(kind==="schema") proposals.push({origin:"documented",check:{kind,...source,pointer:""}});
      if(kind==="representation") proposals.push({origin:"documented",check:{kind,...source}});
    }
  }
  proposals.push({origin:"observed",check:{kind:"status",op:"eq",expected:response.status}});
  if (request.auth) return proposals;
  const body = decode(response);
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const name of Object.keys(body).slice(0,32)) {
      if (!privateField(name,extra) && name.length <= 160) proposals.push({origin:"observed",check:{kind:"exists",
        pointer:"/"+name.replaceAll("~","~0").replaceAll("/","~1"),expected:true}});
    }
    const candidate = "GET "+request.path+"/{id}";
    if (request.method === "POST" && ["number","string"].includes(valueType(fieldAt(body,"/id"))) &&
        spec?.catalogue?.operations.some(o => o.key === candidate && o.selected && o.supported))
      proposals.push({origin:"inferred",followUp:candidate,capturePointer:"/id"});
  }
  return proposals;
}

export function decideSuggestion(p:Proposal,accept:boolean):ApiAssertion | {followUp:string;capturePointer:string} | undefined {
  if (accept !== true) return;
  if ("followUp" in p) return {followUp:p.followUp,capturePointer:p.capturePointer};
  return {id:randomUUID(),origin:"human-confirmed",suggestedFrom:p.origin,check:structuredClone(p.check)};
}
