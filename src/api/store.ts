import {createHash, randomUUID} from "node:crypto";
import {link, lstat, mkdir, readFile, readdir, unlink} from "node:fs/promises";
import {join, resolve} from "node:path";
import {reviewer} from "./review.js";
import {sensitiveKey} from "./spec-model.js";
import {z,type ZodType} from "zod";
import {auditRecord,profileRecord,profile,type Audit,type Configuration} from "./policy.js";
import {safeEvidence} from "./redaction.js";
import {replaceDiscoveryJSON} from "../discovery-local-json.js";
import {
  apiId, expectationPolicy, savedSuite, approvalRecord, revision, runRecord, unique, workspaceRecord, needsReview, protectedFields,
  type ApiApproval, type ApiCoverageRecord, type ApiRequest, type ApiRun, type ApiSuite,
  type ApiTest, type ApiWorkspace, type WorkspaceRecord,
} from "./contracts.js";

// Only the immutable import record carries the private original. It is not
// copied through ordinary open/save, approvals, execution or history.
const storedRun = runRecord.extend({audits:z.array(auditRecord).min(1).max(5000).optional()});
const storedWorkspace = workspaceRecord.extend({originalBytes:z.string().max(1398104).optional()});
const sourceDigest = (bytes:Buffer) => createHash("sha256").update(bytes).digest("hex");
export const maxBytes = 32 * 1024 * 1024;
export class ExecutionEvidenceLimitError extends Error {
  readonly persisted = false;
  constructor(readonly bytes:number,readonly run:ApiRun,readonly audits:Audit[]) {
    super("Execution evidence exceeds 32 MiB. Results and audits remain in memory only. Check effects before any rerun.");
  }
}
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid = () => new Error("Invalid or sensitive API record. No changes were made.");
const conflict = () => new Error("API revision already exists. Reopen the saved record.");
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}

function selection(record: WorkspaceRecord, approval: ApiApproval) {
  const w = record.workspace;
  const suite = w.suites.find(s => s.id === approval.suiteId);
  if (!suite || w.id !== approval.apiId || record.revision !== approval.revision ||
      sha(record) !== approval.workspaceDigest) throw invalid();
  const byId = new Map(suite.tests.map(t => [t.id,t]));
  return approval.testIds.map(id => {
    const t = byId.get(id);
    if (!t || needsReview(t)) {
      throw new Error("Review every selected API test and its expectations before approval.");
    }
    return t;
  });
}

function checkEvidence(run: ApiRun, selected: ApiTest[], workspace:ApiWorkspace) {
  const requests=new Map(workspace.requests.map(r=>[r.id,r]));
  const byId = new Map(selected.map(t => [t.id,t]));
  if (run.results.length !== selected.length || !unique(run.results.map(r => r.testId))) throw invalid();
  for (const result of run.results) {
    const test = byId.get(result.testId);
    if (!test || result.steps.length > test.chain.length) throw invalid();
    if (result.outcome === "skipped" && result.steps.length) throw invalid();
    if (result.outcome === "blocked" && result.steps.length &&
        (result.steps.length >= test.chain.length || !result.steps.at(-1)?.error)) throw invalid();
    if (result.blockedStepId && (test.chain.length !== 2 || result.steps.length !== 1 ||
        result.blockedStepId !== test.chain[1].id || (!result.steps[0].error &&
        !result.steps[0].assertions.some(a => !a.passed)))) throw invalid();
    let failed = false;
    for (const [i,step] of result.steps.entries()) {
      const planned = test.chain[i];
      const request=requests.get(planned.requestId);
      if (step.stepId !== planned.id || failed || !request ||
          !safeEvidence(step,!!request.auth,protectedFields(workspace,request).fields)) throw invalid();
      if (step.error && (i < result.steps.length-1 || result.outcome === "passed")) throw invalid();
      const checks = new Set(planned.assertions.map(a => a.id));
      if (!unique(step.assertions.map(a => a.assertionId)) ||
          step.assertions.some(a => !checks.has(a.assertionId))) throw invalid();
      const complete = step.statusCode !== undefined && step.assertions.length === checks.size;
      if (!complete && (i < result.steps.length - 1 || result.outcome === "passed")) throw invalid();
      if (!step.statusCode && (step.assertions.length || step.responseBytes !== undefined)) throw invalid();
      failed = step.assertions.some(a => !a.passed);
    }
    if (result.outcome === "passed" && (failed || result.steps.length !== test.chain.length)) throw invalid();
    const assertions = result.steps.flatMap(s => s.assertions);
    if (assertions.some(a => (a.outcome && (a.outcome === "passed") !== a.passed) ||
        (a.outcome === "unverified" && !a.reason))) throw invalid();
    const violation = assertions.some(a => !a.passed && a.outcome !== "unverified");
    if (result.outcome === "assertion-failed" && !violation) throw invalid();
    if (result.outcome === "unverified" && (violation || !assertions.some(a => a.outcome === "unverified"))) throw invalid();
  }
}

