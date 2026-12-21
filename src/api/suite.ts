import {expectationRule,needsReview,suiteScope,type ApiAssertion,type ApiTest,type ApiRequest,
  type ApiWorkspace,type ExpectationRule,type SuiteScope} from "./contracts.js";
import {reviewer,explanations} from "./review.js";
import {canonical,stableId} from "./generation/config.js";
import {describe,type Field} from "./generation/values.js";
import {generationCoverage,violations} from "./generation/coverage.js";
import type {createApiStore} from "./store.js";

type Store = ReturnType<typeof createApiStore>;
type Row = {
  id:string; name:string; endpoint:string; method:ApiRequest["method"];
  state:"approved"|"eligible"|"unresolved";
  tags:{technique:string;field?:string;violations:string[]}[];
  warning?:string; restricted:boolean;
  steps:number; post:boolean; source:string; reasons:string[]; reasonCodes:string[]; high:boolean;
};

function matcher(input:SuiteScope) {
  const scope = suiteScope.parse(input);
  const include = scope.ids && new Set(scope.ids),exclude = new Set(scope.exclude);
  const query = scope.search?.toLowerCase();
  return (r:Row) => (!include || include.has(r.id)) && !exclude.has(r.id) &&
    (!scope.method || r.method === scope.method) && (!scope.endpoint || r.endpoint === scope.endpoint) &&
    (!scope.reason || r.reasonCodes.includes(scope.reason)) &&
    (!scope.state || r.state === scope.state) && (!scope.source || r.source === scope.source) &&
    (!query || [r.name,r.endpoint,r.method,...r.tags.flatMap(t => [t.technique,t.field ?? "",...t.violations])]
      .some(x => x.toLowerCase().includes(query))) &&
    (!(scope.technique || scope.field || scope.violation) || r.tags.some(tag =>
      (!scope.technique || scope.technique === tag.technique) && (!scope.field || scope.field === tag.field) &&
      (!scope.violation || tag.violations.includes(scope.violation))));
}

function byId(w:ApiWorkspace,id:string) {
  const suite = w.suites.find(s => s.id === id);
  if (!suite) throw new Error("Unknown suite.");
  return suite;
}

async function approvedIds(store:Store,apiId:string,revision:number,suiteId:string) {
  const ids = new Set<string>();
  for (const id of await store.listApprovals()) {
    const approval = await store.approval(id);
    if (approval.apiId === apiId && approval.revision === revision && approval.suiteId === suiteId)
      for (const testId of approval.testIds) ids.add(testId);
  }
  return ids;
}

