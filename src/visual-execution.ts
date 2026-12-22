import { createHash } from "node:crypto";
import {branchPlan} from "../demo/conditional-graph.js";
import type {Probe,Program} from "./conditional-evaluation.js";
import type { FlowTarget } from "./discovery-flow-run-policy.js";
import type { ResolvedManualFlow } from "./manual-discovery-flow-store.js";
import type { ReviewedFlowTransition } from "./runner.js";
import type { TextRegionLocator } from "./discovery-text-region.js";
import { check, orderedBlocks, type Block } from "./visual-graph.js";
import type { VisualApproved } from "./visual-storage.js";

type Child = Pick<ResolvedManualFlow["steps"][number],"step"|"componentPath"> & {target?:FlowTarget};
type Binding = {
  key:string;
  probes?:(Probe|null)[];
  visits?:Array<{url:string;steps:Child[]}>;
  transition?:ReviewedFlowTransition;
} & Partial<Child>;

const invalid = "Incomplete approved target or flow snapshot. Review a new revision.";

// Called only after envelope authentication. Consume both sequences exactly,
// including zero-step boundaries. Never ask the live catalogue for a replacement.
export function prepareExecution(item:VisualApproved) {
  check(item.signature,"This legacy revision is inspection only. Review and approve a new revision.");
  check(!item.iterations,"Run dataset iterations individually from the approved test.");
  return resolveInstructions(item);
}

// A Verify projection comes from the local compiler, never a client receipt.
// Its reviewed prefix can end at a control boundary or an action.
export function resolveInstructions(item:Pick<VisualApproved,"definition"|"graph"|"bindings">,verification?:Block[]) {
  const order=verification ?? orderedBlocks(item.graph);
  const steps=item.definition.steps;
  check(order && steps[0].id==="start" && steps[0].action.kind==="navigate" &&
    steps[0].action.url===item.graph.page,invalid);
  const targets=new Map<string,FlowTarget>(), paths=new Map<string,string[]>();
  const findSteps=new Set<string>(), newText=new Set<string>(), headingSteps=new Set<string>();
  const transitions:ReviewedFlowTransition[]=[], regions=new Map<string,TextRegionLocator>();
  const readinessWaits=new Map<string,number>();
  const plan=item.graph.schemaVersion===2 ? branchPlan(item.graph.blocks,item.graph.links) : undefined;
  const program:Program|undefined=plan || verification ? {gates:[],steps:new Map()} : undefined;
  const exits=new Map([["start",item.graph.page]]);
  let owner="start";
  function record(id:string) {
    if (program) program.steps.set(id,{owner,page:page!,scope:plan?.ancestors.get(owner) ?? []});
  }
  let offset=1, consumed=0, page=item.graph.page;
  function child({step,target,componentPath}:Child,prefix="") {
    const id=prefix+step.id;
    const canonical=steps[offset++];
    check(canonical?.id===id,invalid);
    record(id);
    if(componentPath) paths.set(id,componentPath);
    if ("elementId" in step) {
      check(target && (target.identityFingerprint || target.positionTarget) && target.timeoutMs===step.timeoutMs,invalid);
      targets.set(id,target);
      if(step.waitForNextMs!==undefined && (!verification || steps[offset])) {
        check(steps[offset],invalid);
        readinessWaits.set(steps[offset].id,step.waitForNextMs);
      }
    } else {
      check(canonical.action.kind==="assert-text" && canonical.action.expected===step.value,invalid);
      if(step.action==="find-text") {
        findSteps.add(id);
        if(step.region) regions.set(id,step.region.locator);
        if(step.target==="heading") headingSteps.add(id);
      } else {
        check(steps[offset-2].id===prefix+step.afterStepId && targets.has(prefix+step.afterStepId),invalid);
        newText.add(id);
      }
    }
  }
  record("start");
  for(const b of order) {
    if (plan) {
      exits.set(owner,page);
      const entries=plan.incoming.get(b.key)!.map(key=>exits.get(key));
      check(entries[0] && entries.every(entry=>entry===entries[0]),invalid);
      page=entries[0];
    }
    owner=b.key;
    const binding=item.bindings[consumed] as Binding|undefined;
    if (b.kind==="Join") continue;
    if (b.kind==="IF") {
      check(program && b.page===page && b.condition && b.timeoutMs!==undefined &&
        binding?.key===b.key && binding.probes,invalid);
      program.gates.push({id:b.key,offset,scope:plan!.ancestors.get(b.key)!,tree:b.condition,
        timeoutMs:b.timeoutMs,page,probes:binding.probes});
      consumed++;
    } else if(b.reference) {
      check(binding?.key===b.key && binding.visits?.length && b.reference.url===page,invalid);
      consumed++;
      const start=offset;
      for(const [i,visit] of binding.visits.entries()) {
        check(visit.url===page && visit.steps.length,invalid);
        for(const step of visit.steps) child(step,b.key+"/");
        const destination=binding.visits[i+1]?.url;
        if(destination) {
          transitions.push({stepId:steps[offset-1].id,source:visit.url,destination});
          page=destination;
        }
      }
      check(offset-start===b.reference.stepCount,invalid);
    } else if(b.mode==="interaction") {
      const t=binding?.transition;
      check(binding?.key===b.key && t && t.stepId===steps[offset-1].id && t.source===page &&
        t.destination===b.destination && b.reviewProof,invalid);
      transitions.push(t);
      page=t.destination;
      consumed++;
    } else if(b.kind==="Action" || b.assertion==="find-text" || b.assertion==="assert-new-text") {
      check(binding?.key===b.key && binding.step && b.page===page,invalid);
      child({step:binding.step,target:binding.target});
      consumed++;
    } else {
      const step=steps[offset++];
      check(step?.id===b.key && b.page===page,invalid);
      record(step.id);
      if(step.action.kind==="navigate") {
        check(b.mode==="navigate" && step.action.url===b.destination,invalid);
        page=step.action.url;
      } else check(step.action.kind===b.assertion,invalid);
    }
  }
  check(offset===steps.length && consumed===item.bindings.length,invalid);
  return {targets,capture:{transitions,findSteps,newText,headingSteps,regions,readinessWaits,approved:{newText,paths,program}}};
}

// Attestations and protected selectors stay server-side. Stable canonical IDs
// bind evidence to this revision even when the same flow occurs twice.
export function executionNodes(item:VisualApproved) {
  const {capture}=prepareExecution(item);
  const meta=new Map<string,{instance:string;flow?:string;binding:string;action?:string}>();
  for(const raw of item.bindings) {
    const b=raw as Binding;
    const block=item.graph.blocks.find(x=>x.key===b.key)!;
    const add=(id:string,child?:Child)=>{
      const edge=capture.transitions.find(t=>t.stepId===id);
      const binding=createHash("sha256").update(JSON.stringify([child,block.reference,block.target,edge])).digest("hex");
      meta.set(id,{instance:b.key,flow:block.reference?.name,binding,action:child?.step.action});
    };
    if(b.visits) for(const visit of b.visits) for(const child of visit.steps) add(b.key+"/"+child.step.id,child);
    if(b.step) add(b.step.id,b as Child);
  }
  let page=item.graph.page;
  return item.definition.steps.map(step=>{
    const transition=capture.transitions.find(t=>t.stepId===step.id);
    const mapped=capture.approved.program?.steps.get(step.id);
    const node={...step,page:mapped?.page ?? page,owner:mapped?.owner,meta:meta.get(step.id),transition};
    if(transition) page=transition.destination;
    else if(step.action.kind==="navigate") page=step.action.url;
    return node;
  });
}
