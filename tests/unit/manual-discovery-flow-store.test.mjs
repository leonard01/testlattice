import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryElementStore } from "../../dist/discovery-element-store.js";
import { createManualDiscoveryFlowStore } from "../../dist/manual-discovery-flow-store.js";

const url = "http://example.test/first";
const other = "http://example.test/second";
function observation(index, type, properties = {}) {
  return {
    id: randomUUID(), name: type + index, type, visible: true, disabled: false, readOnly: false, ...properties,
    locator: { strategy: "css", matches: 1, selector: `html > body:nth-of-type(1) > div:nth-of-type(${index})` },
    actions: { button: ["Click"], checkbox: ["Check", "Uncheck"], textbox: ["Enter text", "Clear text"], dropdown: ["Select option"] }[type],
  };
}
const step = (element, action, value) => ({ id: randomUUID(), elementId: element.id, action, ...(value === undefined ? {} : { value }) });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "manual-discovery-flows-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const elements = createDiscoveryElementStore(root);
  const flows = createManualDiscoveryFlowStore(root, elements);
  const button = observation(1, "button"), text = observation(2, "textbox", { flowTextEntry: true });
  const unverified = observation(3, "textbox"), checkbox = observation(4, "checkbox");
  const disabled = observation(5, "button", { disabled: true }), dropdown = observation(6, "dropdown");
  const readOnly = observation(7, "textbox", { flowTextEntry: true, readOnly: true });
  async function saveElements(address, items) {
    const scan = elements.registerScan(address, {
      status: "observed", requestedPageMatched: true, observedAt: "2026-11-30T12:00:00.000Z", elements: items,
    });
    await elements.save({ ...scan, expectedRevision: 0, selected: items.map(({ id, name }) => ({ id, name })) });
  }
  await saveElements(url, [button, text, unverified, checkbox, disabled, dropdown, readOnly]);
  const otherButton = observation(1, "button");
  await saveElements(other, [otherButton]);
  return { root, elements, flows, button, text, unverified, checkbox, otherButton, disabled, dropdown, readOnly };
}

test("flow drafts are scoped, versioned, stable across edits and restart, and resolve current names", async t => {
  const { root, flows, elements, button, text, checkbox, otherButton } = await fixture(t);
  const fill = step(text, "fill", "  Sample task  "), click = step(button, "click"), check = step(checkbox, "check");
  const original = await flows.save({ url, name: "Add a task", expectedRevision: 0, steps: [fill, click] });
  const { id } = original.flows[0];
  const otherCollection = await flows.save({ url: other, name: "Add a task", expectedRevision: 0, steps: [step(otherButton, "click")] });
  const edited = await flows.save({ url, id, name: "Task draft", expectedRevision: 1, steps: [click, fill, check] });
  assert.deepEqual(edited, { schemaVersion: 1, url, revision: 2, flows: [{ id, name: "Task draft", steps: [click, fill, check] }] });
  const second = await flows.save({ url, name: "Separate flow", expectedRevision: 2, steps: [click] });
  assert.notEqual(second.flows[1].id, id);
  await elements.rename({ url, id: text.id, name: "Current task field", expectedRevision: 1 });

  const reopened = createManualDiscoveryFlowStore(root, createDiscoveryElementStore(root));
  const recalled = await reopened.recall({ url });
  assert.deepEqual(recalled.flows, second.flows);
  assert.equal(recalled.elements.find(item => item.id === text.id).name, "Current task field");
  assert.deepEqual((await reopened.recall({ url: other })).flows, otherCollection.flows);
  const directory = join(root, "discovery-manual-flows");
  const files = await Promise.all((await readdir(directory)).map(file => readFile(join(directory, file), "utf8")));
  const contents = files.find(data => JSON.parse(data).url === url);
  assert.deepEqual(JSON.parse(contents), second);
  assert.doesNotMatch(contents, /locator|selector|Current task field|textbox2/);
  assert.deepEqual(await reopened.dependents(url, button.id), ["Task draft", "Separate flow"]);
  await assert.rejects(reopened.remove({ url, id, expectedRevision: 3 }), { status: 400 });
  await assert.rejects(reopened.remove({ url, id, expectedRevision: 2, confirmed: true }), { status: 409 });
  const removed = await reopened.remove({ url, id, expectedRevision: 3, confirmed: true });
  assert.deepEqual(removed.flows, [second.flows[1]]);
  const empty = await reopened.remove({ url, id: second.flows[1].id, expectedRevision: 4, confirmed: true });
  assert.deepEqual(empty, { schemaVersion: 1, url, revision: 5, flows: [] });
  assert.equal((await reopened.recall({ url })).revision, 5);
});

