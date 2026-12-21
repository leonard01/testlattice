import assert from "node:assert/strict";
import {once} from "node:events";
import {stock,upload,status} from "../tests/fixtures/api/fixture.mjs";
import {lab} from "../tests/fixtures/api/safety.mjs";
import {executeApproved} from "../dist/api/execution.js";
import {buildRequest} from "../dist/api/requests.js";
import {importSpecification} from "../dist/api/import.js";

const f = await stock();
try {
  const file = await upload("catalog.json");
  const imported = await importSpecification(f.store,file);
  const spec = imported.workspace.specifications[0];
  const sample = buildRequest(spec,"GET /search");
  assert.equal(sample.parameters[0].value,5);
  assert.deepEqual(await f.store.original(imported.workspace.id,1,spec.id),file.bytes);
  console.log("Policy demo Swagger",spec.dialect,"GET /search min",sample.parameters[0].value,"original verified");
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  assert.equal(run.results[0].outcome,"passed");
  assert.deepEqual(f.items.get(17),{id:17,name:"sample",colour:"green",quantity:2});
  const audit = await f.store.audit(run.id);
  console.log("Policy demo stock",f.calls.slice(1).map(c => c.method+" "+c.path),run.results[0].outcome,
    "audited attempts",audit.count);
  f.spec.catalogue.operations[0].responses["201"].schema.unsupported = ["oneOf"];
  const second = await executeApproved(f.store,f.access,(await f.approve()).id,f.permit(2,true));
  const uncertain = second.results[0];
  assert.equal(uncertain.outcome,"unverified");
  assert.equal(f.calls.length,4);
  console.log("Policy demo validation",uncertain.outcome,uncertain.steps[0].assertions[1].reason,"GET blocked");
} finally { await f.close(); }

const g = await lab(undefined,{profile:"controlled",concurrency:1,rps:2,sensitive:["X-Internal"]},[
  {delay:80},{delay:80},{delay:80},{status:302,headers:{Location:"https://outside.invalid/"}},
  {status:429,headers:{"Retry-After":"1"}},
  {headers:{"X-Internal":"synthetic-marker"}},{hold:true},
]);
try {
  const normal = await g.prepare();
  await Promise.all([normal.run(),normal.inspect(),normal.run()]);
  const {times,peak} = g.meter;
  assert.equal(peak,1);
  assert.ok(times[2]-times[0] >= 950);
  console.log("Policy demo arrivals ms",times.map(at => Math.round(at-times[0])),"peak",peak);
  const redirect = await g.prepare({},[status(302),status(200)]);
  const verdict = (await redirect.run()).results[0];
  assert.deepEqual(verdict.steps[0].assertions.map(a => a.passed),[true,false]);
  assert.equal(g.meter.times.length,4);
  console.log("Policy demo 302 retained without following",verdict.outcome,"expected 200 deliberately wrong");
  const rate = await g.prepare({},[status(429)]);
  const limited = await rate.run();
  const after = await normal.run();
  const delta = times[5]-times[4];
  assert.equal(limited.results[0].outcome,"passed");
  assert.ok(delta >= 990);
  assert.equal(after.results[0].steps[0].response.headers["x-internal"],"[redacted]");
  console.log("Policy demo 429 suspension ms",Math.round(delta),"X-Internal [redacted]");
  const start = once(g.server,"request");
  const controller = new AbortController();
  const work = normal.run({signal:controller.signal});
  await start;
  controller.abort();
  assert.equal((await work).results[0].outcome,"cancelled");
  await assert.rejects(normal.run({},{...g.permit,target:"https://outside.invalid"}),/Unauthorised/);
  const audits = await g.audits();
  const denied = audits.find(a => a.outcome === "safety-blocked");
  assert.equal(denied.count,0);
  assert.equal(g.meter.times.length,7);
  assert.ok(!JSON.stringify(audits).includes("synthetic-marker"));
  console.log("Policy demo active cancelled, unauthorised target blocked, sent",denied.count);
  console.log("Policy demo audit",JSON.stringify(await g.store.audit(limited.id)));
} finally { await g.close(); }
