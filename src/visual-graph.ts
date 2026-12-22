import { z } from "zod";
import { savedTextRegion } from "./discovery-text-region.js";
import { branchPlan } from "../demo/conditional-graph.js";
import { inspectGraph } from "../demo/visual-graph.js";
import { sensitiveDraft } from "../demo/visual-model.js";
import { canonicalDiscoveryPageURL } from "./discovery-element-store.js";
import { iterationSelectionSchema } from "./iteration-contract.js";

import type {VisualDiagnostic} from "../demo/visual-diagnostics.js";

export class VisualIssue extends Error {
  constructor(message:string, readonly issues:VisualDiagnostic[] = [{severity:"error",code:"review.invalid",message}]) {
    super(message);
  }
}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new VisualIssue(message);
}

const key = z.string().regex(/^item-[1-9]\d{0,8}$/);
const endpoint = z.union([key, z.enum(["start", "end"])]);
const revision = z.number().int().safe().nonnegative();
const page = z.string().max(2048).refine(s => canonicalDiscoveryPageURL(s) === s);
const label = z.string().max(2000);
const field = z.string().max(20000);
const id = z.string().uuid();
const reference = z.object({
  id, name: label, url: page, revision: revision.optional(), elementRevision: revision.optional(),
  journeyRevision: revision.optional(), stepCount: revision, pageCount: revision, destinationUrl: page.optional(),
  component: z.object({id, groupId:id.nullable(), suiteId:id.nullable(), expectedRevision:revision}).strict().optional(),
}).strict();
const target = z.object({
  id, page, name: label, type: label, revision, targetIdentity: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const leaf = z.object({
  type:z.enum(["exists","not exists","visible","not visible","text equals","text contains","text excludes",
    "URL matches","count","enabled","disabled","checked","unchecked","input value"]),
  target:target.optional(), expected:label.optional(), compare:z.enum(["=","!=","<","<=",">",">="]).optional(),
}).strict();
export type ConditionLeaf = z.infer<typeof leaf>;
export type Group = {op:"AND"|"OR";children:(Group|ConditionLeaf)[]};
function group(depth:number):z.ZodType<Group> {
  const child = depth===3 ? leaf : z.union([leaf,group(depth+1)]);
  return z.object({op:z.enum(["AND","OR"]),children:z.array(child).max(10)}).strict();
}
function leafCount(node:Group|ConditionLeaf):number {
  return "children" in node ? node.children.reduce((sum,c)=>sum+leafCount(c),0) : 1;
}
const block = z.object({
  key, kind: z.enum(["Reusable flow", "Action", "Verification", "Page transition","IF","Join"]),
  join:key.optional(), condition:group(1).optional(),
  page: page.optional(), description: field.optional(), reference: reference.optional(), target: target.optional(),
  action: z.enum(["fill","click","clear","select-option","select-radio","enter-number","set-slider",
    "set-date","set-time","set-color","check","uncheck","turn-on","turn-off","expand","collapse","attach-demo-file"]).optional(),
  value:field.optional(), timeoutMs:revision.optional(), waitForNextMs:revision.optional(),
  assertion:z.enum(["assert-text","assert-visible","assert-count","assert-url","find-text","assert-new-text"]).optional(),
  afterKey:key.optional(), rowTextFrom:key.optional(), expected:field.optional(), by:label.optional(), role:label.optional(), locator:field.optional(),
  region:savedTextRegion.optional(), scope:label.optional(), match:label.optional(), empty:z.boolean().optional(),
  destination:page.optional(), mode:z.enum(["navigate","interaction"]).optional(), trigger:field.optional(), windowMs:revision.optional(), reviewProof:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
const coordinate = z.number().finite().min(-1e7).max(1e7);
const card = z.string().min(1).max(2000);
export const visualGraph = z.object({
  schemaVersion:z.union([z.literal(1),z.literal(2)]), suiteId:id, name:label.min(1), description:field, page:page.optional(),
  iterations:iterationSelectionSchema.optional(),
  blocks:z.array(block).max(500), links:z.array(z.object({ from:endpoint, to:endpoint, arm:z.enum(["TRUE","FALSE"]).optional() }).strict()).max(751),
  grouping:z.boolean(), expanded:z.array(key).max(500), closedVisits:z.array(card).max(10000),
  moved:z.array(z.tuple([card, z.object({ x:coordinate, y:coordinate }).strict()])).max(10000),
}).strict().refine(graph => !sensitiveDraft(graph) &&
  graph.blocks.every(b=>b.kind==="IF" ? b.condition && leafCount(b.condition)<=10 : !b.join && !b.condition) &&
  (graph.schemaVersion===2 ? !graph.iterations && graph.blocks.some(b=>b.kind==="IF") && !graph.grouping :
    graph.links.length<=501 && graph.links.every(e=>!e.arm) && graph.blocks.every(b=>b.kind!=="IF" && b.kind!=="Join")));
export type Graph = z.infer<typeof visualGraph>;
export type Block = Graph["blocks"][number];
export type Pin = z.infer<typeof reference>;

export function orderedBlocks(graph: Graph) {
  const byKey = new Map(graph.blocks.map(b => [b.key, b]));
  const path = graph.schemaVersion===2 ? branchPlan(graph.blocks,graph.links) : inspectGraph(graph.blocks.map(b => b.key), graph.links);
  if (path.error) throw new VisualIssue(path.error,[{severity:"error",code:"path.invalid",message:path.error}]);
  return path.complete ? path.order.slice(1,-1).map(key => byKey.get(key)!) : undefined;
}
