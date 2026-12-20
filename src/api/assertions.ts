import {isDeepStrictEqual as equal} from "node:util";
import {randomUUID} from "node:crypto";
import {RE2JS} from "re2js";
import type {ApiAssertion, ApiExecutionEvidence, ApiRequest, ApiResponse, SpecificationRevision} from "./contracts.js";
import {sensitiveKey, type Shape} from "./spec-model.js";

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

function matches(value:unknown,s:Shape, budget={left:20000}):boolean {
  if (--budget.left < 0 || s.unsupported?.length || value === missing) return false;
  if (s.enum && !s.enum.some(item => item === value)) return false;
  if (s.nullable && value === null) return true;
  if (s.type === "integer" ? !Number.isSafeInteger(value) : s.type && valueType(value) !== s.type) return false;
  if (!s.type && !s.enum && !s.properties) return false;
  if (s.properties && valueType(value) !== "object") return false;
  if (s.format && !formatted(value,s.format)) return false;
  if (typeof value === "number") return Number.isFinite(value) &&
    (s.minimum === undefined || (s.exclusiveMinimum ? value > s.minimum : value >= s.minimum)) &&
    (s.maximum === undefined || (s.exclusiveMaximum ? value < s.maximum : value <= s.maximum));
  if (typeof value === "string") {
    const size = [...value].length;
    return size >= (s.minLength ?? 0) && size <= (s.maxLength ?? Infinity) &&
      (!s.pattern || RE2JS.compile(s.pattern).matcher(value).find());
  }
  if (Array.isArray(value)) return value.length >= (s.minItems ?? 0) && value.length <= (s.maxItems ?? Infinity)
    && !!s.items && value.every(x => matches(x,s.items!,budget));
  if (value && typeof value === "object") {
    if (s.required?.some(key => !Object.hasOwn(value,key))) return false;
    return Object.entries(value).every(([key,v]) => s.properties && Object.hasOwn(s.properties,key)
      ? matches(v,s.properties[key],budget) : s.additionalProperties !== false);
  }
  return !s.properties;
}

const hidden = "[redacted]";
export function protect(value:unknown,depth=0):unknown {
  if (depth > 24) return hidden;
  if (typeof value === "string" && (sensitiveKey(value) || /\b(basic|bearer)\s+|https?:\/\/[^/]*@/i.test(value))) return hidden;
  if (Array.isArray(value)) return value.map(v => protect(v,depth+1));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,sensitiveKey(k) ? hidden : protect(v,depth+1)]));
  return value;
}
export function decode(response:ApiResponse) {
  const text = Buffer.from(response.body).toString("utf8");
  if (!text.length) return missing;
  try { return JSON.parse(text) as unknown; } catch { return text; }
}
export function safeResponse(response:ApiResponse, body:unknown, authenticated:boolean) {
  const headers = Object.fromEntries(response.headers.map(([key,v]) =>
    [key,authenticated || sensitiveKey(key) ? hidden : String(protect(v)).slice(0,4096)]));
  const bodyText = authenticated ? hidden : body === missing ? "" : JSON.stringify(protect(body));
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
  request:ApiRequest, spec?:SpecificationRevision):ApiExecutionEvidence["assertions"][number] {
  const {check:c,id:assertionId} = assertion;
  const value = "pointer" in c ? fieldAt(body,c.pointer) : missing;
  const header = "name" in c ? response.headers.find(([k]) => k.toLowerCase() === c.name.toLowerCase())?.[1] : undefined;
  const sensitive = !!request.auth || ("pointer" in c && sensitiveKey(c.pointer)) || ("name" in c && sensitiveKey(c.name));
  function result(passed:boolean,actual:unknown,expected:unknown) {
    return {assertionId,passed,expected:display(expected),actual:sensitive ? hidden : display(actual)};
  }
  switch (c.kind) {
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
    case "schema": {
      const key = request.method+" "+request.path;
      const op = spec?.catalogue?.operations.find(o => o.key === key);
      const code = String(response.status);
      const match = op?.responses[code] ? code : op?.responses[code[0]+"XX"] ? code[0]+"XX" : "default";
      const schema = op?.responses[match]?.schema;
      const valid = spec?.id === c.specificationId && (!c.operationKey || c.operationKey === key) &&
        (!c.responseCode || c.responseCode === match) && !!schema && matches(value,schema);
      return result(valid,valid ? "matched" : "mismatch or unsupported schema",c);
    }
  }
}

export type Proposal = {origin:"documented"|"observed"|"inferred"} &
  ({check:ApiAssertion["check"]} | {followUp:string; capturePointer:string});
export function suggestions(request:ApiRequest, spec:SpecificationRevision | undefined, response:ApiResponse):Proposal[] {
  const proposals:Proposal[] = [];
  const key = request.method+" "+request.path;
  const op = spec?.catalogue?.operations.find(o => o.key === key);
  if (op && spec) {
    for (const [code,definition] of Object.entries(op.responses)) {
      if (/^\d{3}$/.test(code)) {
        proposals.push({origin:"documented",check:{kind:"status",op:"eq",expected:Number(code)}});
        if (definition.schema) proposals.push({origin:"documented",check:{kind:"schema",
          specificationId:spec.id,operationKey:key,responseCode:code,pointer:""}});
      }
    }
  }
  proposals.push({origin:"observed",check:{kind:"status",op:"eq",expected:response.status}});
  if (request.auth) return proposals;
  const body = decode(response);
  if (body && typeof body === "object" && !Array.isArray(body)) {
    for (const name of Object.keys(body).slice(0,32)) {
      if (!sensitiveKey(name) && name.length <= 160) proposals.push({origin:"observed",check:{kind:"exists",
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
