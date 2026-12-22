import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {branchPlan,conditionProblem} from "../demo/conditional-graph.js";
import type {Probe} from "./conditional-evaluation.js";
import type {Group} from "./visual-graph.js";
import { normalizeIterationText } from "./iteration-contract.js";
import { draftProblem, rowTextLabel } from "../demo/visual-model.js";
import { transitionProblem } from "../demo/visual-graph.js";
import { authoredStepSchema, datasetFillTemplateSchema, resolveOrdinarySteps, type createManualDiscoveryFlowStore, type ResolvedManualFlow } from "./manual-discovery-flow-store.js";
import type { createDiscoveryElementStore } from "./discovery-element-store.js";
import { mapManualFlow } from "./manual-discovery-flow-verification.js";
import { assertCredentialsReviewed, requireHumanCredentialValues } from "./credential-guard.js";
import { assertInstructionCoverageReviewed } from "./requirement-preservation.js";
import { ensureAllowedNavigation } from "./inspect.js";
import { verificationSchema, testDefinitionSchema, testStepSchema, parseDiscoveryRunDefinition } from "./schema.js";
import { check, orderedBlocks, type Block, type Graph, type Pin } from "./visual-graph.js";

export type Sources = {
  verifyDestination?:(payload:unknown,proof:string)=>Promise<boolean>;
  pages:string[];
  startingPages?:string[];
  foreignPages?:Set<string>;
  flows:unknown[];
  targets:ReturnType<typeof createManualDiscoveryFlowStore>["draftTargets"];
  recall:ReturnType<typeof createDiscoveryElementStore>["recall"];
  source:(reference: Pin) => Promise<{ pages:ResolvedManualFlow[]; observationWindows?:(number | undefined)[] }>;
};

// Stable per-instance UUID for the existing manual-step schema.
function stepId(key:string) {
  const hash = createHash("sha256").update(key).digest("hex");
  return [hash.slice(0,8),hash.slice(8,12),"4"+hash.slice(13,16),"8"+hash.slice(17,20),hash.slice(20,32)].join("-");
}

function assertion(b:Block, selector?:string) {
  const kind = b.assertion, provenance = "human-confirmed", expected = b.expected;
  if (kind === "assert-url") return {kind, expected, provenance};
  const target = b.by === "saved" ? {by:"css", value:selector} :
    b.by === "role" ? {by:b.by, role:b.role, ...(b.locator && {name:b.locator})} : {by:b.by, value:b.locator};
  if (kind === "assert-visible") return {kind, target, provenance};
  if (kind === "assert-count") return {kind, target, expected:Number(expected), provenance};
  check(kind === "assert-text" && (!b.empty || expected === ""), "Review the expected text.");
  return {kind, target, expected, match:b.match, ...(b.scope === "search-results" && {scope:b.scope}), provenance};
}

function fields(b: Block, allowed:string[]) {
  check(Object.keys(b).every(k => ["key","kind","description","page",...allowed].includes(k)),
    "Remove incompatible fields on " + b.key + ".");
}

export function reviewPayload(suiteId:string,previous:Block,b:Block) {
  const {reviewProof,...boundary} = b;
  return [suiteId,previous,boundary];
}

