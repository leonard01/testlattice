import {randomUUID} from "node:crypto";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import {apiId,check,requestSchema,suiteScope,expectationRule,type ApiRequest} from "./contracts.js";
import {createApiStore,ExecutionEvidenceLimitError} from "./store.js";
import {openSuite} from "./suite.js";
import {importSpecification,selectEndpoints} from "./import.js";
import {saveConfiguration,techniques} from "./generation/config.js";
import {generateSaved} from "./generation/generator.js";
import {decideSuggestion,type Proposal} from "./assertions.js";
import {buildRequest,createTest} from "./requests.js";
import {authoriseFixture,settingsFor,petstoreReadGrant,publicSpecifications,type Fixture} from "./transport.js";
import {petstoreBase} from "./policy.js";
import {inspectRequest,startExecution} from "./execution.js";
import {openReport,type ResultFilter} from "./report.js";

type Suite = Awaited<ReturnType<typeof openSuite>>;
type Report = Awaited<ReturnType<typeof openReport>>;
type Preview = ReturnType<Suite["expectations"]>|ReturnType<Suite["edit"]>;
type Warehouse = {access:Fixture;faults:Set<string>;close:()=>Promise<void>};
const documents = ["https://petstore.swagger.io/v2/swagger.json",petstoreBase+"/openapi.json"];
const ids = z.array(apiId).min(1).max(5000);
const filters = z.object({operation:z.string(),method:z.string(),endpoint:z.string(),technique:z.string(),
  field:z.string(),violation:z.string(),assertion:z.string(),expected:z.string(),observed:z.number(),
  group:z.string(),error:z.string(),executed:z.boolean(),search:z.string(),verdict:z.string()}).partial().strict();
const approvalInput = z.object({target:z.string(),count:z.number().int().positive(),authorised:z.literal(true),
  allowBulk:z.boolean(),allowPost:z.boolean(),allowPublic:z.boolean()}).strict();
const envelope = z.object({action:z.string(),api:apiId.optional(),suite:apiId.optional(),revision:z.number().int().optional(),
  offset:z.number().int().nonnegative().default(0),scope:suiteScope.default({})}).passthrough();
const publicEnabled = () => process.env.TESTLATTICE_PETSTORE_READ === "1";

