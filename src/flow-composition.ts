import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { safeTransitionAddress } from "./browser-request-policy.js";
import { canonicalDiscoveryPageURL, DiscoveryElementStoreError } from "./discovery-element-store.js";
import {
  componentTargetIdentity,
  authoredStepSchema,
  type OrdinaryStep,
  type ResolvedManualFlow,
  type createManualDiscoveryFlowStore,
} from "./manual-discovery-flow-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import type { createDiscoveryUrlGroups } from "./discovery-url-groups.js";
import { maxDiscoveryAuthoredSteps as limit } from "./discovery-flow-control-policy.js";
import { requireExternalBoundaries, validJourneySnapshot, type createTwoPageDiscovery } from "./two-page-discovery.js";

const id = z.string().uuid();
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\u0000-\u001f\u007f]+$/u);
const page = z.string().refine((s) => canonicalDiscoveryPageURL(s) === s);
const catalogUrls = z.array(page).max(limit);
const revision = z.number().int().positive().safe();
const pin = z.string().regex(/^[a-f0-9]{64}$/);
const transition = z.object({url:page, stamp:pin}).strict();
const binding = z.object({url:page, targets:z.array(z.object({
  source:id, id, identity:pin,
}).strict()).min(1).max(limit)}).strict();
const node = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("step"),
      transition:transition.optional(),
      url: page,
      targetIdentity: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      step: authoredStepSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("flow"),
      transition:transition.optional(), binding:binding.optional(),
      id,
      flowId: id,
      revision,
      overrides: z
        .array(z.object({ key: z.string().max(2048), value: z.string().max(500) }).strict())
        .max(limit)
        .optional(),
    })
    .strict(),
]);
const version = z
  .object({ name, contextId:id.optional(), pendingReview:z.boolean().optional(), arrivalUrl: page.optional(), nodes: z.array(node).min(1).max(limit), catalogUrls: catalogUrls.optional() })
  .strict();
const pageSource = z.object({ url: page, id }).strict();
const reusedPageSource = pageSource.extend({
  pageRevision: z.number().int().nonnegative().safe(),
  elementRevision: z.number().int().nonnegative().safe(),
  journeyRevision: z.number().int().nonnegative().safe(),
});
const record = z
  .object({
    id,
    groupId: id.nullable(),
    suiteId: id.nullable(),
    anchorUrl: page.optional(),
    source: pageSource.optional(),
    reusedFrom: reusedPageSource.optional(),
    head: revision,
    versions: z.array(version).min(1).max(1000),
  })
  .strict();
export const compositionSchema = z
  .object({
    schemaVersion: z.literal(1),
    revision: z.number().int().nonnegative().safe(),
    flows: z.array(record).max(500),
  })
  .strict();
type Graph = z.infer<typeof compositionSchema>;
type Flow = Graph["flows"][number];
type Node = z.infer<typeof node>;
type Version = z.infer<typeof version>;
const scope = z.object({
  groupId: id.nullable(), suiteId: id.nullable().default(null), contextId:id.optional(), anchorUrl: page.optional(), catalogUrls: catalogUrls.optional(),
}).strict();
const edit = scope
  .extend({
    expectedRevision: z.number().int().nonnegative(),
    id: id.optional(),
    name,
    nodes: version.shape.nodes,
    arrivalUrl: page.optional(),
    mode: z.enum(["save", "all", "selected", "variant"]),
    selected: z.array(id).max(500).default([]),
  })
  .strict();
const pick = scope.extend({ id, expectedRevision: z.number().int().nonnegative() });
const invalid = (message: string) => new DiscoveryElementStoreError(400, message);
const conflict = (message: string) => new DiscoveryElementStoreError(409, message);
const current = (f: Flow) => f.versions[f.head - 1];
const nodeId = (n: Node) => (n.kind === "step" ? n.step.id : n.id);
const sameScope = (a: z.infer<typeof scope>, b: z.infer<typeof scope>) =>
  a.groupId === b.groupId && a.suiteId === b.suiteId && a.anchorUrl === b.anchorUrl;
const samePageSource = (source: z.infer<typeof pageSource> | undefined, url: string, id: string) =>
  source?.url === url && source.id === id;

function isCurrentPageCopy(flow: Flow, source: z.infer<typeof reusedPageSource>) {
  const copy = flow.reusedFrom;
  return flow.head === 1 && samePageSource(copy, source.url, source.id) && copy?.pageRevision === source.pageRevision &&
    copy.elementRevision === source.elementRevision && copy.journeyRevision === source.journeyRevision;
}

function availableName(flows: Flow[], title: string) {
  const used = new Set(flows.map(flow => current(flow).name.toLowerCase()));
  let name = title;
  for (let index = 2; used.has(name.toLowerCase()); index++) {
    const suffix = " (" + index + ")";
    name = title.slice(0, 120 - suffix.length).trimEnd() + suffix;
  }
  return name;
}

function usesMemberPage(leaf: { url: string; step?: OrdinaryStep }, pages: Set<string>) {
  return pages.has(leaf.url) &&
    !(leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl && !pages.has(leaf.step.targetSourceUrl));
}

function pageCatalogues(s: z.infer<typeof scope>): Set<string> | undefined {
  if (s.groupId) {
    if (s.anchorUrl || s.catalogUrls) throw invalid("Choose either a suite page selection or page URLs.");
    return;
  }
  if (s.suiteId || !s.anchorUrl) throw invalid("Choose the starting page before adding saved flows.");
  const urls = new Set([s.anchorUrl, ...(s.catalogUrls ?? [])]);
  // Catalogue access is read-only. A different website still needs an
  // authorised exact pair at review and resolution, including after reopen.
  if (urls.size > limit || !s.contextId && [...urls].some(url => !safeTransitionAddress(s.anchorUrl!,url)))
    throw invalid("Use up to 50 page URLs on the same website.");
  return urls;
}

