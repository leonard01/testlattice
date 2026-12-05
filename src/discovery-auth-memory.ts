import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { discoveryCredentialVersionSchema } from "./discovery-credential-vault.js";
import { DiscoveryFlowStorageError, type DiscoveryScope } from "./discovery-flow-storage.js";

const uuid = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const authPinSchema = z.object({
  flowId: uuid, flowRevision: z.number().int().positive(), flowFingerprint: digest,
  accountId: uuid, profileFingerprint: digest, credentialVersion: discoveryCredentialVersionSchema,
}).strict();
export type DiscoveryAuthPin = z.infer<typeof authPinSchema>;
const recordSchema = z.object({
  id: uuid, pin: authPinSchema,
  verifiedAt: z.string().datetime(), approvedAt: z.string().datetime(),
  quarantinedAt: z.string().datetime().optional(),
  prerequisiteId: uuid.optional(),
  states: z.array(z.object({ fingerprint: digest, controls: z.number().int().min(0).max(200) }).strict()).max(5),
}).strict();
const fileSchema = z.object({ schemaVersion: z.literal(1), records: z.array(recordSchema).max(250) }).strict();
export type DiscoveryAuthMemory = z.infer<typeof recordSchema>;
export const discoveryFingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const sameAuthPin = (left: DiscoveryAuthPin, right: DiscoveryAuthPin) =>
  Object.keys(authPinSchema.shape).every(key => left[key as keyof DiscoveryAuthPin] === right[key as keyof DiscoveryAuthPin]);
const freshDays = 30;
export function freshDiscoveryAuth(record: DiscoveryAuthMemory, now = Date.now()) {
  const verifiedAt = Date.parse(record.verifiedAt);
  return !record.quarantinedAt && verifiedAt <= now && now - verifiedAt < freshDays * 86400_000;
}

function fileFor(root: string, scope: DiscoveryScope) {
  return join(root, "discovery-auth-memory", discoveryFingerprint([scope.origin, scope.environmentId]) + ".json");
}

export async function readDiscoveryAuthMemory(root: string, scope: DiscoveryScope): Promise<DiscoveryAuthMemory[]> {
  try {
    const file = fileFor(root, scope);
    const info = await stat(file);
    if (!info.isFile() || info.size > 500_000) throw Error();
    return fileSchema.parse(JSON.parse(await readFile(file, "utf8"))).records;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new DiscoveryFlowStorageError(500, "Authentication memory is unavailable. Stored evidence was preserved.");
  }
}

// Mutations run under the same per-scope workspace lock as execution and credentials.
export async function writeDiscoveryAuthMemory(root: string, scope: DiscoveryScope, records: DiscoveryAuthMemory[]) {
  const file = fileFor(root, scope);
  const data = fileSchema.safeParse({ schemaVersion: 1, records });
  if (!data.success) throw new DiscoveryFlowStorageError(409, "Authentication memory limit reached");
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(temp, JSON.stringify(data.data) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}
