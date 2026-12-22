import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { listSavedFiles, SAVED_NAME, websiteDirectory } from "./site-storage.js";
import { testDefinitionSchema } from "./schema.js";
import { check, orderedBlocks, visualGraph, VisualIssue, type Graph } from "./visual-graph.js";

const addresses = (graph:Graph) => [graph.page,...graph.blocks.flatMap(b =>
  [b.page,b.destination,b.reference?.url,b.reference?.destinationUrl,b.target?.page])];
import type { createSavedFlowTests } from "./saved-flow-tests.js";
import { compileVisual, reviewPayload, type Sources } from "./visual-compiler.js";
import { reviewVisual } from "./visual-review.js";
import { projectSteps } from "./editor-projection.js";
import type { DatasetStore } from "./dataset-store.js";
import { sealedIterationSchema } from "./iteration-contract.js";
import { resolveIterations, sealIterationData } from "./iteration-plan.js";

const id = z.string().uuid(), file = z.string().regex(SAVED_NAME);
const header = z.object({schemaVersion:z.literal(1), testId:id, base:file.optional(), graph:visualGraph,
  updated:z.number().int().positive()});
const draft = header.extend({kind:z.literal("visual-draft"),stamp:id,incomplete:z.boolean()}).strict();
const approved = header.extend({kind:z.literal("visual-approved"),fileId:file,definition:testDefinitionSchema,
  bindings:z.array(z.unknown()),iterations:sealedIterationSchema.optional(),
  signature:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
// Persist a distinct version tag even on the nested instruction pool. A
// standalone CLI parser must reject it without its signed control graph.
function visibleDefinition(graph:Graph,definition:VisualApproved["definition"]) {
  if (graph.iterations) return {schemaVersion:3,stepCount:definition.steps.length};
  return graph.schemaVersion===2 ? {schemaVersion:2,stepCount:definition.steps.length} : definition;
}
const address = z.object({suiteId:id,testId:id, fileId:file.optional(), stamp:id.optional()}).strict();
const changes = z.object({suiteId:id,testId:id.optional(),stamp:id.optional(),base:file.optional(),graph:visualGraph}).strict();
export type VisualApproved = z.infer<typeof approved>;
type RecordEntry = z.infer<typeof draft> | z.infer<typeof approved>;
const digest = (data:unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const conflict = "This copy is stale. Reopen the latest revision or use Save as new.";
const invalid = "Invalid or sensitive draft. Check the suite, fields, size and connections.";

function summary(item:RecordEntry) {
  const {graph, testId, base, updated} = item;
  return {testId,base,updated,name:graph.name,page:graph.page,suiteId:graph.suiteId,
    ...(item.kind === "visual-approved" ? {fileId:item.fileId,runnable:!!item.signature,version:item.definition.version,status:"Approved"} :
      {stamp:item.stamp,status:item.incomplete ? "Incomplete" : "Saved draft"})};
}

export function createVisualStorage(root:string, getSources:(suiteId:string)=>Promise<Sources>,
    checkName:(name:string,url:string,logicalId:string)=>Promise<void>,
    security?:Pick<ReturnType<typeof createSavedFlowTests>,"sealVisual"|"verifyVisual">,
    observe?:(item:Awaited<ReturnType<typeof compileVisual>>,ms:number)=>Promise<boolean>,
    datasets?:DatasetStore) {
  const directory = join(root,"drafts","visual");
  const pending = new Map<string,{hash:string; expires:number; id:string}>();
  const path = (testId:string) => join(directory,id.parse(testId)+".json");

  // Called under the review server persistence lock. No second mutable index:
  // publishing the reviewed file advances the head and consumes its draft.
  async function readApproved(input:unknown,fileId:string,location:string) {
    const raw=input as {schemaVersion?:unknown;graph?:{schemaVersion?:unknown;iterations?:unknown};definition?:{schemaVersion?:unknown};signature?:unknown};
    const conditional=raw?.graph?.schemaVersion===2;
    const iteration = raw?.schemaVersion === 3;
    if (conditional || iteration) {
      const {signature,...payload}=raw;
      const version = iteration ? 3 : 2;
      check(raw.schemaVersion===version && raw.definition?.schemaVersion===version &&
        typeof signature==="string" && await security?.verifyVisual("approval",payload,signature),
        "Cannot verify the approved program. Restore the original file and workspace key.");
    }
    const item = approved.parse(conditional || iteration ? {...raw,schemaVersion:1,definition:{...raw.definition,schemaVersion:1}} : raw);
    const {signature,...payload} = item;
    check(item.fileId === fileId && item.testId === item.definition.id && item.graph.page &&
      item.graph.page === item.definition.sourceUrl && dirname(location) === websiteDirectory(root,item.graph.page),
      "Check the stored graphical revision.");
    check(iteration === !!item.graph.iterations && iteration === !!item.iterations &&
      (!iteration || !conditional), "Restore the complete approved iteration snapshot.");
    check(conditional || iteration || !signature || await security?.verifyVisual("approval",payload,signature),
      "Cannot verify the approved snapshot. Restore the original file and workspace key.");
    return item;
  }

  async function records() {
    const entries:RecordEntry[] = [];
    for (const entry of await listSavedFiles(root)) {
      const raw = await readFile(entry.path,"utf8");
      if (!raw.includes('"visual-approved"')) continue;
      const input = JSON.parse(raw);
      if (input.kind !== "visual-approved") continue;
      entries.push(await readApproved(input,entry.id,entry.path));
    }
    entries.sort((a,b) => ("definition" in b ? b.definition.version : 0) - ("definition" in a ? a.definition.version : 0));
    const heads = new Map<string,z.infer<typeof approved>>();
    for (const item of entries) if (item.kind === "visual-approved" && !heads.has(item.testId)) heads.set(item.testId,item);
    const files = await readdir(directory,{withFileTypes:true}).catch(e => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    for (const entry of files) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const item = draft.parse(JSON.parse(await readFile(join(directory,entry.name),"utf8")));
      check(entry.name === item.testId+".json","Check the stored draft identity.");
      if (item.base === heads.get(item.testId)?.fileId) entries.push(item);
    }
    return {entries,heads};
  }

  async function list(suiteId:string) {
    const {entries} = await records();
    return entries.filter(r => r.graph.suiteId === suiteId).map(summary).sort((a,b) => b.updated-a.updated);
  }

  // Only list live draft metadata. A published head consumes its working
  // copy, even if an older draft file still exists on disk.
  async function listDrafts() {
    const {entries} = await records();
    return entries.flatMap(item => item.kind === "visual-draft" ?
      [{...summary(item),nodes:item.graph.blocks.filter(b=>b.kind!=="Join").length}] : []);
  }

  async function handle(operation:string, input:unknown) {
    if (operation === "destination") {
      const parsed = z.object({suiteId:id,graph:visualGraph,key:z.string()}).strict().safeParse(input);
      check(parsed.success && parsed.data.graph.suiteId===parsed.data.suiteId && security && observe,invalid);
      const {graph,key,suiteId} = parsed.data;
      check(!graph.iterations, "Detach the dataset before verifying a destination.");
      const path = orderedBlocks(graph);
      const i = path?.findIndex(b=>b.key===key) ?? -1;
      check(path && i>0,"Connect the preceding click and destination first.");
      const click = path[i-1], boundary = path[i];
      check(click.kind==="Action" && click.action==="click" && boundary.mode==="interaction",invalid);
      check(graph.links.some(e=>e.from===click.key && e.to===key),invalid);
      const prefix = {...graph,schemaVersion:1 as const,page:click.page,blocks:[click,boundary],links:[
        {from:"start",to:click.key},{from:click.key,to:key},{from:key,to:"end"}]};
      const result = await compileVisual(prefix,await getSources(suiteId),randomUUID(),1,true);
      check(await observe(result,boundary.windowMs ?? 5000),"Destination was not verified. Check the click, page and observation window.");
      return {reviewProof:await security.sealVisual("destination",reviewPayload(suiteId,click,boundary))};
    }
    if (operation === "restore") {
      const parsed = z.object({suiteId:id,graph:visualGraph}).strict().safeParse(input);
      check(parsed.success && parsed.data.graph.suiteId === parsed.data.suiteId,invalid);
      orderedBlocks(parsed.data.graph);
      return {graph:parsed.data.graph};
    }
    const {entries,heads} = await records();
    if (operation === "move") {
      // Move the stored snapshot only. Never accept replacement graph fields,
      // transfer an approval or silently rebind a suite-local dependency.
      const {suiteId,testId,stamp,destination} = z.object({suiteId:id,testId:id,stamp:id,destination:id}).strict().parse(input);
      const item = entries.find(r=>r.kind==="visual-draft" && r.testId===testId && r.graph.suiteId===suiteId);
      check(item?.kind==="visual-draft" && item.stamp===stamp,conflict);
      check(!item.base && !heads.has(testId),"Approved revisions and their working copies stay in their original suite.");
      check(!item.graph.iterations, "Detach the dataset before transferring a graphical draft.");
      check(suiteId!==destination,"Choose another suite.");
      const graph = {...item.graph,suiteId:destination};
      const sources = await getSources(destination);
      check(addresses(graph).every(url=>!url || sources.pages.includes(url)),
        "Add all referenced pages to the destination suite first.");
      check(!graph.blocks.some(b=>b.reference?.component || b.reviewProof),
        "Suite components and reviewed destinations are pinned to the original suite.");
      check(!entries.some(r=>r.graph.suiteId===destination && (r.kind==="visual-draft" || heads.get(r.testId)===r)
        && r.graph.name.trim().toLowerCase()===graph.name.trim().toLowerCase()),"That name is already in use in the destination suite.");
      if (graph.page) {
        check(!sources.startingPages || sources.startingPages.includes(graph.page),
          "Mark the starting page in the destination suite first.");
        await checkName(graph.name,graph.page,testId).catch(()=>{throw new VisualIssue("Check the name against existing tests.");});
      }
      if (graph.blocks.length) await reviewVisual(graph,sources,testId,1);
      const moved = draft.parse({...item,graph,stamp:randomUUID(),updated:Date.now(),incomplete:!graph.blocks.length});
      await replaceDiscoveryJSON(path(testId),JSON.stringify(moved),true);
      return {record:summary(moved),graph};
    }
    if (operation === "open" || operation === "delete") {
      const parsed = address.safeParse(input);
      check(parsed.success,invalid);
      const a = parsed.data;
      const item = entries.find(r => r.testId === a.testId && r.graph.suiteId === a.suiteId &&
        (r.kind === "visual-approved" ? r.fileId === a.fileId && !a.stamp : !a.fileId && r.stamp === a.stamp));
      check(item,conflict);
      if (operation === "open") return {graph:item.graph,record:summary(item),
        ...(item.kind === "visual-approved" && {definition:visibleDefinition(item.graph,item.definition)})};
      check(item.kind === "visual-draft","Only drafts may be deleted.");
      await unlink(path(item.testId));
      return {deleted:true};
    }
    const approval = operation === "approve";
    const parsed = (approval ? changes.extend({ticket:id,review:z.string().length(64).optional()}) : changes).safeParse(input);
    check(parsed.success,invalid);
    const {suiteId,testId,base,stamp,graph} = parsed.data;
    check(graph.suiteId === suiteId,invalid);
    orderedBlocks(graph);
    const head = testId && heads.get(testId);
    const current = entries.find(r => r.kind === "visual-draft" && r.testId === testId);
    check(!testId || current || head,conflict);
    check(!current || current.graph.suiteId === suiteId,conflict);
    check(!head || head.graph.suiteId === suiteId,conflict);
    check((head ? head.fileId : undefined) === base && (current && "stamp" in current ? current.stamp : undefined) === stamp,conflict);
    const ticket = "ticket" in parsed.data ? String(parsed.data.ticket) : "";
    const prior = pending.get(ticket);
    if (approval) {
      pending.delete(ticket);
      check(prior && prior.expires > Date.now(),"Validate again before approval.");
    }
    const logicalId = testId || prior?.id || (operation === "steps" ? "unsaved" : randomUUID());
    const sources = await getSources(suiteId);
    // A removed source may stay in its original draft. Disallow introducing
    // references to pages belonging exclusively to a different suite.
    const retained = new Set(current ? addresses(current.graph) : head ? addresses(head.graph) : []);
    check(addresses(graph).every(url => !url || retained.has(url) || !sources.foreignPages?.has(url)),
      "Choose pages in the current suite.");
    check(graph.blocks.every(b => !b.reference?.component?.suiteId || b.reference.component.suiteId === suiteId),invalid);
    if (operation === "steps") {
      check(graph.schemaVersion===1,"Conditional structure is read-only. Return to the graphical builder.");
      return projectSteps(graph,sources,logicalId,head ? head.definition.version : 1,head || undefined);
    }
    const metadata = {schemaVersion:1 as const,testId:logicalId,base,graph,updated:Date.now()};
    async function validate() {
      const result = await reviewVisual(graph,sources,logicalId,head ? head.definition.version+1 : 1);
      await checkName(graph.name,graph.page!,logicalId).catch(() => { throw new VisualIssue("Check the name against existing tests."); });
      check(!entries.some(r => r.testId !== logicalId && r.graph.suiteId === suiteId &&
        (r.kind === "visual-draft" || heads.get(r.testId) === r) && r.graph.name.trim().toLowerCase() === graph.name.toLowerCase()),
        "Choose a unique test name in this suite.");
      check(!graph.iterations || datasets, "Dataset storage is unavailable.");
      const iterations = graph.iterations && datasets ? await sealIterationData(graph,result.result,sources,datasets) : undefined;
      return {...result, iterations};
    }
    if (operation === "save") {
      const incomplete = !await validate().catch(() => null);
      const item = draft.parse({...metadata,kind:"visual-draft",stamp:randomUUID(),incomplete});
      await replaceDiscoveryJSON(path(logicalId),JSON.stringify(item),true);
      return {record:summary(item)};
    }
    const {result,issues,iterations} = await validate();
    const hash = digest({suiteId,testId,stamp,base,graph,result,issues,iterations:iterations?.data});
    const warnings = issues.some(i=>i.severity === "warning");
    if (!approval) {
      const next = randomUUID();
      if (pending.size >= 100) pending.delete(pending.keys().next().value!);
      pending.set(next,{id:logicalId,hash,expires:Date.now()+600000});
      const rowTextKeys = new Set(graph.blocks.filter(block => block.rowTextFrom).map(block => block.key));
      const rowTextStepIds = new Set((result.bindings as {key?:string;step?:{id:string}}[])
        .filter(binding => binding.key && rowTextKeys.has(binding.key)).map(binding => binding.step?.id));
      const sourceName = graph.blocks.find(block => block.key === graph.iterations?.fill)?.target?.name;
      const iterationPreview = iterations?.resolved.map(({row,definition}) => ({
        rowId:row.id, steps:definition.steps.map(({id,description,action}) => ({
          description, kind:action.kind,
          ...(rowTextStepIds.has(id) && {expectedSource:`Current row from Enter text on ${sourceName}`}),
          ...(action.kind === "fill" && {value:action.value}),
          ...(action.kind.startsWith("assert-") && "expected" in action && {expected:action.expected}),
        })),
      }));
      return {ticket:next,definition:visibleDefinition(graph,result.definition),issues,iterationPreview,...(warnings && {review:digest([next,hash])})};
    }
    check(prior?.hash === hash,"Graph or sources changed. Validate again.");
    check(!warnings || ("review" in parsed.data && parsed.data.review === digest([ticket,hash])),
      "Validate and acknowledge the current warnings before approval.");
    const fileId = "reviewed-"+Date.now()+"-"+randomUUID().slice(0,8)+".json";
    const item = approved.parse({...metadata,...result,iterations:iterations?.data,kind:"visual-approved",fileId});
    if (item.iterations) resolveIterations(graph,item,item.iterations);
    const output=item.iterations ?
      {...item,schemaVersion:3,definition:{...item.definition,schemaVersion:3}} : graph.schemaVersion===2 ?
      {...item,schemaVersion:2,definition:{...item.definition,schemaVersion:2}} : item;
    check(security || graph.schemaVersion===1 && !graph.iterations,"Signing is required for this test.");
    if (security) item.signature = output.signature = await security.sealVisual("approval",output);
    await replaceDiscoveryJSON(join(websiteDirectory(root,graph.page!),fileId),JSON.stringify(output),true);
    return {record:summary(item),definition:visibleDefinition(graph,item.definition)};
  }
  return {list,listDrafts,handle,readApproved};
}
