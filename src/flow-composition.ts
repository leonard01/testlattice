import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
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
import { validJourneySnapshot, type createTwoPageDiscovery } from "./two-page-discovery.js";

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
const node = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("step"),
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
  .object({ name, arrivalUrl: page.optional(), nodes: z.array(node).min(1).max(limit), catalogUrls: catalogUrls.optional() })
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
  groupId: id.nullable(), suiteId: id.nullable().default(null), anchorUrl: page.optional(), catalogUrls: catalogUrls.optional(),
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
    if (s.anchorUrl || s.catalogUrls) throw invalid("Choose either a URL Group or page URLs.");
    return;
  }
  if (s.suiteId || !s.anchorUrl) throw invalid("Choose the starting page before adding saved flows.");
  const urls = new Set([s.anchorUrl, ...(s.catalogUrls ?? [])]);
  const origin = new URL(s.anchorUrl).origin;
  if (urls.size > limit || [...urls].some(url => new URL(url).origin !== origin))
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
  const result: { url: string; step?: OrdinaryStep; targetIdentity?: string; path: string[] }[] = [];
  const visited = new Set<string>();
  let count = 0;
  function visit(f: Flow, rev: number, path: string[], names: string[], overrides: Map<string, string>) {
    const v = f.versions[rev - 1];
    if (!v || visited.has(f.id) || ++count > limit * limit || path.length > limit)
      throw invalid("Missing, cyclic or oversized flow reference.");
    visited.add(f.id);
    if (new Set(v.nodes.map(nodeId)).size !== v.nodes.length)
      throw invalid("Repeated step or insertion identity.");
    for (const n of v.nodes) {
      if (n.kind === "flow") {
        const child = flows.find((x) => x.id === n.flowId && sameScope(f, x));
        if (!child) throw invalid(f.groupId ? "Choose a saved flow from the selected URL Group and suite."
          : "Choose a saved flow from the current composition scope.");
        const local = new Map(overrides);
        for (const override of n.overrides ?? []) {
          const key = [...path, n.id, override.key].join("/");
          if (!local.has(key)) local.set(key, override.value);
        }
        visit(child, n.revision, [...path, n.id], [...names, v.name + " · rev " + rev], local);
      } else {
        if (
          allowed &&
          (!allowed.has(n.url) ||
            ("targetSourceUrl" in n.step && n.step.targetSourceUrl && !allowed.has(n.step.targetSourceUrl)))
        )
          throw invalid("A step uses a page outside the selected URL Group.");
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
    }
    if (v.arrivalUrl) {
      if (allowed && !allowed.has(v.arrivalUrl))
        throw invalid("Choose an arrival page in the active URL Group.");
      result.push({ url: v.arrivalUrl, path: [...names, v.name] });
    }
    visited.delete(f.id);
  }
  visit(root, root.head, [root.id], [], new Map());
  return result;
}

