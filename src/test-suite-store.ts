import type { GroupCatalog } from "./discovery-url-groups.js";
import { canonicalDiscoveryPageURL } from "./discovery-element-store.js";
import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { SAVED_NAME, websiteOrigin } from "./site-storage.js";

const maxStoreBytes = 2_000_000;
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const suiteId = z.string().uuid();
const testId = z.string().regex(SAVED_NAME);
export const suiteChoiceSchema = z.object({ id: suiteId, expectedRevision: revision }).strict();
const name = z.string().trim().min(1).max(160).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
export { name as suiteNameSchema };
const origin = z.string().max(2048).refine(value => {
  try { return websiteOrigin(value) === value; }
  catch { return false; }
});
const namedSuite = z.object({ id: suiteId, name, origin: origin.nullable(), retired:z.literal(true).optional() }).strict();
const address = z.string().max(2048).refine(value => canonicalDiscoveryPageURL(value) === value);
const groupAssignment = z.object({ groupId: suiteId, suiteId, designated:z.literal(true).optional(),
  excluded:z.array(address).refine(urls => new Set(urls).size === urls.length).optional() }).strict();
export const lifecycleInput = z.object({
  action:z.enum(["delete","detach","restore"]), suiteId, expectedRevision:revision, expectedGroupRevision:revision,
  url:address.optional(), groupId:suiteId.optional(), confirmation:z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict().refine(v => (v.action !== "delete") === !!v.url && (v.action === "restore") === !!v.groupId);
type Lifecycle = z.infer<typeof lifecycleInput>;
const membership = z.object({ testId, suiteId }).strict();
const mutation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), expectedRevision: revision, name, origin:origin.nullish() }).strict(),
  z.object({ action: z.literal("rename"), expectedRevision: revision, suiteId, name }).strict(),
  z.object({ action: z.literal("assignGroup"), expectedRevision: revision, groupId: suiteId, suiteId }).strict(),
  z.object({ action: z.literal("assign"), expectedRevision: revision, testId, suiteId: suiteId.nullable() }).strict(),
  z.object({ action: z.literal("delete"), expectedRevision: revision, suiteId, confirmed: z.literal(true) }).strict(),
]);

const catalogue = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  revision,
  suites: z.array(namedSuite),
  memberships: z.array(membership),
  groupAssignments: z.array(groupAssignment).optional(),
}).strict();

type Catalogue = z.infer<typeof catalogue>;
type NamedSuite = z.infer<typeof namedSuite>;
type ApprovedTest = {
  id: string;
  title: string;
  steps: number;
  sourceUrl: string | null;
  siteUrl: string | null;
  kind?: "saved-flow" | "graphical";
  pinnedSuiteId?: string;
};
type Suite = {
  id: string;
  kind: "named" | "default";
  name: string;
  origin: string | null;
  tests: ApprovedTest[];
};

export class TestSuiteStoreError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 500, message: string) { super(message); }
}

const writes = new Set<string>();
const nameKey = (suite: Pick<NamedSuite, "origin" | "name">) =>
  JSON.stringify([suite.origin, suite.name.normalize("NFC").toLowerCase()]);

function ensureUniqueName(suites: NamedSuite[], candidate: Pick<NamedSuite,"origin"|"name"> & {id?:string}) {
  if (suites.some(other => !other.retired && other.id !== candidate.id && nameKey(other) === nameKey(candidate)))
    throw new TestSuiteStoreError(409, "A suite with that name already exists for this website.");
}

export function validateCatalogue(value: unknown): Catalogue {
  const data = catalogue.parse(value);
  const ids = new Set(data.suites.map(suite => suite.id));
  const active = data.suites.filter(s => !s.retired);
  const designated = data.groupAssignments?.filter(link => link.designated) ?? [];
  if ((data.schemaVersion === 1 && (data.suites.some(s => s.retired || !s.origin) ||
        data.groupAssignments?.some(link => link.excluded || link.designated))) ||
    new Set(designated.map(link => link.suiteId)).size !== designated.length ||
    ids.size !== data.suites.length ||
    new Set(active.map(nameKey)).size !== active.length ||
    new Set(data.memberships.map(member => member.testId)).size !== data.memberships.length ||
    new Set(data.groupAssignments?.map(link => link.groupId)).size !== (data.groupAssignments?.length ?? 0) ||
    data.groupAssignments?.some(link => !ids.has(link.suiteId)) ||
    data.memberships.some(member => !active.some(s => s.id === member.suiteId))) {
    throw new Error("Inconsistent suite catalogue");
  }
  return data;
}

