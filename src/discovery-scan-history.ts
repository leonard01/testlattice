import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { canonicalDiscoveryPageURL } from "./discovery-element-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";

const limit = 30;
const historySchema = z.object({
  schemaVersion: z.literal(1),
  urls: z.array(z.string().refine(url => canonicalDiscoveryPageURL(url) === url)).max(limit)
    .refine(urls => new Set(urls).size === urls.length),
}).strict();
const writes = new Map<string, Promise<unknown>>();

export function createDiscoveryScanHistory(root: string) {
  const file = join(resolve(root), "discovery-scan-history.json");
  async function list(): Promise<string[]> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 128 * 1024) throw Error();
      return historySchema.parse(JSON.parse(await readFile(file, "utf8"))).urls;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw Error("Previously scanned pages could not be read. The history file was left in place.");
    }
  }
  async function record(url: string) {
    if (canonicalDiscoveryPageURL(url) !== url) return;
    const update = (writes.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const previous = await list();
      if (previous[0] === url) return;
      const urls = [url, ...previous.filter(value => value !== url)].slice(0, limit);
      await replaceDiscoveryJSON(file, JSON.stringify({ schemaVersion: 1, urls }, null, 2) + "\n");
    });
    writes.set(file, update);
    try { await update; }
    finally { if (writes.get(file) === update) writes.delete(file); }
  }
  return { list, record };
}
