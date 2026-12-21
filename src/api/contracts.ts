import {errors} from "./policy.js";
import { z } from "zod";
import {catalogue, sensitiveKey, statusSelector} from "./spec-model.js";

// Storage contracts only. A valid address or approved test never authorises I/O.
export const apiId = z.string().uuid().regex(/^[a-f0-9-]{36}$/);
export const revision = z.number().int().positive().safe();
const unsafeText = /\b(?:basic|bearer)\s+\S+|-----BEGIN .*PRIVATE KEY-----|https?:\/\/[^\s/]*@|(?:password|token|api[-_]?key|secret)\s*["']?\s*[:=]/i;
const name = z.string().min(1).max(160).regex(/^[^\x00-\x1f]+$/).refine(s => !unsafeText.test(s));

// Only generated display text is delimited. Operation keys, wire paths and user text are unchanged.
export function generatedLabel(key:string,suffix:string,id:string) {
  const label=key+suffix;
  if(name.safeParse(label).success) return label;
  const delimited=JSON.stringify(key)+suffix;
  return name.safeParse(delimited).success ? delimited : "API test "+id;
}
export const savedSuite = z.object({apiId,sequence:revision,name,revision,deleted:z.boolean()}).strict();
const count = z.number().int().nonnegative().safe();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const field = name.refine(s => !sensitiveKey(s));
const literal = z.string().max(8192).refine(s => !unsafeText.test(s));
const scalar = z.union([literal, z.number().finite(), z.boolean(), z.null()]);
type Scalar = z.infer<typeof scalar>;
export type JsonValue = Scalar | JsonValue[] | { [key: string]: JsonValue };

// Only synthetic JSON examples belong in a definition. Reject sensitive keys
// before serialisation and stop traversing cycles or excessive input.
function validExample(value: unknown, depth = 0, budget = {left: 10000}): boolean {
  if (depth > 16 || --budget.left < 0) return false;
  if (value === null || typeof value !== "object") return scalar.safeParse(value).success;
  if (Array.isArray(value)) {
    if (value.length > budget.left || Object.keys(value).length !== value.length) return false;
    return value.every(v => validExample(v, depth + 1, budget));
  }
  return Object.getPrototypeOf(value) === Object.prototype &&
    Object.entries(value).every(([k,v]) => k !== "__proto__" && field.safeParse(k).success &&
      validExample(v, depth + 1, budget));
}
const example = z.custom<JsonValue>(v => validExample(v));
const address = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      !/[?#\\\s]/.test(value);
  } catch { return false; }
});
const method = z.enum(["GET", "POST"]);
const path = z.string().max(2048).regex(/^\/(?!\/)[^?#\\\s]*$/);
const valueType = z.enum(["string","number","boolean","null","array","object"]);
const parameter = z.object({
  in: z.enum(["path","query","header"]), name: field,
  value: z.union([scalar, z.object({captureId: apiId}).strict()]),
}).strict();
export const requestSchema = z.object({
  id: apiId, name, method, path, parameters: z.array(parameter).max(256),
  operation:z.object({specificationId:apiId,key:z.string().max(2048)}).strict().optional(),
  body: example.optional(),
  malformedJson: literal.refine(value => {
    if (/password|authorization|cookie|secret|api.?key|token|credential|\\u/i.test(value)) return false;
    try { JSON.parse(value); return false; } catch { return true; }
  }).optional(),
  timeoutMs:z.number().int().min(25).max(15000).optional(),
  auth: z.object({kind: z.literal("basic"), credentialId: apiId, revision}).strict().optional(),
}).strict();
export type ApiRequest = z.infer<typeof requestSchema>;

const status = z.number().int().min(100).max(599);
const pointer = z.string().max(1024).regex(/^(\/([^~/]|~[01])*)*$/);
const comparison = z.enum(["eq","ne","lt","lte","gt","gte"]);
export const check = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("status-set"),selectors:z.array(z.string().regex(/^(?:[1-5]\d\d|2XX)$/)).min(1).max(101)}).strict(),
  z.object({kind:z.literal("status"), op:z.enum(["eq","ne"]), expected:status}).strict(),
  z.object({kind:z.literal("documented-status"),specificationId:apiId,operationKey:z.string().max(2048),
    responseCode:statusSelector}).strict(),
  z.object({kind:z.literal("status-range"), min:status, max:status}).strict(),
  z.object({kind:z.literal("body"), pointer, op:z.enum(["eq","contains","array-contains"]), expected:example}).strict(),
  z.object({kind:z.literal("exists"), pointer, expected:z.boolean()}).strict(),
  z.object({kind:z.literal("type"), pointer, expected:valueType}).strict(),
  z.object({kind:z.literal("number"), pointer, op:comparison, expected:z.number().finite()}).strict(),
  z.object({kind:z.literal("number-range"), pointer, min:z.number().finite(), max:z.number().finite()}).strict(),
  z.object({kind:z.literal("length"), pointer, op:comparison, expected:count}).strict(),
  z.object({kind:z.literal("header"), name:field, op:z.enum(["eq","contains"]).optional(), expected:literal}).strict(),
  z.object({kind:z.literal("header-exists"), name:field, expected:z.boolean()}).strict(),
  z.object({kind:z.literal("representation"),specificationId:apiId,operationKey:z.string().max(2048),
    responseCode:statusSelector.optional(),byStatus:z.enum(["strict","partial"]).optional()}).strict(),
  z.object({kind:z.literal("schema"), specificationId:apiId, pointer,
    byStatus:z.enum(["strict","partial"]).optional(),
    operationKey:z.string().max(2048).optional(), responseCode:statusSelector.optional()}).strict(),
  z.object({kind:z.literal("response-time"), maximumMs:revision}).strict(),
]);
const assertion = z.object({
  decision:z.object({kind:z.enum(["bulk","individual"]),revision,
    rules:z.array(apiId).min(1).max(64).optional()}).strict().optional(),
  suggestedFrom:z.enum(["observed","inferred","documented"]).optional(),
  id: apiId, origin: z.enum(["documented","human-confirmed","inferred","observed","policy"]), check,
}).strict();
export type ApiAssertion = z.infer<typeof assertion>;
const capture = z.object({id:apiId, pointer, type:valueType}).strict();
export const scenario = z.enum(["unknown","valid","invalid","creation","processing","missing","conflict"]);
const step = z.object({
  scenario:scenario.optional(),
  resourceConfirmation:z.object({requestId:apiId,revision}).strict().optional(),
  observation:z.object({auditId:apiId,status,at:z.string().datetime(),requestId:apiId,
    specRevision:revision.optional(),durationMs:count,bytes:count}).strict().optional(),
  id:apiId, requestId:apiId, captures:z.array(capture).max(32), assertions:z.array(assertion).max(128),
}).strict();
export const technique = z.enum(["happy","negative","happy-variance","negative-variance","boundary","status","focused-negative"]);
export const configuration = z.object({
  id:apiId, name, seed:count, limit:revision.max(5000),
  techniques:z.union([z.literal("complete"),z.array(technique).nonempty().max(7)]),
  variance:z.enum(["low","medium","high"]), combinations:z.enum(["representative","pairwise","exhaustive"]),
}).strict();
export type GenerationConfiguration = z.infer<typeof configuration>;
const specification = z.object({
  catalogue:catalogue.optional(),
  retention:z.object({state:z.enum(["retained","sensitive","quota"]),format:z.enum(["json","yaml"]),
    bytes:revision.max(1048576),workspaceRevision:revision}).strict().optional(),
  id:apiId, revision, digest, dialect:z.enum(["swagger-2.0","openapi-3.0"]),
  source:z.discriminatedUnion("kind", [
    z.object({kind:z.literal("file"), name:name.refine(s => !/[/\\:]/.test(s))}).strict(),
    z.object({kind:z.literal("url"), url:address}).strict(),
  ]),
}).strict();
export type SpecificationRevision = z.infer<typeof specification>;
export const expectationSettings=z.object({
  invalid:z.enum(["400","422","either","manual"]),
  multiple:z.enum(["documented","conventional","manual"]),
  missing:z.enum(["conventional","manual"]),
  schema:z.enum(["partial","strict"]),
}).strict();
export const expectationPolicy=expectationSettings.extend({revision,scope:z.enum(["application","suite"])}).strict();
export type ExpectationPolicy=z.infer<typeof expectationPolicy>;
export const operationRule=z.object({
  revision:revision.optional(),key:z.string().min(1).max(2048),
  purpose:z.enum(["retrieval","creation","asynchronous"]).optional(),
  ...expectationSettings.partial().shape,
}).strict();
export type OperationRule=z.infer<typeof operationRule>;
export const policySnapshot=z.object({policy:expectationPolicy,operations:z.array(operationRule).max(1000)}).strict();
export type PolicySnapshot=z.infer<typeof policySnapshot>;
const appliedRule=z.object({
  source:z.enum(["documented","operation","suite","application","manual"]),
  revision,operationRevision:revision.optional(),invalid:z.boolean(),uncertain:z.boolean(),partial:z.boolean(),
  severity:z.enum(["Low","Medium"]).optional(),
  selectors:z.array(statusSelector).max(101),
}).strict();
const provenance = z.object({
  specificationId:apiId, configurationId:apiId, generatorVersion:name,
  operation: z.object({method, path}).strict(),
  rationale:name.optional(),
  oracle:z.enum(["documented","review","policy"]).optional(),rule:appliedRule.optional(),
  inputClass:z.enum(["unverified","negative","valid"]).optional(),
  variations:z.array(z.object({technique, field:field.optional(), constraint:name.optional()}).strict()).min(1).max(256),
}).strict();
export type GenerationProvenance = z.infer<typeof provenance>;
const test = z.object({
  id:apiId, name, chain:z.array(step).min(1).max(2), generated:provenance.optional(),
  manuallyEdited:z.boolean().optional(),
  isolation:z.object({resource:name.optional(),uniqueBodyField:field.optional()}).strict().optional(),
  reviewRequired:z.boolean(),
}).strict();
export type ApiTest = z.infer<typeof test>;
export type ApiChain = ApiTest["chain"];
const generation = z.object({
  expectations:policySnapshot.optional(),
  specificationId:apiId, specificationRevision:revision, sourceDigest:digest,
  generatorVersion:name, configuration, inputDigest:digest,
  selected:z.array(z.string().max(2048)).max(1000),
  considered:count, duplicates:count, review:count, truncated:z.boolean(),
  distribution:z.record(technique,count), gaps:z.array(z.string().max(512)).max(512),
}).strict();
export const suiteScope = z.object({
  method:method.optional(),endpoint:path.optional(),technique:technique.optional(),field:field.optional(),
  source:z.enum(["policy","documented","bulk","individual","human-confirmed","unresolved","inferred","observed"]).optional(),
  reason:name.optional(),violation:name.optional(),search:name.optional(),state:z.enum(["approved","eligible","unresolved"]).optional(),
  ids:z.array(apiId).min(1).max(5000).optional(),exclude:z.array(apiId).max(5000).optional(),
}).strict();
export type SuiteScope = z.infer<typeof suiteScope>;
export const expectationRule = z.object({scope:suiteScope,status,
  extra:z.array(check).max(8).refine((list):boolean=>list.every(c=>c.kind==="exists"||c.kind==="body")).optional()}).strict();