// Each publication adds exactly one immutable file. Existing UI catalogues,
// their locks and old workspace layouts are never opened or migrated here.
export function createApiStore(root: string) {
  const folder = resolve(root, "api-workspaces");
  const key = (id: string) => parse(apiId,id);
  const workspaceFile = (id:string, rev:number) => "workspace-" + key(id) + "-" + parse(revision,rev) + ".json";
  const approvalFile = (id:string) => "approval-" + key(id) + ".json";
  const runFile = (id:string) => "run-" + key(id) + ".json";

  async function files() {
    try {
      if (!(await lstat(folder)).isDirectory()) throw invalid();
      return await readdir(folder);
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  }

  async function read<T>(file:string, schema:ZodType<T>): Promise<T> {
    try {
      if (!(await lstat(folder)).isDirectory()) throw invalid();
      const path = join(folder,file);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size > maxBytes) throw invalid();
      return parse(schema, JSON.parse(await readFile(path,"utf8")));
    } catch {
      throw new Error("API record missing, corrupt or unsupported. Stored files were left unchanged.");
    }
  }

  async function publish(file:string, data:unknown) {
    const text = JSON.stringify(data);
    if (Buffer.byteLength(text) > maxBytes) throw invalid();
    await mkdir(folder, {recursive:true, mode:0o700});
    if (!(await lstat(folder)).isDirectory()) throw invalid();
    const staged = join(folder, "." + randomUUID() + ".pending");
    try {
      await replaceDiscoveryJSON(staged, text, true);
      // Unlike rename, link cannot replace a competing writer's revision.
      // Readers ignore private staging names, even after interruption.
      await link(staged, join(folder,file));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw conflict();
      throw new Error("API record was not published. Check workspace permissions and hard-link support.");
    } finally {
      await unlink(staged).catch(() => {});
    }
  }

  async function list() {
    const latest = new Map<string,number>();
    for (const file of await files()) {
      const match = /^workspace-([a-f0-9-]+)-([1-9]\d*)\.json$/.exec(file);
      if (!match) continue;
      const id = key(match[1]), rev = parse(revision,Number(match[2]));
      latest.set(id, Math.max(rev, latest.get(id) ?? 0));
    }
    return Array.from(latest, ([id,revision]) => ({id,revision}));
  }

  async function open(id:string, at?:number) {
    const wanted = key(id);
    const rev = at ?? (await list()).find(w => w.id === wanted)?.revision;
    if (!rev) throw invalid();
    const {originalBytes:_,...record} = await read(workspaceFile(wanted,rev),storedWorkspace);
    if (record.workspace.id !== wanted || record.revision !== rev) throw invalid();
    return record;
  }

  async function applicationPolicy() {
    let last=0;
    for(const file of await files()){
      const match=/^expectations-([1-9]\d*)\.json$/.exec(file);
      if(match) last=Math.max(last,parse(revision,Number(match[1])));
    }
    if(!last) return;
    const record=await read("expectations-"+last+".json",expectationPolicy);
    if(record.scope!=="application" || record.revision!==last) throw invalid();
    return record;
  }
  async function saveApplicationPolicy(expected:number,settings:unknown) {
    if(((await applicationPolicy())?.revision??0)!==expected) throw conflict();
    const record=parse(expectationPolicy,{...settings as object,scope:"application",revision:expected+1});
    await publish("expectations-"+record.revision+".json",record);
    return record;
  }

  // Append-only directory. A competing writer to the same global sequence
  // loses publication, even for concurrent creations with the same name.
  async function directory() {
    const latest = new Map<string,z.infer<typeof savedSuite>>();
    const numbers=(await files()).flatMap(file=>{
      const match=/^named-suite-([1-9]\d*)\.json$/.exec(file);
      return match ? [parse(revision,Number(match[1]))] : [];
    }).sort((a,b)=>a-b);
    let sequence=0;
    for(const n of numbers) {
      const row=await read("named-suite-"+n+".json",savedSuite);
      if(row.sequence!==++sequence) throw invalid();
      latest.set(row.apiId,row);
    }
    return {latest,sequence};
  }

  async function nameSuite(id:string,at:number,expected:number,mode:"save"|"rename"|"delete"|"restore",label:string) {
    const {latest,sequence}=await directory();
    const prior=latest.get(key(id));
    if((prior?.sequence??0)!==expected || prior?.deleted || (!prior && mode!=="save")) throw conflict();
    const current=await open(id);
    if(current.revision!==at) throw conflict();
    if(mode==="restore" && prior) {
      if(prior.revision>=at) throw conflict();
      const restored=await open(id,prior.revision);
      await save(restored.workspace,at);
      return prior;
    }
    const name=(mode==="delete" || (mode==="save" && prior) ? prior!.name : label).trim();
    if(!name || name.length>160) throw new Error("Enter a suite name of 1 to 160 characters.");
    if([...latest.values()].some(x=>!x.deleted && x.apiId!==id && x.name.toLowerCase()===name.toLowerCase()))
      throw new Error("Choose a different name. A suite with this name already exists.");
    const row=parse(savedSuite,{apiId:id,sequence:sequence+1,name,revision:mode==="save"?at:prior!.revision,deleted:mode==="delete"});
    await publish("named-suite-"+row.sequence+".json",row);
    return row;
  }

  async function original(id:string,rev:number,specificationId:string) {
    const record = await open(id,rev);
    const spec = record.workspace.specifications.find(s => s.id === specificationId);
    if (spec?.retention?.state !== "retained") throw new Error("Original not retained for this revision.");
    const file = await read(workspaceFile(id,spec.retention.workspaceRevision),storedWorkspace);
    const pinned = file.workspace.specifications.at(-1);
    const bytes = Buffer.from(file.originalBytes ?? "","base64");
    if (file.workspace.id !== id || pinned?.id !== spec.id || pinned.digest !== spec.digest ||
        file.revision !== spec.retention.workspaceRevision || bytes.length !== spec.retention.bytes ||
        sourceDigest(bytes) !== spec.digest) throw invalid();
    return bytes;
  }

  async function save(workspace:ApiWorkspace, expectedRevision:number, source?:Buffer) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
    const record = parse(workspaceRecord, {
      schemaVersion:1, kind:"api-workspace", revision:expectedRevision + 1, workspace,
    });
    // Detach JSON examples that were supplied by the caller before any await.
    const snapshot: WorkspaceRecord = structuredClone(record);
    const bytes = source && Buffer.from(source);
    const previous = expectedRevision ? await open(snapshot.workspace.id,expectedRevision) : undefined;
    const specs = snapshot.workspace.specifications;
    const prior = previous?.workspace.specifications ?? [];
    for (const old of prior.filter(s => s.retention)) {
      const current = specs.find(s => s.id === old.id);
      if (current?.digest !== old.digest || sha(current.retention) !== sha(old.retention) ||
          current.revision !== old.revision || sha(current.source) !== sha(old.source)) throw invalid();
    }
    if (specs.some(s => s.retention && !prior.some(old => old.id === s.id && old.retention))) throw invalid();
    let originalBytes:string|undefined;
    if (bytes) {
      const spec = specs.at(-1);
      if (!spec || prior.some(s => s.id === spec.id) || sourceDigest(bytes) !== spec.digest ||
          !bytes.length || bytes.length > 1048576) throw invalid();
      const text = bytes.toString("utf8");
      const sensitive = spec.catalogue?.operations.some(op=>op.review?.omissions?.length || op.review?.privateResponse?.length) || sensitiveKey(text) || /examples?["']?\s*:|\\u[0-9a-f]{4}|\b(basic|bearer)\s+|https?:\/\/[^/\s]*@/i.test(text);
      const used = prior.reduce((n,s) => n+(s.retention?.state === "retained" ? s.retention.bytes : 0),0);
      const state = sensitive ? "sensitive" : used+bytes.length > 8*1024*1024 ? "quota" : "retained";
      spec.retention = {state,format:text.trimStart().startsWith("{") ? "json" : "yaml",
        bytes:bytes.length,workspaceRevision:snapshot.revision};
      if (state === "retained") originalBytes = bytes.toString("base64");
    }
    await publish(workspaceFile(snapshot.workspace.id,snapshot.revision),{...snapshot,originalBytes});
    return snapshot;
  }

  // A generated batch must be a new suite. It cannot replace a manually
  // edited case or a referenced request. The entire batch commits together.
  async function appendGeneration(id:string, expectedRevision:number, suite:ApiSuite, requests:ApiRequest[]) {
    const batch = structuredClone({suite,requests});
    const {workspace} = await open(id,expectedRevision);
    if (!batch.suite.tests.length || batch.suite.tests.some(t => !t.generated)) throw invalid();
    workspace.suites.push(batch.suite);
    workspace.requests.push(...batch.requests);
    return save(workspace, expectedRevision);
  }

  async function approve(id:string, rev:number, suiteId:string, testIds:string[], acknowledge=false) {
    const ids = [...testIds];
    const record = await open(id,rev);
    const approval = parse(approvalRecord, {
      schemaVersion:1, kind:"api-approval", id:randomUUID(), apiId:id, revision:rev,
      workspaceDigest:sha(record), suiteId, testIds:ids, approvedAt:new Date().toISOString(),
    });
    const selected=selection(record,approval);
    const review=reviewer(record.workspace);
    if(selected.some(t=>t.generated && review.inspect(t).reasons.length))
      throw new Error("Resolve outstanding generation limitations before approval.");
    const high=review.summary(selected).rows.filter(r=>r.high);
    if(high.length) {
      if(!acknowledge) throw new Error("Acknowledge the documented contract deviations before approval.");
      approval.acknowledgedHigh=[...new Set(high.map(r=>r.id))];
    }
    await publish(approvalFile(approval.id),approval);
    return approval;
  }

  async function approval(id:string) {
    const record = await read(approvalFile(id),approvalRecord);
    if (record.id !== id) throw invalid();
    return record;
  }
  async function approved(id:string) {
    const approval = await read(approvalFile(id),approvalRecord);
    if (approval.id !== id) throw invalid();
    const record = await open(approval.apiId,approval.revision);
    return {approval, workspace:record.workspace, tests:selection(record,approval)};
  }

  async function recordRun(input:ApiRun) {
    const run = parse(runRecord,input);
    const {tests,workspace} = await approved(run.approvalId);
    checkEvidence(run,tests,workspace);
    await publish(runFile(run.id),run);
    return run;
  }

  function checkAudits(run:ApiRun,audits:Audit[],snapshot:Awaited<ReturnType<typeof approved>>) {
    const {tests,approval,workspace} = snapshot;
    const total = tests.reduce((n,t) => n+t.chain.length,0);
    const requests = new Map(workspace.requests.map(r => [r.id,r]));
    if (audits.length !== tests.length) throw invalid();
    for (const [index,test] of tests.entries()) {
      const a = audits[index],result = run.results[index];
      if (a.mode !== "test" || a.id !== run.id || a.apiId !== approval.apiId ||
          a.approvalId !== approval.id || a.revision !== approval.revision ||
          a.testId !== test.id || result.testId !== test.id || a.outcome !== result.outcome ||
          a.permittedCount !== total || (tests.length > 1 && !a.bulkAllowed) ||
          !a.settings || a.scope !== workspace.baseUrl || a.requests.length !== test.chain.length ||
          a.requests.some((r,i) => r.requestId !== test.chain[i].requestId ||
            r.method !== requests.get(r.requestId)?.method || (r.method === "POST" && !a.postAllowed)) ||
          a.count > result.steps.length || a.count < result.steps.filter(s => s.statusCode !== undefined).length)
        throw invalid();
    }
  }

  // One publication point for terminal evidence, including cancellations.
  // Keep the original standalone run reader for earlier revisions.
  async function recordExecution(input:ApiRun,records:Audit[]) {
    const {audits,...run} = parse(storedRun,{...input,audits:records});
    if (!audits) throw invalid();
    const snapshot = await approved(run.approvalId);
    checkEvidence(run,snapshot.tests,snapshot.workspace);
    checkAudits(run,audits,snapshot);
    run.highCount=reviewer(snapshot.workspace).summary(snapshot.tests,run).high;
    const bytes = Buffer.byteLength(JSON.stringify({...run,audits}));
    if (bytes > maxBytes) throw new ExecutionEvidenceLimitError(bytes,run,audits);
    await publish(runFile(run.id),{...run,audits});
    return run;
  }

  async function history(id:string) {
    const {audits,...run} = await read(runFile(id),storedRun);
    if (run.id !== id) throw invalid();
    const snapshot = await approved(run.approvalId);
    checkEvidence(run,snapshot.tests,snapshot.workspace);
    if (audits) checkAudits(run,audits,snapshot);
    const requests = new Map(snapshot.workspace.requests.map(r => [r.id,r]));
    const results = new Map(run.results.map(r => [r.testId,r]));
    const coverage:ApiCoverageRecord[] = snapshot.tests.flatMap(test => {
      const result = results.get(test.id)!;
      return test.chain.map((step,i) => {
        const {method,path} = requests.get(step.requestId)!;
        return {testId:test.id, stepId:step.id, method, path, provenance:test.generated,
          outcome:result.outcome, observedStatus:result.steps[i]?.statusCode};
      });
    });
    return {...snapshot,run,coverage,audits};
  }

  async function saveProfile(scope:string,options:Partial<Configuration>) {
    const data = parse(profileRecord,{id:randomUUID(),scope,settings:profile(options)});
    await publish("profile-"+data.id+".json",data);
    return data;
  }
  async function openProfile(id:string) {
    const record = await read("profile-"+key(id)+".json",profileRecord);
    if (record.id !== id) throw invalid();
    return record;
  }
  async function recordAudit(input:Audit) {
    const data = parse(auditRecord,input);
    await publish("audit-"+data.id+".json",data);
  }
  async function audit(id:string,testId?:string) {
    if (!(await files()).includes("audit-"+key(id)+".json")) {
      const {audits} = await history(id);
      const match = testId ? audits?.find(a => a.testId === testId) : audits?.length === 1 && audits[0];
      if (!match) throw new Error("Select a test in this run's audit history.");
      return match;
    }
    const record = await read("audit-"+key(id)+".json",auditRecord);
    if (record.id !== id) throw invalid();
    return record;
  }
  async function identifiers(kind:"approval" | "run" | "audit" | "profile") {
    const prefix = kind + "-";
    return (await files()).filter(f => f.startsWith(prefix) && f.endsWith(".json"))
      .map(f => key(f.slice(prefix.length,-5)));
  }
  async function executionHistory(offset=0,limit=20,api?:string) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new Error("Choose a nonnegative offset and 1 to 100 executions.");
    const ids = await identifiers("run");
    // Read terminal metadata from the pinned files, newest publication first.
    const ordered = [];
    for (const id of ids) ordered.push({id,time:(await lstat(join(folder,runFile(id)))).mtimeMs});
    ordered.sort((a,b) => b.time-a.time || a.id.localeCompare(b.id));
    const items = [];
    let total=0;
    for (const {id} of api ? ordered : ordered.slice(offset,offset+limit)) {
      const record = await read(runFile(id),storedRun);
      if (record.id !== id) throw invalid();
      const pin = await approval(record.approvalId);
      if(api && (pin.apiId!==api || ++total<=offset || items.length>=limit)) continue;
      items.push({id,approvalId:pin.id,apiId:pin.apiId,suiteId:pin.suiteId,revision:pin.revision,
        startedAt:record.startedAt,durationMs:record.durationMs,total:record.results.length,high:record.highCount??0});
    }
    return {total:api?total:ids.length,items};
  }
  async function listAudits() {
    const ids = new Set(await identifiers("audit"));
    for (const id of await identifiers("run")) {
      if (!ids.has(id) && (await read(runFile(id),storedRun)).audits) ids.add(id);
    }
    return [...ids];
  }
  return {applicationPolicy,saveApplicationPolicy,directory,nameSuite,list,open,original,save,appendGeneration,approve,approval,approved,recordRun,recordExecution,history,executionHistory,
    saveProfile,openProfile,recordAudit,audit,listAudits,listProfiles:() => identifiers("profile"),
    listApprovals:() => identifiers("approval"), listRuns:() => identifiers("run")};
}
