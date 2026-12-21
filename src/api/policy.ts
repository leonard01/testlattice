import {z} from "zod";
import type {ApiResponse} from "./contracts.js";

const limits = {
  standard:{concurrency:2,maxConcurrency:5,rps:2,maxRps:10},
  "public-demo":{concurrency:5,maxConcurrency:10,rps:10,maxRps:20},
  controlled:{concurrency:20,maxConcurrency:50,rps:50,maxRps:100},
};
const configuration = z.object({
  profile:z.enum(["standard","public-demo","controlled"]),
  concurrency:z.number().int().positive(),rps:z.number().int().positive(),
  timeoutMs:z.number().int().min(25).max(15000),
  sensitive:z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(32),
}).strict();
export type Configuration = z.infer<typeof configuration>;
export const validatedProfile = configuration.refine(c => c.concurrency <= limits[c.profile].maxConcurrency &&
  c.rps <= limits[c.profile].maxRps,"Profile ceiling exceeded");
export function profile(options:Partial<Configuration>={}):Configuration {
  const kind = options.profile ?? "standard";
  const base = limits[kind];
  const parsed = validatedProfile.safeParse({profile:kind,rps:base?.rps,concurrency:base?.concurrency,
    sensitive:[],timeoutMs:15000,...options});
  if (!parsed.success) throw new Error("Invalid profile settings or excessive limits.");
  return parsed.data;
}

const scope = z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/).refine(v => Number(v.split(":").at(-1)) <= 65535);
export const fakeBase = "https://fakerestapi.azurewebsites.net";
export const petstoreBase = "https://petstore3.swagger.io/api/v3";
export const dummyBase="https://dummyjson.com";
export const binBase="https://httpbin.org";
export const expandBase="https://practice.expandtesting.com/api";
const uuid = z.string().uuid();
export const profileRecord = z.object({id:uuid,scope,settings:validatedProfile}).strict();
export const errors = z.enum(["redirect","response-limit","timeout","transport","cancelled","invalid-request",
  "request-limit","unsupported-content","scope","post-permission","budget","queue-full","deadline","suspended","credentials"]);
export type Fault = z.infer<typeof errors>;
export class DispatchError extends Error {
  constructor(readonly code:Fault) { super(code); }
}
export const safetyFault = (code:Fault) =>
  ["scope","post-permission","budget","queue-full","deadline","suspended","request-limit","credentials"].includes(code);

const event = z.object({
  at:z.string().datetime(),type:z.enum(["queued","rate","concurrency","suspended","dispatched","response",
    "429","503","timeouts","failures","denied","cancelled","error","redirect-not-followed"]),
  delayMs:z.number().int().nonnegative().optional(),code:errors.optional(),
  status:z.number().int().min(100).max(599).optional(),bytes:z.number().int().nonnegative().optional(),
  monotonicMs:z.number().nonnegative().optional(),
  rollingStarts:z.number().int().positive().optional(),
  active:z.number().int().nonnegative().optional(),pending:z.number().int().nonnegative().optional(),
}).strict();
export const auditRecord = z.object({
  id:uuid,apiId:uuid,testId:uuid.optional(),bulkAllowed:z.boolean().optional(),revision:z.number().int().positive(),approvalId:uuid.optional(),
  mode:z.enum(["test","observation"]),scope:z.union([scope,z.enum([petstoreBase,fakeBase,dummyBase,binBase,expandBase])]).optional(),settings:validatedProfile.optional(),
  startedAt:z.string().datetime(),completedAt:z.string().datetime(),
  permittedCount:z.number().int().nonnegative().safe().optional(),postAllowed:z.boolean(),
  requests:z.array(z.object({requestId:uuid,method:z.enum(["GET","POST"]),timeoutMs:z.number().int(),
    parameterCount:z.number().int().nonnegative(),authenticated:z.boolean(),bodyBytes:z.number().int().nonnegative()}).strict()).max(2),
  count:z.number().int().min(0).max(2),
  events:z.array(event).max(64),
  outcome:z.enum(["observed","passed","assertion-failed","execution-error","unverified","safety-blocked","blocked","cancelled","skipped"]),
}).strict().refine(a => a.count === a.events.filter(e => e.type === "dispatched").length && a.count <= a.requests.length);
export type Audit = z.infer<typeof auditRecord>;
type Event = z.infer<typeof event>;
export type Note = (type:Event["type"],data?:Omit<Event,"type"|"at">) => void;
type Waiting = {start:()=>void; reject:(e:DispatchError)=>void; note:Note; signal:AbortSignal; cancel:()=>void};