test("flow saves validate names, revisions, eligible elements, and action-specific values", async t => {
  const { flows, button, checkbox, text, unverified, disabled, dropdown, readOnly, otherButton } = await fixture(t);
  const click = step(button, "click"), fill = step(text, "fill", "Sample task");
  const save = (changes = {}) => flows.save({ url, name: "Sample", expectedRevision: 0, steps: [click], ...changes });
  for (const payload of [
    { name: "  " }, { steps: [] }, { steps: [click, click] },
    { steps: [step(text, "fill")] }, { steps: [step(text, "fill", " ")] },
    { steps: [step(text, "fill", "a".repeat(501))] },
    { steps: [step(text, "clear", "value")] }, { steps: [step(button, "press")] },
    { steps: [{ ...fill, selector: "body" }] }, { steps: [step(button, "fill", "Sample")] },
    { steps: [step(unverified, "fill", "Sample")] },
    { steps: [step(dropdown, "click")] },
    { url: url + "?ignored=true" },
  ]) await assert.rejects(save(payload), { status: 400 }, JSON.stringify(payload));
  await assert.rejects(save({ steps: [step(otherButton, "click")] }), { status: 409 });
  await assert.rejects(save({ id: randomUUID() }), { status: 409 });
  assert.equal((await flows.recall({ url })).revision, 0);
  const saved = await save({ steps: [fill, step(text, "clear"), step(checkbox, "check"), step(checkbox, "uncheck")] });
  await assert.rejects(save({ name: "Unique" }), { status: 409 });
  await assert.rejects(save({ name: " sample ", expectedRevision: 1 }), { status: 409 });
  assert.deepEqual((await flows.recall({ url })).flows, saved.flows);
});

test("element deletion and flow saves preserve references in both orders, including competing writes", async t => {
  const { flows, elements, button, otherButton } = await fixture(t);
  const remove = (address, item, expectedRevision = 1) =>
    elements.remove({ url: address, id: item.id, expectedRevision, confirmed: true }, flows.dependents);
  const save = (address, item, name, expectedRevision = 0) =>
    flows.save({ url: address, name, expectedRevision, steps: [step(item, "click")] });
  const added = await save(url, button, "Reference first");
  await assert.rejects(remove(url, button), { status: 409, message: /Reference first/ });
  assert.equal((await elements.recall({ url })).revision, 1);
  await remove(other, otherButton);
  await assert.rejects(save(other, otherButton, "Deletion first"), { status: 409 });
  assert.deepEqual((await flows.recall({ url: other })).flows, []);
  await flows.remove({ url, id: added.flows[0].id, expectedRevision: 1, confirmed: true });
  const competing = await Promise.allSettled([save(url, button, "Concurrent reference", 2), remove(url, button)]);
  assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
  const recalled = await flows.recall({ url });
  assert.ok(recalled.flows.every(flow => flow.steps.every(item => recalled.elements.some(element => element.id === item.elementId))));
});

