import { isDeepStrictEqual } from "node:util";
import { assertCredentialsReviewed, requireHumanCredentialValues } from "./credential-guard.js";
import type { DatasetStore } from "./dataset-store.js";
import type { TestDefinition } from "./domain.js";
import { sensitiveDraft } from "../demo/visual-model.js";
import { canonicalJSON } from "./generators/contracts.js";
import { maxIterationBytes, maxIterationSteps, normalizeIterationText, sealedIterationSchema, type SealedIterations } from "./iteration-contract.js";
import { testDefinitionSchema } from "./schema.js";
import { assertInstructionCoverageReviewed } from "./requirement-preservation.js";
import { isLocalIterationPage } from "./text-field-facts.js";
import type { Sources } from "./visual-compiler.js";
import { check, orderedBlocks, type Graph } from "./visual-graph.js";

type Compiled = { definition: TestDefinition; bindings: unknown[] };
const invalid = "Restore the approved iteration data or review and approve a new revision.";
type TextBinding = { key?:string; step?:{id:string;action:string;value?:string} };

export function resolveIterations(graph: Graph, compiled: Compiled, plan: SealedIterations) {
  const { rows, selection, fillStep } = plan;
  check(isDeepStrictEqual(selection, graph.iterations), invalid);
  check(rows.length === selection.rows.length && new Set(rows.map(row => row.id)).size === rows.length &&
    rows.every((row, index) => row.id === selection.rows[index].id && row.expected === selection.rows[index].expected),
    "Select distinct rows and review every expected value.");
  check(rows.length * compiled.definition.steps.length <= maxIterationSteps &&
    Buffer.byteLength(canonicalJSON(plan)) <= maxIterationBytes,
    "Select fewer rows. An iteration run allows 1,000 resolved steps and 1 MiB of selected data.");
  const sequence = orderedBlocks(graph);
  check(graph.schemaVersion === 1 && graph.page && isLocalIterationPage(graph.page) && sequence,
    "Iterations require a connected linear test on an authorised loopback fixture.");
  const fillIndex = sequence.findIndex(block => block.key === selection.fill);
  const fill = sequence[fillIndex];
  check(fill?.kind === "Action" && fill.action === "fill" && fill.target &&
    fill.target.id === selection.target.id && fill.target.revision === selection.target.revision &&
    fill.target.page === selection.target.page && fill.target.targetIdentity === selection.target.identity,
    "The bound Enter text target changed. Select the values again.");
  check(compiled.definition.steps.every(step => step.action.kind !== "navigate" || isLocalIterationPage(step.action.url)) &&
    graph.blocks.every(block => !block.destination || isLocalIterationPage(block.destination)),
    "Every iteration page must stay on the authorised loopback fixture.");
  const source = compiled.bindings.find(entry => (entry as {key?:string}).key === fill.key) as
    { step?: { id:string; action:string; value?:string }; target?: { identityFingerprint?:string; type?:string } } | undefined;
  check(source?.step?.id === fillStep && source.step.action === "fill" && source.target?.type === "textbox" &&
    source.target.identityFingerprint, invalid);
  const canonicalFill = compiled.definition.steps.findIndex(step => step.id === fillStep && step.action.kind === "fill");
  check(canonicalFill >= 0, invalid);
  const assertion = selection.assertion ? sequence.find(block => block.key === selection.assertion) : undefined;
  if (selection.assertion) {
    check(assertion?.kind === "Verification" && assertion.assertion === "assert-text" &&
      assertion.match !== "contains" && assertion.scope !== "search-results" && sequence.indexOf(assertion) > fillIndex,
      "Choose an exact target-text assertion after the bound Enter text step.");
  }
  const appCheck = compiled.definition.steps.findIndex((step,index) => index > canonicalFill &&
    (!selection.assertion || step.id === selection.assertion) && step.action.kind.startsWith("assert-"));
  check(appCheck > canonicalFill, "Add an explicit application assertion after entering the dataset value.");

  const pageChecks = sequence.flatMap((block,index) => {
    if (!block.rowTextFrom) return [];
    const binding = (compiled.bindings as TextBinding[]).find(entry => entry.key === block.key);
    const stepIndex = compiled.definition.steps.findIndex(step => step.id === binding?.step?.id);
    check(block.rowTextFrom === fill.key && index > fillIndex && block.scope === "page" &&
      binding?.step?.action === "find-text" && stepIndex > canonicalFill &&
      compiled.definition.steps[stepIndex].action.kind === "assert-text", invalid);
    return [{ key:block.key, stepIndex }];
  });

  return rows.map(row => {
    const definition = structuredClone(compiled.definition);
    const graphCopy = structuredClone(graph);
    const bindings = structuredClone(compiled.bindings);
    const action = definition.steps[canonicalFill].action;
    check(action.kind === "fill", invalid);
    action.value = row.value;
    const stepBinding = bindings.find(entry => (entry as {key?:string}).key === fill.key) as {step:{value:string}};
    stepBinding.step.value = row.value;
    graphCopy.blocks.find(block => block.key === fill.key)!.value = row.value;
    if (assertion) {
      const expected = row.expected;
      check(expected !== undefined && expected === normalizeIterationText(expected),
        "Review each expected rendered text value. The exact matcher collapses and trims whitespace.");
      const action = definition.steps[appCheck].action;
      check(action.kind === "assert-text" && action.match !== "contains" && action.scope !== "search-results", invalid);
      action.expected = expected;
      const block = graphCopy.blocks.find(block => block.key === assertion.key)!;
      block.expected = expected;
      block.empty = expected === "";
    } else check(row.expected === undefined, "Remove the unused row expectations.");
    check(pageChecks.length ? row.pageExpected && row.pageExpected === normalizeIterationText(row.value) :
      row.pageExpected === undefined, invalid);
    for (const {key,stepIndex} of pageChecks) {
      const action = definition.steps[stepIndex].action;
      const binding = (bindings as TextBinding[]).find(entry => entry.key === key);
      check(action.kind === "assert-text" && binding?.step && row.pageExpected, invalid);
      action.expected = row.pageExpected;
      binding.step.value = row.pageExpected;
    }
    check(testDefinitionSchema.safeParse(definition).success, "A selected row exceeds the supported action or assertion limits.");
    check(!sensitiveDraft(graphCopy) && !requireHumanCredentialValues(structuredClone(definition)),
      "Remove possible credential data before reviewing these rows.");
    assertCredentialsReviewed(definition);
    assertInstructionCoverageReviewed(definition);
    return { row, definition, bindings, graph: graphCopy, assertionId: definition.steps[pageChecks[0]?.stepIndex ?? appCheck].id };
  });
}

