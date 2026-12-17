import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fingerprint as runnerFingerprint, digest, checkoutPin, requireApproval } from "./qa-readiness.mjs";
import { fileURLToPath } from "node:url";

import { readJSON, discover, inventoryCases, assertMandatory } from "./qa-cases.mjs";
export { discover, inventoryCases, assertMandatory, caseName, titleChanges } from "./qa-cases.mjs";

export const scopes = Object.freeze({
  release: [],
  previews: ["tests/discovery-previews.spec.ts","tests/discovery-publication.spec.ts"],
  suites: ["tests/group-one-lifecycle.spec.ts","tests/discovery-shared-controls.spec.ts","tests/suite-centred-pages.spec.ts","tests/flow-suite-retrieval.spec.ts"],
  journeys: ["tests/group-two-journeys.spec.ts","tests/flow-library-ui.spec.ts","tests/group-flow-timing.spec.ts","tests/progressive-navigation.spec.ts","tests/two-page-discovery.spec.ts"],
  smoke: ["--grep", "@e2e-smoke"],
  core: ["tests/e2e-smoke.spec.ts", "--grep", "fixture draft → explicit approval → saved test → execution → history|partially approved working draft survives reload without becoming executable|New Test resets the editor only after explicit discard and preserves saved tests|suite, case, status and search compose without confusing same-name records|two saved scripts can execute as a website suite|New Test defaults to saved flows and shows instructions only for AI"],
  multipage: ["tests/multi-page-discovery.spec.ts"],
  benchmark: ["tests/multi-page-discovery.spec.ts", "tests/application-discovery.spec.ts", "tests/flow-suite-retrieval.spec.ts"],
  discovery: ["tests/discovery-previews.spec.ts","tests/discovery-shared-controls.spec.ts","tests/group-one-lifecycle.spec.ts","tests/discovery-url-groups.spec.ts", "tests/application-discovery.spec.ts", "tests/suite-centred-pages.spec.ts"],
  flows: ["tests/group-two-journeys.spec.ts","tests/flow-library-ui.spec.ts","tests/page-url-flow-picker.spec.ts","tests/flow-suite-retrieval.spec.ts", "tests/new-test-suite-flows.spec.ts", "tests/group-flow-handoff.spec.ts", "tests/named-suite-execution.spec.ts"],
});

function writeJSON(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", {flag:"wx"});
}

export function reconcile(planned, events) {
  const rows = new Map(planned.map(item => [item.id, { ...item, status: "not-run", attempts: [] }]));
  if (rows.size !== planned.length) throw new Error("Duplicate planned case IDs");
  const exceptions = [];
  for (const { event, id, ...data } of events) {
    const row = rows.get(id);
    if (event === "playwright-begin" && (data.cases.length !== rows.size || new Set(data.cases).size !== rows.size || data.cases.some(caseId => !rows.has(caseId)))) {
      exceptions.push("Playwright selected a different case set from the pinned inventory");
    } else if (event === "case-begin" && row && data.worker >= 0) {
      row.status = "incomplete";
    } else if (event === "case-end" && row) {
      row.attempts.push(data);
      if (data.status === "skipped") {
        if (data.expectedStatus === "skipped" || data.worker >= 0) row.status = "skipped";
      } else {
        row.status = data.status === "interrupted" ? "incomplete" : data.status;
      }
    } else if (id && !row) {
      exceptions.push(`Unexpected case ID ${id}`);
    } else if (event === "playwright-error" || event === "process-error") {
      exceptions.push(data.message);
    } else if (event === "fixture" && data.status === "lost") {
      exceptions.push("Shared demo fixture became unavailable while the browser process was running");
    }
  }
  const cases = [...rows.values()];
  const counts = {};
  for (const { status } of cases) counts[status] = (counts[status] ?? 0) + 1;
  const firstFailures = cases.flatMap(item => {
    const first = item.attempts.find(attempt => attempt.worker >= 0);
    return first && first.status !== first.expectedStatus && first.status !== "interrupted"
      ? [{ id: item.id, file: item.file, line: item.line, titles: item.titles, ...first }]
      : [];
  });
  return { counts, cases, firstFailures, exceptions: [...new Set(exceptions)] };
}

