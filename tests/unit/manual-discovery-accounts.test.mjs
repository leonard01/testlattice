import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createManualDiscoveryAccounts } from "../../dist/manual-discovery-accounts.js";
import { createManualDiscoveryCredentialStore } from "../../dist/manual-discovery-credentials.js";
import { createDiscoveryElementStore } from "../../dist/discovery-element-store.js";
import { createManualDiscoveryFlowStore } from "../../dist/manual-discovery-flow-store.js";
import { randomUUID } from "node:crypto";

test("manual account lifecycle reuses the scoped vault and exposes metadata only", async t => {
  const root = await mkdtemp(join(tmpdir(), "manual-account-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 25).toString("base64");
  const origin = "http://fixture.example", environmentId = "00000000-0000-4000-8000-000000000001";
  const scope = { origin, environmentId };
  const accountsWithKey = key => createManualDiscoveryAccounts(root, createManualDiscoveryCredentialStore(root, key));
  const account = accountsWithKey(key);
  const credentials = { username: "fixture-source-name", password: "fixture-canary-pass-1" };
  const initial = await account.list(scope);
  assert.deepEqual(initial, { storage: "vault", version: 0, accounts: [] });
  const payload = { ...scope, alias: "Standard", credentials, expectedWorkspaceVersion: 0 };
  await assert.rejects(accountsWithKey("invalid").create(payload), { code: "unconfigured" });
  const first = await account.create(payload);
  const second = await account.create({ ...payload, alias: "Administrator", expectedWorkspaceVersion: first.version });
  const restart = accountsWithKey(key);
  const list = await restart.list(scope);
  assert.equal(list.accounts.length, 2);
  assert.ok(list.accounts.every(item => item.configured));
  assert.ok(!JSON.stringify(list).includes(credentials.password) && !JSON.stringify(list).includes(credentials.username));
  assert.deepEqual((await restart.list({ ...scope, environmentId: "00000000-0000-4000-8000-000000000002" })).accounts, []);
  assert.deepEqual((await restart.list({ ...scope, origin: origin + ".other" })).accounts, []);
  assert.deepEqual(await restart.environments({ origin }), { ids: [environmentId] });
  const old = list.accounts.find(item => item.id === first.id);
  const fields = { ...scope, accountId: first.id, expectedWorkspaceVersion: second.version };
  const unauthenticated = await accountsWithKey(Buffer.alloc(32, 20).toString("base64")).list(scope);
  assert.ok(unauthenticated.accounts.every(item => item.unavailable && !item.configured));
  const newSecret = { username: credentials.username, password: "fixture-canary-pass-2" };
  await assert.rejects(restart.replace({ ...fields, expectedVersion: null, credentials: newSecret }), { code: "conflict" });
  const replaced = await restart.replace({ ...fields, expectedVersion: old.version, credentials: newSecret });
  const renamed = await restart.rename({ ...fields, alias: "Renamed" });
  const after = await restart.list(scope);
  assert.ok(after.accounts.some(item => item.id === first.id && item.alias === "Renamed"));
  const files = await readdir(root, { recursive: true });
  for (const path of files.filter(path => path.endsWith(".json"))) {
    const content = await readFile(join(root, path), "utf8");
    for (const secret of [credentials.username, credentials.password, newSecret.password, key]) assert.ok(!content.includes(secret));
  }
  await assert.rejects(restart.remove({ ...fields, expectedWorkspaceVersion: renamed.version,
    expectedVersion: old.version, confirmed: true }), { status: 409 });
  await restart.remove({ ...fields, expectedWorkspaceVersion: renamed.version, expectedVersion: replaced.version, confirmed: true });
  assert.deepEqual((await restart.list(scope)).accounts.map(item => item.id), [second.id]);
});

test("session credentials expire and can be entered for an existing account without changing its encrypted record", async t => {
  const root = await mkdtemp(join(tmpdir(), "manual-account-session-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 19).toString("base64");
  const keyStore = createManualDiscoveryCredentialStore(root, key);
  const encrypted = createManualDiscoveryAccounts(root, keyStore);
  const scope = { origin: "http://fixture.example", environmentId: randomUUID() };
  const original = { username: "encrypted-user", password: "encrypted-original" };
  const temporary = { username: "session-user", password: "session-temporary" };
  const created = await encrypted.create({ ...scope, alias: "QA account", expectedWorkspaceVersion: 0, credentials: original });
  const [file] = await readdir(join(root, "discovery-credentials"));
  const path = join(root, "discovery-credentials", file);
  const before = await readFile(path, "utf8");
  const fields = { ...scope, accountId: created.id, expectedWorkspaceVersion: created.version };
  const store = createManualDiscoveryCredentialStore(root, "");
  const session = createManualDiscoveryAccounts(root, store);
  const initial = await session.list(scope);
  assert.deepEqual(initial, { storage: "session", version: created.version,
    accounts: [{ id: created.id, alias: "QA account", configured: false, version: null }] });
  const saved = await session.replace({ ...fields, expectedVersion: null, credentials: temporary });
  const account = { ...scope, id: created.id };
  assert.deepEqual(await store.resolve(account, saved.version), temporary);
  assert.deepEqual(await store.status({ ...account, environmentId: randomUUID() }), { configured: false, version: null });
  assert.deepEqual(await store.status({ ...account, origin: "http://other.example" }), { configured: false, version: null });
  await assert.rejects(session.replace({ ...fields, expectedVersion: null, credentials: original }), { code: "conflict" });
  await assert.rejects(session.remove({ ...fields, expectedVersion: saved.version, confirmed: true }), /original vault key/);
  assert.equal((await session.list(scope)).accounts[0].version, saved.version);
  assert.equal(await readFile(path, "utf8"), before);
  assert.deepEqual(await createManualDiscoveryAccounts(root, createManualDiscoveryCredentialStore(root, "")).list(scope), initial);
  const keyedVersion = (await encrypted.list(scope)).accounts[0].version;
  assert.deepEqual(await keyStore.resolve({ ...account, schemaVersion: 1, name: "QA account", role: "QA test account", credentialRevision: 1 }, keyedVersion), original);
});

test("a credential flow pins secret and page revisions while blocking rotation and deletion", async t => {
  const root = await mkdtemp(join(tmpdir(), "manual-flow-account-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = "http://localhost:3801", url = origin + "/login";
  const environmentId = "00000000-0000-4000-8000-000000000001";
  const scope = { origin, environmentId };
  const credentials = createManualDiscoveryCredentialStore(root, "");
  const accounts = createManualDiscoveryAccounts(root, credentials);
  const elements = createDiscoveryElementStore(root);
  const flows = createManualDiscoveryFlowStore(root, elements, credentials);
  const original = { username: "fixture-user-1", password: "fixture-secret-1" };
  const created = await accounts.create({ ...scope, alias: "Fixture alias", credentials: original, expectedWorkspaceVersion: 0 });
  const element = { id: randomUUID(), name: "textbox1", type: "textbox", visible: true, disabled: false, readOnly: false,
    flowFieldEvidence: "password", flowFieldFingerprint: "a".repeat(64),
    locator: { strategy: "css", selector: "html > body:nth-of-type(1) > input:nth-of-type(1)", matches: 1 },
    actions: ["Enter text", "Clear text"] };
  const scan = elements.registerScan(url, { requestedPageMatched: true, status: "observed", elements: [element], observedAt: new Date().toISOString() });
  await elements.save({ url, scanId: scan.scanId, selected: [{ id: element.id, name: "Password input" }], expectedRevision: 0 });
  const step = { id: randomUUID(), elementId: element.id, action: "password" };
  const draft = { url, name: "Bound fixture flow", account: { environmentId, accountId: created.id }, steps: [step], expectedRevision: 0 };
  await assert.rejects(flows.save({ ...draft, steps: [{ ...step, value: "raw plaintext" }] }), { status: 400 });
  const saved = await flows.save(draft);
  const selection = { url, id: saved.flows[0].id, expectedRevision: 1, expectedElementRevision: 1 };
  await assert.rejects(flows.prepareVerification(selection), { status: 400 });
  const listed = await accounts.list(scope);
  const changes = { ...scope, expectedWorkspaceVersion: listed.version, expectedVersion: listed.accounts[0].version, accountId: created.id };
  let enter, release;
  const started = new Promise(resolve => { enter = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const pending = flows.verify(selection, async () => { throw Error("Unexpected ordinary runner"); }, async (_snapshot, _account, values) => {
    enter();
    await hold;
    assert.equal(values.password === original.password, true);
    return "completed";
  });
  try {
    await Promise.race([started, pending]);
    await assert.rejects(accounts.replace({ ...changes, credentials: { ...original, password: "fixture-secret-2" } }), { status: 409 });
    await assert.rejects(flows.remove({ url, id: selection.id, expectedRevision: 1, confirmed: true }), { status: 409 });
  } finally { release(); }
  assert.equal(await pending, "completed");
  await assert.rejects(accounts.remove({ ...changes, confirmed: true }), error => error.status === 409 && error.message.includes("Bound fixture flow"));
  await flows.remove({ url, id: selection.id, expectedRevision: 1, confirmed: true });
  await accounts.remove({ ...changes, confirmed: true });
  assert.deepEqual((await accounts.list(scope)).accounts, []);
});

test("older textbox identities need a confirmed exact-page evidence refresh before classification", async t => {
  const root = await mkdtemp(join(tmpdir(), "manual-input-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createDiscoveryElementStore(root);
  const url = "http://localhost:3801/login";
  const original = { id: randomUUID(), name: "Username candidate", type: "textbox", visible: true, disabled: false, readOnly: false,
    flowTextEntry: true, locator: { strategy: "css", selector: "html > body:nth-of-type(1) > input:nth-of-type(1)", matches: 1 },
    actions: ["Enter text", "Clear text"] };
  const base = { requestedPageMatched: true, status: "observed", observedAt: new Date().toISOString() };
  const first = store.registerScan(url, { ...base, elements: [original] });
  await store.save({ url, scanId: first.scanId, expectedRevision: 0, selected: [{ id: original.id, name: "Existing input" }] });
  const dependencies = async () => [];
  await assert.rejects(store.classify({ url, id: original.id, expectedRevision: 1, classification: "username" }, dependencies), { status: 409 });
  const observed = { ...original, id: randomUUID(), flowFieldEvidence: "text", flowUsernameInput: true, flowFieldFingerprint: "b".repeat(64) };
  const scan = store.registerScan(url, { ...base, elements: [observed] });
  const update = { url, id: original.id, scanId: scan.scanId, observedId: observed.id, expectedRevision: 1 };
  await assert.rejects(store.reviewEvidence(update, dependencies), { status: 400 });
  const refreshed = await store.reviewEvidence({ ...update, confirmed: true }, dependencies);
  assert.equal(refreshed.elements[0].id, original.id);
  assert.equal(refreshed.elements[0].name, "Existing input");
  const classified = await store.classify({ url, id: original.id, expectedRevision: 2, classification: "username" }, dependencies);
  assert.equal(classified.elements[0].credentialField, "username");
});
