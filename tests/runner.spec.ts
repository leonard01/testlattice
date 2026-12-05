import { test, expect } from "@playwright/test";
import { readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runTest } from "../src/runner.js";
import type { TestDefinition } from "../src/domain.js";

const execute = promisify(execFile);
// The runner owns tracing for its contexts; avoid the test harness starting it twice.
test.use({ trace: "off" });
const baseURL = "http://127.0.0.1:3000";
async function example(): Promise<TestDefinition> {
  return JSON.parse(await readFile("examples/add-task.json", "utf8"));
}

test("only page-root DOM assertions are flagged; URL checks are exempt", async ({ browser }, info) => {
  const definition: TestDefinition = {
    schemaVersion: 1, id: "scope-warning", title: "Scope warning test", version: 1,
    steps: [
      { id: "open", description: "Open test page", action: { kind: "navigate", url: baseURL } },
      { id: "url", description: "Verify current URL", action: {
        kind: "assert-url", expected: baseURL + "/", provenance: "requirements",
      } },
      { id: "missing", description: "Check missing button count", action: {
        kind: "assert-count", target: { by: "role", role: "button", name: "Nonexistent action" },
        expected: 0, provenance: "requirements",
      } },
    ],
  };
  const report = await runTest(definition, { baseURL, outputDir: info.outputPath("scope") }, browser);
  expect(report.status, report.error).toBe("passed");
  expect(report.steps.map(step => step.domWideAssertion ?? false)).toEqual([false, false, true]);
  expect(JSON.parse(await readFile(join(info.outputPath("scope"), "report.json"), "utf8"))
    .steps.map((step: { domWideAssertion?:boolean }) => step.domWideAssertion ?? false))
    .toEqual([false, false, true]);
});

test("executes the complete task lifecycle and isolates the next run", async ({
  browser,
}, info) => {
  const definition = await example();
  for (const number of [1, 2]) {
    const dir = info.outputPath(`run-${number}`);
    const report = await runTest(
      definition,
      { baseURL, outputDir: dir },
      browser,
    );
    expect(report.status).toBe("passed");
    expect(report.steps).toHaveLength(9);
    expect(report.steps.every((step) => step.status === "passed")).toBe(true);
    expect(report.evidenceErrors).toEqual([]);
    await info.attach(`run-${number}`, {
      path: join(dir, "report.json"),
      contentType: "application/json",
    });
  }
});

test("reports incorrect expectations, skips later steps and captures failure evidence @sanity", async ({
  browser,
}, info) => {
  const definition = await example();
  const action = definition.steps[1].action;
  if (action.kind === "assert-text") action.expected = "99 tasks, 0 completed";
  const dir = info.outputPath("runner");
  const report = await runTest(
    definition,
    { baseURL, outputDir: dir, timeoutMs: 300 },
    browser,
  );
  expect(report.status).toBe("assertion-failed");
  expect(report.steps[1]).toMatchObject({
    status: "assertion-failed",
    expected: "99 tasks, 0 completed",
    observed: "0 tasks, 0 completed",
  });
  expect(report.steps[1].error).toContain("Text assertion failed: expected");
  expect(report.steps[1].error).toContain('observed "0 tasks, 0 completed"');
  expect(report.steps[1].error).not.toContain("Timeout 1ms exceeded");
  expect(report.steps.slice(2).every((step) => step.status === "skipped")).toBe(
    true,
  );
  for (const file of ["report.json", "failure.png", "trace.zip"]) {
    expect((await stat(join(dir, file))).size).toBeGreaterThan(0);
    await info.attach(file, { path: join(dir, file) });
  }
  expect(report.evidenceErrors).toEqual([]);
});

