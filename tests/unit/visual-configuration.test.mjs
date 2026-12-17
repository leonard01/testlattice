import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { authoredStepSchema, createManualDiscoveryFlowStore } from "../../dist/manual-discovery-flow-store.js";
import { testStepSchema } from "../../dist/schema.js";
import { draftProblem, draftTitle, projectPath, replaceFields, samePin } from "../../demo/visual-model.js";

const page = "http://127.0.0.1:3203/", id = randomUUID(), elementId = randomUUID();
const target = { page, revision: 2, id: elementId, targetIdentity: "original", name: "Project name",
  selector: "html > input:nth-of-type(1)", actions: [{ id: "fill", label: "Enter text", needsValue: true },
    { id: "clear", label: "Clear text", needsValue: false }] };
const catalogue = { url: page, elementRevision: 2, elements: [target] };
const action = { key: "first", page, kind: "Action", target, action: "fill", value: "  0  " };
const check = { key: "second", page, kind: "Verification", by: "saved", target, assertion: "assert-text",
  match: "exact", scope: "target", expected: "  " };

test("draft picker excludes credential fields and actions even when credential discovery is enabled", async () => {
  const base = { id: elementId, name: "Project", type: "textbox", locator: { selector: target.selector },
    flowFieldEvidence: "text", flowTextEntry: true, flowFieldFingerprint: "private-field-evidence" };
  const store = createManualDiscoveryFlowStore(".", {
    nativeSubmitters: () => new Set(),
    recall: async () => ({ revision: 1, elements: [
      base, { ...base, id: randomUUID(), credentialField: "username" },
      ...["blocked", "username", "password"].map(flowFieldEvidence => ({ ...base, id: randomUUID(), flowFieldEvidence })),
      { id: randomUUID(), type: "button", name: "Continue", locator: base.locator },
    ] }),
  }, {}, true);
  const result = await store.draftTargets(page);
  assert.deepEqual(result.elements.map(item => item.actions.map(action => action.id)), [["fill", "clear"], ["click"]]);
  assert.doesNotMatch(JSON.stringify(result), /private-field-evidence|credential|username|password|submit/i);
});

test("draft targets require exact page, ID, revision, identity and offered interaction", () => {
  assert.equal(draftTitle(action), "Enter text Project name");
  assert.equal(draftTitle({ ...action, description: "Keep this" }), "Keep this");
  assert.equal(draftProblem(action, catalogue), "");
  for (const change of [{ url: page + "other" }, { elementRevision: 3 }, { elements: [] },
    ...[{ id: randomUUID() }, { targetIdentity: "changed" }, { actions: [] }].map(fields =>
      ({ elements: [{ ...target, ...fields }] }))])
    assert.ok(draftProblem(action, { ...catalogue, ...change }));
  for (const change of [{ page: page + "other" }, { action: "password" }, { action: "click" }, { action: "clear" }])
    assert.ok(draftProblem({ ...action, ...change }, catalogue));
  assert.equal(draftProblem({ ...action, action: "clear", value: undefined }, catalogue), "");
});

test("value and timing feedback agree with the authored interaction schema", () => {
  for (const [kind, values] of Object.entries({
    fill: ["", "  ", " 0 ", "x".repeat(501)], "select-option": ["", "0", " false "],
    "enter-number": ["0", " 0", "-.4", "1e309"], "set-slider": ["0", "1.5", "1a"],
    "set-time": ["00:00", "24:00"], "set-color": ["#00bB00", "red"], "set-date": ["2024-02-29", "2023-02-29"],
  })) {
    const item = { ...target, actions: [{ id: kind, needsValue: true }] };
    for (const value of values) {
      const step = { id, elementId, action: kind, value };
      const issue = draftProblem({ ...action, ...step, target: item }, { ...catalogue, elements: [item] });
      assert.equal(!issue, authoredStepSchema.safeParse(step).success, kind + " / " + value);
    }
  }
  for (const time of [undefined, 0, 999, 1000, 3000, 5000, 10000, 15000, 16000, "1000"]) {
    const timing = { timeoutMs: time, waitForNextMs: time };
    assert.equal(!draftProblem({ ...action, ...timing }, catalogue, undefined, true),
      authoredStepSchema.safeParse({ id, elementId, action: "fill", value: action.value, ...timing }).success);
  }
  assert.ok(draftProblem({ ...action, waitForNextMs: 1000 }, catalogue));
});

test("zero counts, text, empty strings, scopes and negative cases retain their authored meaning", () => {
  const canonical = { target: { by: "css", value: target.selector }, provenance: "human-confirmed" };
  for (const expected of [0, 1, 100000, -1, 100001, 0.5]) {
    const block = { ...check, assertion: "assert-count", expected: String(expected) };
    assert.equal(!draftProblem(block, catalogue), testStepSchema.safeParse({ id, description: "Count",
      action: { ...canonical, kind: block.assertion, expected } }).success);
  }
  for (const expected of ["", "  ", "  line\n2  ", "x".repeat(10001)]) {
    const block = { ...check, expected, empty: expected === "" };
    assert.equal(!draftProblem(block, catalogue), testStepSchema.safeParse({ id, description: "Text",
      action: { ...canonical, kind: block.assertion, match: block.match, expected } }).success);
    assert.equal(block.expected, expected);
  }
  assert.ok(draftProblem({ ...check, expected: "" }, catalogue));
  assert.ok(draftProblem({ ...check, scope: "search-results", by: "text", locator: "echo" }, catalogue));
  assert.equal(draftProblem({ ...check, scope: "search-results", by: "role", role: "listitem" }, catalogue), "");
  for (const expected of ["", " / ", "https://example.invalid", "http://bad@127.0.0.1:3203/"])
    assert.ok(draftProblem({ ...check, assertion: "assert-url", expected }, catalogue));
  assert.equal(draftProblem({ ...check, assertion: "assert-url", expected: "/catalog?q=a+b" }, catalogue), "");
  assert.ok(draftProblem({ ...check, assertion: "assert-hidden" }, catalogue));
});

test("linked assertions do not silently follow another action or page", () => {
  const linked = { ...check, assertion: "assert-new-text", afterKey: action.key, expected: "New" };
  assert.equal(draftProblem(linked, catalogue, action), "");
  for (const prior of [undefined, { ...action, key: "copy" }, { ...action, page: page + "catalog" }])
    assert.ok(draftProblem(linked, catalogue, prior));
});

test("editing a repeated card keeps its source and history immutable, without producing executable steps", () => {
  const before = [action, { ...action, key: "copy" }];
  const next = replaceFields(before, "copy", { value: "edited" });
  assert.equal(next[0], action);
  assert.equal(before[1].value, "  0  ");
  assert.equal(next[1].value, "edited");
  const nodes = projectPath(next, new Set(), page, new Map([[page, catalogue]]));
  assert.ok(nodes.slice(1, -1).every(node => !node.incomplete && !node.step));
  const pin = { id, url: page, revision: 2, elementRevision: 3, journeyRevision: 4 };
  assert.ok(samePin(pin, { ...pin }));
  for (const change of [{ id: randomUUID() }, { url: page + "catalog" }, { revision: 3 }, { elementRevision: 4 },
    { journeyRevision: 5 }, { journeyUnavailable: true }, { component: { expectedRevision: 2 } }])
    assert.equal(samePin(pin, { ...pin, ...change }), false);
});
