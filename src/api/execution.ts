import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type {ApiExecutionEvidence, ApiRequest, ApiRun, ApiWorkspace, JsonValue} from "./contracts.js";
import type {createApiStore} from "./store.js";
import {safetyFault,type Audit,type Fault,type Note} from "./policy.js";
import {authorisePlan, settingsFor, DispatchError, type Fixture, type Permit, type ResolveBasic} from "./transport.js";
import {decode, evaluate, fieldAt, safeResponse, suggestions, valueType} from "./assertions.js";
import {protect,privateField} from "./redaction.js";

type Store = ReturnType<typeof createApiStore>;
type Options = {signal?:AbortSignal; basic?:ResolveBasic};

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

async function prepare(store:Store,fixture:Fixture,workspace:ApiWorkspace,revision:number,
  ids:string[],permit:Permit,approvalId?:string) {
  const audit:Audit = {id:randomUUID(),apiId:workspace.id,revision,approvalId,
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
    await store.recordAudit(audit);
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
    const requests = ids.map(id => requestFor(workspace,id));
    audit.requests = requests.map(r => ({
      requestId:r.id,method:r.method,timeoutMs:Math.min(r.timeoutMs ?? 15000,settings.timeoutMs),
      parameterCount:r.parameters.length,authenticated:!!r.auth,
      bodyBytes:Buffer.byteLength(r.malformedJson ?? JSON.stringify(r.body) ?? ""),
    }));
    const send = authorisePlan(fixture,workspace.baseUrl,requests,permit,note);
    return {audit,requests,send,finish,errorOutcome,extra:settings.sensitive};
  } catch (error) {
    note("denied",{code:error instanceof DispatchError ? error.code : "scope"});
    await finish("safety-blocked");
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
  return {apiId,revision,requestId,auditId:audit.id,method:request.method,path:request.path,status:response.status,
    durationMs:response.durationMs,responseBytes:response.body.byteLength,
    response:safeResponse(response,decode(response),!!request.auth,extra),
    suggestions:suggestions(request,specFor(workspace,request),response,extra)};
}

export async function executeApproved(store:Store, fixture:Fixture, approvalId:string,
  permit:Permit, options:Options={}) {
  const {workspace,tests,approval} = await store.approved(approvalId);
  if (tests.length !== 1) throw new Error("Approve exactly one API test for this preview.");
  const [test] = tests;
  const {requests,send,audit,finish,extra,errorOutcome} =
    await prepare(store,fixture,workspace,approval.revision,test.chain.map(s => s.requestId),permit,approvalId);
  const variables = new Map<string,JsonValue>();
  const start = performance.now(), startedAt = new Date().toISOString();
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
      stepId:step.id,statusCode:response.status,responseBytes:response.body.byteLength,durationMs:response.durationMs,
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
  return store.recordRun({schemaVersion:1,kind:"api-run",id:audit.id,approvalId,startedAt,
    durationMs:Math.ceil(performance.now()-start),results:[{testId:test.id,outcome,steps,...(steps.length < test.chain.length ? {blockedStepId:test.chain[1].id} : {})}]});
}
