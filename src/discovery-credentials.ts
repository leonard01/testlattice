import { z } from "zod";
import {
  createDiscoveryCredentialVault,
  discoveryCredentialsInputSchema,
  discoveryCredentialVersionSchema,
} from "./discovery-credential-vault.js";
import { DiscoveryFlowStorageError, discoveryScopeSchema, withDiscoveryWorkspace } from "./discovery-flow-storage.js";

const accountRequest = discoveryScopeSchema.extend({ accountId: z.string().uuid() });
const saveRequest = accountRequest.extend({
  expectedVersion: discoveryCredentialVersionSchema.nullable(),
  credentials: discoveryCredentialsInputSchema,
});
const removeRequest = accountRequest.extend({ expectedVersion: discoveryCredentialVersionSchema });

export function createDiscoveryCredentials(root: string, key?: string) {
  return async function credentialOperation(action: "status" | "save" | "remove", input: unknown) {
    // Parse each write separately so no unrecognised fields reach the vault.
    const save = action === "save" ? saveRequest.safeParse(input) : undefined;
    const remove = action === "remove" ? removeRequest.safeParse(input) : undefined;
    const parsed = save ?? remove ?? accountRequest.safeParse(input);
    if (!parsed.success) throw new DiscoveryFlowStorageError(400, "Invalid discovery credential request");
    const { origin, environmentId, accountId } = parsed.data;
    return withDiscoveryWorkspace(root, { origin, environmentId }, async workspace => {
      const account = workspace.accounts.find(candidate => candidate.id === accountId);
      if (!account) throw new DiscoveryFlowStorageError(404, "Save the account in this application and environment first");
      const vault = createDiscoveryCredentialVault(root, key);
      if (save?.success) return vault.save(account, save.data.credentials, save.data.expectedVersion);
      if (remove?.success) return vault.remove(account, remove.data.expectedVersion);
      return vault.status(account);
    });
  };
}
