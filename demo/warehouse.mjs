import {channel} from "node:diagnostics_channel";
import {createServer} from "node:http";
import {once} from "node:events";

// The service implements its own policy, without reading test IDs, rules,
// generator, OpenAPI parser or assertion functions.
const region = value => ["EU","US","NZ"].includes(value);
const zone = value => ["north","east","west","south"].includes(value);
const optional = (value,check) => value === undefined || check(value);
const flag = v => typeof v === "boolean";
const range = (v,lo,hi) => Number.isInteger(v) && v >= lo && v <= hi;
const length = (v,hi) => typeof v === "string" && range([...v].length,2,hi);
const amount = (v,lo,hi,factor) => typeof v === "number" && v >= lo && v <= hi &&
  Math.abs(v*factor-Math.round(v*factor)) < 1e-8;
const day = v => /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0,10) === v;
const page = (v,max) => /^\d+$/.test(v) && range(Number(v),1,max);
const boolean = v => ["true","false"].includes(v);
const handlers = {
  "GET /inventory":q => optional(q.zone,zone) && optional(q.limit,v => page(v,100)) &&
    optional(q.order,v => ["name","quantity","price"].includes(v)) && optional(q.available,boolean),
  "GET /reservations":q => optional(q.owner,v => length(v,12)) && optional(q.size,v => page(v,20)) &&
    optional(q.mode,v => ["open","expired","pending","all"].includes(v)) && optional(q.archived,boolean),
  "GET /shipments":(q,h) => optional(q.state,v => ["packed","ready","shipped"].includes(v)) &&
    optional(q.from,day) && optional(q.page,v => page(v,30)) && optional(h["x-region"],region),
  "POST /inventory":b => typeof b?.sku === "string" && /^[A-Z]{3}\d{3}$/.test(b.sku) &&
    range(b.quantity,1,50) && zone(b.zone) && optional(b.price,v => amount(v,0.25,100,4)) && optional(b.fragile,flag),
  "POST /reservations":b => Array.isArray(b?.slots) && range(b.slots.length,1,4) &&
    b.slots.every(v => ["am","pm","evening"].includes(v)) && range(b.duration,15,90) && b.duration%15 === 0 &&
    optional(b.repeat,v => ["none","daily","weekly"].includes(v)) && optional(b.notes,v => length(v,120)) && optional(b.notify,flag),
  "POST /shipments":b => ["ground","air","pickup"].includes(b?.method) && amount(b.weight,0.1,20,10) &&
    region(b.destination?.region) && optional(b.destination.contact,v => typeof v === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) &&
    optional(b.signature,flag),
};

export async function startWarehouse(port=0,observe=()=>{}) {
  const meter = {active:0,peak:0};
  const faults = new Set();
  const server = createServer(async (req,res) => {
    const arrivals=channel("testlattice.warehouse.arrival");
    if(arrivals.hasSubscribers) arrivals.publish(process.hrtime.bigint().toString());
    const url = new URL(req.url,"http://fixture.invalid");
    const op = req.method+" "+url.pathname;
    meter.peak = Math.max(meter.peak,++meter.active);
    res.once("close",() => meter.active--);
    if (!Object.hasOwn(handlers,op) || req.headers.origin) { res.writeHead(403); res.end(); return; }
    const chunks = [];
    const post = req.method === "POST";
    let input;
    try {
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 65536) throw new Error();
        chunks.push(chunk);
      }
      input = post ? JSON.parse(Buffer.concat(chunks).toString() || "null") : Object.fromEntries(url.searchParams);
    } catch { res.writeHead(400); res.end(); return; }
    const valid = handlers[op](input,req.headers);
    const shipment = op === "POST /shipments";
    let status = valid ? post ? shipment ? 202 : 201 : 200 : shipment ? 422 : 400;
    let body = valid ? post ? {id:1} : [{id:1}] : {error:"invalid input"};
    if (faults.has("omission") && op === "POST /inventory" && input && !Object.hasOwn(input,"quantity")) {
      status = 201; body = {id:1};
    }
    if (faults.has("boundary") && op === "GET /inventory" && input.limit === "100") status = 400;
    if (faults.has("status") && op === "POST /shipments" && valid) status = 200;
    if (faults.has("schema") && op === "POST /reservations" && valid) body = {id:"broken"};
    if (faults.has("value") && op === "GET /reservations" && valid) body = [{id:2}];
    observe({op,status,valid});
    setTimeout(() => {
      res.writeHead(status,{"Content-Type":"application/json"});
      res.end(JSON.stringify(body));
    },8);
  });
  server.listen(port,"127.0.0.1");
  await once(server,"listening");
  async function close() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));

  }
  return {server,meter,faults,close,operations:Object.keys(handlers)};
}
