import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryAuth, defaultDiscoveryEnvironment, supportsDiscoveryAuthEntry } from "../../dist/discovery-auth.js";
import { discoveryFingerprint, writeDiscoveryAuthMemory } from "../../dist/discovery-auth-memory.js";
import { containsDiscoveryCredential, createDiscoveryCredentialVault } from "../../dist/discovery-credential-vault.js";
import { readDiscoveryFlowWorkspace, saveDiscoveryFlowWorkspace } from "../../dist/discovery-flow-storage.js";

test("generation uses exactly one current vault version and withholds reverted profiles and negative instructions", async t => {
  const root = await mkdtemp(join(tmpdir(), "auth-memory-current-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = randomBytes(32).toString("base64");
  const vault = createDiscoveryCredentialVault(root, key);
  const auth = createDiscoveryAuth(root, key);
  const scope = { origin: "https://example.test", environmentId: defaultDiscoveryEnvironment };
  const account = { ...scope, schemaVersion: 1, id: randomUUID(), name: "Member", role: "User", credentialRevision: 1 };
  const flow = { ...scope, schemaVersion: 1, id: randomUUID(), revision: 1, name: "Sign-in", kind: "authentication", entryPath: "/login", steps: [] };
  let workspace = await readDiscoveryFlowWorkspace(root, scope);
  const save = next => saveDiscoveryFlowWorkspace(root, { expectedVersion: workspace.version, workspace: { ...workspace, ...next } });
  workspace = await save({ accounts: [account], flows: [flow] });
  const persistedFlow = workspace.flows[0];
  const persistedAccount = workspace.accounts[0];
  const secret = { username: "fixture-account", password: "fixture-password" };
  const first = await vault.save(persistedAccount, secret, null);
  const memory = version => ({
    id: randomUUID(), verifiedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), states: [],
    pin: { flowId: flow.id, flowRevision: 1, flowFingerprint: discoveryFingerprint(persistedFlow), accountId: account.id,
      profileFingerprint: discoveryFingerprint(persistedAccount), credentialVersion: version },
  });
  const instruction = "Sign in as Member\nVerify Dashboard";
  const offer = (requirements = instruction, path = "/login") => auth.offer(scope.origin + path, requirements);
  const historical = memory(first.version);
  await writeDiscoveryAuthMemory(root, scope, [historical]);
  assert.equal((await offer()).memoryId, historical.id);
  assert.equal(await offer(instruction, "/login?next=dashboard"), undefined);
  assert.equal(await offer("Sign in as Member\nUse an intentionally expired password"), undefined);
  const replacement = await vault.save(persistedAccount, secret, first.version);
  assert.equal(await offer(), undefined);
  const current = memory(replacement.version);
  await writeDiscoveryAuthMemory(root, scope, [historical, current]);
  assert.equal((await offer()).memoryId, current.id);
  workspace = await save({ accounts: [{ ...workspace.accounts[0], role: "Administrator" }] });
  assert.equal(await offer(), undefined);
  workspace = await save({ accounts: [{ ...workspace.accounts[0], role: account.role }] });
  assert.equal(workspace.accounts[0].profileRevision, 3);
  assert.equal(await offer(), undefined);
});

test("current entry must uniquely support the retained flow's first action", () => {
  const url = "https://example.test/login";
  const control = { kind: "textbox", name: "Email", label: "Email", type: "email" };
  const step = { id: randomUUID(), kind: "fill-credential", field: "username", target: { strategy: "label", name: "Email" } };
  const snapshot = { url, title: "Sign in", headings: [], statusText: [], sampleText: [] };
  assert.equal(supportsDiscoveryAuthEntry({ ...snapshot, controls: [control] }, url, [step]), true);
  for (const controls of [[], [control, control], [{ ...control, disabled: true }], [{ ...control, hidden: true }], [{ ...control, type: "password" }]]) {
    assert.equal(supportsDiscoveryAuthEntry({ ...snapshot, controls }, url, [step]), false);
  }
  assert.equal(supportsDiscoveryAuthEntry({ ...snapshot, url: url + "/moved", controls: [control] }, url, [step]), false);
});

test("credential detection blocks copied values and tolerates incidental short substrings", () => {
  const credentials = { username: "a", password: "synthetic@fixture" };
  assert.equal(containsDiscoveryCredential("/dashboard", credentials), false);
  assert.equal(containsDiscoveryCredential("Standard account", credentials), false);
  assert.equal(containsDiscoveryCredential("/users/a/details", credentials), true);
  assert.equal(containsDiscoveryCredential("/fixture/synthetic%40fixture", credentials), true);
});
