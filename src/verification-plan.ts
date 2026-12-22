import {createHash} from "node:crypto";
import {z} from "zod";
import {branchPlan,conditionSummary,type Scope} from "../demo/conditional-graph.js";
import {inspectGraph} from "../demo/visual-graph.js";
import {sensitiveDraft} from "../demo/visual-model.js";
import {testStepSchema,verificationSchema} from "./schema.js";
import {assertInstructionCoverageReviewed} from "./requirement-preservation.js";
import {checkEditorContent} from "./editor-projection.js";
import {ensureAllowedNavigation} from "./inspect.js";
import {check,visualGraph,type Graph,type Block} from "./visual-graph.js";
import {compileVisual,type Sources} from "./visual-compiler.js";
import {resolveInstructions} from "./visual-execution.js";
import {manualRunBindings} from "./manual-discovery-flow-verification.js";
import type {ResolvedManualFlow} from "./manual-discovery-flow-store.js";
import type {TestDefinition} from "./domain.js";
import type {runVerification} from "./runner.js";

export type VerifySources={
  graphical:(suite:string)=>Promise<Sources>;
  flow:(id:string)=>Promise<ResolvedManualFlow[]>;
};
const key=z.string().min(1).max(2000).refine(s=>s.trim()===s);
const scopeSchema=z.object({kind:z.enum(["entire","through","step","flow"]),target:key.optional()}).strict();
type Selection=z.infer<typeof scopeSchema>;
const standard=z.object({baseURL:z.string().max(2048),flowDraftId:z.string().uuid().optional(),
  definition:z.object({steps:z.array(z.object({id:key}).passthrough()).min(1).max(100)}).passthrough()}).strict();
const sourceSchema=z.union([z.object({graph:visualGraph}).strict(),standard]);

export function digest(value:unknown) {
  return createHash("sha256").update(JSON.stringify(value,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)).digest("hex");
}

export type VerifyRow={
  id:string;owner:string;label:string;kind:string;page:string;branch:Scope;expected?:string;
  destination?:string;timeoutMs?:number;waitMs?:number;binding:string;target?:string;
};

const prerequisite="Isolation cannot establish earlier application state. Select Up to selected step and review the prefix.";
const unavailable="Choose an existing step or flow instance in this working draft.";

// Walk backwards to find the full prerequisite closure. At a Join retain
// both possible paths. Inside a branch retain only its own ancestors. If an
// earlier decision takes the opposite arm, no unrelated actions remain.
export function selectRegion(graph:Graph,scope:Selection) {
  const byKey=new Map(graph.blocks.map(b=>[b.key,b]));
  const path=graph.schemaVersion===2 ? branchPlan(graph.blocks,graph.links) :
    inspectGraph([...byKey.keys()],graph.links);
  check(graph.blocks.length===byKey.size && !path.error,path.error || "Duplicate node identity.");
  const order=path.complete ? path.order : path.fragments.find(row=>row[0]==="start") || [];
  const target=scope.target && byKey.get(scope.target);
  if (scope.kind==="entire") {
    check(path.complete && !scope.target,"Connect every node to End to verify the entire draft.");
  } else {
    check(target && target.kind!=="Join" && order.includes(target.key),unavailable);
    if (scope.kind==="flow") check(target.kind==="Reusable flow","Choose a reusable flow instance.");
    if (scope.kind==="step") {
      check(target.kind!=="Reusable flow","Choose Selected reusable flow to inspect its prerequisites.");
      check(order[1]===target.key && target.assertion!=="assert-new-text" && target.mode!=="interaction",prerequisite);
    }
  }
  const last=target ? byKey.get(path.next.get(target.key)!) : undefined;
  // A click and its reviewed boundary are one indivisible browser operation.
  const endpoint=target && last?.mode==="interaction" ? last.key : target ? target.key : "end";
  const keep=new Set([endpoint]);
  for (const id of order.slice().reverse()) {
    if (keep.has(id)) for (const e of graph.links) if (e.to===id) keep.add(e.from);
  }
  check(keep.has("start"),unavailable);
  const selected=order.flatMap(id=>keep.has(id) && byKey.has(id) ? [byKey.get(id)!] : []);
  const outside=graph.blocks.filter(b=>!keep.has(b.key) && b.kind!=="Join").map(b=>b.key);
  return {selected,outside};
}