export function validateComposition(value: unknown) {
  const graph = compositionSchema.parse(value);
  if (new Set(graph.flows.map((f) => f.id)).size !== graph.flows.length)
    throw invalid("Duplicate flow identity.");
  for (const f of graph.flows) {
    if (!current(f)) throw invalid("Unknown active revision.");
    for (const [index, version] of f.versions.entries()) {
      const urls = pageCatalogues({ ...f, catalogUrls: version.catalogUrls });
      if (urls && !version.catalogUrls?.includes(f.anchorUrl!)) throw invalid("The saved starting page is missing.");
      expand(graph.flows, { ...f, head: index + 1 }, urls);
    }
  }
  const names = new Set<string>();
  for (const f of graph.flows) {
    const key = JSON.stringify([f.groupId, f.suiteId, f.anchorUrl, current(f).name.toLowerCase()]);
    if (names.has(key)) throw invalid("Duplicate flow name in the group and suite.");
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
  async function pages(s: z.infer<typeof scope>) {
    const selected = pageCatalogues(s);
    if (selected) return selected;
    const g = (await groups.list({})).groups.find((x) => x.id === s.groupId);
    if (!g) throw invalid("Select an existing URL Group.");
    if (s.suiteId && (await suiteOrigin(s.suiteId)) !== new URL(g.pages[0].url).origin)
      throw invalid("Choose a suite for this group’s website.");
    return new Set(g.pages.map((p) => p.url));
  }
  function existing(g: Graph, s: z.infer<typeof pick>) {
    if (s.expectedRevision !== g.revision) throw conflict("Flows changed. Reload the group before continuing.");
    const f = g.flows.find((x) => x.id === s.id && sameScope(x, s));
    if (!f) throw invalid("Flow unavailable in this group and suite.");
    return f;
  }
  async function change(input: unknown, provenance: Pick<Flow, "source" | "reusedFrom"> = {}) {
    const s = edit.parse(input);
    if (busy) throw conflict("Another flow edit is in progress.");
    busy = true;
    try {
      const allowed = await pages(s),
        g = await read();
      if (g.revision !== s.expectedRevision) throw conflict("Flows changed. Reload the group before saving.");
      const source = s.id ? existing(g, { ...s, id: s.id }) : undefined;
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
      const targetPages = new Set(
        newNodes.flatMap((n) =>
          n.kind === "step" && "elementId" in n.step ? [n.step.targetSourceUrl ?? n.url] : [],
        ),
      );
      for (const address of targetPages) {
        if (!allowed.has(address)) throw invalid("A saved control belongs to a page outside the URL Group.");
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
        ...(s.anchorUrl && { catalogUrls: [...allowed] }) };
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
      expand(g.flows, f, allowed);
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
  async function resolve(input: unknown) {
    const s = pick.parse(input),
      g = await read(),
      f = existing(g, s);
    const leaves = expand(g.flows, f, await pages({ ...s, catalogUrls: current(f).catalogUrls }));
    const segments: { url: string; steps: OrdinaryStep[] }[] = [];
    for (const leaf of leaves) {
      if (segments.at(-1)?.url !== leaf.url) segments.push({ url: leaf.url, steps: [] });
      if (leaf.step) segments.at(-1)!.steps.push(leaf.step);
    }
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
    const [flow, ...continuation] = resolved;
    if (continuation.length && !validJourneySnapshot(flow, continuation))
      throw invalid("A page change needs a reviewed link or button before the first step on the next page.");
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

  return {
    async suiteChoices(suiteId: string, assignments: { groupId: string; suiteId: string }[]) {
      const [graph, catalogue] = await Promise.all([read(), groups.list({})]);
      const owners = new Map(assignments.map(link => [link.groupId, link.suiteId]));
      const members = new Map(catalogue.groups.map(group => [group.id, new Set(group.pages.map(page => page.url))]));
      const urls = new Set(catalogue.groups.filter(group => owners.get(group.id) === suiteId)
        .flatMap(group => group.pages.map(page => page.url)));
      const flows = graph.flows.flatMap(flow => {
        if (!flow.groupId) return [];
        const pages = members.get(flow.groupId);
        if (!pages || (flow.suiteId ?? owners.get(flow.groupId)) !== suiteId) return [];
        const leaves = expand(graph.flows, flow);
        if (!leaves.length || !leaves.every(leaf => usesMemberPage(leaf, pages))) return [];
        return [{ id: flow.id, name: current(flow).name, url: leaves[0].url,
          stepCount: leaves.filter(leaf => leaf.step).length,
          pageCount: leaves.filter((leaf, index) => !index || leaf.url !== leaves[index - 1].url).length,
          component: { groupId: flow.groupId, suiteId: flow.suiteId, id: flow.id, expectedRevision: graph.revision } }];
      });
      const boundSources = new Set(graph.flows.filter(flow => flow.source && flow.groupId && members.get(flow.groupId)?.has(flow.source.url))
        .map(flow => JSON.stringify([flow.source!.url, flow.source!.id])));
      return { urls: [...urls], flows, boundSources };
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
      if (!allowed.has(s.url)) throw invalid("Choose a page in this URL Group.");
      const [g, catalogue] = await Promise.all([read(), manual.recall({ url: s.url })]);
      if (g.revision !== s.expectedRevision) throw conflict("Group flows changed. Reload first.");
      if (catalogue.revision !== s.pageRevision || catalogue.elementRevision !== s.elementRevision)
        throw conflict("The saved page flow or its controls changed. Reopen Add Flow before inserting it.");
      const source = catalogue.flows.find(f => f.id === s.id);
      if (!source || "account" in source) throw invalid("Choose an ordinary saved flow.");
      const candidate = await pageFlowVersion(s.url, source);
      if (candidate.journeyRevision !== s.journeyRevision)
        throw conflict("The saved journey changed. Reopen Add Flow before inserting it.");
      if (!compatiblePageFlow(candidate, allowed))
        throw invalid("This flow uses a page outside the selected URL Group.");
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
        ...candidate.version, name: availableName(inScope, source.name), mode: "save",
      }, { reusedFrom: provenance });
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
      if (!allowed.has(s.url)) throw invalid("Choose a page in this URL Group.");
      const g = await read();
      if (g.revision !== s.expectedRevision) throw conflict("Group flows changed. Reload first.");
      const bound = g.flows.find((f) => f.source?.url === s.url && f.source.id === s.id && sameScope(s, f));
      if (bound && s.draft) throw conflict("This page flow already has a shared revision. Reopen it before editing.");
      if (bound) return { id: bound.id, revision: g.revision };
      if (g.flows.some((f) => f.source?.url === s.url && f.source.id === s.id))
        throw invalid("This page flow already belongs to another group or suite.");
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
          ...candidate.version,
          ...(s.draft && {name:s.draft.name, nodes:s.draft.nodes, arrivalUrl:s.draft.arrivalUrl}),
          mode: "save",
        },
        { source: { url: s.url, id: s.id } },
      );
    },
    async list(input: unknown) {
      const s = scope.parse(input),
        urls = await pages(s),
        g = await read();
      const catalogs = await Promise.all([...urls].map((url) => manual.recall({ url })));
      // Page-scoped insertion may load the exact same-origin pages used by a saved
      // flow. Named groups still require every page to be an existing member.
      function insertionPages(required: string[]) {
        const missing = [...new Set(required.filter(url => !urls.has(url)))];
        if (!missing.length) return [];
        if (!s.anchorUrl || urls.size + missing.length > limit ||
          missing.some(url => new URL(url).origin !== new URL(s.anchorUrl!).origin)) return;
        return missing;
      }
      function leafPages(leaves: { url: string; step?: OrdinaryStep }[]) {
        return leaves.flatMap(({ url, step }) =>
          step && "targetSourceUrl" in step && step.targetSourceUrl ? [url, step.targetSourceUrl] : [url]);
      }
      const flows = g.flows.filter(f => sameScope(f, s)).map(f => {
        const requiredPages = insertionPages(leafPages(expand(g.flows, f)));
        return { ...f, eligible: requiredPages?.length === 0, requiredPages, affected: impact(g.flows, f) };
      });
      const linked = flows.filter(flow => flow.requiredPages !== undefined);
      return {
        revision: g.revision,
        catalogues: await Promise.all(catalogs.map(async (c) => ({
          ...c,
          flows: (await Promise.all(c.flows.map(async (f) => {
            if ("account" in f || linked.some(flow => samePageSource(flow.source, c.url, f.id))) return;
            const candidate = await pageFlowVersion(c.url, f);
            const { journeyRevision } = candidate;
            const requiredPages = insertionPages([...candidate.visitedPages, ...leafPages(candidate.version.nodes)]);
            if (candidate.version.nodes.length > limit || !requiredPages) return;
            return { ...f, journeyRevision, requiredPages };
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
