import {lookup} from "node:dns/promises";
import {request as httpRequest, Server} from "node:http";
import {request as httpsRequest} from "node:https";
import {isIPv4, isIP} from "node:net";
import ipaddr from "ipaddr.js";
import {requestSchema} from "./contracts.js";
import type {ApiRequest, ApiResponse, JsonValue} from "./contracts.js";

export const documentLimit = 1024 * 1024;
type Wire = {method:"GET"|"POST"; path:string; headers:Record<string,string>; body?:string};
import {petstoreBase,fakeBase,dummyBase,binBase,expandBase,profile,TargetGate,DispatchError,type Configuration,type Note} from "./policy.js";
export {DispatchError};
function transfer(address:string, port:number, wire:Wire, max:number, ms:number, signal?:AbortSignal,
                  tlsHost?:string,sent?:()=>void):Promise<ApiResponse> {
  const start = performance.now();
  return new Promise((resolve,reject) => {
    if (signal?.aborted) return reject(new DispatchError("cancelled"));
    const send = tlsHost ? httpsRequest : httpRequest;
    const request = send({
      hostname:address, port, servername:tlsHost, method:wire.method, path:wire.path,
      headers:wire.headers, agent:false, maxHeaderSize:16384, signal,
    }, response => {
      const status = response.statusCode!;
      // Node returns the original response. No redirect is ever dispatched.
      const chunks:Buffer[] = [];
      let bytes = 0;
      response.on("error",() => stop("transport"));
      response.on("data",(chunk:Buffer) => {
        bytes += chunk.length;
        if (bytes > max) return stop("response-limit");
        chunks.push(chunk);
      });
      response.on("end",() => {
        clearTimeout(deadline);
        const headers:Array<[string,string]> = [];
        for (const [name,value] of Object.entries(response.headers)) {
          // Node's merged headers discard duplicate Content-Type values.
          if(name==="content-type"){
            const values=response.headersDistinct?.[name]??(Array.isArray(value)?value:value===undefined?[]:[value]);
            for(const type of values) headers.push([name,type]);
          } else if (value !== undefined) headers.push([name,Array.isArray(value) ? value.join(", ") : value]);
        }
        resolve({status,headers,body:Buffer.concat(chunks),durationMs:Math.ceil(performance.now()-start)});
      });
    });
    const deadline = setTimeout(() => stop("timeout"),ms);
    function stop(code:DispatchError["code"]) {
      clearTimeout(deadline);
      reject(new DispatchError(code));
      request.destroy();
    }
    request.on("error",() => stop(signal?.aborted ? "cancelled" : "transport"));
    request.on("upgrade",(_response,socket) => { socket.destroy(); stop("transport"); });
    request.end(wire.body);
    sent?.();
  });
}

export function publicAddress(addresses:string[],host?:string) {
  // New examples can advertise both families. Validate every answer before
  // choosing a pinned IPv4 socket. Never connect to an IPv6 address.
  const dual=extraExamples.some(e=>new URL(e.base).hostname===host);
  const pinned=addresses.find(isIPv4);
  if(!pinned || !addresses.every(ip=>{
    if(isIPv4(ip)) return ip!=="168.63.129.16" && ipaddr.parse(ip).range()==="unicast";
    if(!dual || isIP(ip)!==6 || ip.includes("%")) return false;
    const addr=ipaddr.IPv6.parse(ip);
    const within=(base:string,bits:number)=>addr.match(ipaddr.IPv6.parse(base),bits);
    return addr.range()==="unicast" && within("2000::",3) &&
      !within("2001::",23) && !within("2001:db8::",32) && !within("2002::",16) && !within("3fff::",20);
  })) throw new Error("Only public DNS answers with a public IPv4 address are allowed.");
  return pinned;
}

export type SpecificationReader = (raw:string) => Promise<Uint8Array>;

// Host configuration, never derived from the uploaded document. Pin the
// checked IP for the socket while retaining certificate validation and SNI.
// One process-wide gate for document downloads, observations and approved runs.
const demoGate = new TargetGate(profile({profile:"standard",rps:1,concurrency:1,timeoutMs:5000,sensitive:["origin","headers","x-forwarded-for","x-real-ip","via"]}));
export const expandDocument=expandBase+"/api-docs/swagger-ui-init.js";

