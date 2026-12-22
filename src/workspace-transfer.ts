import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, readdir, mkdir, unlink, rename, rm, mkdtemp, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
  elementCollectionSchema,
  canonicalDiscoveryPageURL,
  DiscoveryElementStoreError,
} from "./discovery-element-store.js";
import { manualCollectionSchema } from "./manual-discovery-flow-store.js";
import { journeyDraftFileSchema, journeyPages } from "./two-page-discovery.js";
import { groupCatalogueByteLimit, groupNameKey, urlGroupCatalogueSchema } from "./discovery-url-groups.js";
import { validateCatalogue } from "./test-suite-store.js";
import { validateComposition } from "./flow-composition.js";
import { portableFlowTestSchema, isSavedFlowTest, type createSavedFlowTests } from "./saved-flow-tests.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { draftSchema } from "./draft-storage.js";
import { listSavedFiles, SAVED_NAME } from "./site-storage.js";
import { testDefinitionSchema } from "./schema.js";
import { requireHumanCredentialValues } from "./credential-guard.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const fail = (message: string) => new DiscoveryElementStoreError(400, message);
const conflict = (message: string) => new DiscoveryElementStoreError(409, message);
const maxBytes = 16 * 1024 * 1024;
const entry = z
  .object({
    kind: z.enum(["elements", "flows", "journey", "groups", "suites", "components", "draft", "flowTest"]),
    key: z.string().min(1).max(2100),
    data: z.unknown(),
  })
  .strict();
