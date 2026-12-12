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
  .object({ name, arrivalUrl: page.optional(), nodes: z.array(node).min(1).max(limit) })
  .strict();
const record = z
  .object({
    id,
    groupId: id,
    suiteId: id.nullable(),
    source: z.object({ url: page, id }).strict().optional(),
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
const scope = z.object({ groupId: id, suiteId: id.nullable().default(null) }).strict();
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
  a.groupId === b.groupId && a.suiteId === b.suiteId;

function usesMemberPage(leaf: { url: string; step?: OrdinaryStep }, pages: Set<string>) {
  return pages.has(leaf.url) &&
    !(leaf.step && "targetSourceUrl" in leaf.step && leaf.step.targetSourceUrl && !pages.has(leaf.step.targetSourceUrl));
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
        if (!child) throw invalid("Choose a saved flow from the selected URL Group and suite.");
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
    for (let i = 1; i <= f.versions.length; i++) expand(graph.flows, { ...f, head: i });
  }
  const names = new Set<string>();
  for (const f of graph.flows) {
    const key = JSON.stringify([f.groupId, f.suiteId, current(f).name.toLowerCase()]);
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
  async function change(input: unknown, binding?: { url: string; id: string }) {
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
      const next: Version = { name: s.name, nodes: newNodes, arrivalUrl: s.arrivalUrl };
      const f: Flow =
        source && !variant
          ? source
          : {
              ...(binding && { source: binding }),
              id: randomUUID(),
              groupId: s.groupId,
              suiteId: s.suiteId,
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
    const leaves = expand(g.flows, f, await pages(s));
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
  return {
    async suiteChoices(suiteId: string, assignments: { groupId: string; suiteId: string }[]) {
      const [graph, catalogue] = await Promise.all([read(), groups.list({})]);
      const owners = new Map(assignments.map(link => [link.groupId, link.suiteId]));
      const members = new Map(catalogue.groups.map(group => [group.id, new Set(group.pages.map(page => page.url))]));
      const urls = new Set(catalogue.groups.filter(group => owners.get(group.id) === suiteId)
        .flatMap(group => group.pages.map(page => page.url)));
      const flows = graph.flows.flatMap(flow => {
        const pages = members.get(flow.groupId);
        if (!pages || (flow.suiteId ?? owners.get(flow.groupId)) !== suiteId) return [];
        const leaves = expand(graph.flows, flow);
        if (!leaves.length || !leaves.every(leaf => usesMemberPage(leaf, pages))) return [];
        return [{ id: flow.id, name: current(flow).name, url: leaves[0].url,
          stepCount: leaves.filter(leaf => leaf.step).length,
          pageCount: leaves.filter((leaf, index) => !index || leaf.url !== leaves[index - 1].url).length,
          component: { groupId: flow.groupId, suiteId: flow.suiteId, id: flow.id, expectedRevision: graph.revision } }];
      });
      const boundSources = new Set(graph.flows.filter(flow => flow.source && members.get(flow.groupId)?.has(flow.source.url))
        .map(flow => JSON.stringify([flow.source!.url, flow.source!.id])));
      return { urls: [...urls], flows, boundSources };
    },
    async pageBindings(url: string) {
      const g = await read();
      if (!g.flows.some((f) => f.source?.url === url)) return [];
      const live = await groups.list({});
      return g.flows
        .filter(
          (f) =>
            f.source?.url === url &&
            live.groups.some((group) => group.id === f.groupId && group.pages.some((p) => p.url === url)),
        )
        .map((f) => ({
          sourceId: f.source!.id,
          id: f.id,
          groupId: f.groupId,
          suiteId: f.suiteId,
          name: current(f).name,
        }));
    },
    change,
    resolve,
    async bind(input: unknown) {
      const s = pick.extend({ url: page }).strict().parse(input);
      const allowed = await pages(s);
      if (!allowed.has(s.url)) throw invalid("Choose a page in this URL Group.");
      const g = await read();
      if (g.revision !== s.expectedRevision) throw conflict("Group flows changed. Reload first.");
      const bound = g.flows.find((f) => f.source?.url === s.url && f.source.id === s.id && sameScope(s, f));
      if (bound) return { id: bound.id, revision: g.revision };
      if (g.flows.some((f) => f.source?.url === s.url && f.source.id === s.id))
        throw invalid("This page flow already belongs to another group or suite.");
      const source = (await manual.recall({ url: s.url })).flows.find((f) => f.id === s.id);
      if (!source || "account" in source) throw invalid("Choose an ordinary saved flow.");
      const journey = (await journeys.recallDraft({ url: s.url, id: s.id })).draft;
      const nodes: Node[] = source.steps.map((step) => ({ kind: "step", url: s.url, step }));
      if (journey && !journey.suspended) {
        for (const visit of [...(journey.preceding ?? []), journey]) {
          nodes.push(...visit.steps.map((step) => ({ kind: "step" as const, url: visit.destination, step })));
        }
      }
      return change(
        {
          groupId: s.groupId,
          suiteId: s.suiteId,
          expectedRevision: g.revision,
          name: source.name,
          arrivalUrl: journey && !journey.suspended && !journey.steps.length ? journey.destination : undefined,
          nodes,
          mode: "save",
        },
        { url: s.url, id: s.id },
      );
    },
    async list(input: unknown) {
      const s = scope.parse(input),
        urls = await pages(s),
        g = await read();
      const catalogs = await Promise.all([...urls].map((url) => manual.recall({ url })));
      return {
        revision: g.revision,
        catalogues: catalogs.map((c) => ({
          ...c,
          flows: c.flows.filter((t) => !g.flows.some((f) => f.source?.url === c.url && f.source.id === t.id)),
          elements: c.elements.map((e) => ({
            ...e,
            linkDestination: e.linkDestinationFingerprint
              ? [...urls].find(
                  (url) => createHash("sha256").update(url).digest("hex") === e.linkDestinationFingerprint,
                )
              : undefined,
          })),
        })),
        flows: g.flows
          .filter((f) => sameScope(f, s))
          .map((f) => ({
            ...f,
            eligible: expand(g.flows, f).every(leaf => usesMemberPage(leaf, urls)),
            affected: impact(g.flows, f),
          })),
      };
    },
  };
}
