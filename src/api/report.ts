import {reviewer} from "./review.js";
import type {ApiAssertion,ApiRequest,ApiRun,ApiTest} from "./contracts.js";
import type {createApiStore} from "./store.js";
import {canonical,digest} from "./generation/config.js";
import {generationCoverage,violations} from "./generation/coverage.js";
import {describe,type Field} from "./generation/values.js";
import {privateField,protect,hidden} from "./redaction.js";

type Store = ReturnType<typeof createApiStore>;
type History = Awaited<ReturnType<Store["history"]>>;
type Result = ApiRun["results"][number];
type Verdict = Result["outcome"];
type Stage = "generated"|"approved"|"executed"|"passed"|"failed"|"unexecuted";
const stages:Stage[] = ["generated","approved","executed","passed","failed","unexecuted"];
const count = () => ({planned:0,generated:0,approved:0,executed:0,passed:0,failed:0,unexecuted:0});
type Count = ReturnType<typeof count>;
type Row = {
  testId:string; name:string; verdict:Verdict; executed:boolean; durationMs:number;
  operations:string[]; methods:string[]; endpoints:string[]; techniques:string[]; fields:string[];
  violations:string[]; assertions:string[]; expected:string[]; observed:number[]; errors:string[]; groups:string[];
};
export type ResultFilter = {
  operation?:string; method?:string; endpoint?:string; technique?:string; field?:string; violation?:string;
  assertion?:string; expected?:string; observed?:number; verdict?:Verdict; group?:string; error?:string;
  executed?:boolean; search?:string;
};
type Group = {
  operation:string; category:string; assertion?:string; target?:string; expected?:string; observed?:string;
  reason?:string; status?:number; fields:string[]; techniques:string[]; violations:string[];
};
const distinct = (values:string[]) => [...new Set(values)].sort();
function add(c:Count,flags:Record<Stage,boolean>) {
  c.planned++;
  for (const k of stages) if (flags[k]) c[k]++;
}
function flags(test:ApiTest,approved:boolean,executed:boolean,verdict?:Verdict) {
  return {generated:!!test.generated,approved,executed,passed:executed && verdict === "passed",
    failed:executed && verdict === "assertion-failed",unexecuted:approved && !executed};
}
function status(a:ApiAssertion) {
  const c = a.check;
  if (c.kind === "status") return (c.op === "eq" ? "" : "!=")+c.expected;
  if (c.kind === "status-set") return c.selectors.join(" or ");
  if (c.kind === "status-range") return c.min+"-"+c.max;
  if (c.kind === "documented-status") return c.responseCode;
}
function matches(row:Row,f:ResultFilter) {
  return (!f.verdict || f.verdict === row.verdict) && (f.executed === undefined || row.executed === f.executed) &&
    (!f.operation || row.operations.includes(f.operation)) && (!f.method || row.methods.includes(f.method)) &&
    (!f.endpoint || row.endpoints.includes(f.endpoint)) && (!f.technique || row.techniques.includes(f.technique)) &&
    (!f.field || row.fields.includes(f.field)) && (!f.violation || row.violations.includes(f.violation)) &&
    (!f.assertion || row.assertions.includes(f.assertion)) && (!f.expected || row.expected.includes(f.expected)) &&
    (f.observed === undefined || row.observed.includes(f.observed)) && (!f.group || row.groups.includes(f.group)) &&
    (!f.error || row.errors.includes(f.error)) &&
    (!f.search || [row.name,row.testId,...row.operations].some(v => v.toLowerCase().includes(f.search!.toLowerCase())));
}
function page<T>(items:T[],offset=0,limit=50) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new Error("Choose a nonnegative offset and 1 to 200 rows.");
  return {total:items.length,items:structuredClone(items.slice(offset,offset+limit))};
}
function category(code:string) {
  if (code === "timeout") return "environment-timeout";
  if (["transport","response-limit","unsupported-content","redirect"].includes(code)) return "transport";
  if (["credentials","invalid-request","capture"].includes(code)) return "configuration";
  if (code === "cancelled") return code;
  return "policy";
}
function definition(r:ApiRequest,extra:string[]) {
  return {id:r.id,method:r.method,path:r.path,operation:r.operation,timeoutMs:r.timeoutMs,authenticated:!!r.auth,
    parameters:r.parameters.map(p => ({...p,value:r.auth || privateField(p.name,extra) ? hidden : protect(p.value,0,extra)})),
    body:r.auth || r.malformedJson ? hidden : protect(r.body,0,extra)};
}

// Require confirmation of exactly the displayed failure set. The resulting
// subset approval still needs a fresh target, count and method permit.
export async function approveFailureRerun(store:Store,runId:string,confirmed:string[]) {
  const selection = [...confirmed];
  const {approval,run} = await store.history(runId);
  const failed = run.results.filter(r => r.outcome === "assertion-failed").map(r => r.testId);
  if (!failed.length || canonical(failed) !== canonical(selection))
    throw new Error("Confirm the exact historical assertion failure selection.");
  return store.approve(approval.apiId,approval.revision,approval.suiteId,failed);
}

