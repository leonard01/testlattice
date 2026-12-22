import {isDeepStrictEqual} from "node:util";
import {diagnoseVisual, problemCode, type DiagnosticRow} from "../demo/visual-diagnostics.js";
import {inspectGraph, transitionProblem} from "../demo/visual-graph.js";
import {draftProblem} from "../demo/visual-model.js";
import {compileVisual, type Sources} from "./visual-compiler.js";
import {VisualIssue, type Graph} from "./visual-graph.js";

// Per-operation only. Approval must always reread every dependency.
function once<T,R>(read:(value:T)=>Promise<R>) {
  const cache = new Map<string,Promise<R>>();
  return (value:T) => {
    const key = JSON.stringify(value);
    if (!cache.has(key)) cache.set(key,read(value));
    return cache.get(key)!;
  };
}

export async function reviewVisual(graph:Graph, original:Sources, id:string, version:number) {
  const sources = {...original,targets:once(original.targets),source:once(original.source),recall:once(original.recall)};
  if (graph.schemaVersion===2) {
    try {
      const result=await compileVisual(graph,sources,id,version);
      const issues=graph.blocks.filter(b=>b.by==="xpath").map(b=>({severity:"warning" as const,node:b.key,
        code:"locator.xpath",message:"Review the XPath on this path."}));
      return {result,issues};
    } catch(error) {
      const message=error instanceof VisualIssue ? error.message : "Review all pages, conditions, bindings and steps.";
      throw new VisualIssue(message,[{severity:"error",node:/^item-\d+/.exec(message)?.[0],code:"branch.invalid",message}]);
    }
  }
  const pages = new Set(sources.pages);
  const byKey = new Map(graph.blocks.map(b=>[b.key,b]));
  const path = inspectGraph([...byKey.keys()],graph.links);
  const pins = new Map(sources.flows.map(flow=>{
    const value = JSON.parse(JSON.stringify(flow));
    return [JSON.stringify([value.url,value.id]),value];
  }));
  const rows:DiagnosticRow[] = [];
  for (const block of graph.blocks) {
    const {key,page,reference:pin,kind} = block;
    const previous = byKey.get(path.prior.get(key) ?? "");
    const next = byKey.get(path.next.get(key) ?? "");
    if (kind === "Reusable flow") {
      if (!pin) {
        rows.push({key,problem:"Choose a saved flow.",code:"flow.missing"});
        continue;
      }
      const current = pins.get(JSON.stringify([pin.url,pin.id]));
      const source = pages.has(pin.url) && isDeepStrictEqual(pin,current) ?
        await sources.source(pin).catch(()=>undefined) : undefined;
      if (!source?.pages.length) {
        rows.push({key,stale:true});
        continue;
      }
      const steps = source.pages.flatMap(p=>p.steps);
      rows.push({key,entry:source.pages[0].url,exit:source.pages.at(-1)?.url,
        pages:source.pages.map(p=>p.url),steps:steps.length,assertions:steps.filter(s=>!("element" in s)).length});
      continue;
    }
    const catalogue = page && pages.has(page) && block.target ? await sources.targets(page).catch(()=>undefined) : undefined;
    const current = catalogue?.elements.find(t=>t.id === block.target?.id);
    const transition = kind === "Page transition";
    const trigger = transition && block.mode === "interaction" && previous?.target && previous.page ?
      (await sources.targets(previous.page)).elements.find(t=>t.id===previous.target?.id) : undefined;
    const problem = transition ? transitionProblem(block,trigger ? {...previous,target:{...trigger,...previous?.target}} : previous) :
      block.target && !current ? "Reselect the saved element." :
      draftProblem({...block,target:current && {...current,...block.target}},catalogue,previous,
        !!next && (next.kind !== "Page transition" || next.mode==="interaction" && byKey.has(path.next.get(next.key) ?? "")),
        graph.iterations?.fill === key);
    rows.push({key,entry:page,exit:transition ? block.destination : page,problem,code:problemCode(block,problem),
      steps:transition && block.mode === "interaction" ? 0 : 1,assertions:Number(kind === "Verification" && !!block.assertion),
      xpath:block.by === "xpath"});
  }
  const issues = diagnoseVisual(rows,path,graph.page,pages);
  const first = issues.find(i=>i.severity === "error");
  if (first) throw new VisualIssue(first.message,issues);
  try {
    const result = await compileVisual(graph,sources,id,version);
    return {result,issues};
  } catch (error) {
    const message = error instanceof VisualIssue ? error.message : "Check the canonical fields, navigation and source bindings.";
    const node = /^item-\d+/.exec(message)?.[0];
    throw new VisualIssue(message,[{severity:"error",code:"definition.invalid",message,node},...issues]);
  }
}
