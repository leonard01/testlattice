import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {coverageLedger,coverageSummary} from "../../scripts/capability-coverage.mjs";
const domain=JSON.parse(readFileSync(new URL("../capabilities/web-domain.json",import.meta.url),"utf8"));
test("coverage ledger accounts for every inventory entry without duplicate identities",()=>{
 const rows=coverageLedger();
 const expected=[["html",domain.tags,"tag"],["input",domain.inputs,"type"],["widget",domain.widgets,"id"],["capability",domain.capabilities,"id"],["aria-role",domain.ariaRoles,"role"],["abstract-role",domain.abstractAriaRoles,"role"],["legacy-html",domain.legacyTags,"tag"]];
 const keys=rows.map(r=>r.domain+":"+r.id);
 assert.equal(new Set(keys).size,keys.length);
 assert.deepEqual(keys.sort(),[...expected.flatMap(([d,items,key])=>items.map(item=>d+":"+item[key])),...domain.additionalDomains.map(id=>"additional-domain:"+id)].sort());
 assert.ok(rows.every(r=>r.fixture&&r.agent));
});
test("fixture presence, smoke definition and agent support remain distinct",()=>{
 const rows=coverageLedger(),get=(d,id)=>rows.find(r=>r.domain===d&&r.id===id);
 assert.equal(get("input","file").fixture,"presence-checked");
 assert.equal(get("input","file").agent,"unassessed");
 assert.equal(get("capability","upload-file").fixture,"smoke-check-defined");
 assert.equal(get("capability","upload-file").agent,"unassessed");
 assert.equal(get("capability","click").agent,"schema-supported");
 assert.equal(get("capability","click").fixture,"smoke-check-defined");
 assert.equal(get("capability","pinch").fixture,"not-mapped");
 assert.equal(get("abstract-role","widget").fixture,"not-applicable");
 assert.ok(rows.every(r=>r.agent!=="verified"));
});
test("coverage summary reconciles all entries and identifies remaining gaps",()=>{
 const rows=coverageLedger(),summary=coverageSummary(rows);
 assert.equal(summary.reduce((n,r)=>n+r.total,0),rows.length);
 for(const r of summary)assert.equal(r.total,r.smokeDefined+r.presenceChecked+r.notMapped+r.notApplicable,r.domain);
 assert.ok(summary.find(r=>r.domain==="capability").notMapped>0);
});
