import {checkShape,missing} from "../assertions.js";
import {needsReview,type ApiRequest,type ApiSuite,type SpecificationRevision} from "../contracts.js";
import {canonical,selection} from "./config.js";
import {describe,variations,type Field} from "./values.js";

const constraints = ["type","enum","format","pattern","minimum","maximum","multipleOf",
  "minLength","maxLength","minItems","maxItems"] as const;
const level = (value:unknown) => value === missing ? "absent" : canonical(value);

function read(request:ApiRequest,f:Field):unknown {
  if (f.location !== "body") {
    const p = request.parameters.find(p => p.in === f.location && p.name === f.name);
    return p ? p.value : missing;
  }
  let value:unknown = request.body;
  if (value === undefined) return missing;
  for (const key of f.trail) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value,key)) return missing;
    value = (value as Record<string,unknown>)[key];
  }
  return value;
}

// A valid companion edit in a negative-variance row is not a violation.
// Only attribute faults to an actual field edit, never to its business name.
export function violations(request:ApiRequest,field:Field) {
  const value = read(request,field);
  if (value === missing) return field.required ? ["required omission"] : [];
  const s = field.schema;
  if (checkShape(value,s) !== "invalid") return [];
  if (s.type && checkShape(value,{type:s.type,nullable:s.nullable}) === "invalid") return ["type"];
  const reasons:string[] = [];
  for (const key of constraints) {
    if (key === "type" || s[key] === undefined || s.unsupported?.includes(key)) continue;
    if (checkShape(value,{type:s.type,items:s.items,[key]:s[key],
      exclusiveMinimum:s.exclusiveMinimum,exclusiveMaximum:s.exclusiveMaximum}) === "invalid") reasons.push(key);
  }
  return reasons.length ? reasons : ["type"];
}

function measure(expected:Set<string>,seen:Set<string>) {
  const gaps = [...expected].filter(k => !seen.has(k));
  return {covered:expected.size-gaps.length,total:expected.size,missing:gaps.slice(0,100)};
}

export function generationCoverage(spec:SpecificationRevision,suite:ApiSuite,requests:ApiRequest[]) {
  const snapshot = suite.generation;
  if (!snapshot || !spec.catalogue || snapshot.specificationId !== spec.id ||
      snapshot.sourceDigest !== spec.digest || snapshot.specificationRevision !== spec.revision)
    throw new Error("Use the pinned generation catalogue.");
  const config = snapshot.configuration;
  const enabled = selection(config).enabled;
  const expectedOps = new Set(snapshot.selected), ops = new Set<string>();
  const expectedFields = new Set<string>(), fields = new Set<string>();
  const expectedRules = new Set<string>(), rules = new Set<string>();
  const expectedStrategies = new Set<string>(), strategies = new Set<string>();
  const byId = new Map(requests.map(r => [r.id,r]));
  const groups = new Map<string,ApiSuite["tests"]>();
  for (const test of suite.tests) {
    if (test.manuallyEdited) continue;
    const op = test.generated?.operation;
    if (!op) continue;
    const key = op.method+" "+op.path;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(test);
  }
  const pairRequested = config.combinations === "pairwise" && enabled.includes("happy-variance");
  const omitted = [...snapshot.gaps];
  const edited = suite.tests.filter(t => t.manuallyEdited).length;
  if (edited) omitted.push(edited+" manually edited requests excluded from generation counts");
  const pairGaps:string[] = [];
  let total = 0,covered = 0,measurable = true;
  for (const key of expectedOps) {
    const op = spec.catalogue.operations.find(o => o.key === key);
    const tests = groups.get(key) ?? [];
    if (tests.length) ops.add(key);
    for (const technique of enabled) expectedStrategies.add(key+" "+technique);
    let model;
    try {
      if (!op) throw new Error();
      model = describe(op,spec.id);
    } catch {
      measurable = false;
      omitted.push(key+" · field model unavailable");
      continue;
    }
    const byLabel = new Map(model.fields.map(f => [f.label,f]));
    for (const f of model.fields) {
      const id = key+" "+f.label;
      expectedFields.add(id);
      if (f.required) expectedRules.add(id+" required");
      for (const rule of constraints) if (f.schema[rule] !== undefined && !f.schema.unsupported?.includes(rule))
        expectedRules.add(id+" "+rule);
    }
    const positives:ApiRequest[] = [];
    for (const test of tests) {
      const request = byId.get(test.chain[0].requestId);
      if (!request) throw new Error("Missing generated request.");
      const tags = test.generated!.variations;
      if (test.generated?.inputClass!=="unverified" &&
          tags.some(t => t.technique === "happy-variance" || t.technique === "happy")) positives.push(request);
      for (const tag of tags) {
        strategies.add(key+" "+tag.technique);
        const f = tag.field && byLabel.get(tag.field);
        if (!f) continue;
        const id = key+" "+f.label;
        fields.add(id);
        for (const rule of violations(request,f)) rules.add(id+" "+(rule === "required omission" ? "required" : rule));
        if (tag.technique === "boundary") rules.add(id+" "+tag.constraint);
        if (tag.constraint === "enum member") rules.add(id+" enum");
      }
    }
    if (!pairRequested || !measurable) continue;
    const axes = model.fields.map(f => variations(f,config.seed,{low:1,medium:3,high:6}[config.variance],()=>{}))
      .filter(axis => axis.valid.length);
    const levels = axes.map(axis => [level(axis.field.base),...axis.valid.map(v => level(v.value === undefined ? missing : v.value))]);
    const rows = positives.map(request => axes.map((axis,i) => levels[i].indexOf(level(read(request,axis.field)))));
    if (axes.length*axes.length*Math.max(1,rows.length) > 2000000) {
      measurable = false;
      omitted.push(key+" · pair measurement budget exceeded");
      continue;
    }
    for (let i=0;i<axes.length;i++) for (let j=i+1;j<axes.length;j++) {
      const a = axes[i].field.label,b = axes[j].field.label;
      if (a.startsWith(b+"/") || b.startsWith(a+"/")) continue;
      const seen = new Set<number>();
      for (const row of rows) if (row[i] >= 0 && row[j] >= 0) seen.add(row[i]*levels[j].length+row[j]);
      const n = levels[i].length*levels[j].length;
      total += n;
      covered += seen.size;
      if (n !== seen.size && pairGaps.length < 100) pairGaps.push(key+" "+a+" × "+b+" missing "+(n-seen.size));
    }
  }
  const pairwise = !pairRequested ? {state:"not-requested"} : !measurable ? {state:"unknown"} :
    {state:!total ? "not-applicable" : covered === total ? "complete" : "incomplete",covered,total,missing:pairGaps};
  return {operations:measure(expectedOps,ops),fields:measure(expectedFields,fields),
    constraints:measure(expectedRules,rules),techniques:measure(expectedStrategies,strategies),
    pairwise,omitted,unsupported:spec.catalogue.warnings,awaitingReview:suite.tests.filter(needsReview).length,
    truncated:snapshot.truncated,scope:"generated input probes only"};
}
