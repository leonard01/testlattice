import { test } from "node:test";
import assert from "node:assert/strict";
import { autoLayout, connections, draftSlot, editHistory, palette, projectPath, reorder } from "../../demo/visual-model.js";

const page = "http://127.0.0.1:3203/?suite=setup";
const slots = palette.map((kind, i) => draftSlot(kind, String(i), page));
const path = blocks => projectPath(blocks, new Set(), page);

test("a new draft has two protected terminals and incomplete nodes have no executable steps", () => {
  assert.deepEqual(path([]).map(node => node.id), ["start", "end"]);
  for (const kind of ["Start", "End", "Branch"]) assert.throws(() => draftSlot(kind, "x", page));
  const interior = path(slots).slice(1, -1);
  assert.deepEqual(interior.map(n => n.kind), ["Action", "Verification", "Reusable flow", "Page transition"]);
  assert.ok(interior.every(n => n.incomplete && !n.step && n.page === page));
});

test("explicit ordering and insertion preserve identities, independent of placement and arrow gaps", () => {
  const original = structuredClone(slots);
  const reordered = reorder(slots, "3", -1);
  assert.deepEqual(reordered.map(b => b.key), ["0", "1", "3", "2"]);
  assert.equal(reordered[2], slots[3]);
  assert.equal(reorder(slots, "0", -1), slots);
  assert.equal(reorder(slots, "start", 1), slots);
  const nodes = path(reordered);
  const layout = autoLayout(nodes, true);
  layout.get("0").y += 500;
  assert.deepEqual(connections(nodes, new Set(["3"])), [
    { from: "start", to: "0" }, { from: "0", to: "1" }, { from: "3", to: "2" }, { from: "2", to: "end" },
  ]);
  assert.deepEqual(slots, original);
});

test("history restores edit boundaries, invalidates redo on new edits and respects its limit", () => {
  const history = editHistory(2);
  const empty = [], one = slots.slice(0, 1), two = slots.slice(0, 2);
  history.remember(empty);
  history.remember(one);
  history.remember(two);
  assert.equal(history.undo(slots), two);
  assert.equal(history.undo(two), one);
  assert.equal(history.canUndo, false);
  assert.equal(history.redo(one), two);
  history.remember(two);
  assert.equal(history.canRedo, false);
  assert.equal(history.redo(slots), slots);
});