export type ExpectationRule = z.infer<typeof expectationRule>;
const suite = z.object({id:apiId, name, tests:z.array(test).max(5000), generation:generation.optional(),
  rules:z.array(expectationRule.extend({id:apiId,revision})).max(256).optional()}).strict();
export type ApiSuite = z.infer<typeof suite>;

export function needsReview(t:ApiTest) {
  return t.reviewRequired || t.chain.some(s => !s.assertions.length ||
    s.assertions.some(a => a.origin !== "documented" && a.origin !== "human-confirmed" && !(a.origin==="policy" && t.generated?.rule)));
}

export function unique(ids: string[]) {
  return new Set(ids).size === ids.length;
}
const workspace = z.object({
  suitePolicy:expectationPolicy.optional(),operationRules:z.array(operationRule).max(1000).optional(),
  id:apiId, name, baseUrl:address,
  specifications:z.array(specification).max(256), configurations:z.array(configuration).max(256),
  requests:z.array(requestSchema).max(20000), suites:z.array(suite).max(256),
}).strict();
export type ApiWorkspace = z.infer<typeof workspace>;

// Match array wildcards structurally without globally banning ordinary business keys.
function supplies(value:unknown,path:(string|null)[]):boolean {
  if (!path.length) return true;
  if (!value || typeof value!=="object") return false;
  const [k,...tail]=path;
  return k===null ? Array.isArray(value)&&value.some(v=>supplies(v,tail))
    : Object.hasOwn(value,k)&&supplies((value as Record<string,unknown>)[k],tail);
}
export function protectedFields(w:ApiWorkspace,r:ApiRequest) {
  const key=r.method+" "+r.path;
  const spec=r.operation?w.specifications.find(s=>s.id===r.operation?.specificationId):w.specifications.at(-1);
  const gate=spec?.catalogue?.operations.find(o=>o.key===key)?.review;
  const omissions=gate?.omissions??[];
  const supplied=omissions.some(o=>o.location
    ? r.parameters.some(p=>p.in===o.location&&p.name.toLowerCase()===o.path[0]?.toLowerCase())
    : r.malformedJson!==undefined||r.body!==undefined&&supplies(r.body,o.path));
  const fields=omissions.flatMap(o=>o.path.at(-1)??[]);
  return {supplied,fields:[...fields,...gate?.privateResponse??[]],gate};
}

