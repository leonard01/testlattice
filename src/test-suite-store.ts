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
const namedSuite = z.object({ id: suiteId, name, origin }).strict();
const groupAssignment = z.object({ groupId: suiteId, suiteId }).strict();
const membership = z.object({ testId, suiteId }).strict();
const mutation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), expectedRevision: revision, name, origin }).strict(),
  z.object({ action: z.literal("rename"), expectedRevision: revision, suiteId, name }).strict(),
  z.object({ action: z.literal("assignGroup"), expectedRevision: revision, groupId: suiteId, suiteId }).strict(),
  z.object({ action: z.literal("assign"), expectedRevision: revision, testId, suiteId: suiteId.nullable() }).strict(),
  z.object({ action: z.literal("delete"), expectedRevision: revision, suiteId, confirmed: z.literal(true) }).strict(),
]);

const catalogue = z.object({
  schemaVersion: z.literal(1),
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
  kind?: "saved-flow";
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
  if (suites.some(other => other.id !== candidate.id && nameKey(other) === nameKey(candidate)))
    throw new TestSuiteStoreError(409, "A suite with that name already exists for this website.");
}

export function validateCatalogue(value: unknown): Catalogue {
  const data = catalogue.parse(value);
  const ids = new Set(data.suites.map(suite => suite.id));
  if (ids.size !== data.suites.length ||
    new Set(data.suites.map(nameKey)).size !== data.suites.length ||
    new Set(data.memberships.map(member => member.testId)).size !== data.memberships.length ||
    new Set(data.groupAssignments?.map(link => link.groupId)).size !== (data.groupAssignments?.length ?? 0) ||
    data.groupAssignments?.some(link => !ids.has(link.suiteId)) ||
    data.memberships.some(member => !ids.has(member.suiteId))) {
    throw new Error("Inconsistent suite catalogue");
  }
  return data;
}

function snapshot(data: Catalogue, tests: ApprovedTest[]) {
  const suites = new Map<string, Suite>(data.suites.map(suite => [
    suite.id, { ...suite, kind: "named", tests: [] },
  ]));
  const assignments = new Map(data.memberships.map(member => [member.testId, member.suiteId]));
  for (const test of tests) {
    const assigned = suites.get(assignments.get(test.id) ?? "");
    if (assigned && assigned.origin === test.siteUrl) {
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
    ...(data.groupAssignments?.length && {groupAssignments:data.groupAssignments}),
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
  async function reconcileGroups(groups: {id: string; name: string; initialSuiteId?: string; initialSuiteName?: string; pages: {url: string}[]}[]) {
    const data = await read();
    const previous = data.groupAssignments ?? [];
    const assignments = groups.map(group => {
      const origin = websiteOrigin(group.pages[0].url);
      const current = previous.find(link => link.groupId === group.id);
      if (current && data.suites.some(suite => suite.id === current.suiteId && suite.origin === origin)) return current;
      if (!current && group.initialSuiteId && data.suites.some(suite => suite.id === group.initialSuiteId && suite.origin === origin))
        return {groupId:group.id, suiteId:group.initialSuiteId};
      const baseName = group.initialSuiteName ?? group.name;
      let suiteName = baseName;
      let index = 1;
      while (data.suites.some(suite => nameKey(suite) === nameKey({name:suiteName,origin}))) {
        const suffix = " (" + ++index + ")";
        suiteName = baseName.slice(0,160-suffix.length) + suffix;
      }
      const id = data.suites.some(suite => suite.id === group.id) ? randomUUID() : group.id;
      data.suites.push({id, name:suiteName, origin});
      return {groupId:group.id,suiteId:id};
    });
    if (JSON.stringify(assignments) !== JSON.stringify(previous)) {
      data.groupAssignments = assignments;
      await persist(data);
    }
  }

  async function list(tests?: ApprovedTest[]) {
    return snapshot(await read(), tests ?? await listTests());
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
        const suite = data.suites.find(item => item.id === id);
        if (!suite) throw new TestSuiteStoreError(404, "Named suite not found.");
        return suite;
      };
      switch (operation.action) {
        case "create": {
          const suite = { id: randomUUID(), name: operation.name, origin: operation.origin };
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
          if (!link) throw new TestSuiteStoreError(404, "Page group not found. Refresh Test Management.");
          if (requireSuite(link.suiteId).origin !== requireSuite(operation.suiteId).origin)
            throw new TestSuiteStoreError(400, "Choose a suite on the same website as the group.");
          link.suiteId = operation.suiteId;
          break;
        }
        case "assign": {
          const test = tests.find(item => item.id === operation.testId);
          if (!test) throw new TestSuiteStoreError(404, "Approved test not found.");
          const suite = operation.suiteId ? requireSuite(operation.suiteId) : undefined;
          if (suite && suite.origin !== test.siteUrl) {
            throw new TestSuiteStoreError(400, "Choose a suite on the approved test’s website.");
          }
          data.memberships = data.memberships.filter(member => member.testId !== test.id);
          if (suite) data.memberships.push({ testId: test.id, suiteId: suite.id });
          break;
        }
        case "delete": {
          const suite = requireSuite(operation.suiteId);
          if (data.groupAssignments?.some(link => link.suiteId === suite.id)) throw new TestSuiteStoreError(409, "Move this suite’s page groups in Test Management before deleting it.");
          data.suites = data.suites.filter(item => item.id !== suite.id);
          data.memberships = data.memberships.filter(member => member.suiteId !== suite.id);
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
    if (!target || !sourceUrl || websiteOrigin(sourceUrl) !== target.origin)
      throw new TestSuiteStoreError(409, "The selected suite is no longer available for this application URL.");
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
  return { list, change, prepareApproval, reconcileGroups, checkNewSuiteName };
}