function stableId(path: string[]) {
  const hex = createHash("sha256").update(JSON.stringify(path)).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "5" + hex.slice(13, 16),
    "a" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}

function expand(flows: Flow[], root: Flow, allowed?: Set<string>) {
  type Leaf = {url:string; step?:OrdinaryStep; targetIdentity?:string; path:string[];
    original?:{url:string; id:string; identity?:string}; reviewed?:boolean; pending?:boolean; verifiedJourney?:boolean};
  const result: Leaf[] = [];
  const visited = new Set<string>();
  let count = 0;
  function visit(f: Flow, rev: number, path: string[], names: string[], overrides: Map<string, string>) {
    const v = f.versions[rev - 1];
    if (!v || visited.has(f.id) || ++count > limit * limit || path.length > limit)
      throw invalid("Missing, cyclic or oversized flow reference.");
    visited.add(f.id);
    if (new Set(v.nodes.map(nodeId)).size !== v.nodes.length)
      throw invalid("Repeated step or insertion identity.");
    const first = result.length;
    for (const n of v.nodes) {
      const start = result.length;
      if (n.kind === "flow") {
        const child = flows.find((x) => x.id === n.flowId && (sameScope(f, x) || v.contextId));
        if (!child) throw invalid(f.groupId ? "Choose a saved flow from the selected suite pages in this suite."
          : "Choose a saved flow from the current composition scope.");
        const local = new Map(overrides);
        for (const override of n.overrides ?? []) {
          const key = [...path, n.id, override.key].join("/");
          if (!local.has(key)) local.set(key, override.value);
        }
        visit(child, n.revision, [...path, n.id], [...names, v.name + " · rev " + rev], local);
        if (n.binding) {
          const bind = n.binding;
          const source = result[start]?.url;
          if (!source || source === bind.url || new URL(source).origin !== new URL(bind.url).origin ||
              (allowed && !allowed.has(bind.url))) throw invalid("Review this shared binding on the intended page.");
          for (const leaf of result.slice(start)) {
            const step = leaf.step;
            if (leaf.url !== source || leaf.original || !step || step.action !== "click" || step.targetSourceUrl)
              throw invalid("Only reviewed page-local clicks can use a shared binding.");
            const target = bind.targets.find(item=>item.source === step.elementId);
            if (!target) throw invalid("A shared click has no reviewed destination binding.");
            leaf.original = {url:leaf.url,id:step.elementId,identity:leaf.targetIdentity};
            leaf.url = bind.url;
            step.elementId = target.id;
            leaf.targetIdentity = target.identity;
          }
        }
      } else {
        if (
          allowed &&
          (!allowed.has(n.url) ||
            ("targetSourceUrl" in n.step && n.step.targetSourceUrl && !allowed.has(n.step.targetSourceUrl)))
        )
          throw invalid("A step uses a page outside the selected suite pages.");
        if (result.length >= limit) throw invalid("The expanded flow exceeds the step limit.");
        const step = { ...n.step, id: stableId([...path, n.step.id]) };
        if (step.action === "assert-new-text") step.afterStepId = stableId([...path, step.afterStepId]);
        const value = overrides.get([...path, n.step.id].join("/"));
        if (value !== undefined) {
          if (!("value" in step)) throw invalid("This instance override no longer matches its source step.");
          step.value = value;
          authoredStepSchema.parse(step);
        }
        result.push({
          url: n.url,
          step,
          targetIdentity: n.targetIdentity,
          path: [...names, v.name + " · rev " + rev],
        });
      }
      if (n.transition) {
        if (allowed && !allowed.has(n.transition.url)) throw invalid("Choose a destination in this suite.");
        const tail = result.at(-1);
        if (!tail?.step || tail.step.action !== "click" || tail.url === n.transition.url)
          throw invalid("A transition must follow a click on the departing page.");
        tail.reviewed = true;
        result.push({url:n.transition.url,path:[...names,v.name]});
      }
    }
    if (v.pendingReview) for (const leaf of result.slice(first)) leaf.pending = true;
    if (f.reusedFrom?.journeyRevision && rev === 1 && !v.pendingReview)
      for (const leaf of result.slice(first,-1)) leaf.verifiedJourney = true;
    if (v.arrivalUrl) {
      if (allowed && !allowed.has(v.arrivalUrl))
        throw invalid("Choose an arrival page from the selected suite pages.");
      result.push({ url: v.arrivalUrl, path: [...names, v.name] });
    }
    visited.delete(f.id);
  }
  visit(root, root.head, [root.id], [], new Map());
  if (result.some(leaf => (leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl &&
        new URL(leaf.step.targetSourceUrl).origin !== new URL(leaf.url).origin)))
    throw invalid("A step cannot borrow an element from a different website. Use a reviewed transition.");
  return result;
}

export function validateComposition(value: unknown) {
  const graph = compositionSchema.parse(value);
  if (new Set(graph.flows.map((f) => f.id)).size !== graph.flows.length)
    throw invalid("Duplicate flow identity.");
  for (const f of graph.flows) {
    if (!current(f)) throw invalid("Unknown active revision.");
    for (const [index, version] of f.versions.entries()) {
      const urls = pageCatalogues({ ...f, contextId:version.contextId, catalogUrls: version.catalogUrls });
      if (urls && !version.catalogUrls?.includes(f.anchorUrl!)) throw invalid("The saved starting page is missing.");
      expand(graph.flows, { ...f, head: index + 1 }, urls);
    }
  }
  const names = new Set<string>();
  for (const f of graph.flows) {
    const key = JSON.stringify([f.groupId, f.suiteId, f.anchorUrl, current(f).name.toLowerCase()]);
    if (names.has(key)) throw invalid("Duplicate flow name in the suite scope.");
    names.add(key);
  }
  return graph;
}

