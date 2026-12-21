import { isDeepStrictEqual } from "node:util";
import { check, orderedBlocks, type Graph } from "./visual-graph.js";
import { reviewVisual } from "./visual-review.js";
import type { Sources } from "./visual-compiler.js";
import type { TestDefinition } from "./domain.js";
import { sensitiveDraft } from "../demo/visual-model.js";
import { assertCredentialsReviewed, requireHumanCredentialValues } from "./credential-guard.js";

type Snapshot = {definition:TestDefinition; bindings:unknown[]};

export function checkEditorContent(definition:TestDefinition,flowSource?:unknown) {
  assertCredentialsReviewed(definition);
  check(!requireHumanCredentialValues(structuredClone(definition)) && !sensitiveDraft({blocks:[],definition,flowSource}),
    "Sensitive steps cannot be opened in the other editor.");
}

// Compare the exact JSON contract including optional fields as persisted.
// Key order is immaterial. No sorting of arrays or trimming of values.
export function sameSnapshot(a:Snapshot,b:Snapshot) {
  const persisted = ({definition,bindings}:Snapshot) => JSON.parse(JSON.stringify({definition,bindings}));
  return isDeepStrictEqual(persisted(a),persisted(b));
}

// Keep the original graph as the working copy. Linear rows carry keys into
// that graph, never a replacement list of independently executable steps.
export async function projectSteps(graph:Graph, sources:Sources, id:string, version:number,
    approved?:Snapshot & {graph:Graph}) {
  const blocks = orderedBlocks(graph);
  check(blocks?.length,"Connect Start through every node to End before switching. Your draft is unchanged.");
  const {result} = await reviewVisual(graph,sources,id,version);
  const keys = ["start",...blocks.map(b=>b.key),"end"];
  const roundTrip = {...graph,blocks,links:keys.slice(1).map((to,i)=>({from:keys[i],to}))};
  const checked = await reviewVisual(roundTrip,sources,id,version);
  check(sameSnapshot(result,checked.result),"The ordered steps or dependencies changed. Review the draft and retry.");
  check(isDeepStrictEqual(roundTrip.iterations,graph.iterations),"The dataset selection changed. Review the draft and retry.");
  if (approved) {
    const prior = orderedBlocks(approved.graph);
    if (isDeepStrictEqual(prior,blocks) && isDeepStrictEqual(graph.iterations,approved.graph.iterations) &&
        graph.page === approved.graph.page && graph.name === approved.graph.name)
      check(sameSnapshot(approved,result),"The approved source bindings have changed. Inspect the saved revision.");
  }
  const {definition} = result;
  checkEditorContent(definition);
  const rows = [{key:"start",steps:definition.steps.slice(0,1)}];
  let offset = 1;
  for (const block of blocks) {
    const size = block.mode === "interaction" ? 0 : block.reference?.stepCount ?? 1;
    const steps = definition.steps.slice(offset,offset+size);
    check(steps.length === size && (!block.reference || steps.every(s=>s.id.startsWith(block.key+"/"))),
      "Cannot match the pinned steps to this flow instance.");
    rows.push({key:block.key,steps});
    offset += size;
  }
  check(offset === definition.steps.length,"Cannot account for every canonical step.");
  // Do not send resolved targets or dependency catalogues to the step editor.
  return {rows};
}
