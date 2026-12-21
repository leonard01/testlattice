import type {ApiAssertion,GenerationProvenance,PolicySnapshot} from "../contracts.js";
import type {Operation,Shape} from "../spec-model.js";

import {ambiguous,bodyCheck,mediaOnly,mediaWarning} from "../representation.js";
import type {ApiRequest} from "../contracts.js";
export const policyVersion="1.1.0";
export const mediaVersion="1.2.1";
type Rule=NonNullable<GenerationProvenance["rule"]>;

export function incomplete(s:Shape):boolean {
  return !!s.unsupported?.length || (!s.type && !s.enum && !s.properties) ||
    !!(s.items && incomplete(s.items)) || Object.values(s.properties ?? {}).some(incomplete);
}

export function resolveExpectation(op:Operation,specificationId:string,invalid:boolean,uncertain:boolean,snapshot:PolicySnapshot,request?:ApiRequest) {
  const {policy}=snapshot;
  const local=snapshot.operations.find(x=>x.key===op.key);
  const settings={...policy,...local};
  const branch=invalid?"invalid":"success";
  const success=Object.keys(op.responses).filter(code=>code.startsWith("2")).sort();
  const gate=op.review;
  const rule:Rule={source:"manual",revision:policy.revision,...(local?.revision?{operationRevision:local.revision}:{}),invalid,uncertain,partial:settings.schema==="partial",selectors:[]};
  const checks:ApiAssertion["check"][]=[];
  const conventional=local?.purpose==="retrieval"?"200":local?.purpose==="creation"?"201":
    local?.purpose==="asynchronous"?"202":undefined;
  let rationale="No applicable "+branch+" mapping. Choose a status.";
  const choose=(field:"invalid"|"multiple"|"missing",codes:string[],why:string)=>{
    rule.source=local?.[field]!==undefined || (field!=="invalid" && settings[field]==="conventional" && conventional)
      ?"operation":policy.scope;
    rule.selectors=codes;
    rule.severity="Low";
    rationale=why;
  };
  if(uncertain) rationale="Input constraints require review before choosing an expectation.";
  else if(!invalid && success.length===1){
    rule.source="documented";
    rule.selectors=success;
    rationale="Sole documented success selector. Check applicable response constraints.";
  } else if(invalid){
    // OpenAPI error alternatives do not map a particular mutation to a status.
    rationale="Violates a request constraint. No documented mapping to a specific error response.";
    if(settings.invalid!=="manual") choose("invalid",settings.invalid==="either"?["400","422"]:[settings.invalid],
      "Violates a request constraint. Explicit policy supplies the unmapped validation status.");
  } else if(success.length>1){
    rationale="No unique documented success selector. Confirm the expected response.";
    if(settings.multiple==="documented") choose("multiple",success,"Ambiguous success. Check the actual status against its own documented response.");
    if(settings.multiple==="conventional" && conventional && (success.includes(conventional)||success.includes("2XX")))
      choose("multiple",[conventional],"Conventional success for the confirmed operation purpose among documented alternatives.");
  } else if(settings.missing==="conventional" && conventional){
    choose("missing",[conventional],"No documented success. Conventional status for the confirmed operation purpose.");
  }
  const selectors=rule.selectors;
  const branches=[...new Set(selectors.map(code=>[code,code[0]+"XX","default"].find(k=>Object.hasOwn(op.responses,k))))];
  const responses=branches.flatMap(code=>code?[op.responses[code]]:[]);
  const limited=responses.some(r=>!!r.limitation || !!r.schema && incomplete(r.schema));
  if(selectors.length){
    if(selectors.length===1 && !selectors[0].endsWith("XX")) checks.push({kind:"status",op:"eq",expected:Number(selectors[0])});
    else checks.push({kind:"status-set",selectors});
    const kinds=responses.map(r=>bodyCheck(r,request,rule.partial));
    if(kinds.includes("representation")) checks.push({kind:"representation",specificationId,operationKey:op.key,byStatus:settings.schema});
    else if(kinds.includes("schema")) checks.push({kind:"schema",pointer:"",specificationId,operationKey:op.key,byStatus:settings.schema});
  }
  const partialMedia=responses.some(r=>mediaOnly(r,request,rule.partial));
  if(partialMedia) rationale+=" "+mediaWarning;
  if(partialMedia || (limited && rule.partial) || responses.some(r=>(r.media?.length??0)>1)) rule.severity="Medium";
  const review=!checks.length || !!gate?.protectedInput || (!invalid && !!gate?.resourceFields.length) ||
    responses.some(r=>ambiguous(r,request,rule.partial)) || (limited && !rule.partial);
  return {checks,review,rationale,rule};
}
