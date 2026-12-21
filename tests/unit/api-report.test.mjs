import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID as id} from "node:crypto";
import {once} from "node:events";
import {lab} from "../fixtures/api/safety.mjs";
import {stock} from "../fixtures/api/fixture.mjs";
import {startExecution,executeApproved} from "../../dist/api/execution.js";
import {openReport,executionReport} from "../../dist/api/report.js";
import {ExecutionEvidenceLimitError,maxBytes} from "../../dist/api/store.js";

async function probes(t,responses,n=4,settings={},changes={}) {
  const f = await lab(t,{profile:"controlled",concurrency:1,...settings},responses);
  await f.prepare(changes);
  const suite = f.w.suites[0];
  suite.tests = Array.from({length:n},() => ({...suite.tests[0],id:id()}));
  await f.store.save(f.w,1);
  const approval = await f.store.approve(f.w.id,2,suite.id,suite.tests.map(x => x.id));
  const start = options => startExecution(f.store,f.access,approval.id,{...f.permit,count:n,allowBulk:true},options);
  return {...f,start,approval,suite};
}

test("API G cancellation counts dispatched work separately from pending and evaluated assertions",async t => {
  const f = await probes(t,[{hold:true}],100);
  const arrival = once(f.server,"request");
  const handle = f.start();
  await arrival;
  const state = handle.progress();
  assert.equal(state.active,1);
  assert.equal(state.pending,99);
  state.outcomes.passed = 100;
  const at = performance.now();
  handle.cancel();
  const run = await handle.completion;
  const cancellationMs = Math.ceil(performance.now()-at);
  assert.equal(handle.progress().outcomes.passed,0);
  assert.equal(handle.progress().outcomes.cancelled,100);
  assert.equal(f.meter.times.length,1);
  const report = await openReport(f.store,run.id);
  const {totals,dimensions} = report.summary();
  assert.deepEqual(totals,{planned:100,generated:0,approved:100,executed:1,passed:0,failed:0,unexecuted:99});
  assert.equal(dimensions.assertion.status.executed,0);
  assert.equal(report.results({executed:false}).total,99);
  assert.equal(report.rerunSelection().length,0);
  console.log("Warehouse cancellation",JSON.stringify({cancellationMs,...totals,cancelled:100}));
});

test("API G environment timeout remains separate from configuration rejection without an assertion failure",async t => {
  const slow = await probes(t,[{hold:true}],1,{timeoutMs:100});
  const timeout = await openReport(slow.store,(await slow.start().completion).id);
  assert.equal(timeout.groups().items[0].category,"environment-timeout");
  assert.equal(timeout.summary().totals.executed,1);
  assert.equal(timeout.summary().totals.failed,0);
  const invalid = await probes(t,[],1,{},{
    parameters:[{in:"header",name:"Forwarded",value:"invalid"}],
  });
  const denied = await openReport(invalid.store,(await invalid.start().completion).id);
  assert.equal(denied.groups().items[0].category,"configuration");
  assert.equal(denied.summary().totals.unexecuted,1);
  assert.equal(denied.summary().totals.failed,0);
  assert.equal(invalid.meter.times.length,0);
});

test("API G long suspension, stop after failed assertion and transport failure have different denominators",async t => {
  const f = await probes(t,[{status:429,headers:{"Retry-After":"60"}}]);
  const hold = await f.start().completion;
  const report = await openReport(f.store,hold.id);
  assert.equal(report.results({error:"suspended"}).total,3);
  assert.equal(report.summary().totals.executed,1);
  assert.equal(report.summary().totals.failed,1);
  assert.equal(report.summary().dimensions.error.suspended.unexecuted,3);
  assert.equal(f.meter.times.length,1);
  const early = await probes(t,[{status:404}]);
  const stopped = await early.start({stopOnFailure:true}).completion;
  assert.deepEqual(stopped.results.map(r => r.outcome),["assertion-failed","skipped","skipped","skipped"]);
  assert.equal(early.meter.times.length,1);
  const skipped = await openReport(early.store,stopped.id);
  assert.equal(skipped.summary().totals.unexecuted,3);
  assert.equal(skipped.summary().dimensions.verdict.skipped.passed,0);
  const mixed = await probes(t,[{drop:true},{status:400},{status:404},{}]);
  const run = await mixed.start().completion;
  const summary = await openReport(mixed.store,run.id);
  assert.deepEqual(summary.summary().totals,{planned:4,generated:0,approved:4,executed:4,passed:1,failed:2,unexecuted:0});
  assert.equal(summary.groups().total,3);
  assert.equal(summary.groups().items.filter(g => g.category === "transport").length,1);
  assert.deepEqual(summary.groups().items.filter(g => g.category === "assertion-mismatch").map(g => g.status).sort(),[400,404]);
  assert.equal(summary.rerunSelection().length,2);
});