async function localWarehouse(root:string):Promise<Warehouse> {
  const {startWarehouse} = await import(new URL("../../demo/warehouse.mjs",import.meta.url).href);
  // Rebind the saved loopback port only by holding the actual server.
  const file = join(root,"warehouse.port");
  let port = 0;
  try { port = z.number().int().min(1024).max(65535).parse(Number(await readFile(file,"utf8"))); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Check the saved warehouse port."); }
  const demo = await startWarehouse(port);
  try {
    const access = authoriseFixture(demo.server,[],demo.operations,{profile:"controlled"});
    if (!port) {
      await mkdir(root,{recursive:true});
      await writeFile(file,new URL(access.origin).port,{flag:"wx"});
    }
    return {access,faults:demo.faults,close:demo.close};
  } catch (e) { await demo.close(); throw e; }
}

export function workbench(root:string) {
  const store = createApiStore(root);
  let demo:Promise<Warehouse>|undefined;
  const warehouse = () => demo ??= localWarehouse(root).catch(e => { demo=undefined; throw e; });
  let editor:{key:string;model:Suite}|undefined;
  let preview:{token:string;change:Preview;key:string}|undefined;
  const undo:{key:string;restore:()=>Promise<unknown>}[] = [];
  let report:{id:string;value:Report}|undefined;
  let task:ReturnType<typeof startExecution>|undefined;
  let terminal:{runId?:string;error?:string}|undefined;
  let busy = false;
  let observed:{requestId:string;suggestions:Proposal[]}|undefined;
  const basicId = randomUUID();
  const basic = (ref:NonNullable<ApiRequest["auth"]>) => {
    const username = process.env.TESTLATTICE_FIXTURE_USER,password = process.env.TESTLATTICE_FIXTURE_PASSWORD;
    if (!username || !password || ref.credentialId !== basicId || ref.revision !== 1) throw new Error("Unavailable");
    return {username,password};
  };
  const publicTarget = (base:string) => base === petstoreBase;
  async function grant(target:string) {
    if (publicTarget(target)) return petstoreReadGrant();
    const {access} = await warehouse();
    if (target !== access.origin) throw new Error("This target is available for design only.");
    return access;
  }
  async function approvedPlan(id:string) {
    const {workspace,tests,approval} = await store.approved(id);
    const requests = new Map(workspace.requests.map(r => [r.id,r]));
    const planned = tests.flatMap(t => t.chain.map(s => requests.get(s.requestId)!));
    const target = workspace.baseUrl;
    let profile,reason;
    try { profile = settingsFor(await grant(target)); }
    catch { reason = "Target unavailable. Use the controlled warehouse or an enabled public example."; }
    if (publicTarget(target)) {
      const r = planned[0],p = r.parameters[0];
      if (planned.length !== 1 || r.path !== "/store/order/{orderId}" || r.method !== "GET" ||
        r.parameters.length !== 1 || p.name !== "orderId" || p.in !== "path" || p.value !== 1 || r.auth || r.body !== undefined)
        reason = "Only one public GET /store/order/1 without headers or credentials is allowed.";
    }
    return {id,revision:approval.revision,name:workspace.name,target,tests:tests.length,count:planned.length,
      post:planned.some(r => r.method === "POST"),profile,reason,external:publicTarget(target)};
  }
  async function run(raw:unknown):Promise<unknown> {
    const d = envelope.parse(raw),{action,offset,scope} = d;
    if (action === "progress") return {state:task?.progress(),terminal};
    if (action === "cancel") { task?.cancel(); return {}; }
    if (action === "home") {
      const entries = [];
      for (const item of await store.list()) {
        const {workspace:w} = await store.open(item.id,item.revision);
        entries.push({...item,name:w.name,base:w.baseUrl,suites:w.suites.length,
          operations:w.specifications.at(-1)?.catalogue?.operations.length ?? 0});
      }
      return {entries,documents,techniques,publicEnabled:publicEnabled(),running:!!task && !terminal};
    }
    if (action === "history") return store.executionHistory(offset,20);
    if (action === "import") {
      const method = z.enum(["warehouse","file","url","manual"]).parse(d.method);
      const base = z.string().parse(d.base ?? "").trim();
      if (method === "manual") {
        const saved = await store.save({id:randomUUID(),name:z.string().parse(d.name),baseUrl:base,
          requests:[],suites:[],configurations:[],specifications:[]},0);
        return {id:saved.workspace.id};
      }
      let result;
      if (method === "warehouse") {
        const bytes = await readFile(new URL("../../tests/fixtures/api/generation.yaml",import.meta.url));
        result = await importSpecification(store,{kind:"file",name:"warehouse.yaml",bytes},{baseUrl:(await warehouse()).access.origin});
      } else if (method === "url") {
        const url = z.string().parse(d.url);
        result = await importSpecification(store,{kind:"url",url,read:publicSpecifications(documents)},
          {baseUrl:base || (url === documents[1] ? petstoreBase : undefined)});
      } else {
        const bytes = Buffer.from(z.string().parse(d.data),"base64");
        result = await importSpecification(store,{kind:"file",name:z.string().parse(d.name),bytes},{baseUrl:base||undefined});
      }
      return {id:result.workspace.id};
    }
    if (["summary","rows","groups","detail","export","rerun"].includes(action)) {
      const id = apiId.parse(d.run);
      if (report?.id !== id) report = {id,value:await openReport(store,id)};
      const model = report.value;
      if (action === "summary") return model.summary();
      if (action === "rows") return model.results(filters.parse(d.filter ?? {}) as ResultFilter,offset,25);
      if (action === "groups") return model.groups(offset,20);
      if (action === "detail") return model.inspect(apiId.parse(d.id));
      if (action === "export") return {json:model.exportResults()};
      const failed = new Set(model.rerunSelection());
      const selected = d.all === true ? [...failed] : ids.parse(d.ids);
      if (!selected.length || selected.some(key => !failed.has(key))) throw new Error("Select only assertion failures.");
      const {approval} = await store.history(id);
      const next = await store.approve(approval.apiId,approval.revision,approval.suiteId,selected);
      return {id:next.id};
    }
    if (action === "plan") return approvedPlan(apiId.parse(d.id));
    if (action === "start") {
      if (task && !terminal) throw new Error("An execution is already in progress.");
      const id = apiId.parse(d.id),p = approvalInput.parse(d.permit);
      const plan = await approvedPlan(id);
      if (plan.reason || p.target !== plan.target || p.count !== plan.count ||
          (plan.post && !p.allowPost) || (plan.tests>1 && !p.allowBulk) || (plan.external && !p.allowPublic))
        throw new Error("Confirm this exact target, request count and required permissions.");
      const target = await grant(p.target);
      const local = plan.external ? undefined : await warehouse();
      local?.faults.clear();
      if (local && d.defects === true) for (const k of ["omission","boundary","schema","status","value"]) local.faults.add(k);
      terminal = undefined;
      task = startExecution(store,target,id,p,{stopOnFailure:d.stop === true,basic});
      task.completion.then(result => { terminal = {runId:result.id}; },e => {
        terminal = {error:e instanceof ExecutionEvidenceLimitError ?
          "Evidence exceeded 32 MiB. No results were saved. Check server effects before approving smaller selections." :
          "Execution did not publish a result. Check the request plan, fixture and storage before attempting another run."};
      }).finally(() => local?.faults.clear());
      return {};
    }
    const api = apiId.parse(d.api);
    const latest = (await store.list()).find(item => item.id === api)?.revision;
    if (action !== "workspace" && latest !== d.revision) throw new Error("This workspace changed. Reopen it before continuing.");
    const key = api+"/"+d.suite;
    if (["workspace","configure","generate","template","request","saveRequest","observe","createTest"].includes(action)) {
      const {workspace:w,revision} = await store.open(api,latest);
      const spec = w.specifications.at(-1);
      if (action === "workspace") {
        const generatedRequests = new Set(w.suites.flatMap(s => s.generation ? s.tests.map(t => t.chain[0].requestId) : []));
        const approvals = [];
        for (const id of await store.listApprovals()) {
          const a = await store.approval(id);
          if (a.apiId === api) approvals.push({id,revision:a.revision,suite:a.suiteId,count:a.testIds.length,at:a.approvedAt});
        }
        return {id:api,name:w.name,revision,base:w.baseUrl,configurations:w.configurations,spec,
          requests:w.requests.filter(r => !generatedRequests.has(r.id))
            .map(r => ({id:r.id,name:r.name,method:r.method})),
          basic:!!(process.env.TESTLATTICE_FIXTURE_USER && process.env.TESTLATTICE_FIXTURE_PASSWORD),
          suites:w.suites.map(s => ({name:s.name,id:s.id,count:s.tests.length,generated:!!s.generation})),approvals:approvals.sort((a,b)=>b.at.localeCompare(a.at))};
      }
      if (action === "configure" || action === "generate") {
        if (!spec?.catalogue) throw new Error("Import a specification first.");
        const selected = z.array(z.string()).min(1).parse(d.selected);
        const before = JSON.stringify(spec.catalogue);
        selectEndpoints(spec.catalogue,selected);
        const base = z.string().parse(d.base);
        let at = revision;
        if (base !== w.baseUrl || before !== JSON.stringify(spec.catalogue)) {
          w.baseUrl = base;
          at = (await store.save(w,revision)).revision;
        }
        const config = await saveConfiguration(store,api,at,d.settings as Parameters<typeof saveConfiguration>[3]);
        if (action === "configure") return {revision:config.revision};
        const generated = await generateSaved(store,api,config.revision,spec.id,config.config.id);
        if (!generated.suite.tests.length) throw new Error("No supported cases. Check the selected operations and strategies.");
        return {id:generated.suite.id,report:generated.report,revision:generated.revision};
      }
      if (action === "template" && spec) return buildRequest(spec,z.string().parse(d.operation));
      if (action === "request") return w.requests.find(r => r.id === apiId.parse(d.id));
      if (action === "observe") {
        if (task && !terminal) throw new Error("Wait for the active execution.");
        const permit = approvalInput.parse(d.permit);
        if (permit.count !== 1 || w.baseUrl !== permit.target) throw new Error("Confirm the saved target.");
        const result = await inspectRequest(store,await grant(w.baseUrl),{apiId:api,revision,requestId:apiId.parse(d.id)},permit,{basic});
        observed={requestId:result.requestId,suggestions:result.suggestions};
        return result;
      }
      if (action === "saveRequest") {
        const r = requestSchema.parse({...z.record(z.unknown()).parse(d.request),id:randomUUID(),
          auth:d.basic === true ? {kind:"basic",credentialId:basicId,revision:1}:undefined});
        if (r.auth && w.baseUrl !== (await warehouse()).access.origin) throw new Error("Basic references are limited to the fixture.");
        w.requests.push(r);
        return {id:r.id,revision:(await store.save(w,revision)).revision};
      }
      const request = w.requests.find(r => r.id === apiId.parse(d.id));
      if (!request) throw new Error("Save the request first.");
      const assertions = z.array(check).max(128).parse(d.checks).map(c => {
        const proposal = observed?.requestId === request.id && observed.suggestions.find(p =>
          "check" in p && JSON.stringify(p.check) === JSON.stringify(c));
        const accepted = proposal && decideSuggestion(proposal,true);
        if (accepted && "check" in accepted) return accepted;
        return {id:randomUUID(),origin:"human-confirmed" as const,check:c};
      });
      if (!assertions.length) throw new Error("Add at least one explicit assertion.");
      const steps:Parameters<typeof createTest>[1] = [{request,assertions}];
      if (d.follow) {
        const follow = z.object({requestId:apiId,pointer:z.string(),parameter:z.string(),
          type:z.enum(["number","string","boolean"]),status:z.number().int().min(100).max(599)}).parse(d.follow);
        const saved = w.requests.find(r => r.id === follow.requestId);
        if (request.method !== "POST" || request.auth || saved?.method !== "GET")
          throw new Error("Choose a POST without credentials and a saved GET.");
        const get = structuredClone(saved);
        const parameter = get.parameters.find(p => p.name === follow.parameter && p.in === "path");
        if (!parameter) throw new Error("Choose the exact path parameter on the saved GET.");
        const capture = {id:randomUUID(),pointer:follow.pointer,type:follow.type};
        get.id=randomUUID();
        parameter.value={captureId:capture.id};
        w.requests.push(get);
        steps[0].captures=[capture];
        steps.push({request:get,assertions:[{id:randomUUID(),origin:"human-confirmed",
          check:{kind:"status",op:"eq",expected:follow.status}}]});
      }
      const test = createTest(request.name,steps);
      test.reviewRequired = false;
      const id = randomUUID();
      w.suites.push({name:test.name,id,tests:[test]});
      return {id,revision:(await store.save(w,revision)).revision};
    }
    const suite = apiId.parse(d.suite);
    if (!editor || editor.key !== key || editor.model.revision !== latest)
      editor = {key,model:await openSuite(store,api,suite)};
    const model = editor.model;
    if (preview?.key === key && action === "review") preview = undefined;
    if (action === "review") return {facets:model.facets(),suggestions:model.suggestions(),
      coverage:d.generated === true ? model.coverage() : undefined,undo:undo.at(-1)?.key === key};
    if (action === "view") return model.view(scope,{limit:25,offset,collapsed:z.array(z.string()).optional().parse(d.collapsed)});
    if (action === "inspect") return model.inspect(apiId.parse(d.id));
    if (action === "preview") {
      const rules = z.array(expectationRule).min(1).max(64).parse(d.rules);
      const change = model.expectations(rules);
      preview = {token:randomUUID(),change,key};
      return {token:preview.token,count:change.count,protected:change.protectedIds.length,
        conflicts:change.conflicts.length,unresolved:change.unresolved,matched:change.matched};
    }
    if (action === "previewRows" || action === "apply" || action === "discard") {
      if (!preview || d.token !== preview.token || key !== preview.key) throw new Error("Preview expired. Preview again.");
      const change = preview.change;
      if (action === "previewRows") {
        const list = change.conflicts.length ? change.conflicts : change.ids;
        const selected = list.slice(offset,offset+25);
        return selected.length ? model.view({ids:selected},{limit:25}).page : [];
      }
      preview = undefined;
      if (action === "discard") { change.cancel(); return {}; }
      const applied = await change.apply();
      undo.push({key,restore:applied.undo});
      if (undo.length > 8) undo.shift();
      return {revision:applied.revision};
    }
    if (action === "undo") {
      const top = undo.at(-1);
      if (top?.key !== key) throw new Error("No recent change to undo.");
      await top.restore();
      undo.pop();
      return {};
    }
    if (action === "edit") {
      const checks = z.array(check).min(1).optional().parse(d.checks);
      const request = requestSchema.optional().parse(d.request);
      return model.edit(apiId.parse(d.id),{checks,request,step:z.number().int().nonnegative().optional().parse(d.step)}).apply();
    }
    if (action === "remove") {
      const change = model.remove(scope);
      if (d.confirm !== change.count) return {count:change.count};
      return {revision:(await change.apply()).revision};
    }
    const approval = model.approval(scope);
    if (action === "approval") return {count:approval.ids.length,unresolved:approval.unresolved,
      requests:approval.count,target:approval.target,post:approval.post};
    if (action === "approve" && d.confirm === approval.ids.length && d.confirm && preview?.key !== key) {
      const approved = await approval.approve();
      editor = undefined;
      undo.length = 0;
      return {id:approved.id};
    }
    throw new Error("Close previews and confirm the exact eligible selection.");
  }
  return {
    async handle(raw:unknown) {
      if (busy) throw new Error("A change is being saved. Try again shortly.");
      busy = true;
      try { return await run(raw); } finally { busy = false; }
    },
    close() { task?.cancel(); if (demo) void demo.then(d => d.close()).catch(()=>{}); },
  };
}
