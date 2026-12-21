import {checkShape} from "../assertions.js";
import type {ApiRequest, JsonValue} from "../contracts.js";
import {representative} from "../requests.js";
import {sensitiveKey,type Operation,type Shape} from "../spec-model.js";
import {canonical, digest, stableId} from "./config.js";

export type Change = {value?:JsonValue; constraint:string; invalid:boolean; boundary:boolean};
export type Field = {
  label:string; location:"body"|"path"|"query"|"header"; name:string;
  trail:string[]; required:boolean; schema:Shape; base:JsonValue;
};
export type Axis = {field:Field; valid:Change[]; invalid:Change[]; bounds:Change[]};
export type Problem = (message:string)=>void;

function transferable(location:Field["location"],value:JsonValue) {
  if (location === "body") return true;
  if (value === null || typeof value === "object") return false;
  if (location === "path") return /^[a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*$/.test(String(value));
  return location !== "header" || /^[\x20-\x7e]*$/.test(String(value));
}

const formats:Record<string,string[]> = {
  email:["a@example.invalid","a+b@example.invalid","user.2@example.invalid"],
  uuid:["00000000-0000-4000-8000-000000000002","834aafac-e068-4f20-8cab-000000000001"],
  date:["2000-02-29","2001-12-31","2002-01-01"],
  "date-time":["2000-02-29T23:59:59Z","2001-01-01T01:00:00+01:00"],
};

// Produces a candidate for a small set of anchored expressions. The real
// validator decides whether it matches, including all other constraints.
function patternSample(pattern:string) {
  if (pattern.length > 256) return;
  let text = "";
  const rest = pattern.replace(/^\^/,"").replace(/\$$/,"");
  const token = /(\[([a-zA-Z0-9])[a-zA-Z0-9-]*\]|\\d|[a-zA-Z0-9_-])(?:\{(\d{1,4})(?:,\d*)?\}|[+*?])?/gy;
  while (token.lastIndex < rest.length) {
    const part = token.exec(rest);
    if (!part || (text.length+Number(part[3] ?? 1)) > 512) return;
    text += (part[2] ?? (part[1] === "\\d" ? "0" : part[1])).repeat(Number(part[3] ?? 1));
  }
  return text;
}

function baseline(schema:Shape,budget:{left:number}):JsonValue {
  if (schema.type === "object" || schema.properties) {
    if (--budget.left < 0) throw new Error("field budget");
    return Object.fromEntries(Object.entries(schema.properties ?? {}).sort(([a],[b]) => a < b ? -1 : 1)
      .map(([key,s]) => [key,baseline(s,budget)]));
  }
  if (schema.type === "array" && schema.items) {
    const count = Math.min(schema.maxItems ?? Infinity,Math.max(1,schema.minItems ?? 1));
    if (count > 32 || --budget.left < 0) throw new Error("array budget");
    return Array.from({length:count},() => baseline(schema.items!,budget));
  }
  const value = representative({...schema,unsupported:undefined},budget);
  if (checkShape(value,schema) !== "invalid") return value;
  const size = Math.min(512,Math.max(1,schema.minLength ?? 1));
  const alternatives = [...(schema.enum ?? []),schema.pattern && patternSample(schema.pattern),
    ...["a","A","0"].map(c => c.repeat(size))];
  return alternatives.find(v => v !== undefined && checkShape(v,schema) === "valid") ?? value;
}

export function describe(op:Operation,specificationId:string) {
  const base:ApiRequest = {method:op.method === "GET" ? "GET" : "POST",path:op.path,
    name:op.key.slice(0,160),id:stableId(op.key),parameters:[],operation:{key:op.key,specificationId}};
  const fields:Field[] = [];
  const budget = {left:512};
  let uncertain = false;
  function add(field:Field) {
    if (fields.length >= 64 || field.label.length > 160) throw new Error("field budget");
    const state = checkShape(field.base,field.schema);
    if (state === "invalid" || !transferable(field.location,field.base)) throw new Error("unrepresentable");
    if (state === "unknown") uncertain = true;
    fields.push(field);
    const {base:value,schema,trail} = field;
    if (field.location !== "body" || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      if (value.length && schema.items)
        add({...field,label:field.label+"/0",trail:[...trail,"0"],schema:schema.items,base:value[0],required:true});
      return;
    }
    for (const [key,child] of Object.entries(value)) {
      const label = field.label+"/"+key.replaceAll("~","~0").replaceAll("/","~1");
      add({...field,label,trail:[...trail,key],required:schema.required?.includes(key) ?? false,
        base:child,schema:schema.properties![key]});
    }
  }
  for (const p of op.parameters) {
    const value = baseline(p.schema,budget);
    if (value !== null && typeof value === "object") throw new Error("complex parameter");
    base.parameters.push({in:p.in,name:p.name,value});
    add({label:p.in+"/"+p.name,location:p.in,name:p.name,trail:[],required:p.required,schema:p.schema,base:value});
  }
  if (op.body && op.method === "POST" && !op.review?.omissions?.some(o=>!o.path.length)) {
    let schema=op.body.schema;
    if(op.review?.protectedInput && op.review.omissions?.length){
      // A blocked design still needs a representative. Keep the imported
      // required lists intact and never supply a protected value.
      schema=structuredClone(schema);
      const removed=new Set(op.review.omissions.filter(o=>!o.location).map(o=>JSON.stringify(o.path)));
      function skeleton(s:Shape,path:(string|null)[]=[]){
        if(s.required) s.required=s.required.filter(k=>!sensitiveKey(k)&&!removed.has(JSON.stringify([...path,k])));
        if(s.items) skeleton(s.items,[...path,null]);
        for(const [key,child] of Object.entries(s.properties??{})) skeleton(child,[...path,key]);
      }
      skeleton(schema);
    }
    base.body = baseline(schema,budget);
    add({label:"body",location:"body",name:"body",trail:[],required:op.body.required,schema,base:base.body});
  }
  return {base,fields,uncertain};
}

export function usesInt32Bounds(s:Shape) {
  return s.type === "integer" && s.format === "int32" && !s.enum && s.minimum === undefined && s.maximum === undefined;
}

export function variations(field:Field,seed:number,width:number,gap:Problem):Axis {
  const {schema:s,base,location,required} = field;
  const axis:Axis = {field,valid:[],invalid:[],bounds:[]};
  const seen = new Map<string,Change>();
  function offer(value:JsonValue|undefined,constraint:string,boundary=false) {
    if (value === undefined && (location === "path" || field.trail.at(-1) === "0")) return;
    if (value !== undefined && !transferable(location,value)) return;
    if (typeof value === "string" && value.length > 8192) return;
    const state = value === undefined ? (required ? "invalid" : "valid") : checkShape(value,s);
    if (state === "unknown") return;
    const invalid = state === "invalid";
    const key = value === undefined ? "omit" : canonical(location === "body" ? value : String(value));
    const prior = seen.get(key);
    const item = prior ?? {value,invalid,constraint,boundary};
    if (boundary && !prior?.boundary) {
      item.boundary = true;
      item.constraint = constraint;
      axis.bounds.push(item);
    }
    if (prior) return;
    seen.set(key,item);
    if (value !== undefined && (location === "body" ? canonical(value) === canonical(base) : String(value) === String(base))) return;
    (invalid ? axis.invalid : axis.valid).push(item);
  }

  offer(undefined,required ? "required omission" : "optional omission");
  if (s.unsupported?.length || (!s.type && !s.enum && !s.properties)) {
    gap(field.label+" needs constraint review");
    return axis;
  }
  if (s.enum) {
    for (const item of s.enum) offer(item,"enum member");
    offer(typeof base === "number" ? -1 : "outside-enum","enum exclusion");
  }
  if (s.nullable) offer(null,"nullable");
  if (s.type === "boolean") offer(!base,"boolean");
  if (s.type === "string") {
    for (const [rule,n] of [["minLength",s.minLength],["maxLength",s.maxLength]] as const) {
      if (n === undefined) continue;
      if (n > 8192) { gap(field.label+" length exceeds sample budget"); continue; }
      for (const size of [n,n-1,n+1]) if (size >= 0 && size <= 8192)
        offer((String(base) || "a").repeat(Math.ceil(size/Math.max(1,String(base).length))).slice(0,size),rule,true);
    }
    if (s.format && Object.hasOwn(formats,s.format)) {
      for (const value of formats[s.format]) offer(value,"format "+s.format);
      offer("invalid-format","format "+s.format);
    }
    if (s.pattern) {
      const candidate = patternSample(s.pattern);
      if (candidate !== undefined) offer(candidate,"pattern");
      offer("!","pattern");
    }
    if (!s.enum && !s.format) for (const v of ["","a","ab","Aa","text","a b","é","0","x".repeat(32)]) offer(v,"string sample");
  }
  if (s.type === "integer" || s.type === "number") {
    // OpenAPI int32 has fixed representation limits even without minimum/maximum.
    // Keep these in the boundary stream. Never probe a server to infer a range.
    if (usesInt32Bounds(s)) {
      for (const value of [-2147483648,-2147483649,2147483647,2147483648])
        offer(value,"format int32",true);
    }
    const step = s.multipleOf ?? (s.type === "integer" ? 1 : 0.1);
    for (const [rule,n] of [["minimum",s.minimum],["maximum",s.maximum]] as const) {
      if (n === undefined) continue;
      for (const value of [n,n-step,n+step,Math.ceil(n),Math.floor(n)]) {
        if (Number.isFinite(value)) offer(Number(value.toPrecision(15)),rule,true);
      }
    }
    if (s.multipleOf) for (const v of [step,step/2,2*step]) offer(v,"multipleOf",true);
    if (!s.enum) for (const n of [0,1,-1,2,0.5,10,100]) offer(n,"numeric sample");
    if (s.type === "integer") offer(1.5,"integer type");
  }
  if (Array.isArray(base) && s.items) {
    for (const [key,n] of [["minItems",s.minItems],["maxItems",s.maxItems]] as const) {
      if (n === undefined) continue;
      if (n > 32) { gap(field.label+" array exceeds sample budget"); continue; }
      for (const size of [n,n-1,n+1]) if (size >= 0 && size <= 32)
        offer(Array(size).fill(base[0] ?? null),key,true);
    }
    offer([],"empty array");
    if (base.length) offer([base[0],base[0]],"array length");
  }
  if (location === "body") {
    offer(null,"nullability");
    offer(s.type === "string" ? false : "wrong-type","JSON type");
  } else if (s.type !== "string") offer("wrong-type","parameter type");

  const offset = parseInt(digest([seed,field.label]).slice(0,8),16);
  for (const list of [axis.valid,axis.invalid]) {
    // Keep omission and a distinct wire-type violation before sampling
    // alternative values. Boundary probes also have their own stream.
    const priorities = ["required omission","optional omission","JSON type","parameter type"];
    const fixed = priorities.flatMap(rule => list.filter(item => item.constraint === rule));
    const rest = list.filter(item => !priorities.includes(item.constraint));
    if (rest.length > 1) rest.push(...rest.splice(0,offset%rest.length));
    list.splice(0,list.length,...fixed,...rest);
    list.splice(width);
  }
  return axis;
}