// Build once per opened result. Never consult the current workspace, even
// when the test or its original specification has since been removed.
export function executionReport(history:History) {
  const {workspace:w,approval,run,audits} = history;
  const suite = w.suites.find(s => s.id === approval.suiteId)!;
  const requests = new Map(w.requests.map(r => [r.id,r]));
  const tests = new Map(suite.tests.map(t => [t.id,t]));
  const results = new Map(run.results.map(r => [r.testId,r]));
  const auditFor = new Map(audits?.map(a => [a.testId,a]));
  const spec = w.specifications.find(s => s.id === suite.generation?.specificationId);
  const operations = spec?.catalogue?.operations ?? [];
  const models = new Map<string,Map<string,Field>>();
  const fieldsFor = (key:string) => {
    if (!models.has(key)) {
      const op = operations.find(o => o.key === key);
      try { models.set(key,new Map(op && spec ? describe(op,spec.id).fields.map(f => [f.label,f]) : [])); }
      catch { models.set(key,new Map()); }
    }
    return models.get(key)!;
  };
  const totals = count(),steps = count();
  const index = new Map<string,Map<string,Count>>();
  const groups = new Map<string,Group & {id:string;members:Set<string>}>();
  const rows = new Map<string,Row>();
  const stageTests = new Map(stages.map(k => [k,[] as ApiTest[]]));
  function record(dimension:string,key:string,state:Record<Stage,boolean>) {
    if (!index.has(dimension)) index.set(dimension,new Map());
    const entries = index.get(dimension)!;
    if (!entries.has(key)) entries.set(key,count());
    add(entries.get(key)!,state);
  }
  for (const t of suite.tests) {
    const r = results.get(t.id),audit = auditFor.get(t.id);
    // A placeholder error step can exist without a dispatch. For older
    // records without audits, require an observed response.
    const sent = (i:number) => audit ? i < audit.count : r?.steps[i]?.statusCode !== undefined;
    const testState = flags(t,!!r,t.chain.some((_,i) => sent(i)),r?.outcome);
    add(totals,testState);
    for (const k of stages) if (testState[k]) stageTests.get(k)!.push(t);
    const row:Row = {testId:t.id,name:t.name,verdict:r?.outcome ?? "skipped",executed:testState.executed,
      durationMs:0,operations:[],methods:[],endpoints:[],techniques:[],fields:[],violations:[],assertions:[],
      expected:[],observed:[],errors:[],groups:[]};
    function group(details:Group) {
      const id = digest(details);
      if (!groups.has(id)) groups.set(id,{...details,id,members:new Set()});
      groups.get(id)!.members.add(t.id);
      if (!row.groups.includes(id)) row.groups.push(id);
    }
    if (r) {
      rows.set(t.id,row);
      record("verdict",r.outcome,testState);
    }
    for (const [i,step] of t.chain.entries()) {
      const req = requests.get(step.requestId)!;
      const op = req.method+" "+req.path;
      const e = r?.steps[i];
      const observed = e?.statusCode ?? audit?.events.filter(a => a.type === "response")[i]?.status;
      const checks = e?.assertions ?? [];
      const failed = checks.some(a => !a.passed && a.outcome !== "unverified");
      const ok = !e?.error && checks.length === step.assertions.length && checks.length > 0 && checks.every(a => a.passed);
      const state = flags(t,!!r,sent(i),failed ? "assertion-failed" : ok ? "passed" : undefined);
      add(steps,state);
      row.durationMs += e?.durationMs ?? 0;
      row.operations.push(op);
      row.methods.push(req.method);
      row.endpoints.push(req.path);
      record("operation",op,state);
      record("endpoint",req.path,state);
      record("method",req.method,state);
      if (observed !== undefined) {
        row.observed.push(observed);
        record("observed",String(observed),state);
        record("operationStatus",op+" "+observed,state);
      }
      const tags = i === 0 ? t.generated?.variations ?? [] : [];
      const fields = distinct(tags.flatMap(v => v.field ? [v.field] : []));
      const techniques = distinct(tags.map(v => v.technique));
      const faults:string[] = [];
      for (const field of fields) {
        record("field",field,state);
        const model = fieldsFor(op).get(field);
        if (model && !t.manuallyEdited) for (const reason of violations(req,model)) {
          faults.push(reason);
          record("constraint",op+" "+field+" "+reason,state);
        }
      }
      for (const key of distinct(tags.flatMap(v => v.field ? [op+" "+v.field+" "+v.technique] : [])))
        record("fieldTechnique",key,state);
      for (const key of techniques) record("technique",key,state);
      const reasons = distinct(faults);
      for (const key of reasons) record("violation",key,state);
      row.fields.push(...fields);
      row.techniques.push(...techniques);
      row.violations.push(...reasons);
      const common = {operation:op,status:observed,fields,techniques,violations:reasons};
      for (const a of step.assertions) {
        const check = a.check;
        const evidence = checks.find(c => c.assertionId === a.id);
        const evaluated = !!evidence && sent(i);
        const outcome = evidence?.passed ? "passed" : evidence?.outcome === "unverified" ? "unverified" : "assertion-failed";
        const assertionState = flags(t,!!r,evaluated,outcome);
        row.assertions.push(check.kind);
        record("assertion",check.kind,assertionState);
        const selector = status(a);
        if (selector) {
          row.expected.push(selector);
          record("expected",selector,assertionState);
          if (observed !== undefined) record("statusComparison",selector+" -> "+observed,assertionState);
        }
        if (!evidence || evidence.passed) continue;
        const kind = outcome === "unverified" ? outcome : "assertion-mismatch";
        record("assertionIssue",kind+" "+check.kind,assertionState);
        group({...common,category:kind,assertion:check.kind,
          target:"pointer" in check ? check.pointer : "name" in check ? check.name : undefined,
          expected:evidence.expected,observed:evidence.actual,reason:evidence.reason});
      }
      if (e?.error) {
        row.errors.push(e.error);
        record("error",e.error,state);
        group({...common,category:category(e.error),reason:e.error});
      }
    }
  }
  const dimensions = Object.fromEntries([...index].map(([k,v]) => [k,Object.fromEntries(v)]));
  const generation = spec && suite.generation ? Object.fromEntries(stages.map(stage => {
    const probes = generationCoverage(spec,{...suite,tests:stageTests.get(stage)!},w.requests);
    return [stage,{operations:probes.operations,fields:probes.fields,constraints:probes.constraints,
      techniques:probes.techniques,pairwise:probes.pairwise}];
  })) : undefined;
  const deviations=reviewer(w).summary(history.tests,run);
  const summary = {expectations:suite.generation?.expectations,deviations,acknowledged:approval.acknowledgedHigh,runId:run.id,approvalId:approval.id,revision:approval.revision,suiteId:suite.id,
    startedAt:run.startedAt,durationMs:run.durationMs,totals,steps,dimensions,generation,
    catalogue:{discovered:operations.length,selected:operations.filter(o => o.selected).length,
      supported:operations.filter(o => o.supported).length,unsupported:operations.filter(o => !o.supported).map(o => o.key),
      unselected:operations.filter(o => !o.selected).map(o => o.key),warnings:spec?.catalogue?.warnings,
      documented:operations.map(o => ({operation:o.key,statuses:Object.keys(o.responses)})),
      truncated:suite.generation?.truncated,gaps:suite.generation?.gaps}};
  const issues = [...groups.values()].map(({members,...issue}) => ({...issue,count:members.size}))
    .sort((a,b) => b.count-a.count || a.id.localeCompare(b.id));
  const ordered = run.results.map(r => rows.get(r.testId)!);
  function inspect(id:string) {
    const result = results.get(id);
    if (!result) throw new Error("Choose a test in this execution.");
    const test = tests.get(id)!,audit = auditFor.get(id);
    const extra = audit?.settings?.sensitive ?? [];
    const rules = new Set(test.chain.flatMap(s => s.assertions.flatMap(a => a.decision?.rules ?? [])));
    return structuredClone({runId:run.id,revision:approval.revision,approvalId:approval.id,
      deviations:deviations.rows.filter(row=>row.id===id),acknowledged:approval.acknowledgedHigh?.includes(id),
      workspaceDigest:approval.workspaceDigest,testId:id,generated:test.generated,isolation:test.isolation,
      rules:suite.rules?.filter(r => rules.has(r.id)),result,audit,
      steps:test.chain.map((step,i) => {
        const req = requests.get(step.requestId)!;
        const source = w.specifications.find(s => s.id === req.operation?.specificationId);
        return {id:step.id,request:definition(req,extra),
          specification:source && {id:source.id,revision:source.revision,digest:source.digest},
          dispatched:i < (audit?.count ?? 0) || result.steps[i]?.statusCode !== undefined,
          blocked:result.blockedStepId === step.id,
          assertions:step.assertions.map(a => ({id:a.id,origin:a.origin,decision:a.decision,kind:a.check.kind}))};
      })});
  }
  function rerunSelection() {
    return ordered.filter(r => r.verdict === "assertion-failed").map(r => r.testId);
  }
  return {summary:() => structuredClone(summary),
    results:(filter:ResultFilter={},offset?:number,limit?:number) => page(ordered.filter(r => matches(r,filter)),offset,limit),
    groups:(offset?:number,limit?:number) => page(issues,offset,limit),inspect,rerunSelection,
    exportResults:() => canonical({version:1,summary,issues,results:ordered,
      policies:suite.generation?.expectations && history.tests.map(t=>{
        const assertions=t.chain.flatMap(step=>step.assertions.map(a=>{
          const check=["schema","representation","status-set","status","documented-status"].includes(a.check.kind)?a.check:undefined;
          return {origin:a.origin,decision:a.decision,kind:a.check.kind,check};
        }));
        return {id:t.id,rule:t.generated?.rule,rationale:t.generated?.rationale,assertions};
      })})};
}

export async function openReport(store:Store,runId:string) {
  return executionReport(await store.history(runId));
}
