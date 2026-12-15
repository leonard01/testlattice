import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { discoveryElementActions } from "../../dist/application-discovery.js";
import { flowTextInputTypes } from "../../dist/discovery-flow-control-policy.js";
import { createManualDiscoveryFlowStore, resolvedManualFlowSchema } from "../../dist/manual-discovery-flow-store.js";

const rootURL = new URL("../../", import.meta.url);
const url = "http://127.0.0.1:3201/flow";
const coverage = JSON.parse(await readFile(new URL("../discovery-lifecycle-coverage.json", import.meta.url), "utf8"));

test("Discovery lifecycle ledger accounts for the current flow editor and assertion contracts", async t => {
  const root = await mkdtemp(join(tmpdir(), "discovery-lifecycle-inventory-"));
  try {
    const available = Object.keys(discoveryElementActions).map(type => ({
      id: type, name: type, type, flowTextEntry: type === "textbox", flowNativeFormControl: true,
      identityFingerprint: "a".repeat(64), visible: true, disabled: false, readOnly: false,
      ...(type === "link" && { linkDestinationFingerprint: createHash("sha256").update(new URL("/next", url).href).digest("hex") }),
    }));
    available.push({ id: "unreviewed-link", name: "Unreviewed link", type: "link", identityFingerprint: "b".repeat(64), visible: true });
    const { elements } = await createManualDiscoveryFlowStore(root, {
      nativeSubmitters: () => new Set(),
      withPageWrite: (_url, operation) => operation(),
      recall: async () => ({ elements: available, revision: 1 }),
    }).recall({ url });
    assert.deepEqual(elements.find(element => element.id === "unreviewed-link")?.actions, []);
    const actionPairs = elements.flatMap(element => element.actions.map(action => `${element.type}/${action.id}`));
    assert.deepEqual(coverage.actions.map(({ element, action }) => `${element}/${action}`).sort(), actionPairs.sort());

    const assertionVariants = resolvedManualFlowSchema.sourceType().shape.steps.element.options.flatMap(item => {
      if (!item.shape || item.shape.element) return [];
      const shape = (item.shape.step.innerType?.() ?? item.shape.step).shape;
      if (shape.action.value === "find-text") return ["page", ...(shape.target ? ["heading"] : []), ...(shape.region ? ["area"] : [])];
      return [shape.action.value.replace(/^assert-/, "linked-")];
    });
    assert.deepEqual(coverage.assertions.map(({ variant }) => variant).sort(), assertionVariants.sort());
    assert.deepEqual(coverage.textEntryVariants.map(({ variant }) => variant).sort(), [...flowTextInputTypes, "textarea", "contenteditable"].sort());

    const spec = await readFile(new URL(coverage.scenarioSpec, rootURL), "utf8");
    const scenarios = new Set();
    const lengths = { short: 0, medium: 0, long: 0, extended: 0 };
    for (const scenario of coverage.scenarios) {
      assert.ok(!scenarios.has(scenario.id), `Duplicate scenario ${scenario.id}`);
      const scenarioSpec = scenario.spec ? await readFile(new URL(scenario.spec, rootURL), "utf8") : spec;
      assert.ok(scenarioSpec.includes(JSON.stringify(scenario.id)), `Scenario ${scenario.id} has no matching browser case`);
      assert.ok(Number.isInteger(scenario.steps) && scenario.steps >= 1 && scenario.steps <= 25, `${scenario.id}: invalid step count`);
      assert.ok(["passed", "assertion-failed", "execution-error"].includes(scenario.outcome), `${scenario.id}: unknown outcome`);
      assert.ok(scenario.oracle.trim(), `${scenario.id}: independent outcome check is missing`);
      lengths[scenario.steps <= 3 ? "short" : scenario.steps <= 8 ? "medium" : scenario.steps <= 15 ? "long" : "extended"]++;
      scenarios.add(scenario.id);
    }
    t.diagnostic(`Full UI journeys (${scenarios.size}): ${JSON.stringify(lengths)}`);

    for (const group of ["actions", "assertions", "textEntryVariants", "families"]) {
      const counts = { covered: 0, partial: 0, missing: 0, unsupported: 0, paused: 0, blocked: 0 };
      for (const item of coverage[group]) {
        assert.ok(Object.hasOwn(counts, item.status), `${group}: unknown status ${item.status}`);
        counts[item.status]++;
        if (item.status === "covered" || item.status === "partial") assert.ok(item.evidence.length > 0);
        if (item.status === "covered") assert.ok(item.scenarios?.length, `${group}: covered entry needs a full UI journey`);
        for (const id of item.scenarios ?? []) assert.ok(scenarios.has(id), `${group}: unknown scenario ${id}`);
      }
      t.diagnostic(`${group} (${coverage[group].length}): ${JSON.stringify(counts)}`);
    }
    const evidence = new Set(["actions", "assertions", "textEntryVariants", "families", "boundaries"]
      .flatMap(group => coverage[group].flatMap(row => row.evidence)));
    await Promise.all([...evidence].map(file => access(new URL(file, rootURL))));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
