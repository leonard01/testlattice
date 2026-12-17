import { randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Write the complete replacement beside the original before publishing it. */
export async function replaceDiscoveryJSON(file: string, json: string, flush = false) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, json, { flag: "wx", mode: 0o600, flush });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
