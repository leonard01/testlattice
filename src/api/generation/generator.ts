import {resolveExpectation,policyVersion,mediaVersion,incomplete} from "./expectations.js";
import {ambiguous,bodyCheck} from "../representation.js";
export {incomplete} from "./expectations.js";
import {generatedLabel,policySnapshot,type PolicySnapshot,requestSchema,type ApiRequest,type ApiSuite,type ApiTest,type ApiAssertion,
  type GenerationConfiguration,type GenerationProvenance,type SpecificationRevision} from "../contracts.js";
import type {Operation,Shape} from "../spec-model.js";
import type {createApiStore} from "../store.js";
import {canonical,digest,generatorVersion as originalVersion,int32Version,scopedVersion,selection,stableId,type Technique} from "./config.js";
import {generationCoverage} from "./coverage.js";
import {applyEdits,strategies,type Edit} from "./strategies.js";
import {describe,variations,usesInt32Bounds,type Problem} from "./values.js";

type Summary = NonNullable<ApiSuite["generation"]>;
type Check = ApiAssertion["check"];
type Candidate = {request:ApiRequest; edits:Edit[]; strategy:Technique; uncertain:boolean};
const width = {low:1,medium:3,high:6};


export function limitations(s:Shape,at:string,value?:unknown,omitOptional=false):string[] {
  const issues=(s.unsupported??[]).filter(k=>!omitOptional || k!=="sensitive property").map(k=>at+" · "+k);
  if (!s.type && !s.enum && !s.properties && !issues.length) issues.push(at+" · incomplete schema");
  if (s.items && (!Array.isArray(value) || value.length)) issues.push(...limitations(s.items,at+"/items",undefined,omitOptional));
  for (const [name,child] of Object.entries(s.properties??{})) {
    const object=value && typeof value==="object" ? value as Record<string,unknown> : undefined;
    if(object && !Object.hasOwn(object,name) && !s.required?.includes(name)) continue;
    issues.push(...limitations(child,at+"/"+name,object?.[name],omitOptional));
  }
  return issues;
}

// The catalogue contains advisory media, server and security notices as well as
// material gaps. Only pre-evidence imports need the conservative text fallback.
export function inputIssues(op:Operation,spec:SpecificationRevision,uncertain:boolean,request?:ApiRequest,policy=false) {
  const issues=[...(op.review?.inputIssues ?? [])];
  if (!op.review && spec.catalogue?.warnings.some(w=>
    w.startsWith(op.key+" ·") || w.startsWith("Security definitions")))
    issues.push("legacy warnings · re-import and regenerate");
  for (const p of op.parameters) {
    if (request && !p.required && !request.parameters.some(x=>x.in===p.in && x.name===p.name)) continue;
    issues.push(...limitations(p.schema,p.in+"/"+p.name));
  }
  if (op.body && (!request || op.body.required || request.body!==undefined))
    issues.push(...limitations(op.body.schema,"body",request?.body,policy && !!op.review?.omissions?.length && !op.review.protectedInput));
  if (uncertain && !issues.length && !op.parameters.some(p=>incomplete(p.schema)) && !(op.body && incomplete(op.body.schema)))
    issues.push("representative input");
  return issues;
}