function validReferences(w: ApiWorkspace) {
  const specs = new Set(w.specifications.map(s => s.id));
  const configs = new Set(w.configurations.map(c => c.id));
  const requests = new Map(w.requests.map(r => [r.id,r]));
  if (specs.size !== w.specifications.length || configs.size !== w.configurations.length ||
      requests.size !== w.requests.length || !unique(w.suites.map(s => s.id))) return false;
  if (w.requests.some(r => r.body !== undefined && r.malformedJson !== undefined)) return false;
  for (const r of w.requests) {
    if (protectedFields(w,r).supplied) return false;
    if (!r.operation) continue;
    const spec = w.specifications.find(s => s.id === r.operation!.specificationId);
    if (r.operation.key !== r.method+" "+r.path ||
        !spec?.catalogue?.operations.some(op => op.key === r.operation!.key && op.supported)) return false;
  }
  const tests = new Set<string>();
  for (const suite of w.suites) for (const t of suite.tests) {
    if (tests.has(t.id) || !unique(t.chain.map(s => s.id))) return false;
    tests.add(t.id);
    const captures = new Set<string>();
    const source = t.generated;
    const policy=suite.generation?.expectations;
    if(source?.rule){
      if(!policy || source.rule.revision!==policy.policy.revision) return false;
      const op=policy.operations.find(r=>r.key===source.operation.method+" "+source.operation.path);
      if(op?.revision!==source.rule.operationRevision) return false;
    }
    if (source && (!specs.has(source.specificationId) || !configs.has(source.configurationId))) return false;
    for (const [i,s] of t.chain.entries()) {
      const req = requests.get(s.requestId);
      if (!req || !unique(s.assertions.map(a => a.id))) return false;
      if (source && !i && (source.operation.method !== req.method || source.operation.path !== req.path)) return false;
      if (t.chain.length === 2 && req.method !== (i === 0 ? "POST" : "GET")) return false;
      for (const p of req.parameters) {
        if (p.value && typeof p.value === "object" && !captures.has(p.value.captureId)) return false;
      }
      for (const c of s.captures) {
        if (captures.has(c.id)) return false;
        captures.add(c.id);
      }
      for (const {check,decision,origin} of s.assertions) {
        if ((origin==="policy" || check.kind==="status-set" || ((check.kind==="schema"||check.kind==="representation") && check.byStatus)) && !source?.rule) return false;
        if(origin==="policy" && (source?.rule?.source==="manual" || source?.rule?.source==="documented" || source?.rule?.uncertain)) return false;
        if(check.kind==="status-set" && (origin==="human-confirmed" ||
          JSON.stringify(check.selectors)!==JSON.stringify(source?.rule?.selectors))) return false;
        if((check.kind==="schema"||check.kind==="representation") && check.byStatus && (check.byStatus==="partial")!==source?.rule?.partial) return false;
        if (decision && origin !== "human-confirmed") return false;
        if (decision?.kind === "bulk" && (!decision.rules?.length || !decision.rules.every(id =>
            suite.rules?.some(r=>r.id===id && r.revision===decision.revision &&
              (check.kind==="status" ? check.op==="eq" && check.expected===r.status :
                r.extra?.some(c=>JSON.stringify(c)===JSON.stringify(check))))))) return false;
        if ((check.kind === "schema" || check.kind === "representation" || check.kind === "documented-status") && !specs.has(check.specificationId)) return false;
        if ((check.kind === "status-range" || check.kind === "number-range") && check.min > check.max) return false;
      }
    }
  }
  return true;
}

