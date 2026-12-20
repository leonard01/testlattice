import test from "node:test";
import assert from "node:assert/strict";
import {stat,mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {warehouse} from "../fixtures/api/warehouse.mjs";
import {prepareWarehouse} from "../fixtures/api/prepare.mjs";
import {createApiStore} from "../../dist/api/store.js";
import {startExecution} from "../../dist/api/execution.js";

const ms = start => Math.round(performance.now()-start);
const counts = values => Object.fromEntries(Object.entries(Object.groupBy(values,v => v)).map(([k,v]) => [k,v.length]));
async function preserve(name,data) {
  if (process.env.API_FIXTURE_EVIDENCE !== "true") return;
  await mkdir("qa-audit/warehouse",{recursive:true});
  await writeFile("qa-audit/warehouse/"+name+".json",JSON.stringify(data));
}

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
  const metrics = {preparationMs,totalMs,networkMs,persistenceMs,retrievalMs,bytes,
    concurrency:audits[0].settings.concurrency,rps:audits[0].settings.rps,peak:f.meter.peak,
    arrivals:f.calls.length,requestsPerSecond:+(1000*f.calls.length/networkMs).toFixed(2),
    latencyMs:{p50:at(50),p95:at(95),p99:at(99),max:at(100)},outcomes,
    observed:counts(f.calls.map(c => c.status)),validInputs:f.calls.filter(c => c.valid).length};
  console.log("Warehouse execution",JSON.stringify(metrics));
  await preserve("timings",metrics);
  await preserve("synthetic-run",history);
  assert.equal(phase,"saved");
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
  assert.ok(outcomes.passed > 0 && disagreements.length > 0);
});
