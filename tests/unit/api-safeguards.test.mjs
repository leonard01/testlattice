import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {setTimeout as wait} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {stock,status,expectation} from "../fixtures/api/fixture.mjs";
import {lab} from "../fixtures/api/safety.mjs";
import {profile,retryDelay,TargetGate} from "../../dist/api/policy.js";
import {createApiStore} from "../../dist/api/store.js";
import {authoriseFixture} from "../../dist/api/transport.js";
import {executeApproved} from "../../dist/api/execution.js";

test("API D01 D02 D03 profile defaults, ceilings, durable settings and live authorisation",async t => {
  const f = await lab(t);
  for (const [kind,c,r,maxC,maxR] of [["standard",2,2,5,10],["public-demo",5,10,10,20],["controlled",20,50,50,100]]) {
    const settings = profile({profile:kind});
    assert.deepEqual([settings.concurrency,settings.rps,settings.timeoutMs],[c,r,15000]);
    assert.doesNotThrow(() => profile({profile:kind,concurrency:maxC,rps:maxR}));
    for (const bad of [{concurrency:maxC+1},{rps:maxR+1},{timeoutMs:15001},{concurrency:0},{rps:0.5},{retries:1}])
      assert.throws(() => profile({profile:kind,...bad}),/Invalid/);
  }
  const record = await f.store.saveProfile(f.access.origin,profile());
  const fresh = createApiStore(f.root);
  assert.deepEqual(await fresh.openProfile(record.id),record);
  await assert.rejects(fresh.saveProfile("https://example.invalid",{}));
  await assert.rejects(fresh.saveProfile(f.access.origin,{rps:999}));
  assert.throws(() => authoriseFixture(f.server,[],f.operations,{profile:"public-demo"}),/permission/);
  assert.throws(() => authoriseFixture(f.server,[],f.operations,{profile:"controlled"}),/already bound/);
  assert.throws(() => authoriseFixture(f.server,[],f.operations,record.settings,"http://127.0.0.1:1"),/scope/);
  const {run} = await f.prepare();
  await assert.rejects(run({},f.permit,record),/loopback/);
  assert.equal(f.meter.times.length,0);
});

test("API R06 concurrent 429 holds queued callers across grants without cancelling in-flight responses",async t => {
  const f = await lab(t,{profile:"controlled",concurrency:2,rps:10},[
    {status:429,delay:150,headers:{"Retry-After":"1"}},{delay:300},{delay:60},{delay:60},
  ]);
  const {inspect} = await f.prepare();
  const second = authoriseFixture(f.server,[],f.operations);
  const seen = await Promise.all([inspect(),inspect({},f.permit,second),inspect(),inspect({},f.permit,second)]);
  const {times,peak} = f.meter;
  assert.equal(times.length,4);
  assert.equal(peak,2);
  assert.deepEqual(seen.map(r => r.status).sort(),[200,200,200,429]);
  assert.ok(times[1]-times[0] < 150);
  assert.ok(times[2]-times[0] >= 1140);
  assert.ok(times[3]-times[0] >= 1140);
  const logs = await f.audits();
  assert.equal(logs.length,4);
  assert.ok(logs.every(a => a.count === 1));
  assert.ok(logs.some(a => a.events.some(e => e.type === "429" && e.delayMs === 1000)));
  assert.ok(logs.some(a => a.events.some(e => e.type === "suspended")));
  console.log("Fixture R06 arrivals ms",times.map(n => Math.round(n-times[0])),"peak",peak,"requests",times.length);
});

test("API D03 D07 denied credential-bearing request never resolves or forwards Basic credentials",async t => {
  const f = await lab(t);
  const {run} = await f.prepare({auth:{kind:"basic",credentialId:randomUUID(),revision:1}});
  let resolutions = 0;
  const basic = () => { resolutions++; throw new Error("synthetic-marker"); };
  await assert.rejects(run({basic},{...f.permit,target:"https://outside.invalid"}),/Unauthorised/);
  const cancelled = await run({basic,signal:AbortSignal.abort()});
  assert.equal(cancelled.results[0].outcome,"cancelled");
  assert.equal(resolutions,0);
  assert.equal(f.meter.times.length,0);
});

test("API D02 D04 controlled ceiling above standard still caps a simultaneous burst",async t => {
  const f = await lab(t,{profile:"controlled",concurrency:6,rps:12},Array(7).fill({delay:180}));
  const {run} = await f.prepare();
  const results = await Promise.all(Array.from({length:7},() => run()));
  assert.ok(results.every(r => r.results[0].outcome === "passed"));
  assert.equal(f.meter.peak,6);
  assert.equal(f.meter.times.length,7);
  console.log("Fixture controlled arrivals",f.meter.times.length,"peak",f.meter.peak);
});

