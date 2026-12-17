import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Listing is independent of the launch and approval code.
const cli = resolve("node_modules/@playwright/test/cli.js");

export function readJSON(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function discover(args) {
  return JSON.parse(execFileSync(process.execPath,[cli,"test","--list","--reporter=json","--forbid-only",...args],
    {encoding:"utf8",maxBuffer:32*1024*1024,timeout:120000,env:{...process.env,QA_PROGRESS_EVENTS:"",FORCE_COLOR:"0"}}));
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

export const caseName = row => [row.file.replaceAll("\\","/").replace(/^tests\//,""), ...row.titles].join(" › ");
export const titleChanges = new Map([[
  "group-flow-handoff.spec.ts › opening Discovery starts without a suite after navigation or reload",
  "group-flow-handoff.spec.ts › Discovery requires an explicit suite selection during navigation and reload"
]]);
export function assertMandatory(cases,baseline) {
  if (!baseline) {
    baseline=readJSON("tests/discovery-lifecycle-coverage.json").releasedBrowserInventory;
    if (baseline.cases.length!==573 || baseline.browserFiles!==62 || cases.length<604 ||
        new Set(cases.map(c=>c.file)).size<67) throw Error("Review the release inventory");
  }
  const names=new Set(cases.map(caseName));
  if (names.size!==cases.length || new Set(cases.map(c=>c.id)).size!==cases.length ||
      cases.some(c=>c.expectedStatus!=="passed")) throw Error("Duplicate or disabled mandatory case");
  for (const {id} of baseline.cases) {
    if (!names.has(titleChanges.get(id) ?? id)) throw Error("Missing mandatory case "+id);
  }
}
