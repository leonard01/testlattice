import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryScanHistory } from "../../dist/discovery-scan-history.js";

test("scan history is bounded, ordered, deduplicated and persists independently of saved elements", async t => {
  const root = await mkdtemp(join(tmpdir(), "discovery-scan-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = createDiscoveryScanHistory(root);
  assert.deepEqual(await history.list(), []);
  const addresses = Array.from({ length: 34 }, (_, index) => `https://example.test/${index}`);
  await Promise.all(addresses.map(address => createDiscoveryScanHistory(root).record(address)));
  await history.record(addresses.at(-2));
  await history.record("https://example.test/auth?secret=fixture");
  const expected = addresses.slice(-30).reverse();
  [expected[0], expected[1]] = [expected[1], expected[0]];
  assert.deepEqual(await createDiscoveryScanHistory(root).list(), expected);
  const file = join(root, "discovery-scan-history.json");
  await writeFile(file, "invalid fixture");
  await assert.rejects(history.list());
  await assert.rejects(history.record("https://example.test/new"));
  assert.equal(await readFile(file, "utf8"), "invalid fixture");
});