type Entry = z.infer<typeof entry>;
const bundleSchema = z
  .object({
    format: z.literal("TestLattice"),
    version: z.literal(1),
    entries: z.array(entry).max(4000),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type Bundle = z.infer<typeof bundleSchema>;
const draftId = /^draft-[a-f0-9-]{36}\.json$/;
const digestFile = /^[a-f0-9]{64}\.json$/;
const stableDraftId = (s: string) => {
  const h = hash(s);
  return (
    "draft-" +
    [h.slice(0, 8), h.slice(8, 12), "5" + h.slice(13, 16), "a" + h.slice(17, 20), h.slice(20, 32)].join("-") +
    ".json"
  );
};
const entryId = (e: Entry) => e.kind + "|" + e.key;
function checked(e: Entry) {
  const { kind, key, data } = e;
  switch (kind) {
    case "elements":
    case "flows": {
      const parsed =
        kind === "elements" ? elementCollectionSchema.parse(data) : manualCollectionSchema.parse(data);
      if (parsed.url !== key || canonicalDiscoveryPageURL(key) !== key) throw fail("Invalid page catalogue.");
      if ("flows" in parsed && parsed.flows.some((f) => "account" in f))
        throw fail("Credential flows cannot be transferred.");
      return {
        path: join(kind === "elements" ? "discovery-elements" : "discovery-manual-flows", hash(key) + ".json"),
        data: parsed,
      };
    }
    case "journey": {
      const j = journeyDraftFileSchema.parse(data);
      if (
        !digestFile.test(key) ||
        hash(JSON.stringify([j.draft.entry.url, j.draft.entry.id])) + ".json" !== key
      )
        throw fail("Invalid journey identity.");
      return { path: join("discovery-two-page", key), data: j };
    }
    case "flowTest": {
      const f = portableFlowTestSchema.parse(data);
      if (!SAVED_NAME.test(key) || f.fileId !== key) throw fail("Invalid test identity.");
      return { path: join("imported-flow-tests", key), data: f };
    }
    case "draft": {
      if (!draftId.test(key)) throw fail("Invalid draft identity.");
      const d = draftSchema.parse(data);
      return { path: join("drafts", key), data: portableDraft(d) };
    }
    case "components": {
      if (key !== "workspace") throw fail("Invalid component catalogue.");
      return { path: "flow-compositions.json", data: validateComposition(data) };
    }
    case "suites": {
      if (key !== "workspace") throw fail("Invalid suite catalogue.");
      return { path: "test-suites.json", data: validateCatalogue(data) };
    }
    case "groups": {
      if (key !== "workspace") throw fail("Invalid saved pages catalogue.");
      const g = urlGroupCatalogueSchema.parse(data);
      return {
        path: "discovery-url-groups.json",
        data: {
          ...g,
          groups: g.groups.map((group) => ({
            id:group.id, name:group.name, initialSuiteId:group.initialSuiteId, initialSuiteName:group.initialSuiteName,
            pages: group.pages.map(({ url, label, startingPage }) => ({ url, label, ...(startingPage === false && {startingPage}) })),
          })),
        },
      };
    }
  }
}
function portableDraft(d: z.infer<typeof draftSchema>) {
  const definition = structuredClone(d.definition);
  requireHumanCredentialValues(definition);
  // Free text requirements and diagnostics can contain pasted sign-in details.
  delete definition.sourceInstructions;
  delete definition.workingInstructions;
  return {
    ...d,
    definition,
    approvedStepIds: [],
    sourceApprovedId: undefined,
    sourceInstructions: undefined,
    workingInstructions: "",
  };
}
async function jsonFile(file: string) {
  const st = await lstat(file);
  if (basename(file) === "discovery-url-groups.json" && st.size > groupCatalogueByteLimit)
    throw fail("The saved page catalogue exceeds its 8 MiB storage limit.");
  if (!st.isFile() || st.size > maxBytes) throw fail("Invalid or oversized authoring asset.");
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}
async function optional(file: string) {
  try {
    return await jsonFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
async function files(dir: string, pattern: RegExp) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((f) => f.isFile() && pattern.test(f.name))
      .map((f) => f.name)
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
function pack(entries: Entry[]): Bundle {
  const sorted = entries.sort((a, b) => entryId(a).localeCompare(entryId(b)));
  if (Buffer.byteLength(JSON.stringify(sorted)) > maxBytes - 1024)
    throw fail("The selection exceeds the bundle size limit.");
  return { format: "TestLattice", version: 1, entries: sorted, checksum: hash(JSON.stringify(sorted)) };
}
function unpack(raw: unknown) {
  const b = bundleSchema.parse(raw);
  if (
    hash(JSON.stringify(b.entries)) !== b.checksum ||
    new Set(b.entries.map(entryId)).size !== b.entries.length
  )
    throw fail("The bundle checksum or asset identities are invalid.");
  return b.entries.map((e) => ({ ...e, ...checked(e) }));
}

export function createWorkspaceTransfer(root: string, signed: ReturnType<typeof createSavedFlowTests>) {
  const journal = join(root, ".asset-import-journal.json");
  // Journal entries use validated, app-derived paths. Only remove files created by this transaction.
  const safePath =
    /^(?:(?:discovery-elements|discovery-manual-flows|discovery-two-page)\/[a-f0-9]{64}\.json|drafts\/draft-[a-f0-9-]{36}\.json|imported-flow-tests\/reviewed-\d{13}-[a-f0-9]{8}\.json|(?:discovery-url-groups|flow-compositions|test-suites)\.json)$/;
  async function recover() {
    const data = await optional(journal);
    if (!data) return;
    const rows = z
      .array(
        z
          .object({
            path: z.string().regex(safePath),
            digest: z.string().regex(/^[a-f0-9]{64}$/),
            previous: z.unknown().optional(),
          })
          .strict(),
      )
      .parse(data);
    for (const row of rows) {
      const path = join(root, row.path);
      try {
        const current = await readFile(path, "utf8");
        if (row.previous !== undefined && JSON.stringify(JSON.parse(current)) === JSON.stringify(row.previous))
          continue;
        if (hash(current) !== row.digest)
          throw conflict("An interrupted import has a modified asset. Inspect it before retrying.");
        if (row.previous === undefined) await unlink(path);
        else await replaceDiscoveryJSON(path, JSON.stringify(row.previous) + "\n");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    await unlink(journal);
  }
  async function inventory() {
    const entries: Entry[] = [];
    const put = (kind: Entry["kind"], key: string, data: unknown) => {
      const e = { kind, key, data };
      entries.push({ ...e, data: checked(e).data });
    };
    for (const [kind, dir] of [
      ["elements", "discovery-elements"],
      ["flows", "discovery-manual-flows"],
    ] as const) {
      for (const file of await files(join(root, dir), digestFile)) {
        const raw = await jsonFile(join(root, dir, file));
        if (kind === "flows") {
          const f = manualCollectionSchema.parse(raw);
          put(kind, f.url, { ...f, flows: f.flows.filter((x) => !("account" in x)) });
        } else {
          const c = elementCollectionSchema.parse(raw);
          put(kind, c.url, c);
        }
      }
    }
    for (const [kind, file] of [
      ["suites", "test-suites.json"],
      ["groups", "discovery-url-groups.json"],
      ["components", "flow-compositions.json"],
    ] as const) {
      const data = await optional(join(root, file));
      if (data) put(kind, "workspace", data);
    }
    for (const [kind, dir, re] of [
      ["journey", "discovery-two-page", digestFile],
      ["draft", "drafts", draftId],
      ["flowTest", "imported-flow-tests", SAVED_NAME],
    ] as const)
      for (const file of await files(join(root, dir), re))
        put(kind, file, await jsonFile(join(root, dir, file)));
    const suites = entries.find((e) => e.kind === "suites");
    const memberships = suites ? validateCatalogue(suites.data) : undefined;
    for (const f of await listSavedFiles(root)) {
      const raw = await jsonFile(f.path);
      if (raw && typeof raw === "object" && "kind" in raw && raw.kind === "visual-approved" &&
          "schemaVersion" in raw && raw.schemaVersion === 3) {
        throw fail("Approved dataset iterations stay in their original workspace. Export values from Generators.");
      }
      if (isSavedFlowTest(raw)) {
        put("flowTest", f.id, await signed.read(raw, f.id));
        continue;
      }
      const definition = testDefinitionSchema.parse(raw);
      const baseURL =
        definition.sourceUrl ??
        (definition.steps[0].action.kind === "navigate" ? definition.steps[0].action.url : undefined);
      if (!baseURL) throw fail("An older test requires a base URL before transfer.");
      const suiteId = memberships?.memberships.find((m) => m.testId === f.id)?.suiteId;
      put("draft", stableDraftId(f.id), {
        draftVersion: 1,
        definition,
        baseURL,
        workingInstructions: "",
        approvedStepIds: [],
        updatedAt: new Date(Number(f.id.slice(9, 22))).toISOString(),
        ...(suiteId && { suiteChoice: { id: suiteId, expectedRevision: memberships!.revision } }),
      });
    }
    return entries;
  }

  function options(all: Entry[]) {
    const rows = all.map((e) => ({
      id: entryId(e),
      label:
        e.kind === "draft"
          ? draftSchema.parse(e.data).definition.title
          : e.kind === "flowTest"
            ? portableFlowTestSchema.parse(e.data).title
            : e.key,
      kind: e.kind as string,
    }));
    for (const e of all) {
      if (e.kind === "flows")
        for (const f of manualCollectionSchema.parse(e.data).flows)
          rows.push({ id: "flow:" + f.id + "|" + e.key, label: f.name + " · " + e.key, kind: "flow" });
      if (e.kind === "components")
        for (const f of validateComposition(e.data).flows)
          rows.push({ id: "component:" + f.id, label: f.versions[f.head - 1].name, kind: "component" });
      if (e.kind === "suites")
        for (const suite of validateCatalogue(e.data).suites)
          rows.push({ id: "suite:" + suite.id, label: suite.name + (suite.retired ? " · deleted · " + suite.id.slice(0,8) : suite.origin ? " · " + suite.origin : ""), kind: "suite" });
    }
    return rows;
  }
  function dependencies(all: Entry[], chosen: string[]) {
    const known = new Set(options(all).map((o) => o.id));
    if (chosen.some((k) => !known.has(k))) throw conflict("The selection changed. Refresh before exporting.");
    const entries = new Map(all.map((e) => [entryId(e), e])),
      result = new Map<string, Entry>();
    const groups = new Set<string>(),
      suites = new Set<string>(),
      components = new Set<string>(),
      tests = new Set<string>();
    const visited = new Set<string>();
    const graph = entries.get("components|workspace"),
      groupFile = entries.get("groups|workspace"),
      suiteFile = entries.get("suites|workspace");
    const g = graph && validateComposition(graph.data),
      sc = suiteFile && validateCatalogue(suiteFile.data);
    function add(k: string) {
      if (visited.has(k)) return;
      visited.add(k);
      if (k.startsWith("suite:")) {
        const id = k.slice(6);
        suites.add(id);
        for (const link of sc?.groupAssignments ?? []) {
          if (link.suiteId !== id) continue;
          groups.add(link.groupId);
          const group = groupFile && urlGroupCatalogueSchema.parse(groupFile.data).groups.find(g => g.id === link.groupId);
          for (const p of group?.pages ?? []) add("elements|" + p.url);
          for (const f of g?.flows ?? []) if (f.groupId === link.groupId && !f.suiteId) add("component:" + f.id);
        }
        for (const m of sc?.memberships ?? [])
          if (m.suiteId === id) {
            tests.add(m.testId);
            add("flowTest|" + m.testId);
            add("draft|" + stableDraftId(m.testId));
          }
        for (const e of all)
          if (e.kind === "draft" && draftSchema.parse(e.data).suiteChoice?.id === id) add(entryId(e));
        for (const f of g?.flows ?? []) if (f.suiteId === id) add("component:" + f.id);
        return;
      }
      if (k.startsWith("component:")) {
        const id = k.slice(10),
          f = g?.flows.find((f) => f.id === id);
        if (!f) return;
        components.add(id);
        if (f.groupId) groups.add(f.groupId);
        if (f.anchorUrl) add("elements|" + f.anchorUrl);
        if (f.suiteId) suites.add(f.suiteId);
        for (const v of f.versions) {
          if (v.contextId) suites.add(v.contextId);
          if (v.arrivalUrl) add("elements|" + v.arrivalUrl);
          for (const n of v.nodes) {
            if (n.transition) add("elements|" + n.transition.url);
            if (n.kind === "flow" && n.binding) add("elements|" + n.binding.url);
            if (n.kind === "flow") add("component:" + n.flowId);
            else {
              add("elements|" + n.url);
              if ("targetSourceUrl" in n.step && n.step.targetSourceUrl)
                add("elements|" + n.step.targetSourceUrl);
            }
          }
        }
        return;
      }
      if (k.startsWith("flow:")) {
        const separator = k.indexOf("|"),
          id = k.slice(5, separator),
          url = k.slice(separator + 1),
          key = "flows|" + url,
          src = entries.get(key);
        if (!src) return;
        const c = manualCollectionSchema.parse(src.data),
          previous = result.get(key),
          f = c.flows.find((f) => f.id === id);
        if (!f) return;
        const flows = previous ? manualCollectionSchema.parse(previous.data).flows : [];
        if (!flows.some((x) => x.id === id)) flows.push(f);
        result.set(key, { ...src, data: { ...c, flows } });
        add("elements|" + url);
        add("journey|" + hash(JSON.stringify([url, id])) + ".json");
        return;
      }
      const e = entries.get(k);
      if (!e) return;
      if (e.kind === "components") {
        for (const f of g!.flows) add("component:" + f.id);
        return;
      }
      if (e.kind === "suites") {
        for (const s of sc!.suites) add("suite:" + s.id);
        return;
      }
      if (e.kind === "groups") {
        for (const group of urlGroupCatalogueSchema.parse(e.data).groups) {
          groups.add(group.id);
          for (const p of group.pages) add("elements|" + p.url);
        }
        return;
      }
      if (e.kind === "flows") {
        for (const f of manualCollectionSchema.parse(e.data).flows) add("flow:" + f.id + "|" + e.key);
        return;
      }
      result.set(k, e);
      if (e.kind === "journey") {
        const j = journeyDraftFileSchema.parse(e.data).draft;
        add("flow:" + j.entry.id + "|" + j.entry.url);
        for (const s of [...(j.preceding ?? []), j]) {
          add("elements|" + s.destination);
          for (const n of s.steps)
            if ("targetSourceUrl" in n && n.targetSourceUrl) add("elements|" + n.targetSourceUrl);
        }
      }
      if (e.kind === "elements")
        for (const t of elementCollectionSchema.parse(e.data).elements)
          if (t.sharedFrom) {
            groups.add(t.sharedFrom.groupId);
            add("elements|" + t.sharedFrom.sourceUrl);
          }
      if (e.kind === "flowTest") {
        const f = portableFlowTestSchema.parse(e.data);
        tests.add(f.fileId);
        for (const p of [f.flow, ...journeyPages(f.journey)]) {
          add("elements|" + p.url);
          add("flow:" + p.flowId + "|" + p.url);
        }
        if (g?.flows.some((x) => x.id === f.flow.flowId)) add("component:" + f.flow.flowId);
        const m = sc?.memberships.find((m) => m.testId === f.fileId);
        if (m) suites.add(m.suiteId);
      }
      if (e.kind === "draft") {
        const s = draftSchema.parse(e.data).suiteChoice;
        if (s) suites.add(s.id);
      }
    }
    for (const k of chosen) add(k);
    if (graph && components.size)
      result.set(entryId(graph), {
        ...graph,
        data: { ...g, flows: g!.flows.filter((f) => components.has(f.id)) },
      });
    if (groupFile && groups.size) {
      const c = urlGroupCatalogueSchema.parse(groupFile.data);
      result.set(entryId(groupFile), {
        ...groupFile,
        data: { ...c, groups: c.groups.filter((x) => groups.has(x.id)) },
      });
    }
    for (const link of sc?.groupAssignments ?? []) if (groups.has(link.groupId)) suites.add(link.suiteId);
    if (suiteFile && suites.size)
      result.set(entryId(suiteFile), {
        ...suiteFile,
        data: {
          ...sc,
          ...(sc!.groupAssignments && {groupAssignments:sc!.groupAssignments.filter(link => groups.has(link.groupId) && suites.has(link.suiteId))}),
          suites: sc!.suites.filter((s) => suites.has(s.id)),
          memberships: sc!.memberships.filter((m) => tests.has(m.testId) && suites.has(m.suiteId)),
        },
      });
    return [...result.values()];
  }
  function combine(e: ReturnType<typeof unpack>[number], previous: unknown) {
    const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    let changed = false;
    function merge<T>(a: T[], b: T[], key: (item: T) => string) {
      const seen = new Map(a.map((item) => [key(item), item]));
      for (const item of b) {
        const k = key(item),
          old = seen.get(k);
        if (old === undefined) {
          seen.set(k, item);
          changed = true;
        } else if (!equal(old, item)) throw conflict("An asset with this identity has different content.");
      }
      return Array.from(seen.values());
    }
    if (e.kind === "elements") {
      const a = elementCollectionSchema.parse(previous),
        b = elementCollectionSchema.parse(e.data);
      const elements = merge(a.elements, b.elements, (t) => t.id);
      return changed ? elementCollectionSchema.parse({ ...a, elements, revision: a.revision + 1 }) : previous;
    }
    if (e.kind === "flows") {
      const a = manualCollectionSchema.parse(previous),
        b = manualCollectionSchema.parse(e.data);
      const flows = merge(a.flows, b.flows, (f) => f.id);
      return changed ? manualCollectionSchema.parse({ ...a, flows, revision: a.revision + 1 }) : previous;
    }
    if (e.kind === "suites") {
      const a = validateCatalogue(previous),
        b = validateCatalogue(e.data);
      const suites = merge(a.suites, b.suites, (x) => x.id),
        memberships = merge(a.memberships, b.memberships, (x) => x.testId),
        groupAssignments = merge(a.groupAssignments ?? [], b.groupAssignments ?? [], x => x.groupId);
      return changed ? validateCatalogue({ ...a, schemaVersion:Math.max(a.schemaVersion,b.schemaVersion), suites, memberships, ...(groupAssignments.length && {groupAssignments}), revision: a.revision + 1 }) : previous;
    }
    if (e.kind === "components") {
      const a = validateComposition(previous),
        b = validateComposition(e.data);
      const flows = merge(a.flows, b.flows, (x) => x.id);
      return changed ? validateComposition({ ...a, flows, revision: a.revision + 1 }) : previous;
    }
    if (e.kind === "groups") {
      const a = urlGroupCatalogueSchema.parse(previous),
        b = urlGroupCatalogueSchema.parse(e.data);
      const byId = new Map(a.groups.map(group => [group.id, group]));
      const names = new Set(a.groups.map(group => groupNameKey(group.name, group.pages[0].url)));
      for (const g of b.groups) {
        const existing = byId.get(g.id);
        if (!existing) {
          const name = groupNameKey(g.name, g.pages[0].url);
          if (names.has(name))
            throw conflict("Saved page source name in use.");
          byId.set(g.id, g);
          names.add(name);
          changed = true;
        } else if (
          existing.name !== g.name ||
          !equal(
            existing.pages.map(({ url, label, startingPage }) => ({ url, label, ...(startingPage === false && {startingPage}) })),
            g.pages,
          )
        )
          throw conflict("Saved page definitions differ.");
      }
      return changed ? urlGroupCatalogueSchema.parse({ ...a, schemaVersion:Math.max(a.schemaVersion,b.schemaVersion), groups: [...byId.values()], revision: a.revision + 1 }) : previous;
    }
    if (!equal(checked({ ...e, data: previous }).data, e.data))
      throw conflict("Local and imported definitions differ.");
    return previous;
  }
  async function plan(raw: unknown) {
    const list = unpack(raw),
      changes = [];
    for (const e of list) {
      const previous = await optional(join(root, e.path));
      let data = e.data,
        state = "new";
      if (previous !== undefined) {
        try {
          const merged = combine(e, previous);
          state = merged === previous ? "identical" : "merge";
          data = merged as typeof data;
        } catch {
          state = "conflict";
        }
      }
      changes.push({ entry: e, data, state, previous });
    }
    return changes;
  }
  let writing = false;
  return {
    recover,
    async list() {
      return options(await inventory());
    },
    async export(input: unknown) {
      const s = z
          .object({ selected: z.array(z.string()).max(4000).optional() })
          .strict()
          .parse(input),
        all = await inventory();
      return pack(s.selected ? dependencies(all, s.selected) : all);
    },
    async imported() {
      return Promise.all(
        (await files(join(root, "imported-flow-tests"), SAVED_NAME)).map(async (id) => {
          const { title } = portableFlowTestSchema.parse(await jsonFile(join(root, "imported-flow-tests", id)));
          return { id, title };
        }),
      );
    },
    async review(input: unknown) {
      const { id } = z
        .object({ id: z.string().regex(SAVED_NAME) })
        .strict()
        .parse(input);
      const load = async () =>
        portableFlowTestSchema.parse(await jsonFile(join(root, "imported-flow-tests", id)));
      const { title } = await load();
      const s = await optional(join(root, "test-suites.json")),
        catalog = s ? validateCatalogue(s) : undefined;
      const suite = catalog?.memberships.find((m) => m.testId === id);
      return {
        ...(await signed.draftComposition(title, async () => {
          const { flow, journey } = await load();
          return { flow, journey };
        })),
        ...(suite && { suiteChoice: { id: suite.suiteId, expectedRevision: catalog!.revision } }),
      };
    },
    async select(input: unknown) {
      const { bundle, selected } = z
        .object({ bundle: bundleSchema, selected: z.array(z.string()).max(4000).optional() })
        .strict()
        .parse(input);
      const entries = unpack(bundle).map(({ kind, key, data }) => ({ kind, key, data }));
      return selected ? pack(dependencies(entries, selected)) : options(entries);
    },
    async preview(raw: unknown) {
      const changes = await plan(raw);
      const elements = new Map(
        changes
          .filter((c) => c.entry.kind === "elements")
          .map((c) => {
            const page = elementCollectionSchema.parse(c.data);
            return [page.url, new Set(page.elements.map((e) => e.id))] as const;
          }),
      );
      return changes.map(({ entry, state }) => {
        const missing = new Set<string>();
        const check = (url: string, step: { elementId?: string; targetSourceUrl?: string }) => {
          const page = step.targetSourceUrl ?? url;
          if (step.elementId && !elements.get(page)?.has(step.elementId))
            missing.add(step.elementId + " · " + page);
        };
        if (entry.kind === "components")
          for (const flow of validateComposition(entry.data).flows)
            for (const version of flow.versions)
              for (const node of version.nodes)
                if (node.kind === "step" && "elementId" in node.step) check(node.url, node.step);
        if (entry.kind === "flows")
          for (const flow of manualCollectionSchema.parse(entry.data).flows)
            if (!("account" in flow))
              for (const step of flow.steps) if ("elementId" in step) check(entry.key, step);
        if (entry.kind === "journey") {
          const journey = journeyDraftFileSchema.parse(entry.data).draft;
          for (const visit of [...(journey.preceding ?? []), journey])
            for (const step of visit.steps) if ("elementId" in step) check(visit.destination, step);
        }
        return { kind: entry.kind, key: entry.key, state, unresolved: [...missing] };
      });
    },
    async import(raw: unknown) {
      if (writing) throw conflict("Another import is in progress.");
      writing = true;
      try {
        await mkdir(root, { recursive: true });
        const changes = await plan(raw);
        if (changes.some((c) => c.state === "conflict"))
          throw conflict(
            "An asset conflicts with this workspace. Import into a fresh workspace or select a different bundle.",
          );
        const added = changes
          .filter((c) => c.state === "new" || c.state === "merge")
          .map(({ entry, data, previous }) => ({
            path: entry.path,
            previous,
            text: JSON.stringify(data) + "\n",
          }));
        if (!added.length) return { added: 0 };
        const sizes: Record<string, number> = {
          "flow-compositions.json": 4000000,
          "test-suites.json": 2000000,
          "discovery-elements": 3 * 1024 * 1024,
          "discovery-manual-flows": 3 * 1024 * 1024,
          "discovery-two-page": 256 * 1024,
          "discovery-url-groups.json": groupCatalogueByteLimit,
        };
        if (added.some((row) => Buffer.byteLength(row.text) > (sizes[row.path.split("/")[0]] ?? maxBytes)))
          throw fail("The merged asset exceeds its workspace storage limit.");
        const temp = await mkdtemp(join(root, ".asset-stage-"));
        try {
          const records = added.map((row) => ({
            path: row.path,
            digest: hash(row.text),
            previous: row.previous,
          }));
          if (Buffer.byteLength(JSON.stringify(records)) > maxBytes)
            throw fail("The transaction exceeds the recovery size limit. Select fewer assets.");
          for (const row of added) {
            await mkdir(dirname(join(temp, row.path)), { recursive: true });
            await writeFile(join(temp, row.path), row.text, { flag: "wx", mode: 0o600 });
          }
          await writeFile(join(temp, "journal"), JSON.stringify(records), { mode: 0o600 });
          await rename(join(temp, "journal"), journal);
          try {
            for (const row of added) {
              await mkdir(dirname(join(root, row.path)), { recursive: true });
              await rename(join(temp, row.path), join(root, row.path));
            }
            await unlink(journal);
          } catch (error) {
            await recover();
            throw error;
          }
        } finally {
          await rm(temp, { recursive: true, force: true });
        }
        return { added: added.length };
      } finally {
        writing = false;
      }
    },
  };
}
