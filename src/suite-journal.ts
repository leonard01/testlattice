import { createHash } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { groupCatalogueByteLimit, urlGroupCatalogueSchema, type GroupCatalog } from "./discovery-url-groups.js";
import { TestSuiteStoreError, validateCatalogue } from "./test-suite-store.js";

export const digest = (text:string) => createHash("sha256").update(text).digest("hex");
const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const entry = z.object({ before:checksum.nullable(), after:checksum, text:z.string() }).strict();
const pending = z.object({ version:z.literal(1), groups:entry, suites:entry }).strict();
const limit = 2_000_000;
const conflict = () => new TestSuiteStoreError(409, "Interrupted suite update. Restore a consistent workspace snapshot before continuing.");

async function bytes(file:string, max:number) {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > max) throw conflict();
    return await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

// One writer under the server persistence queue. Recovery only rolls forward the
// two fixed catalogues. An observation can change without a revision increment.
export function suiteJournal(root:string) {
  const marker = join(root, ".suite-update.json");
  const files = [join(root, "discovery-url-groups.json"), join(root, "test-suites.json")];
  const budgets = [groupCatalogueByteLimit, limit];
  async function current(i:number) {
    const data = await bytes(files[i], budgets[i]);
    return data === null ? null : digest(data);
  }
  async function recover() {
    const text = await bytes(marker, 3 * (limit + groupCatalogueByteLimit));
    if (text === null) return;
    if (await bytes(join(root, ".asset-import-journal.json"), 32 * 1024 * 1024) !== null) throw conflict();
    const {groups,suites} = pending.parse(JSON.parse(text));
    const rows = [groups,suites];
    const previous = await Promise.all(rows.map((_,i) => current(i)));
    for (const [i,row] of rows.entries()) {
      if (Buffer.byteLength(row.text) > budgets[i] || digest(row.text) !== row.after ||
          (previous[i] !== row.before && previous[i] !== row.after)) throw conflict();
    }
    const catalogue = urlGroupCatalogueSchema.parse(JSON.parse(groups.text));
    const data = validateCatalogue(JSON.parse(suites.text));
    if (catalogue.groups.some(g => !data.groupAssignments?.some(a => a.groupId === g.id))) throw conflict();
    for (const [i,row] of rows.entries()) {
      if (previous[i] !== row.after) await replaceDiscoveryJSON(files[i], row.text);
    }
    await unlink(marker);
  }
  async function commit(catalogue:GroupCatalog, planned:ReturnType<typeof validateCatalogue> | undefined) {
    const groups = JSON.stringify(urlGroupCatalogueSchema.parse(catalogue)) + "\n";
    if (Buffer.byteLength(groups) > budgets[0]) throw new TestSuiteStoreError(409, "The saved pages exceed the 8 MiB storage limit.");
    if (!planned) return replaceDiscoveryJSON(files[0], groups);
    if (planned.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
    const suites = JSON.stringify(validateCatalogue({...planned,revision:planned.revision+1}),null,2) + "\n";
    if (Buffer.byteLength(suites) > limit) throw new TestSuiteStoreError(409,"The suite catalogue reached its storage limit.");
    if (await bytes(marker, 3 * (limit + groupCatalogueByteLimit)) !== null ||
        await bytes(join(root, ".asset-import-journal.json"), 32 * 1024 * 1024) !== null) throw conflict();
    const row = async (text:string, index:number) => ({text, before:await current(index), after:digest(text)});
    await replaceDiscoveryJSON(marker, JSON.stringify({version:1, groups:await row(groups,0), suites:await row(suites,1)}));
    await recover();
  }
  return {recover,commit};
}