function impact(flows: Flow[], source: Flow) {
  function matches(f: Flow, rev: number): number {
    return f.versions[rev - 1].nodes.reduce((sum, n) => {
      if (n.kind === "step") return sum;
      if (n.flowId === source.id) return sum + 1;
      const child = flows.find((x) => x.id === n.flowId)!;
      return sum + matches(child, n.revision);
    }, 0);
  }
  return flows
    .filter((f) => f.id !== source.id && sameScope(f, source))
    .flatMap((f) => {
      const count = matches(f, f.head);
      return count
        ? [
            {
              id: f.id,
              name: current(f).name,
              revision: f.head,
              count,
              direct: current(f).nodes.some((n) => n.kind === "flow" && n.flowId === source.id),
            },
          ]
        : [];
    });
}

export function createFlowComposition(
  root: string,
  groups: ReturnType<typeof createDiscoveryUrlGroups>,
  manual: ReturnType<typeof createManualDiscoveryFlowStore>,
  journeys: ReturnType<typeof createTwoPageDiscovery>,
  suiteOrigin: (id: string) => Promise<string | undefined>,
  membership?: (groupId:string, suiteId:string | null) => Promise<{retired:boolean; excluded:string[]}>,
  contextPages?: (suiteId:string) => Promise<{urls:string[]; groups:string[]}>,
) {
  const file = join(root, "flow-compositions.json");
  let busy = false;
  async function read(): Promise<Graph> {
    try {
      if ((await lstat(file)).size > 4_000_000) throw Error();
      return validateComposition(JSON.parse(await readFile(file, "utf8")));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, revision: 0, flows: [] };
      throw conflict("The saved component catalogue could not be read.");
    }
  }
  async function pages(s: z.infer<typeof scope>, existingGraph?:Graph) {
    const selected = pageCatalogues(s);
    const extra = s.contextId && contextPages ? (await contextPages(s.contextId)).urls : [];
    // An explicit owner may differ from the suite holding the source pages.
    // Include only the dependencies of its current flows, never other flows
    // that happen to be stored on those pages.
    if (s.contextId && contextPages) {
      const graph = existingGraph ?? await read();
      for (const f of graph.flows) if (f.suiteId === s.contextId) {
        for (const leaf of expand(graph.flows,f)) {
          extra.push(leaf.url);
          if (leaf.original) extra.push(leaf.original.url);
          if (leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl) extra.push(leaf.step.targetSourceUrl);
        }
      }
    }
    if (selected) {
      if (s.contextId && !contextPages) throw invalid("Select an active suite.");
      return new Set([...selected,...extra]);
    }
    const g = (await groups.list({})).groups.find((x) => x.id === s.groupId);
    if (!g) throw invalid("Select existing suite pages.");
    if (s.suiteId && !(await suiteOrigin(s.suiteId))) throw invalid("Select an existing suite.");
    return new Set([...g.pages.map((p) => p.url),...extra]);
  }
  function existing(g: Graph, s: z.infer<typeof pick>) {
    if (s.expectedRevision !== g.revision) throw conflict("Flows changed. Reload the suite before continuing.");
    const f = g.flows.find((x) => x.id === s.id && sameScope(x, s));
    if (!f) throw invalid("Flow unavailable in this suite scope.");
    return f;
  }
  async function change(input: unknown, provenance: Pick<Flow, "source" | "reusedFrom"> = {}, pendingReview = false) {
    const s = edit.parse(input);
    if (busy) throw conflict("Another flow edit is in progress.");
    busy = true;
    try {
      const g = await read(),
        allowed = await pages(s,g);
      if (g.revision !== s.expectedRevision) throw conflict("Flows changed. Reload the suite before saving.");
      const source = s.id ? existing(g, { ...s, id: s.id }) : undefined;
      if (s.groupId && membership) {
        const placement = await membership(s.groupId, s.suiteId);
        const original = new Set(source ? expand(g.flows, source).flatMap(leaf =>
          [leaf.url, leaf.step && "targetSourceUrl" in leaf.step ? leaf.step.targetSourceUrl : undefined]) : []);
        if (placement.retired && !source) throw invalid("Choose an active suite to start a new flow.");
        for (const url of allowed) if (!original.has(url) && (placement.retired || placement.excluded.includes(url))) allowed.delete(url);
      }
      const variant = s.mode === "variant";
      if (
        g.flows.some(
          (f) =>
            sameScope(s, f) &&
            (variant || f.id !== source?.id) &&
            current(f).name.toLowerCase() === s.name.toLowerCase(),
        )
      )
        throw conflict("Choose a unique flow name.");
      const affected = source && !variant ? impact(g.flows, source) : [];
      if (affected.length && s.mode === "save")
        throw conflict("Choose which dependent flows receive this revision.");
      const selected = s.mode === "all" ? affected.map((a) => a.id) : s.selected;
      if (
        (s.mode === "selected" && !selected.length) ||
        selected.some((k) => !affected.some((a) => a.id === k))
      )
        throw invalid("Select an affected flow.");
      const newNodes = s.nodes;
      for (const n of newNodes) if (n.kind === "flow") {
        const child = g.flows.find(x=>x.id === n.flowId);
        if (!child || sameScope(s,child)) continue;
        if (!s.contextId || !contextPages) throw invalid(s.groupId ? "Choose a saved flow from the selected suite pages." : "Choose a saved flow in this composition scope.");
        const context = await contextPages(s.contextId);
        if (!(child.groupId ? child.suiteId ? child.suiteId === s.contextId : context.groups.includes(child.groupId) :
              child.anchorUrl && context.urls.includes(child.anchorUrl)))
          throw invalid("The selected flow no longer belongs to the active suite.");
      }
      const targetPages = new Set(
        newNodes.flatMap((n) =>
          n.kind === "step" && "elementId" in n.step ? [n.step.targetSourceUrl ?? n.url] : [],
        ),
      );
      for (const address of targetPages) {
        if (!allowed.has(address)) throw invalid("A saved control belongs to a page outside the suite page selection.");
        const catalogue = await manual.recall({ url: address });
        for (const n of newNodes) {
          if (n.kind !== "step" || !("elementId" in n.step) || (n.step.targetSourceUrl ?? n.url) !== address)
            continue;
          const step = n.step,
            target = catalogue.elements.find((e) => e.id === step.elementId);
          if (target?.targetIdentity && !n.targetIdentity) n.targetIdentity = target.targetIdentity;
        }
      }
      const next: Version = { name: s.name, nodes: newNodes, arrivalUrl: s.arrivalUrl,
        contextId:s.contextId, ...(pendingReview && {pendingReview:true}), ...(s.anchorUrl && { catalogUrls: [...pageCatalogues(s)!] }) };
      const f: Flow =
        source && !variant
          ? source
          : {
              ...provenance,
              id: randomUUID(),
              groupId: s.groupId,
              suiteId: s.suiteId,
              ...(s.anchorUrl && { anchorUrl: s.anchorUrl }),
              head: 1,
              versions: [],
            };
      if (f !== source) g.flows.push(f);
      f.head = f.versions.push(next);
      const used = expand(g.flows, f, allowed);
      if (s.contextId && s.anchorUrl) next.catalogUrls = [...new Set([s.anchorUrl,...used.flatMap(leaf=>[
        leaf.url,...(leaf.original ? [leaf.original.url] : []),...(leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl ? [leaf.step.targetSourceUrl] : [])
      ])])];
      const memo = new Map<string, number>();
      function adopt(parent: Flow, rev: number): number {
        if (parent.id === f.id) {
          const before = expand(g.flows, { ...f, head: rev }, allowed),
            after = expand(g.flows, f, allowed);
          if (before[0].url !== after[0].url || before.at(-1)!.url !== after.at(-1)!.url)
            throw conflict(
              "This change alters the start or end page of a reused flow. Save a variant and review its insertion.",
            );
          return f.head;
        }
        const key = parent.id + "@" + rev;
        if (memo.has(key)) return memo.get(key)!;
        const v = parent.versions[rev - 1];
        let changed = false;
        const nodes = v.nodes.map((n) => {
          if (n.kind === "step") return n;
          const r = adopt(
            g.flows.find((x) => x.id === n.flowId)!,
            n.revision,
          );
          if (r === n.revision) return n;
          if (n.overrides?.length)
            throw conflict(
              "This insertion has local edits. Keep its revision or reconcile its overrides before updating.",
            );
          changed = true;
          return { ...n, revision: r };
        });
        const result = changed ? parent.versions.push({ ...v, nodes }) : rev;
        memo.set(key, result);
        return result;
      }
      for (const k of selected) {
        const parent = g.flows.find((x) => x.id === k)!;
        const before = expand(g.flows, parent, allowed);
        parent.head = adopt(parent, parent.head);
        const after = expand(g.flows, parent, allowed);
        if (before[0].url !== after[0].url || before.at(-1)!.url !== after.at(-1)!.url)
          throw conflict(
            "The change alters a dependent flow's start or end page. Review that flow separately.",
          );
      }
      g.revision++;
      validateComposition(g);
      const json = JSON.stringify(g);
      if (Buffer.byteLength(json) > 4_000_000) throw conflict("Component storage limit reached.");
      await replaceDiscoveryJSON(file, json);
      return { id: f.id, revision: g.revision };
    } finally {
      busy = false;
    }
  }
  const replayInput = scope.extend({
    nodes:version.shape.nodes, expectedRevision:z.number().int().nonnegative().optional(),
    destination:page.optional(), confirmed:z.literal(true), windowMs:z.number().int().min(1000).max(15000),
  });
  // The stamp includes authored order, overrides, revision pins and every
  // catalogue used by the prefix. A subsequent edit invalidates its suffix.
  async function stamp(graph:Graph, root:Flow, index:number, destination:string) {
    const prefix = current(root).nodes.slice(0,index+1).map((node,i)=>({
      ...node, ...(i===index && {transition:undefined}), targetIdentity:undefined,
    }));
    const partial = {...root, head:1,versions:[{...current(root),arrivalUrl:undefined,nodes:prefix}]};
    const leaves = expand(graph.flows,partial);
    const urls = new Set(leaves.flatMap(l=>[l.url,...(l.original?[l.original.url]:[]),
      ...(l.step && "targetSourceUrl" in l.step && l.step.targetSourceUrl?[l.step.targetSourceUrl]:[])]));
    const revisions = await Promise.all([...urls].map(async url=>[url,(await manual.recall({url})).elementRevision]));
    return createHash("sha256").update(JSON.stringify([prefix,destination,revisions])).digest("hex");
  }
  async function checkReviews(graph:Graph, f:Flow, seen=new Set<string>()) {
    const key = f.id+":"+f.head;
    if (seen.has(key)) return;
    seen.add(key);
    for (const [index,n] of current(f).nodes.entries()) {
      if (n.transition && n.transition.stamp !== await stamp(graph,f,index,n.transition.url))
        throw conflict("The preceding steps or controls changed. Configure transition again before running this flow.");
      if (n.kind === "flow") {
        const child = {...graph.flows.find(x=>x.id===n.flowId)!,head:n.revision};
        if (n.overrides?.length) {
          const leaves = expand(graph.flows,child);
          const changed = new Set(n.overrides.map(o=>stableId([child.id,...o.key.split("/")])));
          let edited = false;
          for (const leaf of leaves) {
            if (leaf.step && changed.has(leaf.step.id)) edited = true;
            if (edited && (leaf.reviewed || leaf.verifiedJourney))
              throw conflict("A local edit affects a reviewed transition. Save and review a variant before inserting it.");
          }
        }
        await checkReviews(graph,child,seen);
      }
    }
  }

  // Verification may resolve an implicit same-site transition. Retain only a
  // digest of the exact expanded input in memory. A failure revokes that proof.
  const verified = new Map<string,string>();
  const executionKey = (pages:ResolvedManualFlow[]) => createHash("sha256").update(JSON.stringify(pages)).digest("hex");
  function noteVerification(pages:ResolvedManualFlow[], passed:boolean) {
    const key = pages[0].flowId;
    verified.delete(key);
    if (passed) verified.set(key,executionKey(pages));
  }
  async function resolve(input: unknown, approval = false) {
    const s = pick.parse(input),
      g = await read(),
      f = existing(g, s);
    const version = current(f);
    const stored = { ...s, contextId:version.contextId, catalogUrls:version.catalogUrls };
    // A page composition already pins its exact dependencies. It can be
    // retrieved even if its original organisational context was retired.
    return resolveVersion(g, f, pageCatalogues(stored) ?? await pages(stored,g), approval);
  }
  async function resolveVersion(g:Graph, f:Flow, allowed:Set<string>, approval:boolean, replay=false) {
    const leaves = expand(g.flows, f, allowed);
    if (f.anchorUrl && leaves[0]?.url !== f.anchorUrl) throw invalid("The first flow requires another page. Insert a reviewed bridge or use a shared binding.");
    if (leaves.some(l=>l.pending))
      throw conflict("A source journey is pending or stale. Review it in Flows, save it and insert its current revision.");
    await checkReviews(g,f);
    for (const leaf of leaves) if (leaf.original) {
      const origin = await manual.recall({url:leaf.original.url}), local = await manual.recall({url:leaf.url});
      const original = origin.elements.find(e=>e.id === leaf.original!.id);
      const step = leaf.step;
      const target = step && "elementId" in step && local.elements.find(e=>e.id === step.elementId);
      if (!original || original.targetIdentity !== leaf.original.identity || !target ||
          target.targetIdentity !== leaf.targetIdentity || target.type !== original.type ||
          target.sharedFrom?.sourceUrl !== leaf.original.url || target.sharedFrom.elementId !== original.id ||
          target.sharedFrom.sourceRevision !== origin.elementRevision)
        throw conflict("Shared binding changed or is missing. Review the control on this page and insert it again.");
    }
    const segments: { url: string; steps: OrdinaryStep[] }[] = [];
    for (const leaf of leaves) {
      if (segments.at(-1)?.url !== leaf.url) segments.push({ url: leaf.url, steps: [] });
      if (leaf.step) segments.at(-1)!.steps.push(leaf.step);
    }
    await journeys.authorise?.(segments.map(segment=>segment.url));
    if (segments.some((s,i)=>i < segments.length-1 && !s.steps.length))
      throw invalid("A switch needs an interaction on the reached page before another transition.");
    const identities = new Map(
      leaves.flatMap((l) => (l.step && l.targetIdentity ? [[l.step.id, l.targetIdentity] as const] : [])),
    );
    const paths = new Map(leaves.flatMap((l) => (l.step ? [[l.step.id, l.path] as const] : [])));
    const resolved: ResolvedManualFlow[] = [];
    for (const segment of segments) {
      const catalog = await manual.recall({ url: segment.url });
      const page = await manual.prepareDestination({
        ...segment,
        name: current(f).name,
        id: f.id,
        expectedElementRevision: catalog.elementRevision,
      });
      for (const item of page.steps) {
        if (
          "element" in item &&
          identities.has(item.step.id) &&
          identities.get(item.step.id) !== componentTargetIdentity(item.element)
        )
          throw conflict(
            "A saved target changed since this flow revision. Review the element before verification.",
          );
      }
      resolved.push({
        ...page,
        flowRevision: f.head,
        steps: page.steps.map((item) => ({ ...item, componentPath: paths.get(item.step.id) })),
      });
    }
    if (!replay) requireExternalBoundaries(resolved);
    const [flow, ...continuation] = resolved;
    if (continuation.length && !validJourneySnapshot(flow, continuation))
      throw invalid("A page change needs a reviewed link or button before the first step on the next page.");
    for (const [i, next] of continuation.entries()) {
      const from = resolved[i], click = from.steps.at(-1)!;
      const leaf = leaves.find(l=>l.step?.id === click.step.id)!;
      if (leaf.reviewed || leaf.verifiedJourney) continue;
      const link = "element" in click && click.element.linkDestinationFingerprint;
      const exact = link && link === createHash("sha256").update(next.url).digest("hex");
      if ((!replay && new URL(from.url).origin !== new URL(next.url).origin) ||
          (approval && !exact && verified.get(f.id) !== executionKey(resolved)))
        throw conflict("Unverified transition to " + next.url + ". Configure transition on the departing click first.");
    }
    return { flow, continuation, groupId:f.groupId, suiteId:f.suiteId, paths: Object.fromEntries(paths) };
  }
  async function pageFlowVersion(url: string, source: { id: string; name: string; steps: OrdinaryStep[] }) {
    const stored = await journeys.recallDraft({ url, id: source.id });
    const journey = stored.draft;
    const visits = journey && !journey.suspended ? [...(journey.preceding ?? []), journey] : [];
    const nodes: Extract<Node, { kind: "step" }>[] = [
      ...source.steps.map(step => ({ kind: "step" as const, url, step })),
      ...visits.flatMap(visit => visit.steps.map(step => ({ kind: "step" as const, url: visit.destination, step }))),
    ];
    const end = visits.at(-1);
    return {
      version: { name: source.name, nodes, arrivalUrl: end && !end.steps.length ? end.destination : undefined },
      visitedPages: visits.map(visit => visit.destination),
      journeyRevision: stored.revision,
      pendingReview: !!visits.length && (!!journey?.needsReview ||
        journey?.entry.expectedRevision !== (await manual.recall({url})).revision ||
        journey?.entry.expectedElementRevision !== (await manual.recall({url})).elementRevision ||
        (await Promise.all(visits.map(async v=>(await manual.recall({url:v.destination})).elementRevision !== v.destinationRevision))).some(Boolean)),
    };
  }

  function compatiblePageFlow(candidate: Awaited<ReturnType<typeof pageFlowVersion>>, urls: Set<string>) {
    return candidate.version.nodes.length <= limit && candidate.visitedPages.every(url => urls.has(url)) &&
      candidate.version.nodes.every(leaf => usesMemberPage(leaf, urls));
  }

  async function pageInventory(url: string, includeSuiteFlows = false) {
    const g = await read();
    const sources = g.flows.filter(f => f.source?.url === url);
    const groupsWithSources = includeSuiteFlows || sources.some(f => f.groupId) ? (await groups.list({})).groups : [];
    return {
      suiteFlows: includeSuiteFlows ? g.flows.filter(f => f.groupId && !f.source && !f.reusedFrom &&
        groupsWithSources.some(group => group.id === f.groupId && group.pages.some(p => p.url === url)) &&
        expand(g.flows, f)[0]?.url === url).map(f => ({
          id: f.id, groupId: f.groupId, suiteId: f.suiteId, name: current(f).name,
        })) : [],
      bindings: sources.filter(f =>
        f.anchorUrl === url || groupsWithSources.some(group => group.id === f.groupId && group.pages.some(p => p.url === url)),
      ).map(f => ({
        sourceId: f.source!.id, id: f.id, groupId: f.groupId, suiteId: f.suiteId, anchorUrl: f.anchorUrl,
        catalogUrls: current(f).catalogUrls, name: current(f).name,
      })),
      pageCompositions: g.flows.filter(f => f.anchorUrl === url && !f.source && !f.reusedFrom).map(f => ({
        id: f.id, name: current(f).name, anchorUrl: url, catalogUrls: current(f).catalogUrls,
      })),
    };
  }

  async function reviewPrefix(input:unknown, signal:AbortSignal) {
    const s = replayInput.extend({scanId:id.optional(),selected:z.unknown().optional(),proof:pin.optional()}).parse(input);
    const g = await read();
    if (s.expectedRevision !== undefined && s.expectedRevision !== g.revision) throw conflict("Flow revisions changed. Reload first.");
    const root:Flow = {id:randomUUID(),groupId:s.groupId,suiteId:s.suiteId,head:1,
      versions:[{nodes:s.nodes,name:"Transition review",contextId:s.contextId}]};
    const allowed = await pages(s,g);
    const destination = s.destination;
    if (destination && !allowed.has(destination)) throw invalid("Add the exact destination to the suite or the page selection first.");
    const {flow,continuation} = await resolveVersion(g,root,allowed,false,true);
    const sequence = [flow,...continuation];
    if (!destination) {
      if (s.scanId || s.selected || s.proof) throw invalid("Review an exact destination before confirming.");
      return journeys.probePrefix(sequence,signal);
    }
    await journeys.authorise([...sequence.map(p=>p.url),destination]);
    const readStamp = () => stamp(g,root,s.nodes.length-1,destination);
    const proof = await readStamp();
    const target = await manual.recall({url:destination});
    const key = createHash("sha256").update(JSON.stringify([proof,target.elementRevision,s.expectedRevision])).digest("hex");
    const fresh = async () => {
      signal.throwIfAborted();
      if ((s.expectedRevision !== undefined && (await read()).revision !== s.expectedRevision))
        throw conflict("Saved flows changed. Replay the prefix again.");
      await journeys.authorise([...sequence.map(p=>p.url),destination]);
    };
    if (s.scanId) {
      if (proof !== s.proof) throw conflict("The prefix changed. Review the transition again.");
      await fresh();
      await journeys.finishPrefix(destination,key,s.scanId,target.elementRevision,s.selected,fresh);
      return {stamp:await readStamp(),url:destination};
    }
    const result = await journeys.observePrefix(sequence,destination,key,s.windowMs,signal);
    await fresh();
    if (proof !== await readStamp() || target.elementRevision !== (await manual.recall({url:destination})).elementRevision)
      throw conflict("A saved page changed during replay. Review the transition again.");
    return {...result,proof,saved:target.elements.map(e=>({name:e.name,type:e.type}))};
  }

  return {
    reviewPrefix, noteVerification,
    async inventory() {
      const graph = await read();
      return { revision:graph.revision, flows:graph.flows.map(f => ({
        id:f.id, groupId:f.groupId, suiteId:f.suiteId, urls:expand(graph.flows, f).flatMap(leaf =>
          leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl ? [leaf.url,leaf.step.targetSourceUrl] : [leaf.url]),
      })) };
    },
    async library() {
      const graph = await read();
      return graph.flows.filter(flow => flow.groupId).map(flow => ({
        id:flow.id, name:current(flow).name, groupId:flow.groupId, suiteId:flow.suiteId
      }));
    },
    async suiteChoices(suiteId: string, assignments: { groupId: string; suiteId: string; excluded?:string[] }[]) {
      const [graph, catalogue] = await Promise.all([read(), groups.list({})]);
      const owners = new Map(assignments.map(link => [link.groupId, link.suiteId]));
      const members = new Map(catalogue.groups.map(group => {
        const excluded = new Set(assignments.find(a => a.groupId === group.id)?.excluded);
        return [group.id, new Set(group.pages.filter(page => !excluded.has(page.url)).map(page => page.url))];
      }));
      const urls = new Set(catalogue.groups.filter(group => owners.get(group.id) === suiteId)
        .flatMap(group => [...members.get(group.id)!]));
      // Only a choice actually offered here can stand in for its ordinary
      // source. Another suite's binding must not hide a shared page asset.
      const boundSources = new Set<string>();
      const insertionCopies = new Map<string, string>();
      const flows = graph.flows.flatMap(flow => {
        if (!flow.groupId) return [];
        const pages = flow.versions[flow.head-1].contextId === suiteId ? urls : members.get(flow.groupId);
        if (!pages || (flow.suiteId ?? owners.get(flow.groupId)) !== suiteId) return [];
        const leaves = expand(graph.flows, flow);
        if (!leaves.length || !leaves.every(leaf => usesMemberPage(leaf, pages))) return [];
        if (flow.source && pages.has(flow.source.url))
          boundSources.add(JSON.stringify([flow.source.url, flow.source.id]));
        if (flow.reusedFrom && flow.head === 1)
          insertionCopies.set(flow.id, JSON.stringify([flow.reusedFrom.url, flow.reusedFrom.id]));
        return [{ id: flow.id, name: current(flow).name, url: leaves[0].url,
          stepCount: leaves.filter(leaf => leaf.step).length,
          pageCount: leaves.filter((leaf, index) => !index || leaf.url !== leaves[index - 1].url).length,
          component: { groupId: flow.groupId, suiteId: flow.suiteId, id: flow.id, expectedRevision: graph.revision } }];
      });
      return { urls: [...urls], flows, boundSources, insertionCopies };
    },
    async pageBindings(url: string) {
      return (await pageInventory(url)).bindings;
    },
    pageInventory,
    change,
    resolve,
    async reuse(input: unknown) {
      const s = pick.merge(reusedPageSource).strict().parse(input);
      const allowed = await pages(s);
      if (!allowed.has(s.url)) throw invalid("Choose a page in this suite.");
      const [g, catalogue] = await Promise.all([read(), manual.recall({ url: s.url })]);
      if (g.revision !== s.expectedRevision) throw conflict("Suite flows changed. Reload first.");
      if (catalogue.revision !== s.pageRevision || catalogue.elementRevision !== s.elementRevision)
        throw conflict("The saved page flow or its controls changed. Reopen Add Flow before inserting it.");
      const source = catalogue.flows.find(f => f.id === s.id);
      if (!source || "account" in source) throw invalid("Choose an ordinary saved flow.");
      const candidate = await pageFlowVersion(s.url, source);
      if (candidate.journeyRevision !== s.journeyRevision)
        throw conflict("The saved journey changed. Reopen Add Flow before inserting it.");
      if (!compatiblePageFlow(candidate, allowed))
        throw invalid("This flow uses a page outside the selected suite pages.");
      const inScope = g.flows.filter(flow => sameScope(flow, s));
      const provenance = { url: s.url, id: s.id, pageRevision: s.pageRevision,
        elementRevision: s.elementRevision, journeyRevision: s.journeyRevision };
      const already = inScope.find(flow => isCurrentPageCopy(flow, provenance));
      if (already) return { id: already.id, revision: g.revision, componentRevision: 1 };
      const urls = new Set(candidate.version.nodes.flatMap(({ url, step }) =>
        "elementId" in step ? [step.targetSourceUrl ?? url] : []));
      const catalogues = new Map(await Promise.all([...urls].map(async url =>
        [url, url === s.url ? catalogue : await manual.recall({ url })] as const)));
      for (const node of candidate.version.nodes) {
        const { step, url } = node;
        if (!("elementId" in step)) continue;
        const target = catalogues.get(step.targetSourceUrl ?? url)?.elements.find(element => element.id === step.elementId);
        if (!target || !target.actions.some(action => action.id === step.action))
          throw conflict("Review the saved controls for this page flow before inserting it.");
        node.targetIdentity = target.targetIdentity;
      }
      const result = await change({
        groupId: s.groupId, suiteId: s.suiteId, expectedRevision: g.revision,
        anchorUrl: s.anchorUrl, catalogUrls: s.catalogUrls,
        contextId:s.contextId, ...candidate.version, name: availableName(inScope, source.name), mode: "save",
      }, { reusedFrom: provenance }, candidate.pendingReview);
      return { ...result, componentRevision: 1 };
    },
    async bind(input: unknown) {
      const s = pick.extend({
        url: page,
        expectedPageRevision: z.number().int().nonnegative().optional(),
        expectedJourneyRevision: z.number().int().nonnegative().optional(),
        draft: version.optional(),
      }).strict().parse(input);
      if (s.draft && (s.expectedPageRevision === undefined || s.expectedJourneyRevision === undefined))
        throw invalid("Reload the source page flow and its reviewed journey before saving.");
      const allowed = await pages(s);
      if (!allowed.has(s.url)) throw invalid("Choose a page in this suite.");
      const g = await read();
      if (g.revision !== s.expectedRevision) throw conflict("Suite flows changed. Reload first.");
      const bound = g.flows.find((f) => f.source?.url === s.url && f.source.id === s.id && sameScope(s, f));
      if (bound && s.draft) throw conflict("This page flow already has a shared revision. Reopen it before editing.");
      if (bound) return { id: bound.id, revision: g.revision };
      if (g.flows.some((f) => f.source?.url === s.url && f.source.id === s.id))
        throw invalid("This page flow already belongs to another suite scope.");
      const catalogue = await manual.recall({ url: s.url });
      if (s.expectedPageRevision !== undefined && catalogue.revision !== s.expectedPageRevision)
        throw conflict("The saved page flow changed. Reload it before adding a subset.");
      const source = catalogue.flows.find((f) => f.id === s.id);
      if (!source || "account" in source) throw invalid("Choose an ordinary saved flow.");
      const candidate = await pageFlowVersion(s.url, source);
      if (s.expectedJourneyRevision !== undefined && s.expectedJourneyRevision !== candidate.journeyRevision)
        throw conflict("The reviewed journey changed. Reload it before saving.");
      return change(
        {
          groupId: s.groupId,
          suiteId: s.suiteId,
          expectedRevision: g.revision,
          anchorUrl: s.anchorUrl, catalogUrls: s.catalogUrls,
          contextId:s.contextId, ...candidate.version,
          ...(s.draft && {name:s.draft.name, nodes:s.draft.nodes, arrivalUrl:s.draft.arrivalUrl}),
          mode: "save",
        },
        { source: { url: s.url, id: s.id } }, candidate.pendingReview,
      );
    },
    async list(input: unknown) {
      const s = scope.parse(input),
        g = await read(),
        urls = await pages(s,g);
      const catalogs = await Promise.all([...urls].map((url) => manual.recall({ url })));
      // A page-scoped insertion may retrieve additional exact dependencies.
      function insertionPages(required: string[]) {
        const missing = [...new Set(required.filter(url => !urls.has(url)))];
        if (!missing.length) return [];
        if (!s.anchorUrl || urls.size + missing.length > limit ||
          missing.some(url => !safeTransitionAddress(s.anchorUrl!,url))) return;
        return missing;
      }
      function leafPages(leaves: { url: string; step?: OrdinaryStep }[]) {
        return leaves.flatMap(({ url, step }) =>
          step && "targetSourceUrl" in step && step.targetSourceUrl ? [url, step.targetSourceUrl] : [url]);
      }
      const context = s.contextId && contextPages ? await contextPages(s.contextId) : undefined;
      const ordinaryUrls = new Set([...(context?.urls ?? []), ...(pageCatalogues(s) ?? []),
        ...(!s.groupId ? [] : (await groups.list({})).groups.find(group=>group.id===s.groupId)?.pages.map(p=>p.url) ?? [])]);
      const relevant = new Set(g.flows.filter(f => sameScope(f,s) || context && (f.groupId ?
        f.suiteId ? f.suiteId === s.contextId : context.groups.includes(f.groupId) :
        !!f.anchorUrl && context.urls.includes(f.anchorUrl))).map(f=>f.id));
      // Include pinned children for rendering even if their original suite is no longer active.
      const visible = new Set(relevant);
      for (const id of visible) for (const v of g.flows.find(f=>f.id===id)!.versions)
        for (const n of v.nodes) if (n.kind==="flow") visible.add(n.flowId);
      const flows = g.flows.filter(f => visible.has(f.id)).map(f => {
        const requiredPages = insertionPages(leafPages(expand(g.flows, f)));
        return { ...f, referenceOnly:!relevant.has(f.id), foreign:!sameScope(f,s), eligible: requiredPages?.length === 0, requiredPages, affected: impact(g.flows, f) };
      });
      const linked = flows.filter(flow => !flow.referenceOnly && flow.requiredPages !== undefined);
      return {
        revision: g.revision,
        catalogues: await Promise.all(catalogs.map(async (c) => ({
          ...c,
          flows: (await Promise.all(c.flows.map(async (f) => {
            if (!ordinaryUrls.has(c.url) || "account" in f || linked.some(flow => samePageSource(flow.source, c.url, f.id))) return;
            const candidate = await pageFlowVersion(c.url, f);
            const { journeyRevision } = candidate;
            const requiredPages = insertionPages([...candidate.visitedPages, ...leafPages(candidate.version.nodes)]);
            if (candidate.version.nodes.length > limit || !requiredPages) return;
            return { ...f, journeyRevision, requiredPages, pendingReview:candidate.pendingReview, arrivalUrl:candidate.version.arrivalUrl, nodes:candidate.version.nodes };
          }))).flatMap(f => f ? [f] : []),
          elements: c.elements.map((e) => ({
            ...e,
            linkDestination: e.linkDestinationFingerprint
              ? [...urls].find(
                  (url) => createHash("sha256").update(url).digest("hex") === e.linkDestinationFingerprint,
                )
              : undefined,
          })),
        }))),
        flows,
      };
    },
  };
}
