import test from "node:test";
import assert from "node:assert/strict";
import {readFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {randomUUID as id} from "node:crypto";
import {createApiStore} from "../../dist/api/store.js";
import {decideSuggestion} from "../../dist/api/assertions.js";
import {authoriseFixture} from "../../dist/api/transport.js";
import {executeApproved,inspectRequest} from "../../dist/api/execution.js";
import {stock,status,expectation} from "../fixtures/api/fixture.mjs";

const one = async (f,request,assertions,options) => {
  const approval = await f.approve([{request,assertions}]);
  return (await executeApproved(f.store,f.access,approval.id,f.permit(1,request.method === "POST"),options)).results[0];
};
const manual = path => ({id:id(),name:"Probe",method:"GET",path,parameters:[]});

test("API C01 C02 C03 C05 C06 independently verify saved POST input, captured GET and frozen history after edit",async t => {
  const f = await stock(t);
  assert.deepEqual(f.post.body,{name:"sample",quantity:2,colour:"green"});
  const approval = await f.approve();
  f.post.body.name = "changed";
  await f.store.save(f.w,2);
  const fresh = createApiStore(f.root);
  assert.equal((await fresh.open(f.w.id)).workspace.requests[0].body.name,"changed");
  const run = await executeApproved(fresh,f.access,approval.id,f.permit(2,true));
  const result = run.results[0];
  assert.equal(result.outcome,"passed");
  assert.deepEqual(result.steps.map(s => s.statusCode),[201,200]);
  assert.deepEqual(result.steps.map(s => s.assertions.length),[2,2]);
  assert.deepEqual(f.items.get(17),{id:17,name:"sample",quantity:2,colour:"green"});
  assert.deepEqual(f.calls.slice(1).map(c => [c.method,c.path,c.source,c.client]),
    [["POST","/items","test","sample"],["GET","/items/17",null,undefined]]);
  for (const step of result.steps) {
    assert.equal(step.response.headers["x-stock"],"local");
    assert.deepEqual(JSON.parse(step.response.bodyText),f.items.get(17));
    assert.equal(step.responseBytes,Buffer.byteLength(JSON.stringify(f.items.get(17))));
    assert.ok(step.durationMs >= 0);
  }
  const history = await createApiStore(f.root).history(run.id);
  assert.deepEqual(history.run,run);
  assert.equal(history.workspace.requests[0].body.name,"sample");
  const second = await executeApproved(fresh,f.access,approval.id,f.permit(2,true));
  assert.equal(second.results[0].outcome,"passed");
  assert.equal(f.calls.at(-1).path,"/items/18");
  assert.equal(f.items.size,2);
});

test("API A C03 directly supplied evidence cannot bypass field and Basic redaction",async t => {
  const f = await stock(t);
  for (const auth of [false,true]) {
    const request = manual("/private");
    if (auth) request.auth = {kind:"basic",credentialId:id(),revision:2};
    const approval = await f.approve([{request,assertions:[status(auth ? 200 : 401)]}]);
    const run = await executeApproved(f.store,f.access,approval.id,f.permit(),{
      basic:() => ({username:"example",password:f.server.synthetic}),
    });
    for (const modify of [
      step => step.response.bodyText = JSON.stringify(auth ? {echo:"synthetic-marker"} : {token:"synthetic-marker"}),
      step => step.response.headers["set-cookie"] = "synthetic-marker",
      step => step.assertions[0].actual = auth ? "synthetic-marker" : "Bearer synthetic-marker",
    ]) {
      const changed = structuredClone(run);
      changed.id = id();
      modify(changed.results[0].steps[0]);
      await assert.rejects(f.store.recordRun(changed),/Invalid/);
    }
  }
  assert.equal((await f.store.listRuns()).length,2);
});

test("API C03 a dropped POST is attempted once and never replayed",async t => {
  const f = await stock(t);
  f.access = authoriseFixture(f.server,[],["POST /drop"]);
  const result = await one(f,{...manual("/drop"),method:"POST",body:{item:"one"}},[status(201)]);
  assert.equal(result.outcome,"execution-error");
  assert.equal(result.steps[0].error,"transport");
  assert.deepEqual(f.calls.slice(1).map(c => c.method),["POST"]);
});

test("API C02 C03 invalid, omitted and malformed bodies produce expected HTTP errors without writes",async t => {
  const f = await stock(t);
  for (const variant of [{body:{name:"abc",quantity:-3}},{body:{quantity:2}},{malformedJson:'{"name":'}]) {
    const request = {...f.post};
    delete request.body;
    Object.assign(request,variant);
    const result = await one(f,request,[status(400),expectation({kind:"body",pointer:"/error",op:"eq",
      expected:variant.malformedJson ? "syntax" : "input"})]);
    assert.equal(result.outcome,"passed");
    assert.equal(result.steps[0].error,undefined);
  }
  assert.equal(f.items.size,0);
  assert.equal(f.calls.length,4);
});

test("API C03 C06 Basic resolution is transient and sensitive echoes, headers and assertion data stay off disk",async t => {
  const f = await stock(t);
  const request = manual("/private");
  request.auth = {kind:"basic",credentialId:id(),revision:7};
  const check = expectation({kind:"body",op:"eq",pointer:"/echo",expected:"different"});
  const result = await one(f,request,[status(200),check],{basic:ref => {
    assert.deepEqual(ref,request.auth);
    return {username:"example",password:f.server.synthetic};
  }});
  assert.equal(result.outcome,"assertion-failed");
  assert.equal(result.steps[0].statusCode,200);
  assert.equal(result.steps[0].assertions[1].actual,"[redacted]");
  assert.equal(result.steps[0].response.bodyText,"[redacted]");
  const missing = await one(f,request,[status(200)]);
  assert.equal(missing.steps[0].error,"invalid-request");
  assert.equal(f.calls.length,2);
  const plain = await one(f,manual("/protected-fields"),[status(200),
    expectation({kind:"exists",pointer:"/nested/0/password",expected:true})]);
  assert.equal(plain.outcome,"passed");
  assert.equal(JSON.parse(plain.steps[0].response.bodyText).ordinary,"public");
  const dir = join(f.root,"api-workspaces");
  for (const file of await readdir(dir)) {
    const text = await readFile(join(dir,file),"utf8");
    for (const value of [f.server.synthetic,"synthetic-marker",Buffer.from("example:"+f.server.synthetic).toString("base64")])
      assert.ok(!text.includes(value));
  }
});

test("API C06 missing or wrongly typed captures and failed prerequisites block GET without fabricated checks",async t => {
  const f = await stock(t);
  for (const mode of ["missing","wrong","assertion"]) {
    f.capture.pointer = mode === "missing" ? "/unknown" : "/id";
    f.capture.type = mode === "wrong" ? "string" : "number";
    if (mode === "assertion") f.steps[0].assertions[0] = status(200);
    const approval = await f.approve();
    const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
    const result = run.results[0];
    assert.equal(result.outcome,mode === "assertion" ? "assertion-failed" : "blocked");
    assert.equal(result.steps.length,1);
    assert.equal(result.blockedStepId,(await f.store.approved(approval.id)).tests[0].chain[1].id);
    if (mode !== "assertion") assert.equal(result.steps[0].error,"capture");
  }
  assert.deepEqual(f.calls.slice(1).map(c => c.method),["POST","POST","POST"]);
});

test("API C07 explicit discovery shows one call, separates sources and requires a decision",async t => {
  const f = await stock(t);
  f.w.requests.push(f.post);
  await f.store.save(f.w,1);
  const select = {apiId:f.w.id,revision:2,requestId:f.post.id};
  await assert.rejects(inspectRequest(f.store,f.access,select,f.permit()),/Unauthorised/);
  const seen = await inspectRequest(f.store,f.access,select,f.permit(1,true));
  assert.equal(seen.status,201);
  assert.equal(seen.path,"/items");
  assert.deepEqual(JSON.parse(seen.response.bodyText),f.items.get(17));
  const observed = seen.suggestions.find(s => s.origin === "observed");
  const inferred = seen.suggestions.find(s => s.origin === "inferred");
  assert.ok(seen.suggestions.some(s => s.origin === "documented" && s.check.expected === 400));
  assert.equal(decideSuggestion(observed,false),undefined);
  const accepted = decideSuggestion(observed,true);
  assert.equal(accepted.origin,"human-confirmed");
  assert.equal(accepted.suggestedFrom,"observed");
  assert.equal(accepted.check.expected,201);
  assert.equal(decideSuggestion(inferred,false),undefined);
  assert.equal(decideSuggestion(inferred,true).followUp,"GET /items/{id}");
  assert.equal(f.calls.length,2);
  assert.equal((await f.store.open(f.w.id)).workspace.suites.length,0);
  assert.deepEqual(await f.store.listRuns(),[]);
  assert.equal((await one(f,f.post,[accepted])).outcome,"passed");
});

test("API C03 C06 preflight rejects ungranted fixture, target, count, POST, second route and excluded endpoints",async t => {
  const f = await stock(t);
  const approval = await f.approve();
  const run = (access,permit) => executeApproved(f.store,access,approval.id,permit);
  for (const permit of [f.permit(2),f.permit(1,true),f.permit(3,true),{...f.permit(2,true),target:"https://example.invalid"}])
    await assert.rejects(run(f.access,permit),/Unauthorised/);
  await assert.rejects(run({...f.access},f.permit(2,true)),/loopback/);
  await assert.rejects(run(authoriseFixture(f.server,[],["POST /items"]),f.permit(2,true)),/Unauthorised/);
  f.spec.catalogue.operations[1].selected = false;
  await assert.rejects(executeApproved(f.store,f.access,(await f.approve()).id,f.permit(2,true)),/Excluded/);
  assert.equal(f.calls.length,1);
  assert.equal(f.items.size,0);
});

test("API C01 C03 unsafe path and header changes fail before transport",async t => {
  const f = await stock(t);
  for (const p of [{in:"path",name:"id",value:"../private"},{in:"header",name:"Host",value:"example.invalid"},
    {in:"header",name:"X-HTTP-Method-Override",value:"PUT"}]) {
    f.get.parameters = [{in:"path",name:"id",value:1}];
    if (p.in === "path") f.get.parameters[0] = p;
    else f.get.parameters.push(p);
    const result = await one(f,f.get,[status(200)]);
    assert.equal(result.steps[0].error,"invalid-request");
  }
  assert.equal(f.calls.length,1);
});

test("API C03 transport errors, timeout, response cap, redirects and cancellation never retry or follow",async t => {
  const f = await stock(t);
  f.access = authoriseFixture(f.server,[],["GET /redirect","GET /slow","GET /big","GET /drop"]);
  const redirect = await one(f,manual("/redirect"),[status(200)]);
  assert.equal(redirect.outcome,"assertion-failed");
  assert.equal(redirect.steps[0].statusCode,302);
  assert.equal(redirect.steps[0].response.headers.location,"/items/17");
  for (const [path,error] of [["/slow","timeout"],["/big","response-limit"],["/drop","transport"]]) {
    const result = await one(f,{...manual(path),timeoutMs:path === "/slow" ? 80 : 5000},[status(200)]);
    assert.equal(result.outcome,"execution-error");
    assert.equal(result.steps[0].error,error);
    assert.deepEqual(result.steps[0].assertions,[]);
  }
  const cancelled = await one(f,manual("/slow"),[status(200)],{signal:AbortSignal.abort()});
  assert.equal(cancelled.outcome,"cancelled");
  assert.ok(f.calls.filter(c => c.path === "/slow").length <= 1);
  assert.deepEqual(f.calls.filter(c => c.path !== "/slow").map(c => c.path),["/stock.yaml","/redirect","/big","/drop"]);
});
