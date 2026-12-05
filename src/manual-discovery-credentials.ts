import { randomUUID } from "node:crypto";
import { createDiscoveryCredentialVault, DiscoveryCredentialVaultError, type DiscoveryCredentials } from "./discovery-credential-vault.js";
import type { DiscoveryAccount } from "./discovery-flow.js";

export function createManualDiscoveryCredentialStore(root: string, key = process.env.DISCOVERY_VAULT_KEY) {
  if (key) {
    // Keep key validation lazy so an invalid key cannot prevent ordinary workflows from starting.
    const vault = () => createDiscoveryCredentialVault(root, key);
    return {
      mode: "vault" as const,
      status: async (account: DiscoveryAccount) => vault().status(account),
      save: (account: DiscoveryAccount, values: DiscoveryCredentials, expectedVersion: string | null) => vault().save(account, values, expectedVersion),
      resolve: (account: DiscoveryAccount, expectedVersion: string) => vault().resolve(account, expectedVersion),
      remove: (account: DiscoveryAccount, expectedVersion: string) => vault().remove(account, expectedVersion),
    };
  }

  // One instance per review server. Account metadata and saved flows outlive it.
  const records = new Map<string, { version: string; values: DiscoveryCredentials }>();
  const identity = (account: DiscoveryAccount) => JSON.stringify([account.origin, account.environmentId, account.id]);
  function checkVersion(account: DiscoveryAccount, expectedVersion: string | null) {
    const record = records.get(identity(account));
    if ((record?.version ?? null) !== expectedVersion)
      throw new DiscoveryCredentialVaultError("conflict", "Credentials changed; refresh account status");
    return record;
  }
  return {
    mode: "session" as const,
    async status(account: DiscoveryAccount) {
      const version = records.get(identity(account))?.version ?? null;
      return { configured: version !== null, version };
    },
    async save(account: DiscoveryAccount, values: DiscoveryCredentials, expectedVersion: string | null) {
      checkVersion(account, expectedVersion);
      const version = randomUUID();
      records.set(identity(account), { version, values: { ...values } });
      return { configured: true as const, version };
    },
    async resolve(account: DiscoveryAccount, expectedVersion: string) {
      const record = checkVersion(account, expectedVersion);
      if (!record) throw new DiscoveryCredentialVaultError("unavailable", "Credentials are not configured");
      return { ...record.values };
    },
    async remove(account: DiscoveryAccount, expectedVersion: string) {
      checkVersion(account, expectedVersion);
      records.delete(identity(account));
      return { configured: false as const, version: null };
    },
  };
}
