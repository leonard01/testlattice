import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {stableId} from "./generation/config.js";
import type {ApiTest,ApiExecutionEvidence, ApiRequest, ApiRun, ApiWorkspace, JsonValue} from "./contracts.js";
import {maxBytes,ExecutionEvidenceLimitError,type createApiStore} from "./store.js";
import {safetyFault,type Audit,type Fault,type Note} from "./policy.js";
import {authorisePlan, publicLimit, settingsFor, DispatchError, type Fixture, type Permit, type ResolveBasic} from "./transport.js";
import {checkShape,decode, evaluate, fieldAt, safeResponse, suggestions, valueType} from "./assertions.js";
import {protect,privateField} from "./redaction.js";
import {protectedFields} from "./contracts.js";

type Store = ReturnType<typeof createApiStore>;
type Options = {signal?:AbortSignal; basic?:ResolveBasic; stopOnFailure?:boolean};
type Verdict = ApiRun["results"][number]["outcome"];
export interface Progress {
  phase:"preflight"|"running"|"saving"|"saved"|"evidence-limit"|"error";
  runId?:string;
  dispatched?:number;
  total:number; pending:number; active:number; plannedRequests:number;
  outcomes:Record<Verdict,number>;
  networkMs:number; persistenceMs:number;
}

// Applies to manual observations and saved plans as well as generated tests.
export function restrictedOperation(workspace:ApiWorkspace,request:ApiRequest) {
  const {gate,supplied}=protectedFields(workspace,request);
  return supplied || gate?.access==="required" || !!gate?.protectedInput;
}

function requestFor(workspace:ApiWorkspace,id:string) {
  const request = workspace.requests.find(r => r.id === id);
  if (!request) throw new Error("Unknown request.");
  const spec = workspace.specifications.find(s => s.id === request.operation?.specificationId);
  if (request.operation && !spec?.catalogue?.operations.some(o => o.key === request.operation!.key && o.selected))
    throw new Error("Excluded operation. Review the selected endpoints.");
  return request;
}
function specFor(w:ApiWorkspace,r:ApiRequest) {
  return w.specifications.find(s => s.id === r.operation?.specificationId);
}

type Plan = {runId:string;test:ApiTest;total:number;bulk:boolean};

// A literal, explicit opt-in only. Never randomise generated boundary values.
function isolated(request:ApiRequest,w:ApiWorkspace,plan:Plan,extra:string[]) {
  const key = plan.test.isolation?.uniqueBodyField;
  if (!key) return request;
  const body = request.body;
  if (request.method !== "POST" || !body || typeof body !== "object" || Array.isArray(body) ||
      !Object.hasOwn(body,key) || body[key] !== "{{run-test-id}}" || privateField(key,extra))
    throw new DispatchError("scope");
  const value = stableId(plan.runId,plan.test.id);
  const schema = specFor(w,request)?.catalogue?.operations.find(o =>
    o.key === request.operation?.key)?.body?.schema.properties?.[key];
  if (request.operation && (!schema || checkShape(value,schema) !== "valid")) throw new DispatchError("scope");
  return {...request,body:{...body,[key]:value}};
}

