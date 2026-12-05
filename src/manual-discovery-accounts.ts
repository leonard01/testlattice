import { randomUUID } from "node:crypto";
import { z } from "zod";
import { containsDiscoveryCredential, discoveryCredentialRecordExists, discoveryCredentialsInputSchema, discoveryCredentialVersionSchema } from "./discovery-credential-vault.js";
import { discoveryAccountSchema, type DiscoveryAccount } from "./discovery-flow.js";
import { assertDiscoveryAccountUnused, DiscoveryFlowStorageError, discoveryScopeSchema, listDiscoveryEnvironments,
  updateWorkspace, withDiscoveryWorkspace, type DiscoveryScope } from "./discovery-flow-storage.js";
import { createManualDiscoveryCredentialStore } from "./manual-discovery-credentials.js";

const scopeOnly = discoveryScopeSchema.omit({ environmentId: true });
const alias = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const workspaceVersion = z.number().int().nonnegative().safe();
const profile = discoveryScopeSchema.extend({ accountId: z.string().uuid(), expectedWorkspaceVersion: workspaceVersion });
const create = discoveryScopeSchema.extend({ alias, expectedWorkspaceVersion: workspaceVersion, credentials: discoveryCredentialsInputSchema });
const rename = profile.extend({ alias });
const replace = profile.extend({ expectedVersion: discoveryCredentialVersionSchema.nullable(), credentials: discoveryCredentialsInputSchema });
const remove = profile.extend({ expectedVersion: discoveryCredentialVersionSchema.nullable(), confirmed: z.literal(true) });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new DiscoveryFlowStorageError(400, "Check the application, environment and required account fields.");
  return result.data;
}

export function createManualDiscoveryAccounts(root: string, credentials = createManualDiscoveryCredentialStore(root)) {
  function find(accounts: DiscoveryAccount[], id: string) {
    const account = accounts.find(item => item.id === id);
    if (!account) throw new DiscoveryFlowStorageError(404, "Account not found in this application and environment.");
    return account;
  }
  function checkVersion(actual: number, expected: number) {
    if (actual !== expected) throw new DiscoveryFlowStorageError(409, "Accounts changed. Reload this environment before trying again.");
  }
  function scope(input: DiscoveryScope): DiscoveryScope {
    return { origin: input.origin, environmentId: input.environmentId };
  }
  return {
    async environments(input: unknown) {
      const { origin } = parse(scopeOnly, input);
      return { ids: await listDiscoveryEnvironments(root, origin) };
    },
    async list(input: unknown) {
      return withDiscoveryWorkspace(root, parse(discoveryScopeSchema, input), async workspace => ({
        storage: credentials.mode,
        version: workspace.version,
        accounts: await Promise.all(workspace.accounts.map(async account => ({
          id: account.id, alias: account.name,
          ...await credentials.status(account).catch(() => ({ configured: false, version: null, unavailable: true })),
        }))),
      }));
    },
    async create(input: unknown) {
      const data = parse(create, input);
      if (containsDiscoveryCredential(data.alias, data.credentials)) throw new DiscoveryFlowStorageError(400, "Use an alias separate from either credential value.");
      return withDiscoveryWorkspace(root, scope(data), async current => {
        checkVersion(current.version, data.expectedWorkspaceVersion);
        const account = discoveryAccountSchema.parse({ ...scope(data), schemaVersion: 1, id: randomUUID(),
          name: data.alias, role: "QA test account", credentialRevision: 1 });
        await credentials.status(account);
        const next = await updateWorkspace(root, current, { ...current, accounts: [...current.accounts, account] });
        // Metadata first. An interrupted write can leave an unconfigured
        // profile, never an executable reference to an orphaned secret.
        await credentials.save(account, data.credentials, null);
        return { id: account.id, version: next.version };
      });
    },
    async rename(input: unknown) {
      const data = parse(rename, input);
      return withDiscoveryWorkspace(root, scope(data), async current => {
        checkVersion(current.version, data.expectedWorkspaceVersion);
        const account = find(current.accounts, data.accountId);
        const accounts = current.accounts.map(item => item.id === account.id ? { ...item, name: data.alias } : item);
        const next = await updateWorkspace(root, current, { ...current, accounts });
        return { version: next.version };
      });
    },
    async replace(input: unknown) {
      const data = parse(replace, input);
      return withDiscoveryWorkspace(root, scope(data), async current => {
        checkVersion(current.version, data.expectedWorkspaceVersion);
        const account = find(current.accounts, data.accountId);
        if (containsDiscoveryCredential(account.name, data.credentials)) throw new DiscoveryFlowStorageError(400, "Use an account alias separate from either credential value.");
        return credentials.save(account, data.credentials, data.expectedVersion);
      });
    },
    async remove(input: unknown) {
      const data = parse(remove, input);
      return withDiscoveryWorkspace(root, scope(data), async current => {
        checkVersion(current.version, data.expectedWorkspaceVersion);
        const account = find(current.accounts, data.accountId);
        await assertDiscoveryAccountUnused(root, current, account.id);
        if (credentials.mode === "session" && await discoveryCredentialRecordExists(root, account))
          throw new DiscoveryFlowStorageError(409, "This account has encrypted credentials. Start with its original vault key to delete it.");
        const status = await credentials.status(account);
        if (status.version !== data.expectedVersion) throw new DiscoveryFlowStorageError(409, "Credentials changed. Reload the account before removing it.");
        if (status.version) await credentials.remove(account, status.version);
        const next = await updateWorkspace(root, current, { ...current, accounts: current.accounts.filter(item => item.id !== account.id) });
        return { version: next.version };
      });
    },
  };
}