// A list of possible error responses is not a mapping from a mutation to
// one specific response. Leave those expectations for explicit review.
export function oracle(op:Operation,specificationId:string,invalid:boolean,uncertain:boolean,request?:ApiRequest) {
  const checks:Check[] = [];
  const success = Object.keys(op.responses).filter(code => code.startsWith("2"));
  if (invalid) return {checks,review:true,rationale:"Violates a request constraint. No documented mapping to a specific error response."};
  if (uncertain) return {checks,review:true,rationale:"Input constraints require review before choosing an expectation."};
  if (success.length !== 1) return {checks,review:true,rationale:"No unique documented success selector. Confirm the expected response."};
  const responseCode = success[0];
  const reference = {specificationId,operationKey:op.key,responseCode};
  checks.push(responseCode.endsWith("XX") ? {kind:"documented-status",...reference} :
    {kind:"status",op:"eq",expected:Number(responseCode)});
  const schema = op.responses[responseCode].schema;
  const kind=bodyCheck(op.responses[responseCode],request);
  if(kind==="schema") checks.push({kind,pointer:"",...reference});
  if(kind==="representation") checks.push({kind,...reference});
  const gate=op.review;
  if (gate?.protectedInput || gate?.access==="required" || gate?.resourceFields.length)
    return {checks,review:true,rationale:"Documented success candidate. "+[
      gate.protectedInput && "Protected input omitted.",
      gate.access==="required" && "Access required.",
      gate.resourceFields.length>0 && "Resource existence is unverified."
    ].filter(Boolean).join(" ")};
  const review = ambiguous(op.responses[responseCode],request) ||
    !!op.responses[responseCode].limitation || (!!schema && incomplete(schema));
  return {checks,review,rationale:review ? "Documented response has unsupported constraints. Review before approval." :
    "Schema-valid input. Check the sole documented success selector"+(schema ? " and response schema." : ".")};
}

// Values on the wire have string semantics outside the JSON body. Object
// order, parameter order, header case, IDs and labels carry no test meaning.
export function semanticKey(request:ApiRequest,checks:Check[]) {
  const params = request.parameters.map(p => [p.in,p.in === "header" ? p.name.toLowerCase() : p.name,
    typeof p.value === "object" && p.value !== null ? p.value : String(p.value)]).map(canonical).sort();
  return canonical([request.method,request.path,params,{body:request.body,raw:request.malformedJson,
    auth:request.auth,timeout:request.timeoutMs},[...new Set(checks.map(canonical))].sort()]);
}

function* candidates(op:Operation,index:number,spec:SpecificationRevision,config:GenerationConfiguration,
  enabled:Technique[],gap:Problem,policy:boolean):Generator<Candidate> {
  let model;
  try { model = describe(op,spec.id); }
  catch { gap(op.key+" · no safe representative within supported field and value limits"); return; }
  const {base,fields} = model;
  if (!requestSchema.safeParse(base).success || Buffer.byteLength(JSON.stringify(base)) > 65536 ||
      fields.some(f => f.location === "header" && (!/^(accept|content-type|if-match|if-none-match|x-[a-z0-9-]+)$/i.test(f.name)
        || /forward|proxy|override|original|rewrite|real-ip|host/i.test(f.name)))) {
    gap(op.key+" · request outside fixture transport or storage limits");
    return;
  }
  const uncertain = inputIssues(op,spec,model.uncertain).length>0;
  const axes = fields.map(f => variations(f,config.seed,width[config.variance],msg => gap(op.key+" · "+msg)));
  const streams = enabled.map(strategy => ({strategy,
    iterator:strategies[strategy]({axes,mode:config.combinations})}));
  // Stagger the first strategy to share a small cap across techniques.
  streams.push(...streams.splice(0,index%streams.length));
  while (streams.length) {
    const stream = streams.shift()!;
    const item = stream.iterator.next();
    if (item.done) continue;
    streams.push(stream);
    const request=applyEdits(base,item.value);
    yield {request,strategy:stream.strategy,edits:item.value,
      uncertain:uncertain && inputIssues(op,spec,model.uncertain,request,policy).length>0};
  }
}

function tags(strategy:Technique,edits:Edit[]):GenerationProvenance["variations"] {
  return edits.length ? edits.map(({field,change}) => ({technique:strategy,field:field.label,constraint:change.constraint}))
    : [{technique:strategy,constraint:"representative input"}];
}