function describe(step:TestDefinition["steps"][number],owner:string,page:string,branch:Scope,block?:Block):VerifyRow {
  const a=step.action;
  return {id:step.id,owner,kind:a.kind,page,branch,label:step.description,
    binding:digest([step,block]),target:block?.assertion==="find-text" && !block.reference ?
      "Exact · "+(block.region?.alias ?? block.scope) : block?.target?.name || ("target" in a ? JSON.stringify(a.target) : undefined),
    expected:"expected" in a ? String(a.expected) : a.kind==="assert-visible" ? "visible" : undefined};
}

type Prepared={
  locate?:boolean;
  definition:TestDefinition; baseURL:string; bindings?:Parameters<typeof runVerification>[4];
  rows:VerifyRow[]; outside:string[]; semantic:string; targetId?:string;
};

function semanticGraph(graph:Graph) {
  const {moved,grouping,closedVisits,expanded,...content}=graph;
  return content;
}

async function graphical(graph:Graph,scope:Selection,sources:VerifySources):Promise<Prepared> {
  check(!graph.iterations, "Validate and approve the selected rows, then run the test individually.");
  const {selected,outside}=selectRegion(graph,scope);
  const catalogue=await sources.graphical(graph.suiteId);
  const compiled=await compileVisual(graph,catalogue,"verification",1,false,selected);
  const bindings=resolveInstructions({...compiled,graph},selected);
  const program=bindings.capture.approved.program!;
  const {definition}=compiled,rows:VerifyRow[]=[];
  const blocks=new Map(selected.map(b=>[b.key,b]));
  for (let offset=0;offset<=definition.steps.length;offset++) {
    for (const gate of program.gates.filter(g=>g.offset===offset)) {
      rows.push({id:gate.id,owner:gate.id,label:conditionSummary(gate.tree),kind:"IF",branch:gate.scope,
        page:gate.page,binding:digest([gate.tree,gate.probes,gate.timeoutMs]),timeoutMs:gate.timeoutMs});
    }
    const step=definition.steps[offset];
    if (!step) continue;
    const {owner,page,scope:branch}=program.steps.get(step.id)!;
    const block=blocks.get(owner),row=describe(step,owner,page,branch,block);
    if (block?.reference) row.label=block.reference.name+" · "+step.description;
    row.destination=bindings.capture.transitions.find(t=>t.stepId===step.id)?.destination;
    row.timeoutMs=step.id==="start" ? 30000 : bindings.targets.get(step.id)?.timeoutMs;
    row.waitMs=bindings.capture.readinessWaits.get(step.id);
    rows.push(row);
  }
  const target=scope.target ? blocks.get(scope.target) : undefined;
  const targetId=target ? target.mode==="interaction" ? rows.at(-1)?.id : rows.find(r=>r.owner===target.key)?.id : undefined;
  check(scope.kind==="entire" || targetId,unavailable);
  const locate=scope.kind==="through" && target?.assertion==="find-text" && target.scope==="page";
  return {definition,baseURL:graph.page!,bindings,rows,outside,targetId,locate,semantic:digest([semanticGraph(graph),compiled])};
}