for (const kind of ["standard","controlled"]) {
  test("API D01 D02 D04 shared rate and concurrency across calls and grants "+kind,async t => {
    const f = await lab(t,{profile:kind,rps:2,concurrency:1},Array(3).fill({delay:80}));
    const {run,inspect} = await f.prepare();
    const other = authoriseFixture(f.server,[],f.operations);
    await Promise.all([run(),run({},f.permit,other),inspect()]);
    const logs = await f.audits();
    assert.equal(f.meter.peak,1);
    assert.equal(f.meter.times.length,3);
    const spread = f.meter.times[2]-f.meter.times[0];
    assert.ok(spread >= 950,"Expected a rolling one-second window, got "+spread);
    assert.deepEqual(logs.map(a => a.count),[1,1,1]);
    assert.ok(logs.every(a => a.settings.profile === kind));
    assert.ok(logs.some(a => a.events.some(e => e.type === "concurrency")));
    assert.ok(logs.some(a => a.events.some(e => e.type === "rate")));
    console.log("Fixture enforcement",kind,"arrivals",f.meter.times.map(x => Math.round(x-f.meter.times[0])),"peak",f.meter.peak);
  });
}

test("API AC-F04 D03 D05 301 302 304 307 retain status without following any Location",async t => {
  const cases = [[301,"/elsewhere"],[302,"https://unauthorised.invalid/page"],[304],[307,"http://["],[302],
    [307,"https://example.invalid/path?access_token=synthetic-marker"]];
  const f = await lab(t,{rps:10},cases.map(([status,location]) => ({status,headers:location ? {Location:location} : {}})));
  for (const [code,location] of cases) {
    const {run} = await f.prepare({},[status(code)]);
    const result = (await run()).results[0];
    assert.equal(result.outcome,"passed");
    assert.equal(result.steps[0].response.headers.location,location?.includes("?") ? "[redacted]" : location);
  }
  assert.deepEqual(f.meter.paths,Array(cases.length).fill("/probe"));
});

test("API D06 resource limits block oversized input, cap responses and bound JSON traversal",async t => {
  const f = await lab(t,{rps:10},[{body:"x".repeat(65537)},{body:"[".repeat(26)+"0"+"]".repeat(26)},
    {headers:{"Content-Type":"application/octet-stream"}}]);
  const {run} = await f.prepare({method:"POST",body:Array(10).fill("a".repeat(7000))});
  const huge = await run({},{...f.permit,allowPost:true});
  assert.equal(huge.results[0].steps[0].error,"request-limit");
  assert.equal((await f.store.audit(huge.id)).count,0);
  const probe = await f.prepare();
  for (const expected of ["response-limit","unsupported-content","unsupported-content"]) {
    const result = (await probe.run()).results[0];
    assert.equal(result.outcome,"execution-error");
    assert.equal(result.steps[0].error,expected);
    assert.deepEqual(result.steps[0].assertions,[]);
  }
  assert.equal(f.meter.times.length,3);
});

test("API D06 queue cap rejects excess pending work before dispatch",async () => {
  const gate = new TargetGate(profile({concurrency:1}));
  const signals = Array.from({length:66},() => new AbortController());
  let count = 0;
  const jobs = signals.map(c => gate.schedule(c.signal,() => {},sent => {
    count++; sent();
    return new Promise((_,reject) => c.signal.addEventListener("abort",() => reject(new Error("stopped"))));
  }).catch(e => e.code ?? e.message));
  assert.equal(await jobs[65],"queue-full");
  signals.reverse().forEach(c => c.abort());
  await Promise.all(jobs);
  assert.equal(count,1);
});

test("API D07 D08 mask configured headers and nested fields and contain credential errors",async t => {
  const reply = {headers:{"X-Internal":"synthetic-marker","Set-Cookie":"session=synthetic-marker"},
    body:'{"visible":true,"nested":{"pin":"synthetic-marker"}}'};
  const f = await lab(t,{rps:10,sensitive:["X-Internal","pin"]},[reply,reply]);
  const probe = await f.prepare({},[status(200),expectation({kind:"header",name:"X-Internal",expected:"different"}),
    expectation({kind:"exists",pointer:"/nested/pin",expected:true})]);
  const run = await probe.run();
  assert.equal(run.results[0].outcome,"assertion-failed");
  const seen = await probe.inspect();
  assert.equal(seen.response.headers["x-internal"],"[redacted]");
  assert.deepEqual(JSON.parse(seen.response.bodyText),{visible:true,nested:{pin:"[redacted]"}});
  const auth = await f.prepare({auth:{kind:"basic",credentialId:randomUUID(),revision:1}});
  const failed = await auth.run({basic:() => {throw new Error("synthetic-marker");}});
  assert.equal(failed.results[0].outcome,"execution-error");
  assert.equal(f.meter.times.length,2);
  const folder = join(f.root,"api-workspaces");
  for (const file of await readdir(folder)) assert.ok(!(await readFile(join(folder,file),"utf8")).includes("synthetic-marker"));
  assert.equal((await f.audits()).length,3);
});

test("API D01 D04 D08 audited chain counts actual attempts and reopens by run ID",async t => {
  const f = await stock(t);
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  const audit = await createApiStore(f.root).audit(run.id);
  assert.equal(audit.scope,f.access.origin);
  assert.equal(audit.approvalId,approval.id);
  assert.equal(audit.count,f.calls.length-1);
  assert.equal(audit.count,2);
  assert.equal(audit.outcome,"passed");
  assert.deepEqual(audit.requests.map(r => r.method),["POST","GET"]);
  assert.deepEqual(audit.events.filter(e => e.type === "response").map(e => e.status),[201,200]);
  assert.ok(audit.completedAt >= audit.startedAt);
});