export const workspaceRecord = z.object({
  schemaVersion:z.literal(1), kind:z.literal("api-workspace"),
  revision, workspace:workspace.refine(validReferences),
}).strict();
export type WorkspaceRecord = z.infer<typeof workspaceRecord>;

export const approvalRecord = z.object({
  schemaVersion:z.literal(1), kind:z.literal("api-approval"), id:apiId, apiId,
  revision, workspaceDigest:digest, suiteId:apiId,
  acknowledgedHigh:z.array(apiId).min(1).max(5000).optional(),
  testIds:z.array(apiId).min(1).max(5000).refine(unique), approvedAt:z.string().datetime(),
}).strict();
export type ApiApproval = z.infer<typeof approvalRecord>;

// Transient values never enter the serialised evidence. The transport
// supplies a fresh context per test, including when a suite is rerun.
export interface ApiRunContext {
  runId:string;
  testId:string;
  variables:Map<string,JsonValue>;
  signal:AbortSignal;
}
export interface ApiResponse {
  /** Opaque payload discarded at the transport boundary. */
  omittedBytes?:number;
  status:number;
  headers:ReadonlyArray<readonly [string,string]>;
  body:Uint8Array;
  durationMs:number;
}
const outcome = z.enum(["passed","assertion-failed","unverified","safety-blocked","execution-error","blocked","skipped","cancelled"]);
const stepEvidence = z.object({
  stepId:apiId, durationMs:count, statusCode:status.optional(), responseBytes:count.optional(),
  response:z.object({headers:z.record(z.string().max(4096)), bodyText:z.string().max(131072)}).strict().optional(),
  error:z.union([errors,z.literal("capture")]).optional(),
  assertions:z.array(z.object({assertionId:apiId, passed:z.boolean(),
    outcome:z.enum(["passed","failed","unverified"]).optional(), reason:z.string().max(512).optional(),
    selector:statusSelector.optional(),
    expected:z.string().max(512).optional(),actual:z.string().max(512).optional(),
  }).strict()).max(128),
}).strict();
export type ApiExecutionEvidence = z.infer<typeof stepEvidence>;
export const runRecord = z.object({
  schemaVersion:z.literal(1), kind:z.literal("api-run"), id:apiId, approvalId:apiId,
  highCount:count.optional(),
  startedAt:z.string().datetime(), durationMs:count,
  results:z.array(z.object({
    testId:apiId, outcome, blockedStepId:apiId.optional(), steps:z.array(stepEvidence).max(2),
  }).strict()).min(1).max(5000),
}).strict();
export type ApiRun = z.infer<typeof runRecord>;

// Input to later coverage aggregation. One row per planned step, including
// those without an observation. An HTTP response alone is not an assertion.
export interface ApiCoverageRecord {
  testId:string;
  stepId:string;
  method:ApiRequest["method"];
  path:string;
  provenance?:GenerationProvenance;
  outcome:ApiRun["results"][number]["outcome"];
  observedStatus?:number;
}