export function generate(spec:SpecificationRevision,config:GenerationConfiguration,settings?:PolicySnapshot) {
  const expectations=settings && policySnapshot.parse(settings);
  const start = performance.now();
  const {enabled} = selection(config);
  if (!spec.catalogue) throw new Error("Import a catalogue before generation.");
  const operations = spec.catalogue.operations.filter(o => o.selected && o.supported &&
    (o.method === "GET" || o.method === "POST")).sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  if (!operations.length) throw new Error("Select at least one supported operation.");
  function int32Input(s?:Shape):boolean {
    return !!s && (usesInt32Bounds(s) || int32Input(s.items) || Object.values(s.properties ?? {}).some(int32Input));
  }
  // A request that omits an optional unsupported field can now have a different oracle.
  const scoped=operations.some(op=>op.parameters.some(p=>!p.required && incomplete(p.schema)) ||
    (op.body && incomplete(op.body.schema)) || Object.values(op.responses).some(r=>r.limitation));
  const mediaAware=operations.some(op=>op.review?.omissions?.some(x=>x.source) ||
    Object.values(op.responses).some(r=>r.media && (expectations || r.media.length!==1 || r.media[0]!=="application/json")));
  const generatorVersion = mediaAware?mediaVersion:expectations?policyVersion:scoped ? scopedVersion : operations.some(op => int32Input(op.body?.schema) ||
    op.parameters.some(p=>int32Input(p.schema))) ? int32Version : originalVersion;
  const inputDigest = digest([generatorVersion,spec.id,spec.revision,spec.digest,operations,config,spec.catalogue.warnings,...(expectations?[expectations]:[])]);
  const issues = new Set<string>();
  function gap(message:string) {
    if (issues.size < 511) issues.add(message.slice(0,512));
    else issues.add("Additional gaps omitted. Inspect the source catalogue.");
  }
  for (const warning of spec.catalogue.warnings) gap(warning);
  const summary:Summary = {...(expectations?{expectations}:{}),specificationId:spec.id,specificationRevision:spec.revision,sourceDigest:spec.digest,
    generatorVersion,configuration:structuredClone(config),inputDigest,selected:operations.map(o => o.key),
    considered:0,duplicates:0,review:0,truncated:false,distribution:{},gaps:[]};
  const suite:ApiSuite = {id:stableId(inputDigest,"suite"),name:config.name,tests:[],generation:summary};
  const requests:ApiRequest[] = [];
  const seen = new Map<string,ApiTest>();
  // Count only omissions we actually witnessed. The bounded search cannot
  // estimate the full size of streams it did not finish enumerating.
  const omittedByBudget = new Set<string>();
  const active = operations.map((op,i) => ({op,stream:candidates(op,i,spec,config,enabled,gap,!!expectations)}));
  const coverage = new Map<string,Set<Technique>>();
  let bytes = 0;
  // Lazily interleave endpoint streams. Never materialise the Cartesian
  // product. Once full, finish a short pass to retain overlapping tags.
  const budget = Math.min(60000,Math.max(2000,config.limit*12,operations.length*enabled.length));
  let remaining = Infinity;
  while (active.length && summary.considered < budget && remaining > 0) {
    const turn = active.shift()!;
    const next = turn.stream.next();
    if (next.done) continue;
    active.push(turn);
    remaining--;
    summary.considered++;
    const {op} = turn;
    const {request,edits,strategy,uncertain} = next.value;
    const invalid = edits.some(e => e.change.invalid);
    const decision=expectations ? resolveExpectation(op,spec.id,invalid,uncertain,expectations,request) : undefined;
    const {checks,review,rationale}=decision??oracle(op,spec.id,invalid,uncertain,request);
    const rule=decision?.rule;
    const key = semanticKey(request,checks);
    const prior = seen.get(key);
    const variations = tags(strategy,edits);
    if (prior) {
      summary.duplicates++;
      const list = prior.generated!.variations;
      for (const tag of variations) if (!list.some(t => t.technique === tag.technique &&
          t.field === tag.field && t.constraint === tag.constraint)) list.push(tag);
      continue;
    }
    if (suite.tests.length >= config.limit) {
      omittedByBudget.add(op.key+" "+strategy);
      summary.truncated = true;
      remaining = Math.min(remaining,active.length*enabled.length);
      continue;
    }
    if (key.length > 65536 || !requestSchema.safeParse(request).success) {
      gap(op.key+" · variation outside storage limits"); continue;
    }
    const id = stableId(inputDigest,key);
    request.id = stableId(id,"request");
    const assertions:ApiAssertion[] = checks.map(check => ({id:stableId(id,check),check,
      origin:rule && rule.source!=="documented"?"policy":"documented"}));
    const inputClass=invalid?"negative":uncertain||op.review?.protectedInput?"unverified":"valid";
    const label=inputClass==="unverified"&&strategy.startsWith("happy")?"unverified input":strategy;
    const test:ApiTest = {id,name:generatedLabel(op.key," · "+label+" · "+id.slice(0,8),id),
      reviewRequired:review,chain:[{id:stableId(id,"step"),requestId:request.id,assertions,captures:[]}],
      generated:{specificationId:spec.id,configurationId:config.id,generatorVersion,inputClass,
        operation:{method:request.method,path:op.path},variations,rationale,...(rule?{rule}:{}),oracle:review ? "review" : rule && rule.source!=="documented"?"policy":"documented"}};
    bytes += Buffer.byteLength(JSON.stringify([request,test]));
    if (bytes > 26*1024*1024) {
      omittedByBudget.add(op.key+" "+strategy);
      summary.truncated = true;
      gap("Generated definitions reached the storage budget.");
      break;
    }
    if (review) summary.review++;
    suite.tests.push(test);
    requests.push(request);
    seen.set(key,test);
  }
  if (active.length && summary.considered >= budget) {
    summary.truncated = true;
    gap("Candidate exploration limit reached.");
  }
  if (summary.truncated && requests.length === config.limit) gap("Additional cases exceed the selected cap.");
  for (const test of suite.tests) {
    const {operation,variations} = test.generated!;
    const key = operation.method+" "+operation.path;
    const covered = coverage.get(key) ?? new Set<Technique>();
    for (const technique of new Set(variations.map(v => v.technique))) {
      summary.distribution[technique] = (summary.distribution[technique] ?? 0)+1;
      covered.add(technique);
    }
    coverage.set(key,covered);
  }
  for (const op of operations) {
    const missing = enabled.filter(k => !coverage.get(op.key)?.has(k));
    if (missing.length) gap(op.key+" · not represented or inapplicable: "+missing.join(", "));
  }
  summary.gaps = [...issues];
  const generationBudget = {incomplete:summary.truncated,omittedTechniques:[...omittedByBudget],
    unfinishedOperations:active.map(a => a.op.key)};
  const report = {...summary,budget:generationBudget,coverage:generationCoverage(spec,suite,requests),generated:requests.length,covered:coverage.size,
    uncovered:summary.selected.filter(key => !coverage.has(key)),
    catalogueWarnings:[...spec.catalogue.warnings],
    elapsedMs:Math.ceil(performance.now()-start)};
  return {suite,requests,report};
}

export async function generateSaved(store:ReturnType<typeof createApiStore>,apiId:string,
  revision:number,specificationId:string,configurationId:string,expectations?:PolicySnapshot) {
  const start = performance.now();
  const {workspace} = await store.open(apiId,revision);
  const spec = workspace.specifications.find(s => s.id === specificationId);
  const config = workspace.configurations.find(c => c.id === configurationId);
  if (!spec || !config) throw new Error("Reopen the pinned specification and configuration.");
  const batch = generate(spec,config,expectations);
  const prior = workspace.suites.find(s => s.id === batch.suite.id);
  let savedRevision = revision;
  if (prior) {
    const byId = new Map(workspace.requests.map(r => [r.id,r]));
    if (canonical(prior) !== canonical(batch.suite) ||
        batch.requests.some(r => canonical(byId.get(r.id)) !== canonical(r)))
      throw new Error("This batch has been edited. Preserve it and choose another configuration.");
  } else if (batch.suite.tests.length) {
    savedRevision = (await store.appendGeneration(apiId,revision,batch.suite,batch.requests)).revision;
  }
  return {...batch,revision:savedRevision,reused:!!prior,elapsedMs:Math.ceil(performance.now()-start)};
}