// One immutable read model per revision. Collapsing or paging a group
// changes display only. Selection always uses the explicit filter.
export async function openSuite(store:Store,apiId:string,suiteId:string) {
  const {workspace,revision} = await store.open(apiId);
  const suite = byId(workspace,suiteId);
  const tests = new Map(suite.tests.map(t => [t.id,t]));
  const requests = new Map(workspace.requests.map(r => [r.id,r]));
  const approvals = await approvedIds(store,apiId,revision,suiteId);
  const review=reviewer(workspace);
  const models = new Map<string,Map<string,Field>>();
  const rows:Row[] = suite.tests.map(t => {
    const req = requests.get(t.chain[0].requestId)!;
    const key = req.method+" "+req.path;
    const spec = workspace.specifications.find(s => s.id === t.generated?.specificationId);
    const op = spec?.catalogue?.operations.find(o => o.key === key);
    const cacheKey = spec?.id+" "+key;
    if (op && spec && !models.has(cacheKey)) {
      try { models.set(cacheKey,new Map(describe(op,spec.id).fields.map(f => [f.label,f]))); }
      catch { models.set(cacheKey,new Map()); }
    }
    const tags = (t.generated?.variations ?? []).map(tag => {
      const field = !t.manuallyEdited && tag.field && models.get(cacheKey)?.get(tag.field);
      return {technique:tag.technique,field:tag.field,violations:field ? violations(req,field) : []};
    });
    const first = t.chain[0].assertions[0];
    const {reasons,reasonCodes,high,warning,restricted}=review.inspect(t);
    return {id:t.id,name:t.name,method:req.method,endpoint:req.path,tags,reasons,reasonCodes,high,warning,restricted,
      state:needsReview(t) || reasons.length ? "unresolved" : approvals.has(t.id) ? "approved" : "eligible",
      steps:t.chain.length,post:req.method === "POST",source:first?.decision?.kind ?? first?.origin ?? "unresolved"};
  });
  function view(scope:SuiteScope={},options:{offset?:number;limit?:number;collapsed?:string[]}={}) {
    const {offset=0,limit=50,collapsed=[]} = options;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Use a nonnegative offset and 1 to 200 rows.");
    const selected = rows.filter(matcher(scope));
    const groups = new Map<string,Row[]>(),hidden = new Set(collapsed);
    for (const row of selected) {
      const key = row.method+" "+row.endpoint;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key)!.push(row);
    }
    const visible:Row[] = [],groupInfo = [];
    for (const [key,members] of groups) {
      groupInfo.push({key,count:members.length,collapsed:hidden.has(key)});
      if (!hidden.has(key)) visible.push(...members);
    }
    return {total:selected.length,visible:visible.length,groups:groupInfo,
      approved:selected.filter(r => r.state === "approved").length,
      unresolved:selected.filter(r => r.state === "unresolved").length,
      page:structuredClone(visible.slice(offset,offset+limit))};
  }
  function inspect(id:string) {
    const test = tests.get(id);
    if (!test) throw new Error("Unknown test.");
    return structuredClone({test,context:test.chain.map((_,i)=>review.inspect(test,i)),requests:test.chain.map(step => requests.get(step.requestId)!)});
  }
  function breakdown(selected:Row[]) {
    const count=(names:string[])=>Array.from(names.reduce((m,k)=>m.set(k,(m.get(k)??0)+1),new Map<string,number>()),([label,count])=>({label,count}));
    return {operations:count(selected.map(r=>r.method+" "+r.endpoint)),sources:count(selected.map(r=>r.source)),
      reasons:count(selected.flatMap(r=>r.reasons)),techniques:count(selected.flatMap(r=>[...new Set(r.tags.map(t=>t.technique))])),
      samples:[...new Map(selected.map(r=>[r.method+" "+r.endpoint,r.id])).values()].slice(0,6).map(inspect)};
  }
  // Missing decisions can be resolved together only within one contract,
  // operation, constraint signature and set of independent blockers.
  function decisions(scope:SuiteScope={}) {
    type Choice={label:string;ids:string[]};
    const grouped=new Map<string,{label:string;parts:Map<string,Choice>}>();
    const selected=rows.filter(matcher(scope)).filter(r=>r.state==="unresolved");
    for(const r of selected) {
      const t=tests.get(r.id)!;
      const invalid=r.reasonCodes.includes("invalid");
      if(!invalid && !r.reasonCodes.includes("ambiguous")) continue;
      if(t.generated?.oracle!=="review" || t.manuallyEdited || t.chain.length!==1 || t.chain[0].assertions.length) continue;
      const c=review.inspect(t);
      const failures=[...new Set(r.tags.flatMap(tag=>tag.violations.map(v=>tag.field+" "+v)))].sort();
      const attributes=[...new Set(t.generated.variations.map(v=>[v.field,v.constraint,v.technique].filter(Boolean).join(" ")))].sort();
      const signature=failures.length?failures:attributes;
      // A generic negative tag alone cannot identify an equivalent mutation.
      const unknown=invalid && !failures.length && !t.generated.variations.some(v=>v.field && v.constraint);
      // Combine like violations across fields only when the mutation is
      // independently identifiable. Keep exact groups available for exceptions.
      const fields=new Set(r.tags.filter(tag=>tag.violations.length).map(tag=>tag.field));
      const [field]=fields;
      const violations=[...new Set(r.tags.flatMap(tag=>tag.violations))].sort();
      const family=invalid && fields.size===1 && field?.includes("/") && violations.length
        ? [field.split("/")[0],...violations] : undefined;
      const key=canonical([t.generated.specificationId,c.operation,c.codes,c.scenario,c.reasons,
        family??null,family?null:signature,unknown?r.id:""]);
      const label=(detail:string)=>[c.operation,invalid?"Unmapped violation":"Ambiguous success",detail,
        ...r.reasonCodes.filter(code=>code!=="invalid" && code!=="ambiguous")].join(" · ");
      if(!grouped.has(key)) grouped.set(key,{label:label(family?.join(" ")??""),parts:new Map()});
      const parts=grouped.get(key)!.parts,exact=canonical(signature);
      if(!parts.has(exact)) parts.set(exact,{label:label(signature.join(", ")),ids:[]});
      parts.get(exact)!.ids.push(r.id);
    }
    const groups=[...grouped.values()].map(({label,parts})=>{
      const choices=[...parts.values()];
      return choices.length===1?choices[0]:{label:label+" · "+choices.length+" fields",
        ids:choices.flatMap(part=>part.ids),parts:choices};
    }).sort((a,b)=>b.ids.length-a.ids.length);
    return {groups,unresolved:selected.length,first:selected[0]?.id};
  }

  function suggestions() {
    const counts = new Map<string,number>();
    const endpoints = new Map<string,number>();
    const totals=new Map<string,number>(),byCode=new Map<string,number>();
    for (const row of rows.filter(r => r.state === "unresolved")) {
      const key = row.method+" "+row.endpoint;
      for (const message of row.reasons) totals.set(message,(totals.get(message)??0)+1);
      for(const code of row.reasonCodes) byCode.set(code,(byCode.get(code)??0)+1);
      endpoints.set(key,(endpoints.get(key) ?? 0)+1);
      for (const reason of new Set(row.tags.flatMap(tag => tag.violations)))
        counts.set(reason,(counts.get(reason) ?? 0)+1);
    }
    const spec = workspace.specifications.find(s => s.id === suite.generation?.specificationId);
    const bulkEligible = suite.tests.filter(t => t.generated?.oracle === "review" && !t.manuallyEdited &&
      t.chain.length === 1 && !t.chain[0].assertions.length).length;
    return {bulkEligible,approvedIds:[...approvals],unresolvedIds:rows.filter(r=>r.state==="unresolved").map(r=>r.id),categories:[...byCode].map(([code,count])=>({code,count,label:explanations[code as keyof typeof explanations]})),
      reasonGroups:decisions().groups.filter(g=>g.ids.length>1),
      reasons:Array.from(totals,([label,count])=>({label,count})),violations:[...counts].map(([violation,count]) => ({violation,count})).sort((a,b) => b.count-a.count),
      endpoints:[...endpoints].map(([key,count]) => ({key,count,
        documented:Object.keys(spec?.catalogue?.operations.find(o => o.key === key)?.responses ?? {})}))};
  }
  async function current(expected:number) {
    if ((await store.list()).find(w => w.id === apiId)?.revision !== expected)
      throw new Error("Stale preview. Reopen the suite.");
  }
  function preview(changed:string[],next:ApiWorkspace,conflicts:string[]=[]) {
    let active = true;
    const result = byId(next,suiteId);
    const count = changed.length;
    return {ids:[...changed],count,conflicts:[...conflicts],unresolved:result.tests.filter(needsReview).length,
      cancel() { active = false; },
      async apply() {
        if (!active || conflicts.length || !count) throw new Error("Preview cancelled, conflicting or empty.");
        active = false;
        await current(revision);
        const saved = await store.save(next,revision);
        return {revision:saved.revision,async undo() {
          // Permit a stack of undos, but never restore over unrelated edits.
          const latest = await store.open(apiId);
          if (latest.revision !== saved.revision && canonical(latest.workspace) !== canonical(saved.workspace))
            throw new Error("Undo newer changes first.");
          if ((await approvedIds(store,apiId,latest.revision,suiteId)).size)
            throw new Error("Already approved. Create a new edit instead.");
          return store.save(workspace,latest.revision);
        }};
      }};
  }
  function expectations(input:ExpectationRule[]) {
    if (!Array.isArray(input) || !input.length || input.length > 64) throw new Error("Choose 1 to 64 explicit rules.");
    const rules = input.map(raw => {
      const rule = expectationRule.parse(raw);
      return {...rule,id:stableId(suiteId,revision,rule),revision:revision+1,match:matcher(rule.scope)};
    });
    const next = structuredClone(workspace);
    const draft = byId(next,suiteId);
    const future=reviewer(next);
    const changed:string[] = [],protectedIds:string[] = [],conflicts:string[] = [],matched:string[] = [];
    const used = new Set<string>();
    rows.forEach((row,index) => {
      const hits = rules.filter(rule => rule.match(row));
      if (!hits.length) return;
      matched.push(row.id);
      const test = draft.tests[index],step = test.chain[0];
      const prior = step.assertions[0];
      if (test.chain.length !== 1 || test.generated?.oracle !== "review" || test.manuallyEdited ||
          step.assertions.some(a => a.decision?.kind !== "bulk")) {
        protectedIds.push(row.id); return;
      }
      const {status} = hits[0];
      const extra=hits[0].extra??[];
      if (hits.some(r => r.status !== status || canonical(r.extra??[])!==canonical(extra)) ||
          (prior && (prior.check.kind !== "status" || prior.check.expected !== status ||
            canonical(step.assertions.slice(1).map(a=>a.check))!==canonical(extra)))) {
        conflicts.push(row.id); return;
      }
      if (prior) return;
      const ids = [...new Set(hits.map(r => r.id))].sort();
      ids.forEach(id => used.add(id));
      step.assertions.push({id:stableId(row.id,ids),origin:"human-confirmed",check:{kind:"status",op:"eq",expected:status},
        decision:{kind:"bulk",revision:revision+1,rules:ids}});
      extra.forEach((check,i)=>step.assertions.push({id:stableId(row.id,ids,i),origin:"human-confirmed",check,
        decision:{kind:"bulk",revision:revision+1,rules:ids}}));
      test.reviewRequired = future.inspect(test).reasons.length>0;
      changed.push(row.id);
    });
    for (const {match:_,...rule} of rules) if (used.delete(rule.id)) (draft.rules ??= []).push(rule);
    const selected=new Set(matched);
    return {...preview(changed,next,conflicts),matched:matched.length,protectedIds,
      breakdown:breakdown(rows.filter(row=>selected.has(row.id))),
      deviations:future.summary(draft.tests.filter(t=>selected.has(t.id)))};
  }
  function edit(id:string,options:{step?:number;confirmResource?:boolean;request?:ApiRequest;checks?:ApiAssertion["check"][];isolation?:ApiTest["isolation"];
    scenario?:ApiTest["chain"][number]["scenario"];observation?:ApiTest["chain"][number]["observation"];
    source?:ApiAssertion["suggestedFrom"]}) {
    if (!options.confirmResource && !options.checks && !options.request && !options.isolation) throw new Error("Choose an edit.");
    const next = structuredClone(workspace);
    const test = byId(next,suiteId).tests.find(t => t.id === id);
    const step = test?.chain[options.step ?? 0];
    if (!test || !step) throw new Error("Unknown test or step.");
    if (options.request) {
      const request = structuredClone(options.request);
      if (test.generated && step===test.chain[0] &&
          (request.operation?.specificationId!==test.generated.specificationId ||
           request.operation?.key!==test.generated.operation.method+" "+test.generated.operation.path))
        throw new Error("Keep the original specification and operation when editing a generated request.");
      request.id = stableId(id,step.id,revision,request);
      next.requests.push(request);
      step.requestId = request.id;
      delete step.resourceConfirmation;
      delete step.observation;
      test.manuallyEdited = true;
      test.reviewRequired = true;
    }
    if (options.confirmResource) {
      if (options.request || !review.inspect(tests.get(id)!,options.step).reasonCodes.includes("resource"))
        throw new Error("Confirm only the unchanged resource shown for review.");
      step.resourceConfirmation={requestId:step.requestId,revision:revision+1};
      test.reviewRequired=reviewer(next).inspect(test,options.step).reasons.length>0;
    }
    if (options.scenario) step.scenario=options.scenario;
    if (options.observation && options.observation.requestId===step.requestId) step.observation=options.observation;
    if (options.checks) {
      if (!options.checks.length) throw new Error("Supply an explicit expectation.");
      const documented = step.assertions.filter(a => a.origin === "documented");
      const checks = structuredClone(options.checks);
      if(checks.some(c=>c.kind==="status-set" || ((c.kind==="schema"||c.kind==="representation") && c.byStatus)))
        throw new Error("Policy checks are available through generation only.");
      if (documented.length && checks.some(c => ["status","status-range","documented-status"].includes(c.kind)))
        throw new Error("Preserve the documented status.");
      // An explicit exact status replaces the prior individual or bulk status only.
      if(checks.some(c=>c.kind==="status" && c.op==="eq"))
        step.assertions=step.assertions.filter(a=>a.check.kind!=="status-set" && (a.check.kind!=="status"||a.check.op!=="eq"));
      checks.forEach((check,i)=>{
        if(step.assertions.some(a=>canonical(a.check)===canonical(check))) return;
        step.assertions.push({id:stableId(id,step.id,revision,i,check),origin:"human-confirmed",check,
          ...(check.kind==="status" && options.source?{suggestedFrom:options.source}:{}),
          decision:{kind:"individual",revision:revision+1}});
      });
      test.reviewRequired=false;
      test.reviewRequired=reviewer(next).inspect(test).reasons.length>0;
    }
    if (options.isolation) test.isolation = structuredClone(options.isolation);
    return preview([id],next);
  }
  function remove(scope:SuiteScope) {
    const ids = rows.filter(matcher(scope)).map(r => r.id),deleted = new Set(ids);
    const next = structuredClone(workspace);
    const draft = byId(next,suiteId);
    draft.tests = draft.tests.filter(t => !deleted.has(t.id));
    return preview(ids,next);
  }
  function approval(scope:SuiteScope) {
    const matches = rows.filter(matcher(scope));
    const ready = matches.filter(r => r.state !== "unresolved");
    const ids = ready.map(r => r.id);
    const count = ready.reduce((n,r) => n+r.steps,0);
    return {ids:[...ids],unresolved:matches.length-ids.length,target:workspace.baseUrl,count,
      breakdown:breakdown(matches),deviations:review.summary(ready.map(r=>tests.get(r.id)!)),
      post:ready.some(r => r.post),async approve(acknowledge=false) {
        await current(revision);
        if (!ids.length) throw new Error("No resolved tests in this selection.");
        return store.approve(apiId,revision,suiteId,ids,acknowledge);
      }};
  }
  function coverage() {
    const spec = workspace.specifications.find(s => s.id === suite.generation?.specificationId);
    if (!spec) throw new Error("No pinned generation source.");
    return generationCoverage(spec,suite,workspace.requests);
  }
  function facets() {
    const tags = rows.flatMap(r => r.tags);
    const values = (v:string[]) => [...new Set(v)].sort();
    return {fields:values(tags.flatMap(t => t.field ? [t.field] : [])),techniques:values(tags.map(t => t.technique)),
      violations:values(tags.flatMap(t => t.violations)),endpoints:values(rows.map(r => r.endpoint)),
      expectations:suite.generation?.expectations,policy:rows.filter(r=>r.source==="policy").length,
      restricted:rows.filter(r=>r.restricted).length,advisory:rows.filter(r=>!!r.warning).length,
      severity:Object.fromEntries(["Low","Medium","High"].map(level=>[level,rows.filter(r=>r.warning===level).length])),
      documented:rows.filter(r => r.source === "documented").length,
      high:rows.filter(r=>r.high).length,approved:approvals.size,total:rows.length,unresolved:rows.filter(r => r.state === "unresolved").length};
  }
  return {revision,target:workspace.baseUrl,view,inspect,suggestions,decisions,expectations,edit,remove,approval,coverage,facets};
}