export function retryDelay(raw:string|undefined,now=Date.now()) {
  if (raw && /^\d+$/.test(raw)) return Math.max(1000,Number(raw)*1000);
  if (raw && /^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(raw)) {
    const date = Date.parse(raw);
    if (date > now && new Date(date).toUTCString() === raw) return Math.max(1000,date-now);
  }
  return 2000;
}

// One FIFO and one rolling window per authorised target. The lock covers
// socket lifetime, including timeout and abort, never assertion evaluation.
export class TargetGate {
  readonly settings:Configuration;
  private queue:Waiting[] = [];
  private starts:number[] = [];
  private active = 0;
  private until = 0;
  private timer?:NodeJS.Timeout;
  private failures = 0;
  private unavailable = 0;
  private timeouts = 0;
  constructor(settings:Configuration) {
    this.settings = profile(settings);
    Object.freeze(this.settings.sensitive);
    Object.freeze(this.settings);
  }

  private pump() {
    clearTimeout(this.timer);
    while (this.queue.length) {
      const now = performance.now(), next = this.queue[0];
      this.starts = this.starts.filter(at => now-at < 1000);
      if (this.until-now > 10000) {
        this.queue.shift();
        next.signal.removeEventListener("abort",next.cancel);
        next.reject(new DispatchError("suspended"));
        continue;
      }
      const wait = Math.ceil(Math.max(this.until-now,
        this.starts.length >= this.settings.rps ? this.starts[0]+1000-now : 0));
      if (wait > 0) {
        next.note(this.until > now ? "suspended" : "rate",{delayMs:wait});
        this.timer = setTimeout(() => this.pump(),wait);
        return;
      }
      if (this.active >= this.settings.concurrency) {
        next.note("concurrency",{active:this.active});
        return;
      }
      this.queue.shift();
      next.signal.removeEventListener("abort",next.cancel);
      next.start();
    }
  }

  private observe(note:Note,response?:ApiResponse,error?:Fault) {
    const status = response?.status;
    this.unavailable = status === 503 ? this.unavailable+1 : 0;
    this.timeouts = error === "timeout" ? this.timeouts+1 : 0;
    this.failures = error === "transport" ? this.failures+1 : 0;
    const retry = response?.headers.find(([key]) => key === "retry-after")?.[1];
    const cause = status === 429 ? "429" : this.unavailable >= 2 || (status === 503 && retry) ? "503" :
      this.timeouts >= 2 ? "timeouts" : this.failures >= 3 ? "failures" : undefined;
    if (!cause) return;
    const delay = retryDelay(retry);
    // Long server holds terminate pending work. Do not shorten the server
    // hold or keep an unbounded timer alive.
    this.until = Math.max(this.until,performance.now()+delay);
    note(cause,{delayMs:Math.min(delay,Number.MAX_SAFE_INTEGER)});
    this.unavailable = this.failures = this.timeouts = 0;
  }

  schedule(signal:AbortSignal,note:Note,dispatch:(sent:()=>void)=>Promise<ApiResponse>):Promise<ApiResponse> {
    return new Promise((resolve,reject) => {
      if (signal.aborted) return reject(new DispatchError("cancelled"));
      if (this.queue.length >= 64) return reject(new DispatchError("queue-full"));
      const entry:Waiting = {note,signal,reject,cancel:() => {
        const i = this.queue.indexOf(entry);
        if (i >= 0) this.queue.splice(i,1);
        reject(new DispatchError("cancelled"));
        this.pump();
      },start:() => {
        this.active++;
        let started = false;
        const sent = () => {
          started = true;
          const monotonicMs=performance.now();
          this.starts.push(monotonicMs);
          note("dispatched",{monotonicMs,active:this.active,pending:this.queue.length,rollingStarts:this.starts.length});
        };
        try {
          dispatch(sent).then(response => {
            note("response",{status:response.status,bytes:response.body.byteLength});
            if (response.status >= 300 && response.status < 400) note("redirect-not-followed");
            this.observe(note,response);
            resolve(response);
          },error => {
            if (started) this.observe(note,undefined,error instanceof DispatchError ? error.code : "transport");
            reject(error);
          }).finally(() => { this.active--; this.pump(); });
        } catch (error) { this.active--; reject(error); }
      }};
      signal.addEventListener("abort",entry.cancel,{once:true});
      this.queue.push(entry);
      note("queued",{pending:this.queue.length});
      this.pump();
    });
  }
}