test("API D03 D06 D08 denied scheme host port path budget and POST never reach the fixture",async t => {
  const f = await lab(t);
  const {run} = await f.prepare();
  for (const target of [f.access.origin.replace("http:","https:"),f.access.origin.replace("127.0.0.1","localhost"),
    "http://127.0.0.1:1",f.access.origin+"/outside"]) await assert.rejects(run({},{...f.permit,target}),/Unauthorised/);
  for (const count of [0,2,1000]) await assert.rejects(run({},{...f.permit,count}),/Unauthorised/);
  await assert.rejects((await f.prepare({method:"POST"})).run(),/Unauthorised/);
  await assert.rejects((await f.prepare({path:"/unlisted"})).inspect(),/Unauthorised/);
  f.w.baseUrl = "https://external.example.invalid";
  await assert.rejects((await f.prepare()).run(),/Unauthorised/);
  const audits = await f.audits();
  assert.equal(audits.length,10);
  assert.deepEqual(new Set(audits.map(a => a.events[0].code)),new Set(["scope","budget","post-permission"]));
  assert.ok(audits.every(a => a.outcome === "safety-blocked" && a.count === 0 && a.events[0].type === "denied"));
  assert.equal(f.meter.times.length,0);
});

test("API D04 D05 cancellation removes queued work and closes the active socket",async t => {
  const f = await lab(t,{concurrency:1},[{hold:true}]);
  const {run} = await f.prepare();
  const a = new AbortController(), b = new AbortController();
  const first = once(f.server,"request");
  const active = run({signal:a.signal});
  await first;
  const pending = run({signal:b.signal});
  await wait(100);
  b.abort();
  const stopped = await pending;
  a.abort();
  const interrupted = await active;
  const queued = await f.store.audit(stopped.id);
  assert.equal(queued.outcome,"cancelled");
  assert.equal(queued.count,0);
  assert.ok(queued.events.some(e => e.type === "concurrency"));
  assert.equal((await f.store.audit(interrupted.id)).count,1);
  assert.equal(interrupted.results[0].outcome,"cancelled");
  assert.deepEqual(f.meter.paths,["/probe"]);
  assert.equal(f.meter.closed,1);
});

test("API D05 HTTP 429 honours Retry-After, suspends queued dispatch and does not retry POST",async t => {
  const f = await lab(t,{rps:10,concurrency:1},[{status:429,headers:{"Retry-After":"1"},delay:80}]);
  const {run} = await f.prepare({method:"POST"},[status(429)]);
  const next = await f.prepare();
  const first = once(f.server,"request");
  const post = run({},{...f.permit,allowPost:true});
  await first;
  const [a,b] = await Promise.all([post,next.run()]);
  assert.equal(a.results[0].outcome,"passed");
  assert.equal(b.results[0].outcome,"passed");
  const times = f.meter.times;
  assert.equal(times.length,2);
  assert.ok(times[1]-times[0] >= 1000);
  assert.ok((await f.store.audit(a.id)).events.some(e => e.type === "429" && e.delayMs === 1000));
  assert.ok((await f.store.audit(b.id)).events.some(e => e.type === "suspended"));
  assert.equal(retryDelay("invalid"),2000);
  assert.equal(retryDelay(undefined),2000);
  assert.equal(retryDelay("Thu, 01 Jan 1970 00:00:03 GMT",0),3000);
  console.log("Fixture suspension",Math.round(times[1]-times[0]),"ms between arrivals",times.length,"calls");
});

test("API D05 long Retry-After terminates work without dispatching early",async t => {
  const f = await lab(t,{},[{status:429,headers:{"Retry-After":"60"}}]);
  const {run} = await f.prepare();
  await run();
  const stopped = await run();
  assert.equal(stopped.results[0].outcome,"safety-blocked");
  assert.equal(stopped.results[0].steps[0].error,"suspended");
  assert.equal(f.meter.times.length,1);
});

for (const [event,count,item] of [["503",2,{status:503}],["timeouts",2,{hold:true}],["failures",3,{drop:true}]]) {
  test("API D05 suspension on repeated "+event,async t => {
    const f = await lab(t,{rps:10,timeoutMs:150},Array(count).fill(item));
    const {run} = await f.prepare();
    let result;
    for (let i=0;i<count;i++) result = await run();
    const audit = await f.store.audit(result.id);
    assert.ok(audit.events.some(e => e.type === event && e.delayMs === 2000));
    const controller = new AbortController();
    const next = run({signal:controller.signal});
    await wait(120);
    controller.abort();
    const stopped = await f.store.audit((await next).id);
    assert.ok(stopped.events.some(e => e.type === "suspended"));
    assert.equal(stopped.count,0);
    assert.equal(f.meter.times.length,count);
  });
}