// Read and reconciliation must agree on legacy placement. Name or UUID coincidence is insufficient.
function existingGroupOwner(data: Catalogue, group: { initialSuiteId?: string; pages: {url: string}[] }, assigned?: string) {
  const id = assigned ?? group.initialSuiteId;
  return data.suites.find(suite => suite.id === id && (data.schemaVersion === 2 || suite.origin === websiteOrigin(group.pages[0].url)))?.id;
}

function snapshot(data: Catalogue, tests: ApprovedTest[]) {
  const suites = new Map<string, Suite>(data.suites.filter(s => !s.retired).map(suite => [
    suite.id, { ...suite, kind: "named", tests: [] },
  ]));
  const assignments = new Map(data.memberships.map(member => [member.testId, member.suiteId]));
  for (const test of tests) {
    const assigned = suites.get(test.pinnedSuiteId ?? assignments.get(test.id) ?? "");
    if (test.pinnedSuiteId && !assigned) continue;
    if (assigned && (test.pinnedSuiteId || data.schemaVersion === 2 || assigned.origin === test.siteUrl)) {
      assigned.tests.push(test);
      continue;
    }
    const id = "default:" + (test.siteUrl ?? "legacy");
    let group = suites.get(id);
    if (!group) {
      group = { id, kind: "default", name: test.siteUrl ?? "Older / unassigned scripts", origin: test.siteUrl, tests: [] };
      suites.set(id, group);
    }
    group.tests.push(test);
  }
  return {
    revision: data.revision,
    ...(data.groupAssignments?.length && {groupAssignments:data.groupAssignments.filter(link => suites.has(link.suiteId))}),
    suites: [...suites.values()].sort((a, b) =>
      a.name.localeCompare(b.name) || (a.origin ?? "").localeCompare(b.origin ?? "") || a.id.localeCompare(b.id)),
  };
}

