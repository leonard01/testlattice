import { test } from "node:test";
import assert from "node:assert/strict";
import { autoLayout, cardHeight, cardWidth, connections, connector, pathProblem, projectPath } from "../../demo/visual-model.js";

const home = "http://127.0.0.1/", result = home + "catalog?q=a+b";
const view = {
  definition: { steps: [
    { id: "initial-navigation", action: { kind: "navigate", url: home } },
    { id: "search", description: "Search", action: { kind: "click" } },
    { id: "check", description: "Find text", action: { kind: "assert-text", expected: "Two  spaces" } },
  ] },
  flowSource: { name: "Search books", id: "books", revision: 7, steps: [
    { id: "search", pageUrl: home, destinationUrl: result, timeoutMs: 5000, waitForNextMs: 3000 },
    { id: "check", pageUrl: result, componentPath: ["Results · rev 3"] },
  ] },
};
const blocks = [{ key: "one", view }];
const expanded = new Set(["one"]);

test("expanded flows reference the original steps, timing, exact page and pinned provenance", () => {
  const original = structuredClone(view);
  const nodes = projectPath(blocks, expanded);
  assert.deepEqual(nodes.map(n => n.kind), ["Start", "Reusable flow", "Action", "Page transition", "Verification", "End"]);
  assert.equal(nodes[1].detail, "2 steps · 2 pages · rev 7");
  assert.equal(nodes[2].source, view.flowSource.steps[0]);
  assert.equal(nodes[3].destination, result);
  assert.equal(nodes[4].source, view.flowSource.steps[1]);
  assert.equal(nodes[4].step, view.definition.steps[2]);
  assert.equal(nodes[4].detail, "Two  spaces");
  assert.deepEqual(projectPath(blocks, new Set()).map(n => n.id), ["start", "one", "end"]);
  assert.deepEqual(view, original);
});

test("repeated instances have separate identities and incompatible pages remain disconnected", () => {
  const nodes = projectPath([...blocks, { key: "two", view }], new Set(["one", "two"]));
  assert.equal(new Set(nodes.map(n => n.id)).size, nodes.length);
  const edges = connections(nodes, new Set());
  assert.equal(edges.some(edge => edge.to === "two"), false);
  assert.match(pathProblem(nodes, edges), /Disconnected pages/);
});

test("only the canonical directed sequence passes path validation", () => {
  const nodes = projectPath(blocks, expanded);
  const edges = connections(nodes, new Set());
  assert.equal(pathProblem(nodes, edges), "");
  for (const invalid of [connections(nodes, new Set(["one"])), [...edges, edges[0]],
    [...edges.slice(1), { from: "start", to: "end" }], [...edges.slice(0,-1), { from: "end", to: "start" }]])
    assert.match(pathProblem(nodes, invalid), /Disconnected/);
  assert.throws(() => projectPath([{ key: "bad", view: { ...view, flowSource: { steps: [] } } }], expanded), /identities/);
});

test("layout and manual motion preserve order and definition, and move arrow endpoints", () => {
  const nodes = projectPath(blocks, expanded);
  const before = structuredClone(nodes);
  const layout = autoLayout(nodes);
  const points = [...layout.values()];
  for (const [i, a] of points.entries()) for (const b of points.slice(i + 1))
    assert.ok(Math.abs(a.x - b.x) > cardWidth || Math.abs(a.y - b.y) > cardHeight);
  const original = connector(points[0], points[1]);
  points[1].x += 310;
  assert.notEqual(connector(points[0], points[1]), original);
  assert.deepEqual(nodes, before);
  assert.notDeepEqual(layout, autoLayout(nodes));
});

test("ordinary approved definitions keep explicit navigation and zero-count assertions", () => {
  const definition = { steps: [view.definition.steps[0], { id: "count", action: { kind: "assert-count", expected: 0 } }] };
  const nodes = projectPath([{ key: "test", view: { definition } }], new Set());
  assert.deepEqual(nodes.map(n => n.kind), ["Start", "Page transition", "Verification", "End"]);
  assert.equal(nodes[2].detail, 0);
});
