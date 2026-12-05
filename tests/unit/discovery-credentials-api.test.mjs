import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../../dist/review-server.js";

const synthetic = { username: "fixture-account@example.test", password: "synthetic-vault-test" };
const key = () => randomBytes(32).toString("base64");

async function start(t, root, vaultKey) {
  const server = await createReviewServer(root, undefined, undefined, vaultKey, true, { experimentalMemory: true });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  const url = `http://127.0.0.1:${server.address().port}`;
  return async (path, body, headers) => {
    const response = await fetch(url + "/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    const output = await response.text();
    for (const value of Object.values(synthetic)) assert.ok(!output.includes(value));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: JSON.parse(output) };
  };
}

async function fixture(t, vaultKey = key()) {
  const root = await mkdtemp(join(tmpdir(), "credential-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const post = await start(t, root, vaultKey);
  const scope = { origin: "https://fixture.example.test", environmentId: randomUUID() };
  const accountId = randomUUID();
  const account = { ...scope, schemaVersion: 1, id: accountId, name: "Reviewer", role: "standard", credentialRevision: 1 };
  const identity = { ...scope, accountId };
  const first = (await post("discovery-flows/read", scope)).body;
  assert.equal((await post("discovery-credentials/status", identity)).status, 404);
  const { status, body: workspace } = await post("discovery-flows/save", {
    expectedVersion: 0, workspace: { ...first, accounts: [account] },
  });
  assert.equal(status, 200);
  return { root, post, identity, account, scope, workspace };
}

test("credential routes pin scope and version, only return metadata, and prevent account resurrection", async t => {
  const { root, post, identity, scope, account, workspace } = await fixture(t);
  const credential = (action, data = {}, headers) => post("discovery-credentials/" + action, { ...identity, ...data }, headers);
  const noCredentials = { status: 200, body: { configured: false, version: null } };
  assert.deepEqual(await credential("status"), noCredentials);
  assert.equal((await credential("status", { environmentId: randomUUID() })).status, 404);
  assert.equal((await credential("status", { origin: "https://another.example.test" })).status, 404);
  assert.equal((await credential("save", { expectedVersion: null, credentials: synthetic }, { Origin: "https://another.example.test" })).status, 403);
  assert.equal((await credential("save", { credentials: synthetic })).status, 400);
  const saved = await credential("save", { credentials: synthetic, expectedVersion: null });
  assert.equal(saved.status, 200);
  assert.deepEqual(await credential("status"), saved);
  assert.equal((await credential("resolve", { expectedVersion: saved.body.version })).status, 404);
  assert.equal((await credential("save", { credentials: synthetic, expectedVersion: null })).status, 409);
  assert.deepEqual((await post("discovery-flows/read", scope)).body, workspace);
  for (const directory of ["discovery-flows", "discovery-credentials"]) {
    for (const file of await readdir(join(root, directory))) {
      const bytes = await readFile(join(root, directory, file), "utf8");
      for (const secret of Object.values(synthetic)) assert.ok(!bytes.includes(secret));
    }
  }
  const rotated = await credential("save", { credentials: synthetic, expectedVersion: saved.body.version });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.version, saved.body.version);
  assert.equal((await credential("remove", { expectedVersion: saved.body.version })).status, 409);
  const deleteAccount = () => post("discovery-flows/save", { expectedVersion: workspace.version, workspace: { ...workspace, accounts: [] } });
  assert.equal((await deleteAccount()).status, 409);
  assert.deepEqual(await credential("remove", { expectedVersion: rotated.body.version }), noCredentials);
  const deleted = await deleteAccount();
  assert.equal(deleted.status, 200);
  assert.equal((await credential("status")).status, 404);
  assert.equal((await post("discovery-flows/save", {
    expectedVersion: deleted.body.version, workspace: { ...deleted.body, retiredAccountIds: [], accounts: [account] },
  })).status, 409);
});

test("missing or wrong keys fail closed without weakening account deletion rules", async t => {
  const { root, post, identity, workspace } = await fixture(t);
  const saved = await post("discovery-credentials/save", { ...identity, credentials: synthetic, expectedVersion: null });
  assert.equal(saved.status, 200);
  for (const [vaultKey, code] of [["", "unconfigured"], [key(), "unavailable"]]) {
    const locked = await start(t, root, vaultKey);
    const response = await locked("discovery-credentials/status", identity);
    assert.equal(response.status, 503);
    assert.equal(response.body.code, code);
    assert.equal((await locked("discovery-credentials/remove", { ...identity, expectedVersion: saved.body.version })).status, 503);
    assert.equal((await locked("discovery-flows/save", { expectedVersion: workspace.version, workspace: { ...workspace, accounts: [] } })).status, 409);
  }
});