export function createTestSuiteStore(root: string, listTests: () => Promise<ApprovedTest[]>) {
  const file = resolve(root, "test-suites.json");

  async function read(): Promise<Catalogue> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > maxStoreBytes) throw new Error("Invalid catalogue file");
      return validateCatalogue(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { schemaVersion: 1, revision: 0, suites: [], memberships: [] };
      }
      throw new TestSuiteStoreError(500, "Saved suites could not be read. The stored file was left in place.");
    }
  }

  async function persist(data: Catalogue) {
    if (data.revision === Number.MAX_SAFE_INTEGER) throw new TestSuiteStoreError(409, "The suite catalogue revision limit has been reached.");
    data.revision++;
    const json = JSON.stringify(validateCatalogue(data), null, 2) + "\n";
    if (Buffer.byteLength(json) > maxStoreBytes) throw new TestSuiteStoreError(409, "The named suite catalogue has reached its storage limit.");
    await replaceDiscoveryJSON(file, json);
  }

  // Called inside the review server's persistence queue. A retry reconciles an interrupted group save.
  async function planGroups(groups: {id: string; name: string; initialSuiteId?: string; initialSuiteName?: string; pages: {url: string}[]}[], designate?:string) {
    const data = await read();
    if (designate || groups.some(g => g.initialSuiteId && !data.groupAssignments?.some(a => a.groupId === g.id) &&
        data.suites.some(s => s.id === g.initialSuiteId && s.origin !== websiteOrigin(g.pages[0].url)))) data.schemaVersion = 2;
    const previous = data.groupAssignments ?? [];
    // A missing backing file is not a removal request. Keep its ownership evidence
    // until the source is recovered, including exclusions and retirement.
    const present = new Set(groups.map(g => g.id));
    const assignments = groups.map(group => {
      const origin = websiteOrigin(group.pages[0].url);
      const current = previous.find(link => link.groupId === group.id);
      const owner = existingGroupOwner(data, group, current?.suiteId);
      if (owner) return { ...current, groupId:group.id, suiteId:owner,
        ...(group.id === designate && {designated:true as const}) };
      const baseName = group.initialSuiteName ?? group.name;
      let suiteName = baseName;
      let index = 1;
      while (data.suites.some(suite => !suite.retired && nameKey(suite) === nameKey({name:suiteName,origin}))) {
        const suffix = " (" + ++index + ")";
        suiteName = baseName.slice(0,160-suffix.length) + suffix;
      }
      const id = data.suites.some(suite => suite.id === group.id) ? randomUUID() : group.id;
      data.suites.push({id, name:suiteName, origin});
      return {groupId:group.id,suiteId:id};
    });
    assignments.push(...previous.filter(link => !present.has(link.groupId)));
    if (JSON.stringify(assignments) !== JSON.stringify(previous)) {
      data.groupAssignments = assignments;
      return data;
    }
  }

  async function reconcileGroups(groups: Parameters<typeof planGroups>[0]) {
    const planned = await planGroups(groups);
    if (planned) await persist(planned);
  }

  async function list(tests?: ApprovedTest[]) {
    return snapshot(await read(), tests ?? await listTests());
  }

  async function pageMembership(groups: GroupCatalog, selected: string | null) {
    const data = await read();
    if (selected !== null && !data.suites.some(suite => suite.id === selected && !suite.retired))
      throw new TestSuiteStoreError(404, "Named suite not found.");
    const assignments = new Map(data.groupAssignments?.map(link => [link.groupId, link.suiteId]));
    const missingGroups = new Set(assignments.keys());
    type Source = {
      groupId: string; groupName: string; suiteId: string | null; retained?: "deleted" | "detached"; label?: string; startingPage: boolean;
      observation: { key: string; status: string; observedAt: string; requestedPageMatched: boolean; savedCount: number } | null;
    };
    const pages = new Map<string, Source[]>();
    for (const group of groups.groups) {
      missingGroups.delete(group.id);
      const suiteId = existingGroupOwner(data, group, assignments.get(group.id)) ?? null;
      if (selected !== null && suiteId !== selected) continue;
      const retired = data.suites.find(s => s.id === suiteId)?.retired;
      const excluded = new Set(data.groupAssignments?.find(a => a.groupId === group.id)?.excluded);
      for (const page of group.pages) {
        const retained = retired ? "deleted" : excluded.has(page.url) ? "detached" : undefined;
        if (selected && retained) continue;
        const { observation } = page;
        const sources = pages.get(page.url) ?? [];
        sources.push({
          groupId: group.id, groupName: group.name, suiteId, ...(retained && {retained}), label: page.label, startingPage: page.startingPage !== false,
          observation: observation ? { key: observation.key, status: observation.status, observedAt: observation.observedAt,
            requestedPageMatched: observation.requestedPageMatched, savedCount: observation.savedCount } : null,
        });
        pages.set(page.url, sources);
      }
    }
    return {
      suiteId: selected, suiteRevision: data.revision, groupRevision: groups.revision,
      pages: Array.from(pages, ([url, sources]) => ({url, sources})),
      missingGroupIds: [...missingGroups].filter(id => selected === null || assignments.get(id) === selected),
    };
  }

  async function change(input: unknown) {
    const parsed = mutation.safeParse(input);
    if (!parsed.success) throw new TestSuiteStoreError(400, "Check the suite name, website, or selected tests and confirm any deletion.");
    const operation = parsed.data;
    if (writes.has(file)) throw new TestSuiteStoreError(409, "Another suite change is in progress. Refresh the suite list and try again.");
    writes.add(file);
    try {
      const data = await read();
      if (data.revision !== operation.expectedRevision) {
        throw new TestSuiteStoreError(409, "Saved suites changed. Refresh the suite list and try again.");
      }
      const tests = await listTests();
      const requireSuite = (id: string) => {
        const suite = data.suites.find(item => item.id === id && !item.retired);
        if (!suite) throw new TestSuiteStoreError(404, "Named suite not found.");
        return suite;
      };
      switch (operation.action) {
        case "create": {
          const suite = { id: randomUUID(), name: operation.name, origin: operation.origin ?? null };
          if (!suite.origin) data.schemaVersion = 2;
          ensureUniqueName(data.suites, suite);
          data.suites.push(suite);
          break;
        }
        case "rename": {
          const suite = requireSuite(operation.suiteId);
          ensureUniqueName(data.suites, { ...suite, name: operation.name });
          suite.name = operation.name;
          break;
        }
        case "assignGroup": {
          const link = data.groupAssignments?.find(link => link.groupId === operation.groupId);
          if (!link) throw new TestSuiteStoreError(404, "Suite page source not found. Refresh Test Management.");
          requireSuite(link.suiteId);
          requireSuite(operation.suiteId);
          if (link.excluded?.length || link.designated) throw new TestSuiteStoreError(409, "Attach the page in its destination suite instead.");
          data.schemaVersion = 2;
          link.suiteId = operation.suiteId;
          break;
        }
        case "assign": {
          const test = tests.find(item => item.id === operation.testId);
          if (!test) throw new TestSuiteStoreError(404, "Approved test not found.");
          if (test.pinnedSuiteId) throw new TestSuiteStoreError(409, "This revision belongs to its original suite. Duplicate in the destination suite after reviewing sources.");
          const suite = operation.suiteId ? requireSuite(operation.suiteId) : undefined;
          if (suite && !test.sourceUrl) throw new TestSuiteStoreError(400, "Choose a test with an approved starting URL.");
          if (suite && suite.origin !== test.siteUrl) data.schemaVersion = 2;
          data.memberships = data.memberships.filter(member => member.testId !== test.id);
          if (suite) data.memberships.push({ testId: test.id, suiteId: suite.id });
          break;
        }
        case "delete": {
          requireSuite(operation.suiteId);
          if (data.groupAssignments?.some(link => link.suiteId === operation.suiteId))
            throw new TestSuiteStoreError(409, "Review the suite deletion impact first.");
          retire(data, operation.suiteId);
          break;
        }
      }

      await persist(data);
      return snapshot(data, tests);
    } finally {
      writes.delete(file);
    }
  }

  // The review server holds its approval and suite-write lock for this
  // operation. Validate before creating the approved file.
  async function prepareApproval(rawChoice: unknown, sourceUrl?: string, replacesId?: string) {
    if (rawChoice === undefined && !replacesId) return;
    const data = await read();
    const prior = replacesId ? data.memberships.find(member => member.testId === replacesId) : undefined;
    const parsed = suiteChoiceSchema.nullable().optional().safeParse(rawChoice);
    if (!parsed.success) throw new TestSuiteStoreError(400, "Choose an existing named suite.");
    const choice = parsed.data;
    if (choice && data.revision !== choice.expectedRevision)
      throw new TestSuiteStoreError(409, "Saved suites changed. Confirm the suite again before approving.");
    const targetId = choice?.id ?? prior?.suiteId;
    if (!targetId) return;
    const target = data.suites.find(suite => suite.id === targetId);
    if (!target || target.retired || !sourceUrl)
      throw new TestSuiteStoreError(409, "The selected suite is no longer available for this application URL.");
    if (websiteOrigin(sourceUrl) !== target.origin) data.schemaVersion = 2;
    if (data.revision >= Number.MAX_SAFE_INTEGER - 1)
      throw new TestSuiteStoreError(409, "The suite catalogue revision limit has been reached.");
    const write = async (value: Catalogue) => {
      const json = JSON.stringify(value, null, 2) + "\n";
      if (Buffer.byteLength(json) > maxStoreBytes) throw new TestSuiteStoreError(409, "The named suite catalogue has reached its storage limit.");
      try { await replaceDiscoveryJSON(file, json); }
      catch { throw new TestSuiteStoreError(500, "Could not save suite membership."); }
    };
    return {
      async assign(id: string) {
        await write({ ...data, revision: data.revision + 1, memberships: [
          ...data.memberships.filter(member => member.testId !== replacesId), { testId: id, suiteId: target.id },
        ] });
      },
      restore: () => write({ ...data, revision: data.revision + 2 }),
    };
  }

  async function checkNewSuiteName(candidate: unknown, page: unknown) {
    const parsed = name.safeParse(candidate);
    let origin: string;
    try { origin = websiteOrigin(typeof page === "string" ? page : ""); }
    catch { throw new TestSuiteStoreError(400, "Enter a valid website for the suite."); }
    if (!parsed.success) throw new TestSuiteStoreError(400, "Enter a valid suite name and website.");
    ensureUniqueName((await read()).suites, {name:parsed.data,origin});
  }
  function retire(data: Catalogue, id:string) {
    data.schemaVersion = 2;
    data.suites.find(item => item.id === id)!.retired = true;
    data.memberships = data.memberships.filter(m => m.suiteId !== id);
  }

  async function lifecycle(op: Lifecycle, sources:string[]) {
    const data = await read();
    if (data.revision !== op.expectedRevision || !data.suites.some(s => !s.retired && s.id === op.suiteId))
      throw new TestSuiteStoreError(409, "Suite changed. Refresh and review the change again.");
    data.schemaVersion = 2;
    if (op.action === "delete") retire(data, op.suiteId);
    else for (const groupId of sources) {
      const link = data.groupAssignments?.find(a => a.suiteId === op.suiteId && a.groupId === groupId);
      if (!link) throw new TestSuiteStoreError(409, "Page membership changed. Refresh and review the page again.");
      const excluded = new Set(link.excluded);
      if (op.action === "detach") excluded.add(op.url!);
      else excluded.delete(op.url!);
      link.excluded = [...excluded];
    }
    await persist(data);
    return list();
  }
  return { read, planGroups, lifecycle, list, pageMembership, change, prepareApproval, reconcileGroups, checkNewSuiteName };
}
