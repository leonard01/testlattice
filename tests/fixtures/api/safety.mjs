import {createServer} from "node:http";
import {once} from "node:events";
import {randomUUID as id} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createApiStore} from "../../../dist/api/store.js";
import {authoriseFixture} from "../../../dist/api/transport.js";
import {executeApproved,inspectRequest} from "../../../dist/api/execution.js";
import {createTest} from "../../../dist/api/requests.js";
import {status} from "./fixture.mjs";

// The server measures arrivals and open responses independently of the runner.
export async function lab(t,settings={},responses=[]) {
  const root = await mkdtemp(join(tmpdir(),"api-safety-"));
  const store = createApiStore(root);
  const meter = {times:[],paths:[],active:0,peak:0,closed:0};
  const server = createServer((req,res) => {
    const item = responses[meter.times.length] ?? {};
    meter.times.push(performance.now());
    meter.paths.push(req.url.split("?")[0]);
    meter.peak = Math.max(++meter.active,meter.peak);
    res.once("close",() => { meter.active--; meter.closed++; });
    req.resume();
    if (item.drop) return req.socket.destroy();
    if (item.hold) return;
    const respond = () => {
      res.writeHead(item.status ?? 200,{"Content-Type":"application/json",...item.headers});
      res.end(item.body ?? '{"ok":true}');
    };
    if (item.delay) setTimeout(respond,item.delay);
    else respond();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  async function close() {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
  t?.after(close);
  const operations = ["GET /probe","POST /probe"];
  const access = authoriseFixture(server,[],operations,settings);
  const w = {id:id(),name:"Local audit",baseUrl:access.origin,requests:[],suites:[],specifications:[],configurations:[]};
  const permit = {target:access.origin,count:1,allowPost:false};
  async function prepare(changes={},assertions=[status(200)]) {
    const request = {id:id(),name:"Probe",method:"GET",path:"/probe",parameters:[],...changes};
    const test = createTest("Probe",[{request,assertions}]);
    test.reviewRequired = false;
    const suite = {id:id(),name:"Local",tests:[test]};
    w.requests = [request];
    w.suites = [suite];
    const {revision} = await store.save(w,(await store.list())[0]?.revision ?? 0);
    const approval = await store.approve(w.id,revision,suite.id,[test.id]);
    const selection = {apiId:w.id,revision,requestId:request.id};
    return {
      request,approval,selection,
      run:(options={},permission=permit,grant=access) => executeApproved(store,grant,approval.id,permission,options),
      inspect:(options={},permission=permit,grant=access) => inspectRequest(store,grant,selection,permission,options),
    };
  }
  async function audits() {
    const fresh = createApiStore(root);
    return Promise.all((await fresh.listAudits()).map(key => fresh.audit(key)));
  }
  return {root,store,meter,server,access,permit,prepare,close,operations,audits,w};
}