async function prepare(store:Store,fixture:Fixture,workspace:ApiWorkspace,revision:number,
  ids:string[],permit:Permit,approvalId?:string,plan?:Plan) {
  const audit:Audit = {id:plan?.runId ?? randomUUID(),apiId:workspace.id,revision,approvalId,
    testId:plan?.test.id,bulkAllowed:permit?.allowBulk === true,
    mode:approvalId ? "test" : "observation",startedAt:new Date().toISOString(),completedAt:"",
    permittedCount:Number.isSafeInteger(permit?.count) && permit.count >= 0 ? permit.count : undefined,
    postAllowed:permit?.allowPost === true,requests:[],count:0,events:[],outcome:"safety-blocked"};
  const note:Note = (type,data={}) => {
    if (type === "dispatched") audit.count++;
    if (["rate","concurrency","suspended"].includes(type) &&
        (audit.events.length >= 50 || audit.events.at(-1)?.type === type)) return;
    audit.events.push({type,at:new Date().toISOString(),...data});
  };
  async function finish(outcome:Audit["outcome"]) {
    audit.completedAt = new Date().toISOString();
    audit.outcome = outcome;
    if (!plan) await store.recordAudit(audit);
  }
  function errorOutcome(code:Fault) {
    if (code === "cancelled") { note("cancelled",{code}); return "cancelled" as const; }
    if (safetyFault(code)) { note("denied",{code}); return "safety-blocked" as const; }
    note("error",{code});
    return "execution-error" as const;
  }
  try {
    const settings = settingsFor(fixture);
    audit.settings = settings;
    audit.scope = fixture.origin;
    const limit = publicLimit(fixture.origin);
    if (limit && (ids.length !== 1 || (plan?.total ?? 1) > limit || permit?.allowPublic !== true))
      throw new DispatchError("scope");
    if (plan && (permit?.count !== plan.total || (plan.bulk && permit.allowBulk !== true)))
      throw new DispatchError("budget");
    const requests = ids.map(id => requestFor(workspace,id));
    if (requests.some(r=>restrictedOperation(workspace,r))) throw new DispatchError("scope");
    if (plan) requests[0] = isolated(requests[0],workspace,plan,settings.sensitive);
    audit.requests = requests.map(r => ({
      requestId:r.id,method:r.method,timeoutMs:Math.min(r.timeoutMs ?? 15000,settings.timeoutMs),
      parameterCount:r.parameters.length,authenticated:!!r.auth,
      bodyBytes:Buffer.byteLength(r.malformedJson ?? JSON.stringify(r.body) ?? ""),
    }));
    const partialMedia=plan?.test.chain.map(step=>!step.captures.length &&
      step.assertions.some(({check})=>check.kind==="representation" && check.byStatus==="partial") &&
      step.assertions.every(({check})=>!("pointer" in check)));
    const send = authorisePlan(fixture,workspace.baseUrl,requests,plan ? {...permit,count:requests.length} : permit,note,partialMedia);
    const extra=[...new Set([...settings.sensitive,...requests.flatMap(r=>protectedFields(workspace,r).fields)])];
    return {audit,requests,send,finish,errorOutcome,extra};
  } catch (error) {
    note("denied",{code:error instanceof DispatchError ? error.code : "scope"});
    await finish("safety-blocked");
    if (plan) await store.recordAudit(audit);
    throw new Error(error instanceof Error && /^(Excluded operation|A live authorised)/.test(error.message)
      ? error.message : "Unauthorised API plan. Check the fixture, scope, count and POST permission.");
  }
}

// An observation records policy metadata, never an implicit test verdict.
export async function inspectRequest(store:Store, fixture:Fixture,
  selection:{apiId:string; revision:number; requestId:string}, permit:Permit, options:Options={}) {
  const {apiId,revision,requestId} = selection;
  const {workspace} = await store.open(apiId,revision);
  const {requests:[request],audit,send,finish,extra,errorOutcome} =
    await prepare(store,fixture,workspace,revision,[requestId],permit);
  let response;
  try { response = await send(new Map(),options.signal,options.basic); }
  catch (error) {
    const code = error instanceof DispatchError ? error.code : "transport";
    await finish(errorOutcome(code));
    throw new DispatchError(code);
  }
  await finish("observed");
  return {apiId,revision,requestId,observedAt:audit.completedAt,auditId:audit.id,method:request.method,path:request.path,status:response.status,
    durationMs:response.durationMs,responseBytes:response.body.byteLength,
    response:safeResponse(response,decode(response),!!request.auth,extra),
    suggestions:suggestions(request,specFor(workspace,request),response,extra)};
}

async function executeTest(workspace:ApiWorkspace,test:ApiTest,prepared:Awaited<ReturnType<typeof prepare>>,
  options:Options):Promise<ApiRun["results"][number]> {
  const {requests,send,audit,finish,extra,errorOutcome} = prepared;
  audit.startedAt = new Date().toISOString();
  const variables = new Map<string,JsonValue>();
  const steps:ApiExecutionEvidence[] = [];
  let outcome:ApiRun["results"][number]["outcome"] = "passed";
  for (const [i,step] of test.chain.entries()) {
    const request = requests[i];
    const since = performance.now();
    let response;
    try {
      response = await send(variables,options.signal,options.basic);
    } catch (error) {
      const code = error instanceof DispatchError ? error.code : "transport";
      steps.push({stepId:step.id,durationMs:Math.ceil(performance.now()-since),error:code,assertions:[]});
      outcome = errorOutcome(code);
      break;
    }
    const body = decode(response);
    const evidence:ApiExecutionEvidence = {
      stepId:step.id,statusCode:response.status,responseBytes:response.omittedBytes??response.body.byteLength,durationMs:response.durationMs,
      response:safeResponse(response,body,!!request.auth,extra),
      assertions:step.assertions.map(a => evaluate(a,response,body,request,specFor(workspace,request),extra)),
    };
    steps.push(evidence);
    if (evidence.assertions.some(a => !a.passed)) {
      outcome = evidence.assertions.some(a => !a.passed && a.outcome !== "unverified")
        ? "assertion-failed" : "unverified";
      break;
    }
    for (const capture of step.captures) {
      const value = fieldAt(body,capture.pointer);
      if (request.auth || privateField(capture.pointer,extra) || valueType(value) !== capture.type ||
          !isDeepStrictEqual(value,protect(value,0,extra))) {
        evidence.error = "capture";
        outcome = i+1 < test.chain.length ? "blocked" : "execution-error";
        break;
      }
      variables.set(capture.id,value as JsonValue);
    }
    if (evidence.error) break;
  }
  await finish(outcome);
  return {testId:test.id,outcome,steps,...(steps.length < test.chain.length ? {blockedStepId:test.chain[1].id} : {})};
}