test("final task count is reported as an assertion mismatch, not a 1ms locator timeout", async ({ browser }, info) => {
  const steps: TestDefinition["steps"] = [
    { id: "open", description: "Open", action: { kind: "navigate", url: "/" } },
    { id: "enter-presentation", description: "Enter presentation", action: {
      kind: "fill", target: { by: "role", role: "textbox", name: "Task" },
      value: "preparing a presentation",
    } },
    { id: "add-presentation", description: "Add presentation", action: {
      kind: "click", target: { by: "role", role: "button", name: "Add" },
    } },
    { id: "enter-docs", description: "Enter docs", action: {
      kind: "fill", target: { by: "role", role: "textbox", name: "Task" },
      value: "reviewing documentation",
    } },
    { id: "add-docs", description: "Add docs", action: {
      kind: "click", target: { by: "role", role: "button", name: "Add" },
    } },
    { id: "complete", description: "Complete presentation only", action: {
      kind: "click", target: { by: "role", role: "checkbox", name: "Complete preparing a presentation" },
    } },
    { id: "two-tasks", description: "Two tasks, one completed", action: {
      kind: "assert-text", target: { by: "role", role: "status" },
      expected: "2 tasks, 1 completed", provenance: "requirements",
    } },
    { id: "remove-docs", description: "Delete unfinished docs", action: {
      kind: "click", target: { by: "role", role: "button", name: "Delete reviewing documentation" },
    } },
    { id: "final", description: "Verify final status", action: {
      kind: "assert-text", target: { by: "role", role: "status" },
      expected: "1 tasks, 1 completed", provenance: "requirements",
    } },
  ];
  const definition: TestDefinition = {
    schemaVersion: 1, id: "task-final-assertion", title: "Singular status wording", version: 1,
    steps,
  };
  const wrong = await runTest(definition, {
    baseURL, outputDir: info.outputPath("wrong-final-status"), timeoutMs: 1000,
  }, browser);
  const final = wrong.steps.at(-1)!;
  expect(wrong.status, JSON.stringify(wrong.steps, null, 2)).toBe("assertion-failed");
  expect(final).toMatchObject({
    status: "assertion-failed",
    expected: "1 tasks, 1 completed",
    observed: "1 task, 1 completed",
  });
  expect(final.error).toContain('Text assertion failed: expected "1 tasks, 1 completed"');
  expect(final.error).not.toMatch(/locator\.textContent: Timeout 1ms exceeded/);

  // Correct requirements remain authoritative: do not auto-rewrite expected values.
  const corrected: TestDefinition = structuredClone(definition);
  const lastAction = corrected.steps.at(-1)!.action;
  if (lastAction.kind !== "assert-text") throw new Error("Expected a final text assertion");
  lastAction.expected = "1 task, 1 completed";
  const good = await runTest(corrected, {
    baseURL, outputDir: info.outputPath("correct-final-status"), timeoutMs: 1000,
  }, browser);
  expect(good.status, JSON.stringify(good.steps, null, 2)).toBe("passed");
});

test("reports missing targets as execution errors", async ({
  browser,
}, info) => {
  const definition = await example();
  definition.steps[3].action = {
    kind: "click",
    target: { by: "role", role: "button", name: "Missing button" },
  };
  const dir = info.outputPath("runner");
  const report = await runTest(
    definition,
    { baseURL, outputDir: dir, timeoutMs: 300 },
    browser,
  );
  expect(report.status).toBe("execution-error");
  expect(report.steps[3].status).toBe("execution-error");
  expect(report.steps.slice(4).every((step) => step.status === "skipped")).toBe(
    true,
  );
  expect(report.artifacts).toEqual({
    screenshot: "failure.png",
    trace: "trace.zip",
  });
  await info.attach("execution-error", { path: join(dir, "report.json") });
});

test("CLI runs a JSON case and returns exit zero", async ({}, info) => {
  const dir = info.outputPath("cli");
  const result = await execute(
    process.execPath,
    ["dist/cli.js", "run", "examples/add-task.json", "--output", dir],
    { timeout: 20000 },
  );
  expect(result.stdout).toContain("passed:");
  expect(
    JSON.parse(await readFile(join(dir, "report.json"), "utf8")).status,
  ).toBe("passed");
});

test("CLI returns exit one for an assertion failure", async ({}, info) => {
  const definition = await example();
  if (definition.steps[1].action.kind === "assert-text")
    definition.steps[1].action.expected = "Wrong status";
  const casePath = info.outputPath("wrong.json");
  await writeFile(casePath, JSON.stringify(definition));
  const dir = info.outputPath("cli");
  let exitCode: unknown;
  try {
    await execute(
      process.execPath,
      ["dist/cli.js", "run", casePath, "--output", dir, "--timeout", "300"],
      { timeout: 20000 },
    );
  } catch (error) {
    exitCode = (error as { code: unknown }).code;
  }
  expect(exitCode).toBe(1);
  expect(
    JSON.parse(await readFile(join(dir, "report.json"), "utf8")).status,
  ).toBe("assertion-failed");
});

test("contains text assertion accepts dynamic prefix while exact remains strict", async ({ browser }, info) => {
  const original = await example();
  const expected = "tasks, 0 completed";
  const definition = structuredClone(original);
  const assertion = definition.steps[1].action;
  if (assertion.kind !== "assert-text") throw new Error("Expected text assertion fixture");
  assertion.expected = expected;
  assertion.match = "contains";
  const contains = await runTest(definition, {
    baseURL, outputDir: info.outputPath("contains-positive"), timeoutMs: 500,
  }, browser);
  expect(contains.status).toBe("passed");
  expect(contains.steps[1]).toMatchObject({ status: "passed", textMatch: "contains" });

  assertion.match = "exact";
  const exact = await runTest(definition, {
    baseURL, outputDir: info.outputPath("exact-negative"), timeoutMs: 500,
  }, browser);
  expect(exact.status).toBe("assertion-failed");
  expect(exact.steps[1]).toMatchObject({
    status: "assertion-failed", textMatch: "exact", observed: "0 tasks, 0 completed",
  });

  assertion.match = "contains";
  assertion.expected = "1 tasks, 0 completed";
  const absent = await runTest(definition, {
    baseURL, outputDir: info.outputPath("contains-negative"), timeoutMs: 500,
  }, browser);
  expect(absent.status).toBe("assertion-failed");
  expect(absent.steps[1].error).toContain("Text assertion failed (contains)");
});