test("corrupt flow storage cannot be overwritten or allow a referenced element to be deleted", async t => {
  const { root, flows, elements, button } = await fixture(t);
  const request = { url, name: "Draft", expectedRevision: 0, steps: [step(button, "click")] };
  await flows.save(request);
  const directory = join(root, "discovery-manual-flows");
  const [file] = await readdir(directory);
  const path = join(directory, file);
  await writeFile(path, "{broken");
  await assert.rejects(flows.recall({ url }), { status: 500 });
  await assert.rejects(flows.save({ ...request, expectedRevision: 1 }), { status: 500 });
  await assert.rejects(elements.remove({ url, id: button.id, expectedRevision: 1, confirmed: true }, flows.dependents), { status: 500 });
  assert.equal(await readFile(path, "utf8"), "{broken");
  assert.equal((await elements.recall({ url })).revision, 1);
  await mkdir(join(root, "discovery-flows"));
  await writeFile(join(root, "discovery-flows", "paused.json"), "historical fixture");
  await flows.save({ ...request, url: other, steps: [step((await elements.recall({ url: other })).elements[0], "click")] });
  assert.equal(await readFile(join(root, "discovery-flows", "paused.json"), "utf8"), "historical fixture");
});

test("Rescan validates whole-second observation windows separately from the draft prefix", async t => {
  const { flows, button } = await fixture(t);
  const click = step(button, "click");
  const prefix = { url, expectedRevision: 0, expectedElementRevision: 1, stepId: click.id, steps: [click], confirmed: true };
  const baseline = await flows.prepareElementObservation(prefix);
  assert.equal(baseline.windowMs, 1000);
  for (const windowMs of [1000, 3000, 5000, 10_000, 15_000]) {
    assert.deepEqual(await flows.prepareElementObservation({ ...prefix, windowMs }), { ...baseline, windowMs });
  }
  for (const windowMs of [0, 999, 1001, 15_001, 16_000, "5000", null]) {
    await assert.rejects(flows.prepareElementObservation({ ...prefix, windowMs }), { status: 400 });
  }
});

test("rediscovered supported controls retain authoring actions regardless of historical state", async t => {
  const { flows, elements, button, disabled, readOnly, unverified, dropdown } = await fixture(t);
  const original = await flows.save({ url, name: "Existing flow", expectedRevision: 0, steps: [step(button, "click")] });
  const additions = [
    observation(8, "textbox", { flowTextEntry: true, disabled: true }),
    observation(9, "textbox", { flowTextEntry: true, readOnly: true }),
    observation(10, "textbox", { flowTextEntry: true, disabled: true }),
    observation(11, "checkbox", { disabled: true }),
  ];
  const scan = elements.registerScan(url, {
    status: "observed", requestedPageMatched: true, observedAt: "2026-11-30T12:01:00.000Z", elements: additions,
  });
  const appended = await elements.save({ ...scan, expectedRevision: 1, confirmNew: true,
    selected: additions.map(({ id, name }) => ({ id, name })) });
  const recalled = await flows.recall({ url });
  assert.equal(recalled.elementRevision, appended.revision);
  assert.deepEqual(recalled.flows, original.flows);
  for (const element of additions) {
    const candidate = recalled.elements.find(item => item.id === element.id);
    assert.deepEqual(candidate.actions.map(action => action.id), element.type === "checkbox" ? ["check", "uncheck"] : ["fill", "clear"]);
    assert.match(candidate.availabilityNote, /when scanned/);
  }
  assert.equal(recalled.elements.find(item => item.id === disabled.id).actions[0].id, "click");
  assert.equal(recalled.elements.find(item => item.id === readOnly.id).actions[0].id, "fill");
  const unverifiedText = recalled.elements.find(item => item.id === unverified.id);
  assert.deepEqual(unverifiedText.actions, []);
  assert.ok(unverifiedText.availabilityNote);
  assert.equal(recalled.elements.find(item => item.id === dropdown.id).actions[0].id, "select-option");
  const updated = await flows.save({ url, id: original.flows[0].id, name: "Existing flow", expectedRevision: 1,
    steps: [...original.flows[0].steps, ...additions.map(element =>
      element.type === "checkbox" ? step(element, "check") : step(element, "fill", "Synthetic value"))] });
  const prepared = await flows.prepareVerification({ url, id: updated.flows[0].id, expectedRevision: 2, expectedElementRevision: 2 });
  assert.equal(prepared.steps.length, 5);
  assert.deepEqual(prepared.steps.slice(1).map(item => item.element.id), additions.map(element => element.id));
});
