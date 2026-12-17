import {execFileSync,spawnSync} from "node:child_process";
import {appendFileSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {checkRecord,checkoutPin,digest} from "./qa-readiness.mjs";
import {assertMandatory,discover,inventoryCases,readJSON} from "./qa-cases.mjs";
import {reconcile,writeSummary} from "./qa-run-batch.mjs";

const fail = message => { throw Error("Reconciliation blocked: "+message); };
const sha = value => typeof value==="string" && /^[a-f0-9]{40}$/.test(value);
const hash = value => typeof value==="string" && /^[a-f0-9]{64}$/.test(value);
const numeric = value => typeof value==="string" && /^[1-9][0-9]*$/.test(value);
const equal = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const sorted = values => [...values].sort();
const unique = values => Array.isArray(values) && values.every(v=>typeof v==="string" && v.length>0) && new Set(values).size===values.length;
const identity = ({id,file,project,titles,expectedStatus}) => ({id,file,project,titles,expectedStatus});

export function validateSelection(record, current, originalPin, plan, events, changedPaths) {
  const spec=record.reconciliation;
  if (!spec || !sha(spec.baseline?.commit) || !sha(spec.baseline?.tree) ||
      !numeric(spec.baseline?.runId) || !numeric(spec.baseline?.attempt) ||
      !numeric(spec.baseline?.artifactId) || !hash(spec.baseline?.artifactSha256) ||
      !hash(spec.baseline?.inventory) || !unique(spec.impactIds) ||
      !unique(spec.changedPaths) || typeof spec.impactReview!=="string" || !spec.impactReview.trim())
    fail("incomplete baseline or impact review");
  const base=spec.baseline;
  if (originalPin.commit!==base.commit || originalPin.tree!==base.tree ||
      originalPin.inventory!==base.inventory || originalPin.count!==current.length ||
      plan.commit!==base.commit || plan.scope!=="release" || plan.mode!=="initial" ||
      plan.schemaVersion!==3 || plan.continuationOf!==null ||
      plan.profile!==originalPin.profile || plan.inventoryHash!==base.inventory ||
      digest(JSON.stringify(plan.fingerprint))!==originalPin.tooling ||
      digest(JSON.stringify(plan.selected))!==base.inventory ||
      !equal(plan.inventoryIds,plan.selected.map(c=>c.id)))
    fail("original complete inventory or pin does not match");
  if (!equal(sorted(changedPaths),sorted(spec.changedPaths))) fail("changed paths differ from approved impact review");
  const old=new Map(plan.selected.map(c=>[c.id,identity(c)]));
  if (old.size!==current.length || current.some(c=>!equal(old.get(c.id),identity(c))))
    fail("case identities or expected outcomes changed; full validation required");
  const start=events.filter(e=>e.event==="process-start");
  const begin=events.filter(e=>e.event==="playwright-begin");
  const end=events.filter(e=>e.event==="playwright-end");
  const exit=events.filter(e=>e.event==="process-end");
  if (start.length!==1 || start[0].commit!==base.commit || start[0].cases!==current.length ||
      begin.length!==1 || end.length!==1 || exit.length!==1 ||
      ![0,1].includes(exit[0].code) || exit[0].signal || !events.some(e=>e.event==="history"))
    fail("original execution lifecycle is incomplete");
  const ledger=reconcile(plan.selected,events);
  if (ledger.exceptions.length || ledger.cases.some(c=>!["passed","failed","timedOut"].includes(c.status) ||
      c.attempts.filter(a=>a.worker>=0).length!==1 || c.attempts.some(a=>a.retry!==0)))
    fail("original execution has incomplete, skipped, ambiguous or retried cases");
  const failed=ledger.cases.filter(c=>c.status!=="passed").map(c=>c.id);
  if (!failed.length && exit[0].code!==0 || failed.length && exit[0].code!==1)
    fail("original outcome inconsistent with exit code");
  const ids=new Set([...failed,...spec.impactIds]);
  const selected=current.filter(c=>ids.has(c.id));
  if (!selected.length || selected.length>=current.length || selected.length!==ids.size)
    fail("invalid or unbounded corrective selection");
  return {selected,failed,originalCounts:ledger.counts};
}

function approval(pin) {
  const env=process.env;
  if (env.GITHUB_ACTIONS!=="true" || env.GITHUB_REPOSITORY!=="leonard01/testlattice" ||
      env.GITHUB_SHA!==pin.commit || env.QA_PUBLIC!=="true" || env.QA_OPERATION!=="reconcile")
    fail("requires exact public hosted reconciliation checkout");
  const raw=env.QA_READINESS_JSON;
  if (!raw || digest(raw)!==env.QA_APPROVAL_SHA256) fail("missing or changed external approval");
  const record=JSON.parse(raw);
  checkRecord(record,pin,true,"reconcile");
  const base=record.reconciliation?.baseline;
  if (!base || !sha(base.commit) || !sha(base.tree) || !numeric(base.runId) ||
      !numeric(base.attempt) || !numeric(base.artifactId) || !hash(base.artifactSha256) ||
      !hash(base.inventory)) fail("invalid baseline artifact reference");
  return record;
}
const git=(...args)=>execFileSync("git",args,{encoding:"utf8",maxBuffer:16*1024*1024}).trim();

async function main() {
  const current=inventoryCases(discover([]));
  assertMandatory(current);
  const pin=checkoutPin(current,process.env.QA_PROFILE||"performance");
  const record=approval(pin);
  const base=record.reconciliation.baseline;
  if (process.argv[2]==="--preflight") {
    if (!process.env.GITHUB_OUTPUT) fail("missing workflow output");
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries({
      run_id:base.runId,attempt:base.attempt,artifact_id:base.artifactId,artifact_sha256:base.artifactSha256,
      baseline_commit:base.commit
    }).map(([k,v])=>k+"="+v+"\n").join(""));
    console.log("Candidate-specific reconciliation approval verified",pin.commit);
    return;
  }
  if (process.argv.length!==5 || process.argv[2]!=="--run") fail("expected --run baseline-directory output-directory");
  const prior=resolve(process.argv[3]), out=resolve(process.argv[4]);
  if (git("rev-parse",base.commit+"^{tree}")!==base.tree) fail("baseline tree mismatch");
  git("merge-base","--is-ancestor",base.commit,pin.commit);
  const changed=git("diff","--name-only","-z",base.commit,pin.commit).split("\0").filter(Boolean);
  const originalPin=readJSON(join(prior,"pin.json"));
  const plan=readJSON(join(prior,"release","plan.json"));
  const events=readFileSync(join(prior,"release","events.ndjson"),"utf8").trimEnd().split("\n").map(line=>JSON.parse(line));
  const {selected,failed,originalCounts}=validateSelection(record,current,originalPin,plan,events,changed);
  const directory=join(out,"reconciliation");
  mkdirSync(directory);
  const write=(file,value)=>writeFileSync(join(directory,file),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
  const selection=join(directory,"tests.txt"), eventsPath=join(directory,"events.ndjson"), batchPlan=join(directory,"plan.json");
  const lines=selected.map(c=>{
    const parts=["["+c.project+"]",c.file,...c.titles];
    if (parts.some(p=>/[\r\n›]/.test(p))) fail("unrepresentable test identity");
    return parts.join(" › ");
  });
  writeFileSync(selection,lines.join("\n")+"\n",{flag:"wx"});
  const actual=inventoryCases(discover(["--test-list",selection]));
  if (actual.length!==selected.length || !equal(sorted(actual.map(c=>c.id)),sorted(selected.map(c=>c.id)))) fail("selector mismatch");
  write("plan.json",{scope:"reconciliation",mode:"reconcile",commit:pin.commit,profile:pin.profile,selected,pin,baseline:base,failed,originalCounts,changedPaths:changed,impactReview:record.reconciliation.impactReview});
  const log=(event,fields={})=>appendFileSync(eventsPath,JSON.stringify({event,time:new Date().toISOString(),...fields})+"\n");
  log("process-start",{commit:pin.commit,cases:selected.length});
  const child=spawnSync(process.execPath,["scripts/run-regression.mjs","--profile="+pin.profile,"--test-list",selection],{
    stdio:"inherit",env:{...process.env,QA_BATCH_PLAN:batchPlan,QA_PROGRESS_EVENTS:eventsPath}
  });
  if (child.error) log("process-error",{message:child.error.message});
  const result={code:child.status,signal:child.signal};
  log("process-end",result);
  const currentEvents=readFileSync(eventsPath,"utf8").trimEnd().split("\n").map(line=>JSON.parse(line));
  const summary=writeSummary(directory,{commit:pin.commit,scope:"reconciliation",profile:pin.profile,mode:"reconcile"},selected,currentEvents,result);
  if (result.code!==0 || result.signal || summary.exceptions.length || summary.firstFailures.length ||
      summary.cases.some(c=>c.status!=="passed" || c.attempts.filter(a=>a.worker>=0).length!==1 || c.attempts.some(a=>a.retry!==0)))
    fail("corrective execution did not pass completely");
  const disposition={status:"accepted-reconciliation",candidate:pin,baseline:base,originalCounts,correctivePassed:selected.length,
    originalFailures:failed.length,carriedForward:current.length-selected.length,
    note:"Accepted original regression plus candidate-specific corrective coverage. Not a new full-regression pass."};
  write("disposition.json",disposition);
  console.log(JSON.stringify(disposition));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "## Accepted regression reconciliation\n\n"+disposition.note+"\n\nOriginal failures: "+failed.length+
    "; corrective cases passed: "+selected.length+"; previous passing cases carried forward: "+disposition.carriedForward+".\n");
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
