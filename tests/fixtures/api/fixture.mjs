import {createServer} from "node:http";
import {once} from "node:events";
import {readFile, mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID as id} from "node:crypto";
import {authoriseFixture} from "../../../dist/api/transport.js";
import {createApiStore} from "../../../dist/api/store.js";
import {importSpecification} from "../../../dist/api/import.js";
import {buildRequest, createTest} from "../../../dist/api/requests.js";

export const upload = async name => ({kind:"file",name,bytes:await readFile(new URL(name,import.meta.url))});
export const expectation = check => ({id:id(),origin:"human-confirmed",check});
export const status = expected => expectation({kind:"status",op:"eq",expected});

export async function fixture(t,settings,document) {
  const root = await mkdtemp(join(tmpdir(),"stock-preview-"));
  const items = new Map(), calls = [], spec = document ?? await upload("stock.yaml");
  const server = createServer(async (req,res) => {
    const {pathname,searchParams} = new URL(req.url,"http://fixture.invalid");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    calls.push({method:req.method,path:pathname,source:searchParams.get("source"),client:req.headers["x-client"]});
    function reply(status,body) {
      res.writeHead(status,{"Content-Type":"application/json","X-Stock":"local"});
      res.end(JSON.stringify(body));
    }
    if (pathname === "/stock.yaml") return res.end(spec.bytes);
    if (pathname === "/redirect") { res.writeHead(302,{Location:"/items/17"}); return res.end(); }
    if (pathname === "/big") return res.end("x".repeat(65537));
    if (pathname === "/slow") return;
    if (pathname === "/drop") return req.socket.destroy();
    if (pathname === "/private") {
      res.setHeader("Set-Cookie","session=synthetic-marker");
      const encoded = req.headers.authorization?.split(" ")[1] ?? "";
      const echo = Buffer.from(encoded,"base64").toString();
      const ok = echo === "example:"+server.synthetic;
      return reply(ok ? 200 : 401,{echo,encoded,access_token:"synthetic-marker"});
    }
    if (pathname === "/protected-fields") {
      res.setHeader("X-Api-Key","synthetic-marker");
      return reply(200,{nested:[{password:"synthetic-marker"}],ordinary:"public"});
    }
    if (pathname === "/items" && req.method === "POST") {
      let body;
      try { body = JSON.parse(text); } catch { return reply(400,{error:"syntax"}); }
      if (typeof body?.name !== "string" || !Number.isInteger(body.quantity) ||
          body.quantity < 2 || body.quantity > 9) return reply(400,{error:"input"});
      const id = items.size+17;
      const item = {...body,id};
      items.set(id,item);
      return reply(201,item);
    }
    const item = items.get(Number(pathname.split("/").pop()));
    if (item && server.brokenReadback) return reply(200,{...item,name:"corrupted"});
    return item ? reply(200,item) : reply(404,{error:"missing"});
  });
  server.synthetic = id();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  async function close() {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root,{recursive:true,force:true});
  }
  t?.after(close);
  const access = authoriseFixture(server,["/stock.yaml","/redirect"],
    ["POST /items","GET /items/{id}","GET /slow","GET /drop","GET /big","GET /private","GET /protected-fields"],settings);
  const store = createApiStore(root);
  const source = {kind:"url",url:access.origin+"/stock.yaml",read:access.readSpecification};
  const permit = (count=1,allowPost=false) => ({target:access.origin,count,allowPost});
  return {root,access,store,server,items,calls,close,source,permit};
}

export async function stock(t,settings,document) {
  const f = await fixture(t,settings,document);
  const {workspace:w} = await importSpecification(f.store,f.source,{baseUrl:f.access.origin});
  const spec = w.specifications[0];
  const post = buildRequest(spec,"POST /items"), get = buildRequest(spec,"GET /items/{id}");
  const capture = {id:id(),type:"number",pointer:"/id"};
  get.parameters[0].value = {captureId:capture.id};
  const schema = expectation({kind:"schema",specificationId:spec.id,pointer:""});
  const steps = [
    {request:post,captures:[capture],assertions:[status(201),schema]},
    {request:get,assertions:[status(200),expectation({kind:"body",pointer:"/name",op:"eq",expected:"sample"})]},
  ];
  async function approve(plan=steps) {
    const test = createTest("Stock check",plan);
    test.reviewRequired = false;
    const suite = {id:id(),name:"Controlled",tests:[test]};
    w.requests = plan.map(s => s.request);
    w.suites = [suite];
    const current = await f.store.open(w.id);
    const {revision} = await f.store.save(w,current.revision);
    return f.store.approve(w.id,revision,suite.id,[test.id]);
  }
  return {...f,w,spec,post,get,capture,steps,approve};
}