export async function sealIterationData(graph:Graph, compiled:Compiled, sources:Sources, datasets:DatasetStore) {
  const selection = graph.iterations;
  if (!selection) return;
  const fill = graph.blocks.find(block => block.key === selection.fill);
  check(fill?.target && fill.page && isLocalIterationPage(fill.page), "Bind a reviewed loopback Enter text field.");
  const saved = await sources.recall({ url:fill.page });
  const element = saved.elements.find(item => item.id === fill.target?.id);
  check(saved.revision === fill.target.revision && element?.identityFingerprint && !element.credentialField &&
    element.visible && !element.disabled && !element.readOnly && element.textFieldFacts && !element.textFieldFacts.patternUnavailable,
    "Rescan and review the eligible text, search or textarea field before attaching values.");
  const dataset = await datasets.read(selection.dataset.id, selection.dataset.revision);
  check(dataset.contentHash === selection.dataset.hash, "Reopen the exact saved dataset revision.");
  const binding = compiled.bindings.find(entry => (entry as {key?:string}).key === fill.key) as {step?:{id:string}} | undefined;
  check(binding?.step, invalid);
  const usesRowText = graph.blocks.some(block => block.rowTextFrom);
  const data = sealedIterationSchema.parse({
    kind: "ui-iterations/v1", selection, fillStep:binding.step.id, seed:dataset.generated.config.seed,
    field:element.textFieldFacts, rows:selection.rows.map(({id,expected},index) => {
      const row = dataset.rows.find(value => value.rowId === id);
      check(row, "A selected row is missing from the pinned dataset revision.");
      const pageExpected = usesRowText ? normalizeIterationText(row.value) : undefined;
      check(!usesRowText || pageExpected && pageExpected.length <= 500,
        `Row ${index + 1} needs visible text of 1 to 500 characters after whitespace is collapsed. Edit the dataset or deselect this row.`);
      return { id, expected, value:row.value, tags:row.tags, ...(usesRowText && {pageExpected}) };
    }),
  });
  return { data, resolved: resolveIterations(graph, compiled, data) };
}