async function ordinary(source:z.infer<typeof standard>,scope:Selection,sources:VerifySources):Promise<Prepared> {
  const {baseURL,flowDraftId,definition:raw}=source;
  const ids=raw.steps.map(s=>s.id);
  check(new Set(ids).size===ids.length,"Step identities must be unique.");
  const whole=scope.kind==="entire" || scope.kind==="flow";
  const end=whole ? ids.length-1 : ids.indexOf(scope.target!);
  check(end>=0 && (scope.kind!=="flow" || flowDraftId && scope.target===flowDraftId),unavailable);
  if (scope.kind==="step") check(end<=1,prerequisite);
  const steps=raw.steps.slice(0,end+1);
  // Requirements and source provenance refer to the full draft. Verify
  // never writes this projection back or marks a requirement satisfied.
  const projected=whole ? raw : {...raw,steps,requirements:undefined,instructionCoverage:undefined};
  const definition=verificationSchema.parse(projected);
  // A later login field can change the credential classification of an
  // earlier username. Include recognizable suffix steps for that check.
  if (!whole) checkEditorContent({...definition,steps:[...definition.steps,...raw.steps.slice(end+1).flatMap(step=>{
    const parsed=testStepSchema.safeParse(step);
    return parsed.success ? [parsed.data] : [];
  })]});
  if (raw.instructionCoverage) assertInstructionCoverageReviewed({...definition,steps:raw.steps as TestDefinition["steps"],
    instructionCoverage:raw.instructionCoverage as TestDefinition["instructionCoverage"]});
  const base=new URL(baseURL);
  ensureAllowedNavigation(base.href,base);
  check(!definition.sourceUrl || new URL(definition.sourceUrl).href===base.href,"Use the working test's exact application URL.");
  checkEditorContent(definition);
  let bindings:Prepared["bindings"], flow:ReturnType<typeof manualRunBindings>|undefined;
  if (flowDraftId) {
    const [first,...rest]=await sources.flow(flowDraftId);
    flow=manualRunBindings(first,{id:flowDraftId,title:definition.title,version:1},rest);
    check(digest(flow.definition)===digest(raw) && first.url===base.href,"Reload the exact saved-flow draft.");
    const {targets,findSteps,regions,headingSteps,readinessWaits}=flow;
    const transitions=flow.transitions.filter(t=>steps.some(s=>s.id===t.stepId));
    bindings={targets,capture:{transitions,findSteps,regions,headingSteps,readinessWaits}};
  }
  let page=base.href;
  const rows=definition.steps.map(step=>{
    const a=step.action;
    if (a.kind==="navigate") page=ensureAllowedNavigation(a.url,base).href;
    if (a.kind==="assert-url") ensureAllowedNavigation(a.expected,base);
    const row=describe(step,step.id,page,[]);
    if (flow) {
      row.destination=flow.transitionByStep.get(step.id)?.destination;
      row.timeoutMs=step===definition.steps[0] ? 30000 : flow.targets.get(step.id)?.timeoutMs;
      row.waitMs=flow.readinessWaits.get(step.id);
      row.binding=digest([step,flow.ordered.find(o=>o.step.id===step.id)]);
      if (row.destination) page=row.destination;
    }
    return row;
  });
  return {definition,baseURL:base.href,bindings,rows,outside:ids.slice(end+1),targetId:whole?undefined:scope.target,
    semantic:digest([source,flow?.ordered])};
}

export async function prepareVerification(input:unknown,selection:unknown,sources:VerifySources) {
  const scope=scopeSchema.parse(selection);
  check((scope.kind==="entire")===!scope.target,unavailable);
  const source=sourceSchema.parse(input);
  check(!sensitiveDraft({blocks:[],source}),"Remove sensitive values before verification.");
  const prepared="graph" in source ? await graphical(source.graph,scope,sources) : await ordinary(source,scope,sources);
  const {rows,outside,semantic,targetId,definition}=prepared;
  checkEditorContent(definition);
  for (const row of rows) row.timeoutMs ??= row.waitMs ?? 5000;
  // Diagnostic only. The full compiled snapshot still controls validity.
  const working=digest("graph" in source ? semanticGraph(source.graph) : source);
  const plan={scope,targetId,semantic,working,title:definition.title,rows,outside,
    snapshot:digest([scope,semantic]),conditional:rows.some(r=>r.kind==="IF"),
    actions:rows.filter(r=>r.kind!=="IF" && !r.kind.startsWith("assert-")).length,
    assertions:rows.filter(r=>r.kind.startsWith("assert-")).length,
    pages:new Set(rows.flatMap(r=>[r.page,...r.destination?[r.destination]:[]])).size};
  check(Buffer.byteLength(JSON.stringify(plan))<=256*1024,"This scope exceeds the temporary evidence limit. Select a shorter prefix.");
  return {plan,prepared};
}
export type VerifyPlan=Awaited<ReturnType<typeof prepareVerification>>["plan"];
