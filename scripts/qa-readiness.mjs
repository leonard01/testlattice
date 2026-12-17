import { execFileSync } from "node:child_process";
import { inventoryCases, discover, assertMandatory } from "./qa-cases.mjs";
import { createHash } from "node:crypto";
import { existsSync,readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const git = (...args) => execFileSync("git",args,{encoding:"utf8",maxBuffer:16*1024*1024}).trim();
export const digest = data => createHash("sha256").update(data).digest("hex");
export const gates = ["product","independentReview","maintainerAcceptance","inventoryReview",
  "performance","smoke","orchestration","publicExport","knownRisks"];
export function fingerprint() {
  const paths = ["package.json","package-lock.json","playwright.config.ts","scripts/qa-run-batch.mjs",
    "scripts/qa-cases.mjs","scripts/qa-progress-reporter.mjs","scripts/qa-inventory.mjs","scripts/qa-readiness.mjs",
    "scripts/qa-browser-guard.mjs","scripts/qa-smoke.mjs","scripts/run-regression.mjs","scripts/test-profile.mjs",
    "scripts/regression-history.mjs","scripts/qa-reconciliation.mjs",".github/workflows/public-release-regression.yml"];
  return Object.fromEntries(paths.map(path=>[path,digest(readFileSync(path.startsWith(".github/") && !existsSync(path) ? "release/public/public-release-regression.yml" : path))]));
}
export function checkoutPin(inventory,profile) {
  if (git("status","--porcelain","--untracked-files=all")) throw Error("A clean candidate checkout is required");
  const commit=git("rev-parse","HEAD");
  const tree=git("rev-parse","HEAD^{tree}");
  const tests=git("ls-files","--stage","--","tests").replaceAll("\r\n","\n");
  return {commit,tree,profile,tests:digest(tests),tooling:digest(JSON.stringify(fingerprint())),
    inventory:digest(JSON.stringify(inventory)),count:inventory.length};
}
const sha = value => typeof value==="string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const evidence = value => typeof value==="string" && /^https:\/\/github\.com\/leonard01\/testlattice(?:-development)?\/(?:issues|actions\/runs|blob|commit|pull)\/[^\s]+$/.test(value);
export function checkRecord(record, pin, hosted=false, operation="initial") {
  if (record?.schemaVersion!==1 || !sha(record.privateSha) || !sha(record.publicSha) || !sha(record.publicTree))
    throw Error("Missing candidate and public export pins");
  if (hosted ? record.publicSha!==pin.commit || record.publicTree!==pin.tree : record.privateSha!==pin.commit)
    throw Error("Unapproved candidate or export tree");
  if (!Number.isInteger(pin.count) || pin.count<1 ||
      Object.keys(record.pin??{}).length!==Object.keys(pin).length || Object.keys(pin).some(k=>record.pin?.[k]!==pin[k]))
    throw Error("Candidate, profile, inventory or runner mismatch");
  for (const gate of gates) {
    const item=record.gates?.[gate];
    if (item?.status!=="accepted" || !evidence(item.evidence)) throw Error("Incomplete release gate "+gate);
  }
  const approval=record.approval;
  if (!(operation==="reconcile" ? approval?.reconciliation===true && approval.fullRegression===false : approval?.fullRegression===true && approval.reconciliation!==true) || approval.maintainer!=="leonard01" ||
      approval.commit!==pin.commit || !evidence(approval.evidence))
    throw Error("Explicit candidate-bound maintainer approval required");
  return true;
}
export function requireApproval(pin,env=process.env) {
  const hosted=Boolean(env.GITHUB_ACTIONS || env.CI && !["0","false"].includes(env.CI));
  if (hosted && (env.GITHUB_ACTIONS!=="true" || env.GITHUB_REPOSITORY!=="leonard01/testlattice"
      || env.GITHUB_SHA!==pin.commit || env.QA_PUBLIC!=="true"))
    throw Error("Hosted regression requires the exact approved public checkout");
  const raw=hosted ? env.QA_READINESS_JSON : env.QA_READINESS_FILE && readFileSync(env.QA_READINESS_FILE,"utf8");
  if (!raw || !env.QA_APPROVAL_SHA256 || digest(raw)!==env.QA_APPROVAL_SHA256)
    throw Error("Full regression blocked. Missing or changed external readiness record (#350)");
  return checkRecord(JSON.parse(raw),pin,hosted);
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length>2 && (process.argv.length!==3 || process.argv[2]!=="--pin-only"))
    throw Error("Usage: node scripts/qa-readiness.mjs [--pin-only]");
  const cases=inventoryCases(discover([]));
  assertMandatory(cases);
  const pin=checkoutPin(cases,process.env.QA_PROFILE || "performance");
  console.log(JSON.stringify(pin));
  if (process.argv[2]!=="--pin-only") requireApproval(pin);
}
