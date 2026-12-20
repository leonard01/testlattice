import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type {ApiExecutionEvidence, ApiRequest, ApiRun, ApiWorkspace, JsonValue} from "./contracts.js";
import type {createApiStore} from "./store.js";
import {authorisePlan, DispatchError, type Fixture, type Permit, type ResolveBasic} from "./transport.js";
import {decode, evaluate, fieldAt, safeResponse, suggestions, valueType} from "./assertions.js";
import {protect} from "./redaction.js";
import {sensitiveKey} from "./spec-model.js";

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

// One visible, explicitly authorised observation. No test verdict, storage
// mutation or speculative discovery traffic. A follow-up needs its own permit.
export async function inspectRequest(store:Store, fixture:Fixture,
  selection:{apiId:string; revision:number; requestId:string}, permit:Permit, options:Options={}) {
  const {apiId,revision,requestId} = selection;
  const {workspace} = await store.open(apiId,revision);
  const request = requestFor(workspace,requestId);
  const send = authorisePlan(fixture,workspace.baseUrl,[request],permit);
  const response = await send(new Map(),options.signal,options.basic);
  return {apiId,revision,requestId,method:request.method,path:request.path,status:response.status,
    durationMs:response.durationMs,responseBytes:response.body.byteLength,
    response:safeResponse(response,decode(response),!!request.auth),
    suggestions:suggestions(request,specFor(workspace,request),response)};
}

export async function executeApproved(store:Store, fixture:Fixture, approvalId:string,
  permit:Permit, options:Options={}) {
  const {workspace,tests} = await store.approved(approvalId);
  if (tests.length !== 1) throw new Error("Approve exactly one API test for this preview.");
  const [test] = tests;
  const requests = test.chain.map(s => requestFor(workspace,s.requestId));
  const send = authorisePlan(fixture,workspace.baseUrl,requests,permit);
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
      outcome = code === "cancelled" ? "cancelled" : "execution-error";
      break;
    }
    const body = decode(response);
    const evidence:ApiExecutionEvidence = {
      stepId:step.id,statusCode:response.status,responseBytes:response.body.byteLength,durationMs:response.durationMs,
      response:safeResponse(response,body,!!request.auth),
      assertions:step.assertions.map(a => evaluate(a,response,body,request,specFor(workspace,request))),
    };
    steps.push(evidence);
    if (evidence.assertions.some(a => !a.passed)) {
      outcome = evidence.assertions.some(a => !a.passed && a.outcome !== "unverified")
        ? "assertion-failed" : "unverified";
      break;
    }
    for (const capture of step.captures) {
      const value = fieldAt(body,capture.pointer);
      if (request.auth || sensitiveKey(capture.pointer) || valueType(value) !== capture.type ||
          !isDeepStrictEqual(value,protect(value))) {
        evidence.error = "capture";
        outcome = i+1 < test.chain.length ? "blocked" : "execution-error";
        break;
      }
      variables.set(capture.id,value as JsonValue);
    }
    if (evidence.error) break;
  }
  return store.recordRun({schemaVersion:1,kind:"api-run",id:randomUUID(),approvalId,startedAt,
    durationMs:Math.ceil(performance.now()-start),results:[{testId:test.id,outcome,steps,...(steps.length < test.chain.length ? {blockedStepId:test.chain[1].id} : {})}]});
}
