import test from "node:test";
import assert from "node:assert/strict";
import {stat} from "node:fs/promises";
import {join} from "node:path";
import {warehouse,preserve} from "../fixtures/api/warehouse.mjs";
import {prepareWarehouse} from "../fixtures/api/prepare.mjs";
import {createApiStore} from "../../dist/api/store.js";
import {executionReport,approveFailureRerun,openReport} from "../../dist/api/report.js";
import {startExecution} from "../../dist/api/execution.js";

const ms = start => Math.round(performance.now()-start);
const counts = values => Object.fromEntries(Object.entries(Object.groupBy(values,v => v)).map(([k,v]) => [k,v.length]));

test("API G complete frozen warehouse selection over controlled HTTP with independent server counts",async t => {
  const f = await warehouse(t);
  const start = performance.now();
  const {approval,plan} = await prepareWarehouse(f);
  const preparationMs = ms(start);
  const begin = performance.now();
  const handle = startExecution(f.store,f.access,approval.id,
    {target:plan.target,count:plan.count,allowBulk:true,allowPost:true});
  const run = await handle.completion;
  const totalMs = ms(begin);
  const {networkMs,persistenceMs,outcomes,phase} = handle.progress();
  const bytes = (await stat(join(f.root,"api-workspaces","run-"+run.id+".json"))).size;
  const fresh = createApiStore(f.root);
  const read = performance.now();
  const history = await fresh.history(run.id);
  const retrievalMs = ms(read);
  const {audits,tests} = history;
  const steps = run.results.map(r => r.steps[0]);
  const latency = steps.map(s => s.durationMs).sort((a,b) => a-b);
  const at = pct => latency[Math.ceil(latency.length*pct/100)-1];
  const events = audits.flatMap(a => a.events.filter(e => e.type === "dispatched"));
  const peakRollingStarts = Math.max(...events.map(e => e.rollingStarts));
  const metrics = {peakRollingStarts,preparationMs,totalMs,networkMs,persistenceMs,retrievalMs,bytes,
    concurrency:audits[0].settings.concurrency,rps:audits[0].settings.rps,peak:f.meter.peak,
    arrivals:f.calls.length,requestsPerSecond:+(1000*f.calls.length/networkMs).toFixed(2),
    latencyMs:{p50:at(50),p95:at(95),p99:at(99),max:at(100)},outcomes,
    observed:counts(f.calls.map(c => c.status)),validInputs:f.calls.filter(c => c.valid).length};
  console.log("Warehouse execution",JSON.stringify(metrics));
  await preserve("timings",metrics);
  await preserve("synthetic-run",history);
  assert.equal(phase,"saved");
  assert.equal(events.length,1000);
  assert.ok(peakRollingStarts > 0 && peakRollingStarts <= metrics.rps);
  assert.deepEqual(history.run,run);
  assert.equal(f.calls.length,1000);
  assert.equal(steps.length,1000);
  assert.equal(audits.length,1000);
  assert.ok(audits.every(a => a.count === 1 && a.outcome !== "cancelled"));
  assert.ok(f.meter.peak > 1 && f.meter.peak <= 20);
  assert.deepEqual(counts(steps.map(s => s.statusCode)),metrics.observed);
  assert.equal(outcomes.passed+outcomes["assertion-failed"],1000);
  const disagreements = [];
  for (const [i,r] of run.results.entries()) {
    const test = tests[i],s = steps[i],a = test.chain[0].assertions[0];
    const expected = a.check.expected ?? a.check.responseCode;
    const status = s.statusCode;
    const matches = expected === "2XX" ? status >= 200 && status < 300 : status === expected;
    assert.equal(r.outcome,matches ? "passed" : "assertion-failed",test.id);
    assert.equal(s.assertions.length,test.chain[0].assertions.length);
    if (!matches) disagreements.push(test.generated.operation.method+" "+test.generated.operation.path+" "+expected+"->"+status);
  }
  console.log("Warehouse mismatches",JSON.stringify(counts(disagreements)));
  assert.deepEqual(counts(disagreements),{"POST /inventory 409->400":1,"POST /inventory 422->400":88,
    "POST /shipments 400->422":91});
  const aggregate = performance.now();
  const report = executionReport(history);
  const {totals,steps:stepCounts,dimensions,generation,catalogue} = report.summary();
  const aggregationMs = ms(aggregate);
  const groupCount = report.groups().total;
  const pairs = Object.fromEntries(Object.entries(generation).map(([key,c]) => [key,c.pairwise.covered]));
  console.log("Warehouse report",JSON.stringify({aggregationMs,totals,groupCount,pairs,
    operations:dimensions.operation,assertions:dimensions.assertion,techniques:dimensions.technique}));
  assert.deepEqual(totals,{planned:1000,generated:1000,approved:1000,executed:1000,passed:820,failed:180,unexecuted:0});
  assert.deepEqual(stepCounts,totals);
  assert.equal(catalogue.discovered,6);
  assert.equal(generation.generated.pairwise.total,958);
  assert.equal(pairs.executed,732);
  assert.equal(generation.executed.operations.covered,6);
  assert.equal(generation.executed.fields.covered,32);
  assert.equal(generation.executed.constraints.covered,75);
  assert.equal(dimensions.observed[422].executed,91);
  assert.equal(dimensions.statusComparison["422 -> 400"].failed,88);
  assert.equal(report.results({verdict:"assertion-failed",expected:"422",observed:400}).total,88);
  assert.equal(report.results({method:"POST",endpoint:"/inventory",verdict:"assertion-failed"}).total,89);
  assert.equal(report.results({violation:"required omission"}).total,110);
  assert.equal(report.results({},990,20).items.length,10);
  assert.throws(() => report.results({},0,201));
  const exported = JSON.parse(report.exportResults());
  assert.equal(exported.results.length,1000);
  assert.ok(!JSON.stringify(exported).includes("bodyText"));
  assert.equal(exported.issues.reduce((n,g) => n+g.count,0),180);
  assert.ok(groupCount > 3 && groupCount < 180);
  for (const g of exported.issues) {
    const rows = report.results({group:g.id});
    assert.equal(rows.total,g.count);
    assert.ok(rows.items.every(r => r.verdict === "assertion-failed" && r.operations.includes(g.operation)));
  }
  await preserve("report",{aggregationMs,...exported});
  const selected = report.rerunSelection();
  assert.equal(selected.length,180);
  const sample = report.inspect(selected[0]);
  assert.equal(sample.result.outcome,"assertion-failed");
  assert.ok(sample.steps[0].specification.digest);
  assert.ok(sample.generated.rationale);
  assert.ok(sample.steps[0].assertions[0].decision);
  assert.ok(sample.result.steps[0].response.bodyText);
  assert.equal(sample.audit.count,1);
  await assert.rejects(approveFailureRerun(f.store,run.id,selected.slice(1)),/exact historical/);
  const subset = await approveFailureRerun(f.store,run.id,selected);
  const repeat = await startExecution(f.store,f.access,subset.id,
    {target:plan.target,count:180,allowBulk:true,allowPost:true}).completion;
  assert.deepEqual(repeat.results.map(r => r.testId),selected);
  assert.ok(repeat.results.every(r => r.outcome === "assertion-failed"));
  const again = await openReport(fresh,repeat.id);
  assert.equal(again.summary().totals.generated,1000);
  assert.equal(again.summary().totals.executed,180);
  assert.equal(again.summary().generation.executed.pairwise.covered,0);
  assert.deepEqual(again.groups(0,200),report.groups(0,200));
  assert.deepEqual((await openReport(fresh,run.id)).summary(),report.summary());
  console.log("Warehouse replay",JSON.stringify({confirmed:selected.length,reproduced:repeat.results.length}));
});
