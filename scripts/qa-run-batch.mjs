import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cli = resolve("node_modules/@playwright/test/cli.js");
const scopes = {
  smoke: ["--grep", "@e2e-smoke"],
  multipage: ["tests/multi-page-discovery.spec.ts"],
};

function readJSON(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJSON(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

export function inventoryCases(report) {
  if (report.errors.length) throw new Error("Playwright reported errors while listing browser cases");
  function collect(suite, ancestors) {
    const here = [...ancestors, suite.title];
    return [
      ...(suite.specs ?? []).flatMap(spec => spec.tests.map(test => ({
        id: spec.id, file: spec.file, line: spec.line, project: test.projectName,
        titles: [...here.slice(1), spec.title], expectedStatus: test.expectedStatus,
      }))),
      ...(suite.suites ?? []).flatMap(child => collect(child, here)),
    ];
  }
  return report.suites.flatMap(suite => collect(suite, []));
}

export function reconcile(planned, events) {
  const rows = new Map(planned.map(item => [item.id, { ...item, status: "not-run", attempts: [] }]));
  const exceptions = [];
  for (const { event, id, ...data } of events) {
    const row = rows.get(id);
    if (event === "playwright-begin" && (data.cases.length !== rows.size || data.cases.some(caseId => !rows.has(caseId)))) {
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

async function runBatch([scope, output, prior]) {
  if (!Object.hasOwn(scopes, scope) || !output) {
    throw new Error("Usage: node scripts/qa-run-batch.mjs <smoke|multipage> <audit-directory> [previous-batch-directory]");
  }
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const trackedChanges = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" });
  if (trackedChanges.trim()) throw new Error("Benchmark requires a clean tracked checkout");
  const inventory = inventoryCases(readJSON(join(output, `${scope}-inventory.json`)));
  const previous = prior ? readJSON(join(prior, "plan.json")) : null;
  if (previous && (previous.commit !== commit || previous.scope !== scope)) {
    throw new Error("Continuation requires the same commit and benchmark group");
  }
  let selected = inventory;
  if (previous) {
    const previousEvents = readEvents(join(prior, "events.ndjson"));
    const priorState = reconcile(previous.selected, previousEvents);
    if (priorState.exceptions.some(message => /pinned inventory|Unexpected case ID/.test(message))) {
      throw new Error("Continuation requires the original verified case selection");
    }
    // Select only never-started cases. Keep failures and interrupted attempts in their original batch.
    const outstanding = new Set(priorState.cases.filter(item => item.status === "not-run").map(item => item.id));
    selected = inventory.filter(item => outstanding.has(item.id));
    if (selected.length !== outstanding.size) throw new Error("Continuation IDs do not match the pinned inventory");
  }

  const directory = resolve(output, previous ? `${basename(resolve(prior))}-continuation` : scope);
  mkdirSync(directory); // Existing evidence must stay immutable.
  const eventsPath = join(directory, "events.ndjson");
  const record = (event, fields = {}) => appendFileSync(eventsPath, JSON.stringify({
    time: new Date().toISOString(), event, ...fields,
  }) + "\n");
  writeJSON(join(directory, "plan.json"), { schemaVersion: 1, commit, scope, selected, continuationOf: prior ?? null });
  if (!selected.length) {
    writeJSON(join(directory, "summary.json"), reconcile([], []));
    return 0;
  }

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
  const listed = execFileSync(process.execPath, [cli, "test", "--list", "--reporter=json", ...selectorArgs], { env, encoding: "utf8" });
  const actual = new Set(inventoryCases(JSON.parse(listed)).map(item => item.id));
  if (actual.size !== selected.length || selected.some(item => !actual.has(item.id))) {
    throw new Error("Test list does not exactly match the intended cases");
  }

  record("process-start", { commit, scope, cases: selected.length });
  const started = performance.now();
  const result = await runChild(process.execPath, [resolve("scripts/run-regression.mjs"), "--profile=ci", ...selectorArgs], {
    ...env, QA_PROGRESS_EVENTS: eventsPath,
  });
  if (result.error) record("process-error", { message: result.error });
  record("process-end", { ...result, durationMs: Math.round(performance.now() - started) });
  const summary = reconcile(selected, readEvents(eventsPath));
  writeJSON(join(directory, "summary.json"), { commit, scope, process: result, ...summary });
  console.log(JSON.stringify({ scope, counts: summary.counts, firstFailures: summary.firstFailures.length, exceptions: summary.exceptions }));
  if (summary.counts["not-run"] || summary.counts.incomplete || summary.firstFailures.length) return 1;
  return result.code ?? 1;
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