// The review path is a server-constructed two-card prefix, never an
// approval. Only that exact click may be exercised without a prior receipt.
export async function compileVisual(graph:Graph, sources: Sources, id:string, version:number, reviewing=false, verification?:Block[]) {
  const order = verification ?? orderedBlocks(graph);
  check(order?.length, "Connect Start through every node to End.");
  check(graph.page && sources.pages.includes(graph.page) && (reviewing || !sources.startingPages || sources.startingPages.includes(graph.page)),
    "Choose a current starting page on Begin test.");
  check(graph.name.trim() === graph.name && graph.name.length <= 200 && !/[\u0000-\u001f]/.test(graph.name),
    "Review the test name (up to 200 characters).");
  let page = graph.page;
  const base = new URL(page), identity = { id, title:graph.name, version };
  const steps = [testStepSchema.parse({id:"start",description:"Open starting page",action:{kind:"navigate",url:page}})];
  const bindings:unknown[] = [];
  const plan=graph.schemaVersion===2 ? branchPlan(graph.blocks,graph.links) : undefined;
  const byKey=new Map(order.map(b=>[b.key,b]));
  const exits=new Map([["start",{page,verified:false}]]);
  let verified=false, offset=1;
  function enter(key:string,index:number) {
    // Each vertex finishes before any successor. Meet page by equality,
    // assertion coverage by intersection, without materialising full paths.
    if (index) {
      verified ||= steps.slice(offset).some(s=>s.action.kind.startsWith("assert-"));
      exits.set(order![index-1].key,{page,verified});
    }
    offset=steps.length;
    const parents=plan!.incoming.get(key)!.map(k=>exits.get(k)!);
    page=parents[0].page;
    check(parents.every(p=>p.page===page),key+" · Both arms must reach the same reviewed page.");
    verified=parents.every(p=>p.verified);
  }
  for (const [index,b] of order.entries()) {
    if (plan) enter(b.key,index);
    const previous = plan ? byKey.get(plan.prior.get(b.key)!) : order[index-1];
    const next = plan ? byKey.get(plan.next.get(b.key)!) : order[index+1], prefix = b.key + " · ";
    const rowSource = b.rowTextFrom ? byKey.get(b.rowTextFrom) : undefined;
    if (b.rowTextFrom) {
      check(!verification && graph.schemaVersion === 1 && rowSource?.key === graph.iterations?.fill &&
        rowSource?.kind === "Action" && rowSource.action === "fill" && order.indexOf(rowSource) < index &&
        b.kind === "Verification" && b.assertion === "find-text" && b.scope === "page" &&
        b.expected === undefined && !b.region,
        prefix + "Bind the whole-page check to a preceding Enter text step that uses dataset rows.");
    }
    if (b.kind==="Join") {
      fields(b,[]);
      check(!b.page && !b.description,prefix+"Join inherits the page of both arms.");
      continue;
    }
    if (b.kind==="IF") {
      fields(b,["join","condition","timeoutMs"]);
      check(b.page===page && b.condition && b.join,prefix+"Match the current page and configure the condition.");
      const catalogue=await sources.targets(page);
      const issue=conditionProblem(b,catalogue);
      check(!issue,prefix+issue);
      const saved=await sources.recall({url:page}), probes:(Probe|null)[]=[];
      function bind(group:Group) {
        for (const child of group.children) {
          if ("children" in child) bind(child);
          else if (child.type==="URL matches") {
            ensureAllowedNavigation(child.expected!,base);
            probes.push(null);
          } else {
            const element=saved.elements.find(e=>e.id===child.target?.id);
            check(element?.identityFingerprint && !element.positionTarget && !element.credentialField &&
              saved.revision===child.target?.revision,prefix+"Review the saved element identity and revision.");
            probes.push({selector:element.locator.selector,identity:element.identityFingerprint,source:element.sharedFrom?.sourceUrl});
          }
        }
      }
      bind(b.condition);
      bindings.push({key:b.key,probes});
      continue;
    }
    if (plan && b.waitForNextMs!==undefined) {
      const following=next?.mode==="interaction" ? byKey.get(plan.next.get(next.key)!) : next;
      check((verification && !following) || following && ["Action","Verification","Reusable flow"].includes(following.kind),
        prefix+"A next-step wait cannot cross an IF, navigation or Join.");
    }
    if (b.kind === "Reusable flow") {
      fields(b, ["reference"]);
      const ref = b.reference;
      check(ref && ref.url === page && (!b.page || b.page === page) &&
        sources.flows.some(current => isDeepStrictEqual(JSON.parse(JSON.stringify(current)), ref)),
        prefix + "Check the entry page and review the latest flow, element and journey revisions.");
      const resolved = await sources.source(ref).catch(() => null);
      check(resolved?.pages.length && resolved.pages[0].url === page, prefix + "Review this source in Flows.");
      for (const visit of resolved.pages) {
        check(sources.pages.includes(visit.url) && new URL(visit.url).origin === base.origin,
          prefix + "All flow visits must be on reviewed suite pages on this origin.");
        check(visit.steps.every(s => "element" in s ? !!(s.element.identityFingerprint || s.element.positionTarget) :
          !!s.step.value.trim()), prefix + "Review missing control identities and expectations in Flows.");
        page = visit.url;
      }
      const [first,...rest] = resolved.pages;
      const mapped = mapManualFlow(first,identity,rest);
      const children = mapped.definition.steps.slice(1);
      check(children.length > 0 && children.length === ref.stepCount, prefix + "Review the flow step count.");
      if (plan) {
        const last=resolved.pages.at(-1)!.steps.at(-1)?.step;
        if (!(verification && !next) && last && "waitForNextMs" in last && last.waitForNextMs!==undefined)
          check(next && ["Action","Verification","Reusable flow"].includes(next.kind),prefix+"Check the final flow wait.");
      }
      steps.push(...children.map(step => ({...step,id:b.key+"/"+step.id})));
      // Preserve source IDs (including predecessor links), timings and restricted
      // target semantics alongside the canonical, instance-qualified step IDs.
      bindings.push({key:b.key, observationWindows:resolved.observationWindows,
        visits:resolved.pages.map(({url,flowId,flowRevision,elementRevision,steps}) => ({
          url,flowId,flowRevision,elementRevision,steps:steps.map(({step,componentPath}) => ({
            step,componentPath, target:mapped.targets.get(step.id),
          })),
        }))});
      continue;
    }
    check(b.page === page, prefix + "Match the preceding page or add an explicit transition.");
    const description = b.description?.trim() || (b.rowTextFrom ? rowTextLabel : b.assertion) || b.action || b.kind;
    if (b.kind === "Page transition") {
      fields(b,["mode","destination","windowMs","trigger","reviewProof"]);
      if (b.mode === "interaction") {
        check(previous?.action === "click" && previous.target && b.destination && sources.pages.includes(b.destination),
          prefix+"Choose the preceding click and a current suite destination.");
        const current = (await sources.targets(page)).elements.find(t=>t.id===previous.target!.id);
        check(current?.canTriggerTransition, prefix+"Review a supported button or link.");
        const problem = transitionProblem({...b,reviewProof:true},{...previous,target:{...current,...previous.target}});
        check(!problem,prefix+problem);
        check(reviewing ? index===1 && order.length===2 : b.reviewProof &&
          await sources.verifyDestination?.(reviewPayload(graph.suiteId,previous,b),b.reviewProof),
          prefix+"Review this exact click and destination again.");
        bindings.push({key:b.key,transition:{stepId:steps.at(-1)!.id,source:page,destination:b.destination}});
        page = b.destination;
        continue;
      }
      const problem = transitionProblem(b,previous);
      check(!problem && !b.reviewProof && b.mode === "navigate" && !b.trigger && b.windowMs === undefined,
        prefix + (problem || "Review click destinations in Flows before approval."));
      check(b.destination && sources.pages.includes(b.destination), prefix + "Choose a current suite destination.");
      page = b.destination;
      steps.push(testStepSchema.parse({id:b.key,description,action:{kind:"navigate",url:page}}));
      continue;
    }
    const catalogue = b.target ? await sources.targets(page) : undefined;
    const target = catalogue?.elements.find(t => t.id === b.target?.id);
    if (b.target) check(target && target.name === b.target.name && target.type === b.target.type,
      prefix + "Reselect the saved element.");
    const datasetFill = !reviewing && !verification && graph.iterations?.fill === b.key && b.action === "fill";
    const hasNext = !!verification && !next || !!next && (next.kind !== "Page transition" ||
      next.mode === "interaction" && (!!order[index+2] || reviewing || !!verification));
    const issue = draftProblem({...b,target:target && {...target,...b.target}},catalogue,previous,hasNext,datasetFill);
    check(!issue, prefix + issue);
    const action = b.kind === "Action";
    if (action || b.assertion === "find-text" || b.assertion === "assert-new-text") {
      fields(b,action ? ["target","action","value","timeoutMs","waitForNextMs"] :
        ["assertion","expected",...(b.assertion === "find-text" ? ["scope","region","rowTextFrom"] : ["afterKey"])]);
      const sourceValue = rowSource?.value ?? "";
      const step = {id:stepId(b.key), ...(action ?
        {elementId:target?.id,action:b.action,...(b.value!==undefined && {value:b.value}),timeoutMs:b.timeoutMs,waitForNextMs:b.waitForNextMs} :
        {action:b.assertion,value:rowSource ? normalizeIterationText(sourceValue.length <= 500 ? sourceValue : "") : b.expected,...(b.region && {region:b.region}),...(b.scope === "heading" && {target:"heading"}),
          ...(b.afterKey && {afterStepId:stepId(b.afterKey)})})};
      const authored = authoredStepSchema.safeParse(step);
      const parsed = datasetFill && !authored.success ? datasetFillTemplateSchema.safeParse({...step,value:""}) : authored;
      check(parsed.success, prefix + "Check the interaction, timing and expected value.");
      const saved = target ? await sources.recall({url:page}) : undefined;
      check(!saved || saved.revision === catalogue?.elementRevision, prefix + "Element revision changed.");
      const resolved = resolveOrdinarySteps([parsed.data],saved?.elements ?? []);
      const item = resolved[0];
      check(!("element" in item) || item.element.identityFingerprint || item.element.positionTarget,
        prefix + "Review the saved target identity in Elements.");
      const mapped = mapManualFlow({url:page,flowId:parsed.data.id,title:description,flowRevision:1,
        elementRevision:catalogue?.elementRevision ?? 0,steps:resolved},identity);
      steps.push({...mapped.definition.steps[1],description});
      bindings.push({key:b.key,step:parsed.data,target:mapped.targets.get(parsed.data.id)});
    } else {
      const locator = b.assertion === "assert-url" ? [] : ["by",...(b.by === "saved" ? ["target"] :
        b.by === "role" ? ["role","locator"] : ["locator"])];
      fields(b,["assertion",...locator,...(b.assertion === "assert-visible" ? [] : ["expected"]),
        ...(b.assertion === "assert-text" ? ["match","scope","empty"] : [])]);
      const step = testStepSchema.safeParse({id:b.key,description,action:assertion(b,target?.selector)});
      check(step.success, prefix + "Review the assertion, target and expectation.");
      steps.push(step.data);
    }
  }
  if (plan && !verification) {
    enter("end",order.length);
    check(verified,"Every Start-to-End path needs an assertion. Add a shared verification after the Join.");
  }
  const candidate = {schemaVersion:1,...identity,sourceUrl:graph.page,steps};
  if (reviewing) {
    check(steps.length===2 && steps[1].action.kind==="click" && order[1]?.mode==="interaction","Review one click only.");
    return {definition:parseDiscoveryRunDefinition(candidate),bindings};
  }
  const parsed = (verification ? verificationSchema : testDefinitionSchema).safeParse(candidate);
  check(parsed.success,verification ? "Check all scoped fields and the 100 instruction limit." : "Include an assertion and at most 100 canonical steps including Start. Check all labels and values.");
  const definition = parsed.data;
  for (const {action} of steps) {
    if (action.kind === "navigate") ensureAllowedNavigation(action.url,base);
    if (action.kind === "assert-url") ensureAllowedNavigation(action.expected,base);
  }
  check(!requireHumanCredentialValues(structuredClone(definition)), "Credential inputs are excluded.");
  assertCredentialsReviewed(definition);
  assertInstructionCoverageReviewed(definition);
  return {definition,bindings};
}
