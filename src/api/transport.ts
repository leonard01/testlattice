import {lookup} from "node:dns/promises";
import {request as httpRequest, Server} from "node:http";
import {request as httpsRequest} from "node:https";
import {isIPv4, isIP} from "node:net";
import ipaddr from "ipaddr.js";
import {requestSchema} from "./contracts.js";
import type {ApiRequest, ApiResponse, JsonValue} from "./contracts.js";

export const documentLimit = 1024 * 1024;
type Wire = {method:"GET"|"POST"; path:string; headers:Record<string,string>; body?:string};
export class DispatchError extends Error {
  constructor(readonly code:"redirect"|"response-limit"|"timeout"|"transport"|"cancelled"|"invalid-request") {
    super(code);
  }
}
function transfer(address:string, port:number, wire:Wire, max:number, ms:number, signal?:AbortSignal,
                  tlsHost?:string):Promise<ApiResponse> {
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
          if (value !== undefined) headers.push([name,Array.isArray(value) ? value.join(", ") : value]);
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
  });
}

export function publicAddress(addresses:string[]) {
  if (!addresses.length || addresses.some(ip => !isIPv4(ip) || ip === "168.63.129.16" ||
      ipaddr.parse(ip).range() !== "unicast")) throw new Error("Only public IPv4 specification hosts are allowed.");
  return addresses[0];
}

export type SpecificationReader = (raw:string) => Promise<Uint8Array>;

// Host configuration, never derived from the uploaded document. Pin the
// checked IP for the socket while retaining certificate validation and SNI.
export function publicSpecifications(allowed:readonly string[]):SpecificationReader {
  const urls = new Set(allowed);
  return async raw => {
    const url = new URL(raw);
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
      const ip = publicAddress(addresses.map(a => a.address));
      const result = await transfer(ip,443,{method:"GET",path:url.pathname,headers:{host:url.hostname}},
        documentLimit,5000,undefined,url.hostname);
      if (result.status >= 300 && result.status < 400) throw new DispatchError("redirect");
      if (result.status !== 200) throw new Error("Specification download requires HTTP 200.");
      return result.body;
    } finally { clearTimeout(timer); }
  };
}

export interface Fixture {
  readonly origin:string;
  readSpecification:SpecificationReader;
}
type Policy = {server:Server; port:number; allowed:Set<string>};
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
export function authoriseFixture(server:Server, specPaths:string[], operations:string[]):Fixture {
  const bound = server.address();
  if (!(server instanceof Server) || !bound || typeof bound === "string" || bound.address !== "127.0.0.1")
    throw new Error("Bind a controlled HTTP fixture to 127.0.0.1.");
  const origin = "http://127.0.0.1:"+bound.port;
  const documents = new Set(specPaths.map(path => {
    if (!/^\/[\w./-]+$/.test(path) || new URL(path,origin).pathname !== path || operations.includes("GET "+path))
      throw new Error("Use dedicated specification paths.");
    return origin+path;
  }));
  const fixture:Fixture = Object.freeze({origin, async readSpecification(raw:string) {
    const {port} = requirePolicy(fixture);
    if (!documents.has(raw)) throw new Error("Unauthorised specification URL.");
    const response = await transfer("127.0.0.1",port,
      {method:"GET",path:new URL(raw).pathname,headers:{}},documentLimit,5000);
    if (response.status >= 300 && response.status < 400) throw new DispatchError("redirect");
    if (response.status !== 200) throw new Error("Specification download requires HTTP 200.");
    return response.body;
  }});
  grants.set(fixture,{server,port:bound.port,allowed:new Set(operations)});
  return fixture;
}

export type Permit = {target:string; count:number; allowPost:boolean};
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
    if ((request.body !== undefined && request.malformedJson !== undefined) || request.method !== "POST" || Buffer.byteLength(body) > 65536) invalid();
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

// Preflight the entire plan, then spend one slot before each attempt.
export function authorisePlan(fixture:Fixture, target:string, requests:ApiRequest[], permit:Permit) {
  const {allowed} = requirePolicy(fixture);
  const plan = structuredClone(requests.map(r => requestSchema.parse(r)));
  if (target !== fixture.origin || permit?.target !== target || permit.count !== plan.length ||
      !plan.length || plan.length > 2 || (plan.length === 2 && (plan[0].method !== "POST" || plan[1].method !== "GET")) ||
      plan.some(r => !allowed.has(r.method+" "+r.path) || (r.method === "POST" && permit.allowPost !== true)))
    throw new Error("Unauthorised API plan. Review the fixture, paths, count and POST permission.");
  let index = 0;
  return async (variables:ReadonlyMap<string,JsonValue>, signal?:AbortSignal, basic?:ResolveBasic) => {
    const request = plan[index++];
    if (!request) invalid();
    try {
      const wire = encode(request,variables,basic);
      const {port} = requirePolicy(fixture);
      return await transfer("127.0.0.1",port,wire,65536,request.timeoutMs ?? 5000,signal);
    } catch (error) {
      if (error instanceof DispatchError) throw error;
      invalid();
    }
  };
}
