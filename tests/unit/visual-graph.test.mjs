import { test } from "node:test";
import assert from "node:assert/strict";
import { candidates, groupVisits, hasWaitTarget, inspectGraph, pageIssues, pagesOf, removeVertex, splitEdge,
  swapNeighbour, transitionProblem, triggerPin } from "../../demo/visual-graph.js";
import { draftProblem } from "../../demo/visual-model.js";

const edge = (from, to) => ({ from, to });
const chain = (...ids) => ids.slice(1).map((to, i) => edge(ids[i], to));
const a = "http://127.0.0.1:3203/?q=red", b = a.replace("red", "blue");
const pages = new Set([a, b]);
const input = [edge("a", "end"), edge("b", "a"), edge("start", "b")];
const graph = inspectGraph(["a", "b"], input);

test("traversal requires every key on the authored path regardless of array order", () => {
  assert.deepEqual(graph.order, ["start", "b", "a", "end"]);
  assert.equal(graph.prior.get("a"), "b");
  assert.equal(graph.next.get("b"), "a");
  for (const links of [[], input.slice(1), input.slice(0, 2), chain("start", "end")]) {
    const partial = inspectGraph(["a", "b"], links);
    assert.equal(partial.complete, false);
    assert.deepEqual(partial.order, []);
    assert.equal(partial.fragments.flat().length, 4);
  }
});

test("reject malformed identities, duplicate endpoints, terminal misuse and cycles in isolated fragments", () => {
  for (const [links, reason] of [
    [[null], /Unknown/], [[edge("a", "missing")], /Unknown/], [[edge("a", "a")], /itself/],
    [[edge("b", "start")], /Start/], [[edge("end", "b")], /End/],
    [[edge("b", "a"), edge("b", "a")], /already/],
    [[edge("a", "b"), edge("a", "end")], /Branch/], [[edge("a", "end"), edge("b", "end")], /Merg/],
    [[edge("start", "end"), ...chain("a", "b", "a")], /cycle/],
  ]) assert.match(inspectGraph(["a", "b"], links).error, reason);
  for (const keys of [["a", "a"], ["start"], ["end"], [""]]) assert.ok(inspectGraph(keys, []).error);
});

test("atomic edge insertion, swap and safe removal never bridge an unrelated fragment", () => {
  const before = structuredClone(input);
  const added = splitEdge(input, "a", "x");
  assert.deepEqual(inspectGraph(["x", "a", "b"], added).order, ["start", "b", "x", "a", "end"]);
  assert.throws(() => splitEdge([], "a", "x"));
  assert.equal(splitEdge(input, null, "x"), input);
  assert.deepEqual(inspectGraph(["a", "b"], removeVertex(added, "x")).order, graph.order);
  assert.deepEqual(removeVertex([edge("a", "b"), edge("start", "x")], "x"), [edge("a", "b")]);
  const swapped = swapNeighbour(graph, input, "a", true);
  assert.deepEqual(inspectGraph(["a", "b"], swapped).order, ["start", "a", "b", "end"]);
  assert.equal(swapNeighbour(graph, input, "b", true), input);
  assert.deepEqual(input, before);
});

const items = new Map([["start", { page: a }], ["a", { page: a }], ["b", { page: b }], ["end", {}]]);
test("suggestions keep exact pages, respect dismissal and cannot repair the authored path", () => {
  const partial = inspectGraph(["a", "b"], [edge("a", "b"), edge("b", "end")]);
  const before = structuredClone(partial);
  const [offer] = candidates(partial, items, pages, new Set());
  assert.equal(offer.from, "start");
  assert.equal(offer.to, "a");
  assert.deepEqual(candidates(partial, items, pages, new Set([offer.token])), []);
  assert.deepEqual(candidates(partial, new Map(items).set("a", { page: b }), pages, new Set()), []);
  assert.deepEqual(candidates(partial, items, new Set([b]), new Set()), []);
  assert.deepEqual(partial, before);
  assert.deepEqual(candidates(graph, items, pages, new Set()), []);
});

