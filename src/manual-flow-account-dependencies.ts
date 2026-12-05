import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

/** Called under the account scope lock. Credential-backed saves hold that same
 * lock until their page record is written, so deletion cannot race a new binding. */
export async function manualFlowAccountDependents(root: string, origin: string, environmentId: string, accountId: string) {
  const directory = join(root, "discovery-manual-flows");
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const names: string[] = [];
  for (const file of files.filter(item => /^[a-f0-9]{64}\.json$/.test(item.name))) {
    const path = join(directory, file.name);
    if (!file.isFile() || (await lstat(path)).size > 3 * 1024 * 1024) throw Error("Invalid manual flow collection");
    const page = JSON.parse(await readFile(path, "utf8"));
    if (!Array.isArray(page.flows) || typeof page.url !== "string" || ![1, 2].includes(page.schemaVersion))
      throw Error("Invalid manual flow collection");
    if (new URL(page.url).origin !== origin) continue;
    for (const flow of page.flows) {
      if (!flow || typeof flow.name !== "string") throw Error("Invalid manual flow");
      if (flow.account && (typeof flow.account.environmentId !== "string" || typeof flow.account.accountId !== "string"))
        throw Error("Invalid manual flow account");
      if (flow.account?.environmentId === environmentId && flow.account.accountId === accountId) names.push(flow.name);
    }
  }
  return [...new Set(names)];
}
