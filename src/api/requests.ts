import {randomUUID} from "node:crypto";
import {requestSchema, type ApiRequest, type ApiTest, type JsonValue, type SpecificationRevision} from "./contracts.js";
import {sensitiveKey, type Shape} from "./spec-model.js";

function representative(s:Shape, budget:{left:number}):JsonValue {
  if (--budget.left < 0) throw new Error("Populate this large schema manually.");
  if (s.enum?.length) return s.enum[0];
  if (s.type === "object" || s.properties) {
    return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([name]) => !sensitiveKey(name))
      .map(([name,child]) => [name,representative(child,budget)]));
  }
  if (s.type === "array") {
    const count = Math.min(s.maxItems ?? Infinity,Math.max(1,s.minItems ?? 1));
    if (count > 32) throw new Error("Populate large arrays manually.");
    return Array.from({length:count},() => representative(s.items ?? {},budget));
  }
  if (s.type === "boolean") return true;
  if (s.type === "null") return null;
  if (s.type === "integer" || s.type === "number") {
    const min = (s.minimum ?? -Infinity)+(s.exclusiveMinimum ? 1 : 0);
    const max = (s.maximum ?? Infinity)-(s.exclusiveMaximum ? 1 : 0);
    const value = Math.min(max,Math.max(1,min));
    return s.type === "integer" ? Math.ceil(value) : value;
  }
  const samples:Record<string,string> = {date:"2001-01-01","date-time":"2001-01-01T00:00:00Z",
    email:"sample@example.invalid",uuid:"00000000-0000-4000-8000-000000000001"};
  const sample = s.format && Object.hasOwn(samples,s.format) ? samples[s.format] : "sample";
  if ((s.minLength ?? 0) > 8192) throw new Error("Populate large strings manually.");
  return sample.padEnd(s.minLength ?? 0,"x").slice(0,s.maxLength);
}

// A starting point only. Negative cases are edited without an inbound
// schema gate. Request syntax and transport permission are independent.
export function buildRequest(spec:SpecificationRevision, key:string):ApiRequest {
  const op = spec.catalogue?.operations.find(op => op.key === key && op.selected && op.supported);
  if (!op) throw new Error("Choose an included GET or POST operation.");
  const budget = {left:2000};
  const parameters:ApiRequest["parameters"] = [];
  for (const parameter of op.parameters) {
    const value = representative(parameter.schema,budget);
    if (!value || typeof value !== "object") parameters.push({in:parameter.in,name:parameter.name,value});
  }
  return requestSchema.parse({
    id:randomUUID(),name:key.slice(0,160),method:op.method,path:op.path,
    operation:{specificationId:spec.id,key},parameters,
    ...(op.method === "POST" && op.body ? {body:representative(op.body.schema,budget)} : {}),
  });
}

export function createTest(name:string, steps:Array<{
  request:ApiRequest; assertions:ApiTest["chain"][number]["assertions"];
  captures?:ApiTest["chain"][number]["captures"];
}>):ApiTest {
  if (!steps.length || steps.length > 2) throw new Error("Choose one request or one POST followed by GET.");
  return {id:randomUUID(),name,reviewRequired:true,chain:steps.map(s => ({
    id:randomUUID(),requestId:s.request.id,captures:structuredClone(s.captures ?? []),
    assertions:structuredClone(s.assertions),
  }))};
}
