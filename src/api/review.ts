import type {ApiWorkspace, ApiTest, ApiRequest, ApiRun} from "./contracts.js";
import {policyVersion,mediaVersion} from "./generation/expectations.js";
import {ambiguous,mediaOnly,mediaWarning} from "./representation.js";
import {generatorVersion,int32Version,scopedVersion} from "./generation/config.js";
import {describe} from "./generation/values.js";
import type {Operation} from "./spec-model.js";
import {limitations,inputIssues} from "./generation/generator.js";

export const explanations = {
  invalid:"Intentional violation. The contract does not map this mutation to a specific error. Choose a status.",
  uncertain:"Input constraints are uncertain. A status cannot verify the input. Review the request schema and regenerate.",
  access:"Authentication or authorisation required. Access is unverified. Leave excluded until supported.",
  protected:"Protected input was omitted. Keep excluded and do not enter credentials.",
  resource:"Resource existence is unknown. Confirm this exact path value against known test data.",
  ambiguous:"No unique documented success selector. Choose the intended status.",
  schema:"Unsupported response schema constraints. Resolve the specification before approval.",
  unknown:"Incomplete legacy provenance. Regenerate from a reviewed specification before approval.",
  edited:"Request changed. Confirm assertions for the new request.",
  missing:"An explicit assertion is missing."
};
type Reason = keyof typeof explanations;
type Step = ApiTest["chain"][number];
type Scenario = NonNullable<Step["scenario"]>;
export function conventional(scenario:Scenario,method:string) {
  switch(scenario) {
    case "invalid": return [400,422];
    case "missing": return [404];
    case "conflict": return [409];
    case "creation": return [201];
    case "processing": return [200,202];
    case "valid": return method==="GET"?[200]:[200,201,202,204];
    default: return [];
  }
}
export function classify(codes:string[],scenario:Scenario,method:string,status:number) {
  const valid=["valid","creation","processing"].includes(scenario);
  const accepts=(code:string)=>code===String(status)||code===Math.floor(status/100)+"XX";
  const success=codes.filter(s=>s.startsWith("2"));
  // Multiple documented alternatives, wildcard selectors and default do not identify one oracle.
  const documented=valid && success.length===1 && !codes.includes("default") && !codes.some(accepts);
  const usual=conventional(scenario,method);
  const reason=status>=500?"Server error":scenario==="invalid" && status<300 && status>=200?
    "Success for invalid input":valid && (status<200||status>=300)?"Non-success for valid input":
    usual.length && !usual.includes(status)?"Outside conventional statuses":"";
  if(documented) return {level:"High",reason:"Outside documented "+success[0]+(reason?" · "+reason:"")};
  if(reason) return {level:"Warning",reason};
  if(!valid || success.length!==1) return {level:"Info",reason:"No unique applicable contract mapping"};
  return {level:"",reason:""};
}

// Severity is about the assertion's meaning. A returned status is evidence,
// never a rule about what should have happened.
export function severity(codes:string[],scenario:Scenario,method:string,value:number) {
  const result=classify(codes,scenario,method,value);
  if(scenario==="invalid" && (value>=500 || (value>=200 && value<300)))
    return {level:"High",reason:value>=500?"Server error for validation":"Success for invalid input"};
  if(result.level==="High") return result;
  if(result.level==="Warning") return {level:"Medium",reason:result.reason};
  return {level:"Low",reason:"No explicit applicable mapping"};
}