// The practice site publishes the raw JSON object inside Swagger UI's
// bootstrap. Slice the exact bytes. Never evaluate JavaScript or follow URLs.
export function embeddedPracticeDocument(bytes:Uint8Array) {
  const source=new TextDecoder("utf8",{fatal:true}).decode(bytes);
  const match=/^  var options = \{\r?\n  "swaggerDoc": (\{[\s\S]*?^  \}),\r?\n  "customOptions":/m.exec(source);
  if(!match || source.split('"swaggerDoc":').length!==2) throw new Error("Unrecognised practice document wrapper.");
  try {
    const data=JSON.parse(match[1]);
    if(data.openapi==="3.0.0" && data.info?.title==="Practice API" && data.servers?.[0]?.url===expandBase)
      return Buffer.from(match[1]);
  } catch { /* reject executable expressions and malformed JSON */ }
  throw new Error("Invalid practice document.");
}

export function publicSpecifications(allowed:readonly string[]):SpecificationReader {
  const urls = new Set(allowed);
  return async raw => {
    let url:URL;
    try { url = new URL(raw); } catch { throw new Error("Invalid public specification URL."); }
    if (!urls.has(raw) || raw !== url.href || url.protocol !== "https:" || url.port ||
        url.username || url.password || /[?#\\]/.test(raw) || isIP(url.hostname) ||
        !url.hostname.includes(".") || /\.(?:local|internal|localhost|home|lan|invalid|test|arpa|onion)\.?$/.test(url.hostname))
      throw new Error("Authorise an exact public HTTPS specification URL without credentials, query or fragment.");
    let timer:NodeJS.Timeout | undefined;
    try {
      const addresses = await Promise.race([
        lookup(url.hostname,{all:true}),
        new Promise<never>((_,reject) => { timer = setTimeout(() => reject(new DispatchError("timeout")),2000); }),
      ]);
      const ip = publicAddress(addresses.map(a => a.address),url.hostname);
      const signal = AbortSignal.timeout(5000);
      const result = await demoGate.schedule(signal,() => {},sent =>
        transfer(ip,443,{method:"GET",path:url.pathname,headers:{host:url.hostname}},
          documentLimit,5000,signal,url.hostname,sent));
      if (result.status >= 300 && result.status < 400) throw new DispatchError("redirect");
      if (result.status !== 200) throw new Error("Specification download requires HTTP 200.");
      return raw===expandDocument?embeddedPracticeDocument(result.body):result.body;
    } finally { clearTimeout(timer); }
  };
}

export interface Fixture {
  readonly origin:string;
  readSpecification:SpecificationReader;
}
const targets = new WeakMap<Server,TargetGate>();
type Policy = {gate:TargetGate; server:Server; port:number; allowed:Set<string>};
const grants = new WeakMap<Fixture,Policy>();
function requirePolicy(fixture:Fixture) {
  const grant = grants.get(fixture);
  const bound = grant?.server.address();
  if (!grant || !bound || typeof bound === "string" || bound.address !== "127.0.0.1" || bound.port !== grant.port)
    throw new Error("A live authorised IPv4 loopback fixture is required.");
  return grant;
}

// Only a trusted embedding harness holding the actual listening server can
// grant access. No URL string, workspace or approval can mint a capability.
export function authoriseFixture(server:Server, specPaths:string[], operations:string[],
  config?:Partial<Configuration>, expectedOrigin?:string):Fixture {
  const bound = server.address();
  if (!(server instanceof Server) || !bound || typeof bound === "string" || bound.address !== "127.0.0.1")
    throw new Error("Bind a controlled HTTP fixture to 127.0.0.1.");
  const origin = "http://127.0.0.1:"+bound.port;
  if (expectedOrigin !== undefined && expectedOrigin !== origin) throw new Error("Target scope changed.");
  const previous = targets.get(server);
  const settings = profile(config ?? previous?.settings);
  if (settings.profile === "public-demo") throw new Error("No public provider permission configured.");
  if (previous && JSON.stringify(previous.settings) !== JSON.stringify(settings))
    throw new Error("A different profile is already bound to this target.");
  const gate = previous ?? new TargetGate(settings);
  targets.set(server,gate);
  const documents = new Set(specPaths.map(path => {
    if (!/^\/[\w./-]+$/.test(path) || new URL(path,origin).pathname !== path || operations.includes("GET "+path))
      throw new Error("Use dedicated specification paths.");
    return origin+path;
  }));
  const fixture:Fixture = Object.freeze({origin, async readSpecification(raw:string) {
    const {port} = requirePolicy(fixture);
    if (!documents.has(raw)) throw new Error("Unauthorised specification URL.");
    const signal = AbortSignal.timeout(5000);
    const response = await gate.schedule(signal,() => {},sent => {
      requirePolicy(fixture);
      return transfer("127.0.0.1",port,{method:"GET",path:new URL(raw).pathname,headers:{}},
        documentLimit,5000,signal,undefined,sent);
    });
    if (response.status >= 300 && response.status < 400) throw new DispatchError("redirect");
    if (response.status !== 200) throw new Error("Specification download requires HTTP 200.");
    return response.body;
  }});
  grants.set(fixture,{gate,server,port:bound.port,allowed:new Set(operations)});
  return fixture;
}

const petstore:Fixture = Object.freeze({origin:petstoreBase,readSpecification:publicSpecifications([petstoreBase+"/openapi.json"])});
export const fakeDocument = fakeBase+"/swagger/v1/swagger.json";
const fake:Fixture = Object.freeze({origin:fakeBase,readSpecification:publicSpecifications([fakeDocument])});
export const extraExamples=Object.freeze([
  Object.freeze({base:dummyBase,flag:"TESTLATTICE_DUMMYJSON",name:"DummyJSON",site:dummyBase,ui:dummyBase+"/docs",
    document:dummyBase+"/openapi.json",get:"/test",post:"/products/add",body:Object.freeze({title:"TestLattice"})}),
  Object.freeze({base:binBase,flag:"TESTLATTICE_HTTPBIN",name:"HTTPBin",site:binBase,ui:binBase+"/",
    document:binBase+"/spec.json",get:"/json",post:"/post",body:Object.freeze({message:"TestLattice"})}),
  Object.freeze({base:expandBase,flag:"TESTLATTICE_EXPAND",name:"Expand Testing",site:"https://practice.expandtesting.com",
    ui:expandBase+"/api-docs/",document:expandDocument,get:"/health-check",post:"/echo",body:Object.freeze({name:"TestLattice"})}),
]);
const additional=new Map<string,Fixture>(extraExamples.map(e=>[e.base,Object.freeze({
  origin:e.base,readSpecification:publicSpecifications([e.document]),
})]));
const isPublic=(fixture:Fixture)=>fixture===petstore || fixture===fake || additional.get(fixture.origin)===fixture;
export function publicGrant(target:string) {
  const entry=extraExamples.find(e=>e.base===target);
  if(entry && process.env[entry.flag]==="1") return additional.get(target)!;
  if (target === petstoreBase) return petstoreReadGrant();
  if (target === fakeBase && process.env.TESTLATTICE_FAKEREST === "1") return fake;
  throw new DispatchError("scope");
}
export function petstoreReadGrant() {
  if (process.env.TESTLATTICE_PETSTORE_READ !== "1") throw new DispatchError("scope");
  return petstore;
}
export function settingsFor(fixture:Fixture) {
  return isPublic(fixture) ? demoGate.settings : requirePolicy(fixture).gate.settings;
}
export type Permit = {target:string; count:number; allowPost:boolean; allowBulk?:boolean;allowPublic?:boolean};
export type ResolveBasic = (reference:NonNullable<ApiRequest["auth"]>) => {username:string; password:string};
function invalid():never { throw new DispatchError("invalid-request"); }

function encode(request:ApiRequest, variables:ReadonlyMap<string,JsonValue>, basic?:ResolveBasic):Wire {
  let path = request.path;
  const query = new URLSearchParams();
  const headers:Record<string,string> = {};
  const seen = new Set<string>();
  for (const p of request.parameters) {
    const value = p.value && typeof p.value === "object" ? variables.get(p.value.captureId) : p.value;
    if (value === undefined || (value !== null && typeof value === "object")) invalid();
    const text = String(value);
    const key = p.in+":"+(p.in === "header" ? p.name.toLowerCase() : p.name);
    if (seen.has(key)) invalid();
    seen.add(key);
    if (p.in === "path") {
      const marker = "{"+p.name+"}";
      if (!path.includes(marker) || !/^[A-Za-z0-9_~-][A-Za-z0-9_.~-]*$/.test(text)) invalid();
      path = path.replaceAll(marker,text);
    } else if (p.in === "query") query.append(p.name,text);
    else {
      if (!/^(?:accept|content-type|if-match|if-none-match|x-[a-z0-9-]+)$/i.test(p.name) ||
          /forward|proxy|override|original|rewrite|real-ip|host/i.test(p.name) || /[^\x20-\x7e]/.test(text)) invalid();
      headers[p.name.toLowerCase()] = text;
    }
  }
  if (!/^\/(?!\/)[A-Za-z0-9_./~-]*$/.test(path) || path.split("/").some(p => p === "." || p === "..")) invalid();
  if (query.size) path += "?"+query;
  const body = request.malformedJson ?? JSON.stringify(request.body);
  if (body !== undefined) {
    if ((request.body !== undefined && request.malformedJson !== undefined) || request.method !== "POST") invalid();
    if (Buffer.byteLength(body) > 65536) throw new DispatchError("request-limit");
    headers["content-type"] ??= "application/json";
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  if (request.auth) {
    const secret = basic?.(request.auth);
    if (!secret?.username || !secret.password || /[:\r\n]/.test(secret.username)) invalid();
    headers.authorization = "Basic "+Buffer.from(secret.username+":"+secret.password).toString("base64");
  }
  if (path.length > 8192 || JSON.stringify(headers).length > 8192) invalid();
  return {method:request.method,path,headers,body};
}

function checkContent(response:ApiResponse) {
  if (!response.body.length) return;
  const headers = Object.fromEntries(response.headers);
  if ((headers["content-encoding"] && headers["content-encoding"] !== "identity") ||
      (headers["content-type"] && !/^(application\/([\w.-]+\+)?json|text\/[\w.-]+)(;|$)/i.test(headers["content-type"])))
    throw new DispatchError("unsupported-content");
  let text;
  try { text = new TextDecoder("utf8",{fatal:true}).decode(response.body); }
  catch { throw new DispatchError("unsupported-content"); }
  let body:unknown;
  try { body = JSON.parse(text); } catch { return; }
  let nodes = 0;
  function visit(value:unknown,depth:number) {
    if (++nodes > 10000 || depth > 24 || (typeof value === "number" && !Number.isFinite(value)))
      throw new DispatchError("unsupported-content");
    if (value && typeof value === "object")
      for (const child of Object.values(value)) visit(child,depth+1);
  }
  visit(body,0);
}

export const syntheticAuthor = Object.freeze({id:1,idBook:1,firstName:"Test",lastName:"Lattice"});
export function publicLimit(target:string) {
  return target === fakeBase ? 20 : target === petstoreBase || additional.has(target) ? 1 : 0;
}

// Rebuild a closed set of wires. Never forward uploaded headers, paths or body text.
export function publicWire(target:string,r:ApiRequest):Wire {
  const deny = ():never => { throw new DispatchError("scope"); };
  if (r.auth || r.malformedJson !== undefined ||
      (r.operation && r.operation.key !== r.method+" "+r.path)) return deny();
  const entry=extraExamples.find(e=>e.base===target);
  if(entry) {
    if(r.parameters.length) return deny();
    const prefix=new URL(entry.base).pathname.replace(/\/$/,"");
    if(r.method==="GET" && r.path===entry.get && r.body===undefined)
      return {method:"GET",path:prefix+entry.get,headers:{}};
    if(r.method!=="POST" || r.path!==entry.post || JSON.stringify(r.body)!==JSON.stringify(entry.body)) return deny();
    const body=JSON.stringify(entry.body);
    return {method:"POST",path:prefix+entry.post,body,headers:{"content-type":"application/json",
      "content-length":String(Buffer.byteLength(body))}};
  }
  const p = r.parameters[0];
  if (r.method === "GET" && r.body === undefined && r.parameters.length === 1 && p.in === "path") {
    if (target === petstoreBase && r.path === "/store/order/{orderId}" && p.name === "orderId" && p.value === 1)
      return {method:"GET",path:"/api/v3/store/order/1",headers:{}};
    if (target === fakeBase && r.path === "/api/v1/Authors/{id}" && p.name === "id" &&
        typeof p.value === "number" && Number.isInteger(p.value) && p.value >= 1 && p.value <= 10)
      return {method:"GET",path:"/api/v1/Authors/"+p.value,headers:{}};
  }
  const body = r.body;
  if (target === fakeBase && r.method === "POST" && r.path === "/api/v1/Authors" &&
      !r.parameters.length && body && typeof body === "object" && !Array.isArray(body) &&
      Object.keys(body).length === 4 && Object.entries(syntheticAuthor).every(([k,v]) => Object.hasOwn(body,k) && body[k] === v)) {
    const json = JSON.stringify(syntheticAuthor);
    return {method:"POST",path:"/api/v1/Authors",headers:{"content-type":"application/json; v=1.0",
      "content-length":String(Buffer.byteLength(json))},body:json};
  }
  return deny();
}

// One frozen, single-use dispatch per independent test or observation.
function publicPlan(fixture:Fixture,target:string,requests:ApiRequest[],permit:Permit,note:Note) {
  if (fixture !== publicGrant(target) || permit.target !== target || permit.allowPublic !== true ||
      (target === petstoreBase && (permit.allowPost || permit.allowBulk)) ||
      permit.count !== 1 || requests.length !== 1) throw new DispatchError("scope");
  const r = requestSchema.parse(requests[0]);
  const wire = publicWire(target,r);
  if (wire.method === "POST" && permit.allowPost !== true) throw new DispatchError("post-permission");
  let consumed = false;
  return async (_:ReadonlyMap<string,JsonValue>,signal?:AbortSignal) => {
    if (consumed) throw new DispatchError("budget");
    consumed = true;
    const host = new URL(target).hostname;
    const deadline = AbortSignal.timeout(10000);
    const abort = signal ? AbortSignal.any([signal,deadline]) : deadline;
    try {
      if (abort.aborted) throw new DispatchError("cancelled");
      const ip = publicAddress((await Promise.race([lookup(host,{all:true}),new Promise<never>((_,reject) =>
        abort.addEventListener("abort",() => reject(new DispatchError("cancelled")),{once:true}))])).map(a => a.address),host);
      const response = await demoGate.schedule(abort,note,sent => {
        publicGrant(target);
        return transfer(ip,443,{...wire,headers:{...wire.headers,host}},65536,
          Math.min(r.timeoutMs ?? 5000,5000),abort,host,sent);
      });
      if (response.status >= 300 && response.status < 400) throw new DispatchError("redirect");
      checkContent(response);
      return response;
    } catch (e) {
      if (deadline.aborted && !signal?.aborted) throw new DispatchError("deadline");
      if (e instanceof DispatchError) throw e;
      throw new DispatchError("transport");
    }
  };
}

export function authorisePlan(fixture:Fixture, target:string, requests:ApiRequest[], permit:Permit, note:Note,
  partialMedia:readonly boolean[]=[]) {
  if (isPublic(fixture)) return publicPlan(fixture,target,requests,permit,note);
  const {allowed,gate} = requirePolicy(fixture);
  const plan = structuredClone(requests.map(r => requestSchema.parse(r)));
  if (target !== fixture.origin || permit?.target !== target ||
      plan.some(r => !allowed.has(r.method+" "+r.path))) throw new DispatchError("scope");
  if (permit.count !== plan.length || !plan.length || plan.length > 2 ||
      (plan.length === 2 && (plan[0].method !== "POST" || plan[1].method !== "GET"))) throw new DispatchError("budget");
  if (plan.some(r => r.method === "POST") && permit.allowPost !== true) throw new DispatchError("post-permission");
  let deadline:AbortSignal|undefined;
  let index = 0;
  return async (variables:ReadonlyMap<string,JsonValue>, signal?:AbortSignal, basic?:ResolveBasic) => {
    deadline ??= AbortSignal.timeout(30000);
    const request = plan[index++];
    if (!request) throw new DispatchError("budget");
    try {
      const abort = signal ? AbortSignal.any([deadline,signal]) : deadline;
      if (abort.aborted) throw new DispatchError("cancelled");
      const wire = encode(request,variables,basic);
      const response = await gate.schedule(abort,note,sent => {
        let port:number;
        try { port = requirePolicy(fixture).port; }
        catch { throw new DispatchError("scope"); }
        const timeout = Math.min(request.timeoutMs ?? 15000,gate.settings.timeoutMs);
        return transfer("127.0.0.1",port,wire,65536,timeout,abort,undefined,sent);
      });
      // Loopback only. For approved media checks, discard opaque bytes
      // before decoding or retaining evidence. Keep duplicate headers for
      // the assertion to reject and retain the original transfer limit.
      if(partialMedia[index-1] && response.headers.some(([name,type])=>
        name==="content-type" && /^(?:image\/|application\/(?:[\w.-]+\+)?xml(?:;|$))/i.test(type))){
        if(response.headers.some(([name,value])=>name==="content-encoding" && value!=="identity"))
          throw new DispatchError("unsupported-content");
        return {...response,omittedBytes:response.body.byteLength,body:new Uint8Array()};
      }
      checkContent(response);
      return response;
    } catch (error) {
      if (deadline.aborted && !signal?.aborted) throw new DispatchError("deadline");
      if (error instanceof DispatchError) throw error;
      invalid();
    }
  };
}
