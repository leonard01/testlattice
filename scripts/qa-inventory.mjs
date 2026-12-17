import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { scopes, discover, inventoryCases, assertMandatory, caseName as name, titleChanges } from "./qa-run-batch.mjs";
import { digest, checkoutPin } from "./qa-readiness.mjs";

const out=resolve(process.argv[2] || "qa-audit/inventory");
mkdirSync(out,{recursive:true});
function write(file,value) {
  writeFileSync(join(out,file),JSON.stringify(value,null,2)+"\n",{flag:"wx"});
}
const browse=discover([]);
const cases=inventoryCases(browse);
assertMandatory(cases);
const titles=new Set(cases.map(name));
const baseline=JSON.parse(readFileSync("tests/discovery-lifecycle-coverage.json","utf8")).releasedBrowserInventory;
if (baseline.cases.length!==573 || baseline.browserFiles!==62) throw Error("Review the released baseline");
const prior=new Set(baseline.cases.map(c=>titleChanges.get(c.id) ?? c.id));
const missing=[...prior].filter(id=>!titles.has(id));
const added=[...titles].filter(id=>!prior.has(id));
const packs={};
for (const [key,args] of Object.entries(scopes)) {
  // Projection only. Batch execution independently asks Playwright to verify
  // both the named scope and the exact ID list before starting.
  const filter=args.indexOf("--grep");
  const files=filter<0 ? args : args.slice(0,filter);
  const pattern=filter<0 ? null : new RegExp(args[filter+1]);
  const selected=cases.filter(c=>(!files.length || files.some(f=>f==="tests/"+c.file)) &&
    (!pattern || pattern.test(name(c))));
  if (selected.length===0 || (key==="core" && selected.length!==6)) throw Error("Check pack "+key);
  packs[key]=selected.map(c=>c.id);
  const ids=new Set(packs[key]);
  const filterSuites=suites=>(suites??[]).map(s=>({...s,
    specs:(s.specs??[]).filter(spec=>ids.has(spec.id)),suites:filterSuites(s.suites)
  })).filter(s=>s.specs.length || s.suites.length);
  write(key+"-inventory.json",{errors:[],suites:filterSuites(browse.suites)});
}
if (packs.core.some(id=>!packs.smoke.includes(id)) || packs.release.length!==cases.length)
  throw Error("Lost mandatory or smoke coverage");
const unitFiles=readdirSync("tests/unit").filter(p=>p.endsWith(".test.mjs")).sort();
const summary={baseline:baseline.commit,browserFiles:new Set(cases.map(c=>c.file)).size,count:cases.length,
  inventory:digest(JSON.stringify(cases)),unitFiles,added,missing,renamed:Object.fromEntries(titleChanges),
  displacedSmoke:packs.smoke.filter(id=>!packs.core.includes(id)),
  packs:Object.fromEntries(Object.entries(packs).map(([k,a])=>[k,a.length]))};
write("comparison.json",summary);
write("packs.json",packs);
write("mandatory.json",cases);
console.log(JSON.stringify({...summary,unitFiles:unitFiles.length,added:added.length,missing:missing.length,displacedSmoke:summary.displacedSmoke.length}));
if (process.argv.includes("--pin")) write("pin.json",checkoutPin(cases,process.env.QA_PROFILE || "performance"));