// Hold the resource across the whole chain, including between the POST
// and the GET. Concurrent runs on this origin use the same lock queue.
const tails = new Map<string,Promise<void>>();
async function exclusive<T>(key:string|undefined,work:()=>Promise<T>) {
  if (!key) return work();
  const prior = tails.get(key);
  let release!:()=>void;
  const tail = new Promise<void>(resolve => { release = resolve; });
  tails.set(key,tail);
  await prior;
  try { return await work(); }
  finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

// The controller owns its mutable state. Polling cannot mutate policy or
// affect verdicts. A terminal phase is published only after storage settles.
export function startExecution(store:Store,fixture:Fixture,approvalId:string,permit:Permit,options:Options={}) {
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal,controller.signal]) : controller.signal;
  const state:Progress = {phase:"preflight",total:0,pending:0,active:0,plannedRequests:0,
    outcomes:{passed:0,"assertion-failed":0,unverified:0,"execution-error":0,"safety-blocked":0,
      blocked:0,cancelled:0,skipped:0},networkMs:0,persistenceMs:0};
  const completion = runSelection(store,fixture,approvalId,permit,{...options,signal},state)
    .then(run => { state.phase = "saved"; return run; },error => {
      state.phase = error instanceof ExecutionEvidenceLimitError ? "evidence-limit" : "error";
      throw error;
    });
  return {completion,progress:() => structuredClone(state),cancel:() => controller.abort()};
}

export function executeApproved(store:Store,fixture:Fixture,approvalId:string,permit:Permit,options:Options={}) {
  return startExecution(store,fixture,approvalId,permit,options).completion;
}

async function runSelection(store:Store,fixture:Fixture,approvalId:string,
  permit:Permit,options:Options,state:Progress) {
  const permission = {...permit};
  const {workspace,tests,approval} = await store.approved(approvalId);
  const total = tests.reduce((n,t) => n+t.chain.length,0);
  const runId = randomUUID(),start = performance.now(),startedAt = new Date().toISOString();
  Object.assign(state,{runId,total:tests.length,pending:tests.length,plannedRequests:total});
  const plans:Awaited<ReturnType<typeof prepare>>[] = [];
  // Freeze and check the entire selection before even the first dispatch.
  for (const test of tests) {
    plans.push(await prepare(store,fixture,workspace,approval.revision,test.chain.map(s => s.requestId),
      permission,approvalId,{test,total,runId,bulk:tests.length > 1}));
  }
  const results:ApiRun["results"] = new Array(tests.length);
  const dispatchStart = performance.now();
  state.phase = "running";
  let cursor = 0,retained = 0,stopped = false;
  async function worker() {
    while (cursor < tests.length) {
      const index = cursor++,test = tests[index];
      const resource = test.isolation?.resource;
      const plan = plans[index];
      const result = await exclusive(resource && workspace.baseUrl+" "+resource,async () => {
        state.pending--;
        state.active++;
        if (stopped) {
          await plan.finish("skipped");
          return {testId:test.id,outcome:"skipped" as const,steps:[]};
        }
        return executeTest(workspace,test,plan,options);
      });
      results[index] = result;
      state.dispatched=(state.dispatched??0)+plan.audit.count;
      state.active--;
      state.outcomes[result.outcome]++;
      // Stop starting new work once a combined publication is impossible.
      // The store checks the exact serialized size including envelope bytes.
      retained += Buffer.byteLength(JSON.stringify(result))+Buffer.byteLength(JSON.stringify(plan.audit));
      if (retained > maxBytes || (options.stopOnFailure && result.outcome !== "passed")) stopped = true;
    }
  }
  await Promise.all(Array.from({length:Math.min(tests.length,settingsFor(fixture).concurrency)},worker));
  state.networkMs = Math.ceil(performance.now()-dispatchStart);
  state.phase = "saving";
  const saving = performance.now();
  try {
    return await store.recordExecution({schemaVersion:1,kind:"api-run",id:runId,approvalId,startedAt,
      durationMs:Math.ceil(saving-start),results},plans.map(p => p.audit));
  } finally { state.persistenceMs = Math.ceil(performance.now()-saving); }
}