function runChild(command, args, env) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env, stdio: "inherit" });
    child.once("error", error => resolve({ code: null, signal: null, error: error.message }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

function readEvents(path) {
  if (!existsSync(path)) return [];
  const data = readFileSync(path, "utf8");
  const lines = data.trimEnd().split("\n").filter(Boolean);
  // A runner killed during an append can leave one partial final event.
  return lines.flatMap((line, index) => {
    try {
      return [JSON.parse(line)];
    } catch (error) {
      if (index === lines.length - 1 && !data.endsWith("\n")) {
        return [{ event: "process-error", message: "The final progress record was truncated" }];
      }
      throw error;
    }
  });
}

export function selectOutstanding(inventory, priorState, mode) {
  const outstanding = new Set(priorState.cases.filter(item => mode === "recheck" ? item.attempts.some(a => a.worker >= 0 && ["failed","timedOut"].includes(a.status) && a.status !== a.expectedStatus) : item.status === "not-run").map(item => item.id));
  const selected = inventory.filter(item => outstanding.has(item.id));
  if (selected.length !== outstanding.size) throw new Error("Continuation IDs do not match the pinned inventory");
  return selected;
}

export async function runBatch([scope, output, prior, mode = "continue"]) {
  if (!Object.hasOwn(scopes, scope) || !output) {
    throw new Error("Usage: node scripts/qa-run-batch.mjs <smoke|core|multipage|discovery|flows|benchmark|previews|suites|journeys|release> <audit-directory> [previous-batch-directory] [continue|recheck]");
  }
  if (!prior && mode!=="continue") throw Error("Recovery requires prior evidence");
  if (!prior) mode="initial";
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const trackedChanges = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
  if (trackedChanges.trim()) throw new Error("Benchmark requires a clean tracked checkout");
  const requested = inventoryCases(readJSON(join(output, `${scope}-inventory.json`)));
  const inventory = inventoryCases(discover(scopes[scope]));
  if (scope === "core" && inventory.length !== 6) throw new Error("Expected six core smoke cases");
  // The initial inventory must also match the named scope, not merely a caller's subset.
  const discovered = requested;
  const discoveredIds = new Set(discovered.map(c=>c.id));
  if (requested.length !== inventory.length || discoveredIds.size !== inventory.length || inventory.some(c=>!discoveredIds.has(c.id))) throw new Error("Inventory does not match named scope");
  const profile = process.env.QA_PROFILE || (scope==="release" ? "performance" : "ci");
  if (!["low-spec","standard","performance","ci"].includes(profile)) throw new Error("Invalid QA_PROFILE");
  if (prior && !["continue","recheck"].includes(mode)) throw new Error("Recheck requires a prior batch");
  const fingerprint = runnerFingerprint();
  const inventoryHash=digest(JSON.stringify(inventory));
  if (scope==="release") {
    assertMandatory(inventory);
    requireApproval(checkoutPin(inventory,profile));
  }
  const previous = prior ? readJSON(join(prior, "plan.json")) : null;
  if (previous && (previous.inventoryHash!==inventoryHash || previous.schemaVersion!==3 ||
      !previous.selected.length || previous.selected.some(c=>!discoveredIds.has(c.id)) ||
      !previous.continuationOf && previous.selected.length!==inventory.length))
    throw Error("Previous inventory is incomplete or changed");
  if (previous && JSON.stringify(previous.fingerprint) !== JSON.stringify(fingerprint)) throw new Error("Previous runner or dependencies do not match");
  if (previous && JSON.stringify(previous.inventoryIds) !== JSON.stringify(inventory.map(c=>c.id))) throw new Error("Previous inventory does not match");
  if (previous && (previous.commit !== commit || previous.scope !== scope || previous.profile !== profile)) {
    throw new Error("Continuation requires the same commit and benchmark group");
  }
  let selected = inventory;
  if (!inventory.length) throw new Error("Refusing empty inventory");
  if (new Set(inventory.map(c=>c.id)).size !== inventory.length) throw new Error("Duplicate inventory IDs");
  if (previous) {
    const previousEvents = readEvents(join(prior, "events.ndjson"));
    const priorState = reconcile(previous.selected, previousEvents);
    if (!previousEvents.some(e=>e.event==="process-start") ||
        !previousEvents.some(e=>e.event==="playwright-begin") || !previousEvents.some(e=>e.event==="case-begin" && e.worker>=0))
      throw Error("Prior evidence cannot establish a non-overlapping selection");
    if (priorState.exceptions.some(message => /pinned inventory|Unexpected case ID/.test(message))) {
      throw new Error("Continuation requires the original verified case selection");
    }
    // Select only never-started cases. Keep failures and interrupted attempts in their original batch.
    selected = selectOutstanding(inventory, priorState, mode);
  }

  const directory = resolve(output, previous ? `${basename(resolve(prior))}-${mode}` : scope);
  if (!selected.length) throw Error("No eligible cases for this operation");
  mkdirSync(directory); // Existing evidence must stay immutable.
  const eventsPath = join(directory, "events.ndjson");
  const record = (event, fields = {}) => appendFileSync(eventsPath, JSON.stringify({
    time: new Date().toISOString(), event, ...fields,
  }) + "\n");
  writeJSON(join(directory, "plan.json"), { schemaVersion: 3, commit, scope, profile, mode, fingerprint, inventoryHash, inventoryIds: inventory.map(c=>c.id), selected, continuationOf: prior ?? null });

  const selection = join(directory, "tests.txt");
  const selectionLines = selected.map(({ project, file, titles }) => {
    const parts = [`[${project}]`, file, ...titles];
    if (parts.some(part => /[\n\r›]/.test(part))) throw new Error("Case cannot be represented in a Playwright test list");
    return parts.join(" › ");
  });
  writeFileSync(selection, selectionLines.join("\n") + "\n");
  const env = { ...process.env };
  delete env.QA_PROGRESS_EVENTS;
  const selectorArgs = [...scopes[scope], "--test-list", selection];
  const actual = new Set(inventoryCases(discover(selectorArgs)).map(item => item.id));
  if (actual.size !== selected.length || selected.some(item => !actual.has(item.id))) {
    throw new Error("Test list does not exactly match the intended cases");
  }

  record("process-start", { commit, scope, cases: selected.length });
  const started = performance.now();
  const result = await runChild(process.execPath, [resolve("scripts/run-regression.mjs"), "--profile="+profile, ...selectorArgs], {
    ...env, QA_PROGRESS_EVENTS: eventsPath, QA_BATCH_PLAN:join(directory,"plan.json"),
  });
  if (result.error) record("process-error", { message: result.error });
  record("process-end", { ...result, durationMs: Math.round(performance.now() - started) });
  const events = readEvents(eventsPath);
  const summary=writeSummary(directory,{commit,scope,profile,mode},selected,events,result);
  console.log(JSON.stringify({ scope, counts: summary.counts, firstFailures: summary.firstFailures.length, exceptions: summary.exceptions }));
  if (summary.counts["not-run"] || summary.counts.incomplete || summary.firstFailures.length || summary.exceptions.length || summary.cases.some(c=>c.status !== c.expectedStatus)) return 1;
  return result.code ?? 1;
}

export function writeSummary(directory,{commit,scope,profile,mode},selected,events,result) {
  const history = events.find(e=>e.event==="history") ?? null;
  const summary = reconcile(selected, events);
  if (!events.some(e=>e.event==="playwright-begin") || !events.some(e=>e.event==="playwright-end") || !history)
    summary.exceptions.push("Incomplete runner lifecycle");
  writeJSON(join(directory, "summary.json"), { commit, scope, profile, mode, history, process: result, ...summary });
  const diagnostic = summary.cases.filter(c=>c.status !== c.expectedStatus || c.attempts.some(a=>a.worker>=0 && a.status!==a.expectedStatus)).map(c=>({
    id:c.id, file:c.file, line:c.line, titles:c.titles, finalStatus:c.status, expectedStatus:c.expectedStatus,
    attempts:c.attempts, classification:"unclassified", evidence:{events:"events.ndjson",history:history?.directory??null}
  }));
  writeJSON(join(directory, "failures.json"), {commit,scope,profile,mode,history,exceptions:summary.exceptions,diagnostic});
  writeJSON(join(directory, "slowest.json"), summary.cases.map(c=>({id:c.id,file:c.file,titles:c.titles,durationMs:c.attempts.reduce((sum,a)=>sum+(a.durationMs||0),0)})).sort((a,b)=>b.durationMs-a.durationMs).slice(0,20));
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, directory] = process.argv.slice(2);
  if (mode === "--reconcile") {
    const plan = readJSON(join(directory, "plan.json"));
    const events = readEvents(join(directory, "events.ndjson"));
    console.log(JSON.stringify({
      commit: plan.commit, scope: plan.scope, ...reconcile(plan.selected, events),
    }, null, 2));
  } else {
    process.exitCode = await runBatch(process.argv.slice(2));
  }
}