// Re-evaluate the same operation metadata as the generator, including old drafts
// where the first rationale masked an additional reason. Never rewrite stored snapshots.
export function reviewer(w:ApiWorkspace) {
  const requests=new Map(w.requests.map(r=>[r.id,r]));
  const models=new Map<string,{op:Operation;problems:(r:ApiRequest,policy:boolean)=>string[];gate:Operation["review"];responses:Map<string,string[]>;codes:string[];revision:number}>();
  function contract(r:ApiRequest) {
    if(!r.operation) return;
    const {specificationId,key}=r.operation;
    const k=specificationId+key;
    if(!models.has(k)) {
      const spec=w.specifications.find(s=>s.id===specificationId);
      const op=spec?.catalogue?.operations.find(o=>o.key===key);
      if(!op || !spec) return;
      let problems: (request:ApiRequest,policy:boolean)=>string[]=()=>["unsupported representative input"];
      try {
        const {uncertain}=describe(op,spec.id);
        problems=(request,policy)=>inputIssues(op,spec,uncertain,request,policy);
      } catch { /* fail closed */ }
      const codes=Object.keys(op.responses),responses=new Map<string,string[]>();
      for(const [code,response] of Object.entries(op.responses)) {
        const issues=response.schema ? limitations(response.schema,"HTTP "+code) : [];
        if(response.limitation) issues.push("HTTP "+code+" · "+response.limitation);
        if(issues.length) responses.set(code,issues);
      }
      models.set(k,{op,codes,problems,gate:op.review,responses,revision:spec.revision});
    }
    return models.get(k);
  }
  function inspect(t:ApiTest,i=0,response?:number,override?:number) {
    const step=t.chain[i],req=requests.get(step.requestId)!;
    const g=i===0?t.generated:undefined;
    const m=contract(req),codes=m?.codes??[],success=codes.filter(s=>s.startsWith("2"));
    const rule=g?.rule;
    const invalid=rule?.invalid??!!g?.rationale?.startsWith("Violates a request constraint.");
    const status=step.assertions.map(a=>a.check).find(c=>c.kind==="status"&&c.op==="eq");
    const expected=override??(status?.kind==="status"?status.expected:undefined);
    const set=step.assertions.find(a=>a.check.kind==="status-set")?.check;
    const selectors=expected!==undefined?[String(expected)]:set?.kind==="status-set"?set.selectors:[];
    const inputs=m?.problems(req,!!rule)??[];
    const chosen=expected===undefined ? undefined :
      [String(expected),Math.floor(expected/100)+"XX","default"].find(c=>codes.includes(c));
    const applicable=rule && selectors.length?selectors.map(s=>[s,s[0]+"XX","default"].find(k=>codes.includes(k))):[...success,chosen];
    const responseIssues=[...new Set(applicable.flatMap(code=>code ? m?.responses.get(code)??[] : []))];
    const reasons:Reason[]=[];
    const knownVersion=g && [generatorVersion,int32Version,scopedVersion,policyVersion,"1.2.0",mediaVersion].includes(g.generatorVersion);
    const resource=!invalid && !!m?.gate?.resourceFields.length;
    if(g && (g.oracle || knownVersion || t.reviewRequired || step.assertions.some(a=>a.origin!=="documented"))) {
      if(!m || !g.rationale || !g.oracle || !knownVersion) reasons.push("unknown");
      if(!rule && m?.gate?.access==="required") reasons.push("access");
      if(m?.gate?.protectedInput) reasons.push("protected");
      if(resource && step.resourceConfirmation?.requestId!==req.id) reasons.push("resource");
      if(rule?.uncertain || inputs.length || g.rationale?.startsWith("Input constraints")) reasons.push("uncertain");
      if(!rule?.partial && responseIssues.length || g.rationale?.startsWith("Documented response has unsupported") ||
          applicable.some(code=>code && m && ambiguous(m.op.responses[code],req,rule?.partial))) reasons.push("schema");
      if(!selectors.length && invalid) reasons.push("invalid");
      if(!selectors.length && success.length!==1 && !invalid) reasons.push("ambiguous");
      if(!rule && !reasons.length && g.oracle==="review" && !resource && !invalid && success.length===1 &&
         !g.rationale?.startsWith("No unique documented")) reasons.push("unknown");
    }
    if(!reasons.length && t.reviewRequired && t.manuallyEdited) reasons.push("edited");
    if(!reasons.length && !step.assertions.length && expected===undefined) reasons.push("missing");
    const scenario:Scenario=invalid?"invalid":g && !t.manuallyEdited && !inputs.length && !m?.gate?.protectedInput?"valid":step.scenario??"unknown";
    const observed=step.observation?.status;
    const values={authored:expected,observed,execution:response};
    const notices:{source:string;value:number|string;level:string;reason:string}[]=[];
    for(const code of new Set(applicable)){
      const branch=code && m?.op.responses[code];
      if(branch && !ambiguous(branch,req,rule?.partial) && mediaOnly(branch,req,rule?.partial))
        notices.push({source:"Coverage",value:"media",level:"Medium",reason:"HTTP "+code+" · "+mediaWarning});
      else if(branch && branch.media && branch.media.length>1)
        notices.push({source:"Coverage",value:"media",level:"Medium",
          reason:"HTTP "+code+" has multiple representations. "+(ambiguous(branch,req,rule?.partial)
            ?"The applicable media type is unresolved."
            :"Only the applicable supported response is checked. Alternative body constraints are unverified.")});
    }
    const policyStatus=step.assertions.some(a=>a.origin==="policy" && (a.check.kind==="status"||a.check.kind==="status-set"));
    if(rule && policyStatus) notices.push({source:rule.source+" policy r"+(rule.source==="operation"?rule.operationRevision??rule.revision:rule.revision),value:selectors.join(" or "),
      level:"Low",reason:g!.rationale!});
    for(const omitted of m?.gate?.omissions??[]) {
      const path=omitted.path.map(k=>k===null?"[]":"/"+k.replaceAll("~","~0").replaceAll("/","~1")).join("");
      notices.push({source:"Coverage",value:"omitted",level:"Medium",
        reason:"Protected "+(omitted.required?"required":"optional")+" field "+(omitted.location??"body")+path+
          " omitted · field and constraints untested"+(omitted.source?" · "+omitted.source:"")});
    }
    if(rule?.partial && responseIssues.length) notices.push({source:"Coverage",value:"partial",level:"Medium",
      reason:"Unsupported constraints skipped · "+responseIssues.join(", ")});
    for(const [source,value] of Object.entries(values)){
      if(value===undefined || (source==="authored" && policyStatus)) continue;
      const explicit=success.length===1 && scenario!=="invalid" && scenario!=="unknown" &&
        (success[0]===String(value) || (success[0]==="2XX" && value>=200 && value<300));
      if(explicit || (source!=="authored" && selectors.includes(String(value)) && policyStatus)) continue;
      const result=severity(codes,scenario,req.method,value);
      notices.push({source,value,...result});
    }
    if((!selectors.length && step.assertions.some(a=>a.origin==="human-confirmed")) ||
      step.assertions.some(a=>a.origin==="human-confirmed" && a.check.kind!=="status"))
      notices.push({source:"User",value:"checks",level:"Low",reason:"User-defined assertions require independent intent."});
    const guidance:string[]=[];
    if(m?.gate?.securitySource) guidance.push((m.gate.securitySource==="document"?"Inherited":"Operation")+
      (m.gate.access==="required"?" authentication required.":" security allows anonymous access."));
    const restricted=m?.gate?.access==="required" || !!m?.gate?.protectedInput;
    if(restricted) guidance.push("Execution restricted. No authentication or protected input grant.");
    const warning=["High","Medium","Low"].find(level=>notices.some(n=>n.level===level));
    return {id:t.id,step:i,warning,restricted,rule,selectors,guidance,operation:req.method+" "+req.path,revision:m?.revision,codes,scenario,
      suggestions:conventional(scenario,req.method),reasonCodes:reasons,reasons:reasons.map(k=>{
        const fields=k==="resource"?m?.gate?.resourceFields:k==="uncertain"?inputs:k==="schema"?responseIssues:undefined;
        return explanations[k]+(fields?.length?" Affected · "+fields.join(", "):"");
      }),...values,notices,
      high:notices.some(n=>n.level==="High"),observation:step.observation};
  }
  function summary(tests:ApiTest[],run?:ApiRun) {
    const results=new Map(run?.results.map(r=>[r.testId,r]));
    const rows=tests.flatMap(t=>t.chain.map((_,i)=>inspect(t,i,results.get(t.id)?.steps[i]?.statusCode)))
      .filter(row=>row.notices.length);
    const count=(level:string)=>new Set(rows.filter(r=>r.warning===level).map(r=>r.id)).size;
    return {low:count("Low"),medium:count("Medium"),high:new Set(rows.filter(r=>r.high).map(r=>r.id)).size,
      warnings:new Set(rows.filter(r=>!r.high).map(r=>r.id)).size,rows};
  }
  return {inspect,summary};
}
