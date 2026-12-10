import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PNG } from "pngjs";
import { createElementPreviewStore } from "../../dist/discovery-element-previews.js";

test("preview frames enforce pixel bounds, exact ownership and page-scoped cleanup", () => {
  const store = createElementPreviewStore();
  const reviewId = randomUUID(), elementId = randomUUID(), url = "http://127.0.0.1:3201/preview";
  const other = url + "/other";
  const selector = "html > body:nth-of-type(1) > button:nth-of-type(1)";
  const element = { id: elementId, locator: { selector } };
  const png = new PNG({ width: 100, height: 80 });
  png.data.fill(255);
  const frame = {
    image: PNG.sync.write(png),
    viewport: { width: 100, height: 80, dpr: 2, scrollX: 0, scrollY: 413 },
    targets: [{ selector, bounds: { x: 40, y: 30, width: 12, height: 10 } }],
  };
  assert.equal(store.retain(reviewId, url, { ...frame, image: Buffer.from("not PNG") }, [element]), undefined);
  assert.equal(store.retain(reviewId, url, { ...frame, viewport: { ...frame.viewport, width: 99 } }, [element]), undefined);
  for (const x of [-12, 100, NaN, Infinity])
    assert.equal(store.retain(reviewId, url, { ...frame, targets: [{ selector, bounds: { ...frame.targets[0].bounds, x } }] }, [element]), undefined);

  const retained = store.retain(reviewId, url, frame, [element]);
  const second = store.retain(reviewId, other, frame, [element]);
  const input = { observationId: retained.id, reviewId, url, elementId, contextPx: 32 };
  const active = id => id === reviewId;
  for (const overrides of [{ reviewId: randomUUID() }, { url: other }, { observationId: "../unsafe" }, { elementId: randomUUID() }])
    assert.equal(store.read({ ...input, ...overrides }, active), undefined);
  assert.equal(store.read(input, () => false), undefined);
  const crop = PNG.sync.read(store.read(input, active).image);
  assert.equal(crop.width, 76);
  assert.equal(crop.height, 72);
  const pixel = (x, y) => [...crop.data.subarray((y * crop.width + x) * 4, (y * crop.width + x) * 4 + 4)];
  assert.deepEqual(pixel(31, 29), [255, 195, 46, 255]);
  assert.deepEqual(pixel(34, 34), [255, 255, 255, 255]);

  const exact = store.read({ ...input, contextPx: 0 }, active);
  const exactImage = PNG.sync.read(exact.image);
  assert.deepEqual([exactImage.width, exactImage.height], [12, 10]);
  assert.deepEqual(exact.context, { top: 0, right: 0, bottom: 0, left: 0 });
  const expanded = store.read({ ...input, contextPx: 256 }, active);
  assert.deepEqual(expanded.context, { top: 30, right: 48, bottom: 40, left: 40 });
  assert.deepEqual([PNG.sync.read(expanded.image).width, PNG.sync.read(expanded.image).height], [100, 80]);
  for (const contextPx of [-1, 257, 1.2, "64"]) assert.equal(store.read({ ...input, contextPx }, active), undefined);
  const defaultCrop = store.read({ reviewId, observationId: retained.id, url, elementId }, active);
  assert.deepEqual(defaultCrop.context, expanded.context);

  store.forgetPage(reviewId, url);
  assert.deepEqual(store.read(input, active), { reason: "replaced" });
  assert.equal(store.read({ ...input, elementId: randomUUID() }, active), undefined);
  assert(Buffer.isBuffer(store.read({ ...input, url: other, observationId: second.id }, active).image));
  store.close(reviewId);
  assert.equal(store.read({ ...input, url: other, observationId: second.id }, active), undefined);

  const transient = store.retain(reviewId, url, frame, [element]);
  const transientInput = { ...input, observationId: transient.id };
  assert(Buffer.isBuffer(store.read(transientInput, active).image));
  assert.equal(createElementPreviewStore().read(transientInput, active), undefined);
  for (let index = 0; index < 100; index++) store.retain(reviewId, other, frame, [element]);
  assert.deepEqual(store.read(transientInput, active), { reason: "evicted" });
  const latest = store.retain(reviewId, url, frame, [element]);
  const expiringInput = { ...input, observationId: latest.id };
  const now = Date.now;
  try {
    Date.now = () => now() + 31 * 60_000;
    assert.deepEqual(store.read(expiringInput, active), { reason: "expired" });
  } finally {
    Date.now = now;
    store.clear();
  }
});
