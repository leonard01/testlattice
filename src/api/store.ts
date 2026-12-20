import {createHash, randomUUID} from "node:crypto";
import {link, lstat, mkdir, readFile, readdir, unlink} from "node:fs/promises";
import {join, resolve} from "node:path";
import {type ZodType} from "zod";
import {safeEvidence} from "./redaction.js";
import {replaceDiscoveryJSON} from "../discovery-local-json.js";
import {
  apiId, approvalRecord, revision, runRecord, unique, workspaceRecord,
  type ApiApproval, type ApiCoverageRecord, type ApiRequest, type ApiRun, type ApiSuite,
  type ApiTest, type ApiWorkspace, type WorkspaceRecord,
} from "./contracts.js";

const maxBytes = 32 * 1024 * 1024;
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
    if (!t || t.reviewRequired || t.chain.some(s => !s.assertions.length ||
        s.assertions.some(a => a.origin !== "documented" && a.origin !== "human-confirmed"))) {
      throw new Error("Review every selected API test and its expectations before approval.");
    }
    return t;
  });
}

function checkEvidence(run: ApiRun, selected: ApiTest[], workspace:ApiWorkspace) {
  const authenticated = new Set(workspace.requests.filter(r => r.auth).map(r => r.id));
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
      if (step.stepId !== planned.id || failed || !safeEvidence(step,authenticated.has(planned.requestId))) throw invalid();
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
    if (result.outcome === "assertion-failed" && !failed) throw invalid();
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
    const record = await read(workspaceFile(wanted,rev),workspaceRecord);
    if (record.workspace.id !== wanted || record.revision !== rev) throw invalid();
    return record;
  }

  async function save(workspace:ApiWorkspace, expectedRevision:number) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
    const record = parse(workspaceRecord, {
      schemaVersion:1, kind:"api-workspace", revision:expectedRevision + 1, workspace,
    });
    // Detach JSON examples that were supplied by the caller before any await.
    const snapshot: WorkspaceRecord = structuredClone(record);
    if (expectedRevision) await open(snapshot.workspace.id,expectedRevision);
    await publish(workspaceFile(snapshot.workspace.id,snapshot.revision),snapshot);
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

  async function approve(id:string, rev:number, suiteId:string, testIds:string[]) {
    const ids = [...testIds];
    const record = await open(id,rev);
    const approval = parse(approvalRecord, {
      schemaVersion:1, kind:"api-approval", id:randomUUID(), apiId:id, revision:rev,
      workspaceDigest:sha(record), suiteId, testIds:ids, approvedAt:new Date().toISOString(),
    });
    selection(record,approval);
    await publish(approvalFile(approval.id),approval);
    return approval;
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

  async function history(id:string) {
    const run = await read(runFile(id),runRecord);
    if (run.id !== id) throw invalid();
    const snapshot = await approved(run.approvalId);
    checkEvidence(run,snapshot.tests,snapshot.workspace);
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
    return {...snapshot,run,coverage};
  }

  async function identifiers(kind:"approval" | "run") {
    const prefix = kind + "-";
    return (await files()).filter(f => f.startsWith(prefix) && f.endsWith(".json"))
      .map(f => key(f.slice(prefix.length,-5)));
  }
  return {list,open,save,appendGeneration,approve,approved,recordRun,history,
    listApprovals:() => identifiers("approval"), listRuns:() => identifiers("run")};
}