test("API G a failed prerequisite cannot credit its blocked GET or its assertions",async t => {
  const f = await stock(t);
  f.steps[0].assertions[0].check.expected = 422;
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  const report = await openReport(f.store,run.id);
  const get = report.summary().dimensions.operation["GET /items/{id}"];
  assert.deepEqual(get,{planned:1,generated:0,approved:1,executed:0,passed:0,failed:0,unexecuted:1});
  const detail = report.inspect(run.results[0].testId);
  assert.equal(detail.steps[1].blocked,true);
  assert.equal(detail.steps[1].dispatched,false);
  assert.equal(report.summary().dimensions.assertion.body.executed,0);
});

test("API G definition inspection and compact export exclude protected values and raw bodies",async t => {
  const marker = "private-synthetic-marker";
  const f = await probes(t,[{body:JSON.stringify({custom:marker})}],1,{sensitive:["custom"]},
    {parameters:[{in:"query",name:"custom",value:marker}]});
  const run = await f.start().completion;
  const report = await openReport(f.store,run.id);
  const detail = report.inspect(run.results[0].testId);
  assert.ok(!JSON.stringify(detail).includes(marker));
  assert.ok(!report.exportResults().includes(marker));
  assert.ok(!JSON.stringify(report.results()).includes("bodyText"));
  assert.ok(!JSON.stringify(report.summary()).includes("bodyText"));
  assert.equal(detail.steps[0].request.parameters[0].value,"[redacted]");
});

test("API G actual combined evidence overflow is explicit with matched in-memory records and no partial history",async t => {
  const n = 570;
  const body = JSON.stringify({note:"x".repeat(65000)});
  const f = await probes(t,Array(n).fill({body}),n,{concurrency:10,rps:100});
  const handle = f.start();
  await assert.rejects(handle.completion,error => {
    assert.ok(error instanceof ExecutionEvidenceLimitError);
    assert.equal(error.persisted,false);
    assert.ok(error.bytes > maxBytes);
    assert.equal(error.run.results.length,n);
    assert.equal(error.audits.length,n);
    assert.equal(error.audits.reduce((s,a) => s+a.count,0),f.meter.times.length);
    assert.ok(f.meter.times.length < n && f.meter.times.length > 450);
    assert.equal(error.run.results.filter(r => r.outcome === "skipped").length,n-f.meter.times.length);
    console.log("Warehouse overflow",JSON.stringify({bytes:error.bytes,limit:maxBytes,dispatched:f.meter.times.length,
      skipped:n-f.meter.times.length,persisted:error.persisted}));
    return true;
  });
  assert.equal(handle.progress().phase,"evidence-limit");
  assert.deepEqual(await f.store.listRuns(),[]);
  assert.deepEqual(await f.store.listAudits(),[]);
});

test("API G aggregate 5000 synthetic stored adapter outcomes without dispatching them",async t => {
  const f = await probes(t,[],5000);
  const results = f.suite.tests.map(test => ({testId:test.id,outcome:"passed",
    steps:[{stepId:test.chain[0].id,statusCode:200,durationMs:1,
      assertions:[{assertionId:test.chain[0].assertions[0].id,passed:true}]}]}));
  const run = await f.store.recordRun({schemaVersion:1,kind:"api-run",id:id(),approvalId:f.approval.id,
    startedAt:new Date().toISOString(),durationMs:0,results});
  const history = await f.store.history(run.id);
  const at = performance.now();
  const report = executionReport(history);
  const summary = report.summary();
  const aggregateMs = Math.ceil(performance.now()-at);
  assert.equal(summary.totals.passed,5000);
  assert.equal(report.results({observed:200},4900,100).items.length,100);
  assert.equal(f.meter.times.length,0);
  console.log("Warehouse adapter",JSON.stringify({syntheticRows:5000,aggregateMs,requests:0}));
});