test("exact page continuity uses pinned flow entry and exit even for disconnected fragments", () => {
  const flow = { view: { definition: { steps: [{ action: { kind: "navigate", url: a } }] },
    flowSource: { steps: [{ pageUrl: a, destinationUrl: b }] } } };
  assert.deepEqual(pagesOf(flow), { entry: a, exit: b });
  const blocks = new Map(items).set("b", flow).set("a", { page: b });
  assert.equal(pageIssues(graph, blocks, pages).size, 0);
  assert.match(pageIssues(graph, blocks, new Set([a])).get("b"), /unavailable/);
  const fragments = inspectGraph(["a", "b"], [edge("b", "a")]);
  assert.match(pageIssues(fragments, items, pages).get("a"), /mismatch/);
  assert.match(pageIssues(fragments, new Map(items).set("b", {}), pages).get("a"), /unknown/);
});

test("interaction transitions pin the actual prior click, respect observation limits and never become navigation", () => {
  const click = { kind: "Action", key: "b", page: a, action: "click",
    target: { id: "saved", revision: 3, targetIdentity: "identity", canTriggerTransition: true } };
  const transition = { kind: "Page transition", page: a, destination: b, mode: "interaction", trigger: triggerPin(click) };
  const through = inspectGraph(["b", "a", "switch"], chain("start", "b", "switch", "a", "end"));
  const sequence = new Map(items).set("b", click).set("switch", { ...transition, key: "switch" });
  assert.equal(hasWaitTarget(through, sequence, "b"), false);
  sequence.set("a", { kind: "Verification", page: b });
  assert.equal(hasWaitTarget(through, sequence, "b"), true);
  assert.equal(hasWaitTarget(graph, sequence, "a"), false);
  sequence.set("switch", { ...transition, key: "switch", mode: "navigate" });
  assert.equal(hasWaitTarget(through, sequence, "b"), false);
  assert.ok(transition.trigger);
  for (const previous of [undefined, { ...click, key: "copy" }, { ...click, action: "fill" },
    { ...click, target: { ...click.target, revision: 4 } }, { ...click, target: { ...click.target, canTriggerTransition: false } }])
    assert.match(transitionProblem(transition, previous), /preceding/);
  for (const windowMs of [1000, 3000, 15000]) assert.match(transitionProblem({ ...transition, windowMs }, click), /review required/);
  for (const windowMs of [0, 2500, 16000]) assert.match(transitionProblem({ ...transition, windowMs }, click), /observation/);
  assert.equal(transitionProblem({ ...transition, mode: "navigate" }), "");
  assert.match(transitionProblem({ ...transition, mode: "navigate", destination: "https://example.invalid" }), /Unsupported/);
  const linked = { kind: "Verification", assertion: "assert-new-text", expected: "Added", afterKey: "b", page: a };
  assert.equal(draftProblem(linked, undefined, click), "");
  assert.match(draftProblem(linked, undefined, undefined), /preceding/);
});

test("grouping keeps repeated visits distinct and leaves fragments without a visit number", () => {
  const rows = [{ id: "a", page: a }, { id: "to-b", kind: "Page transition", page: a, destination: b },
    { id: "b", page: b, count: 3 }, { id: "back", kind: "Page transition", page: b, destination: a }, { id: "again", page: a }];
  const before = structuredClone(rows);
  assert.deepEqual(groupVisits(rows, true).map(v => [v.number, v.page, v.count]), [[1, a, 2], [2, b, 4], [3, a, 1]]);
  assert.ok(groupVisits(rows, false).every(v => v.number === undefined));
  assert.deepEqual(groupVisits(rows.slice(0, -1), true).map(v => v.count), [2, 4, 0]);
  assert.equal(groupVisits([rows[0], rows[2]], true)[1].number, undefined);
  assert.deepEqual(rows, before);
});
