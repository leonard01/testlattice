import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createApiStore} from "../dist/api/store.js";
import {importSpecification} from "../dist/api/import.js";
import {saveConfiguration} from "../dist/api/generation/config.js";
import {generateSaved} from "../dist/api/generation/generator.js";
import {upload} from "../tests/fixtures/api/fixture.mjs";

const root = await mkdtemp(join(tmpdir(),"api-generation-"));
try {
  const store = createApiStore(root);
  const file = await upload("generation.yaml");
  const start = performance.now();
  const {workspace} = await importSpecification(store,file);
  const importMs = Math.ceil(performance.now()-start);
  const [spec] = workspace.specifications;
  const settings = {name:"Warehouse complete",seed:27,limit:1000,techniques:"complete",
    variance:"high",combinations:"pairwise"};
  const saved = await saveConfiguration(store,workspace.id,1,settings);
  const result = await generateSaved(store,workspace.id,saved.revision,spec.id,saved.config.id);
  const fresh = createApiStore(root);
  const current = await fresh.open(workspace.id);
  const suite = current.workspace.suites[0];
  // The wire has zero bytes for an omitted body and four bytes for JSON
  // null. JSON.stringify([undefined]) would conflate the two.
  const keys = new Set(current.workspace.requests.map(r => JSON.stringify([r.method,r.path,
    r.parameters.map(p => [p.in,p.name,String(p.value)]).sort(),JSON.stringify(r.body) ?? ""])));
  assert.equal(suite.tests.length,1000);
  assert.equal(keys.size,1000);
  assert.equal(result.report.covered,6);
  assert.deepEqual(Object.keys(suite.generation.distribution).sort(),
    ["boundary","focused-negative","happy","happy-variance","negative","negative-variance","status"]);
  assert.equal((await fresh.listRuns()).length,0);
  assert.equal((await fresh.listAudits()).length,0);
  assert.equal((await fresh.listApprovals()).length,0);
  console.log("Generation fixture",JSON.stringify({version:spec.catalogue.version,digest:spec.digest,
    importMs,seed:settings.seed,configuration:saved.config.id,input:result.report.inputDigest}));
  console.log("Generation demo",JSON.stringify({cases:suite.tests.length,uniqueRequests:keys.size,
    covered:result.report.covered,selected:result.report.selected.length,review:result.report.review,
    duplicates:result.report.duplicates,distribution:result.report.distribution,truncated:result.report.truncated,
    gaps:result.report.gaps,generateAndPersistMs:result.elapsedMs,runs:0}));
  console.log("Generation example",JSON.stringify(suite.tests[0].generated));
} finally { await rm(root,{recursive:true,force:true}); }
