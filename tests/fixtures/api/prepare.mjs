import assert from "node:assert/strict";
import {upload} from "./fixture.mjs";
import {createApiStore} from "../../../dist/api/store.js";
import {importSpecification} from "../../../dist/api/import.js";
import {saveConfiguration} from "../../../dist/api/generation/config.js";
import {generateSaved} from "../../../dist/api/generation/generator.js";
import {openSuite} from "../../../dist/api/suite.js";

export async function prepareWarehouse(f) {
  const {workspace:w} = await importSpecification(f.store,await upload("generation.yaml"),{baseUrl:f.access.origin});
  const {config,revision} = await saveConfiguration(f.store,w.id,1,{
    name:"Warehouse complete",seed:27,limit:1000,techniques:"complete",variance:"high",combinations:"pairwise",
  });
  const generate = () => generateSaved(f.store,w.id,revision,w.specifications[0].id,config.id);
  const batch = await generate();
  const replay = await generateSaved(f.store,w.id,batch.revision,w.specifications[0].id,config.id);
  assert.equal(replay.reused,true);
  assert.deepEqual(replay.requests,batch.requests);
  assert.deepEqual(replay.suite,batch.suite);
  assert.deepEqual(replay.report.coverage,batch.report.coverage);
  const id = batch.suite.id;
  const fresh = () => openSuite(createApiStore(f.root),w.id,id);
  let editor = await fresh();
  const initial = editor.view();
  assert.equal(initial.total,1000);
  assert.equal(initial.unresolved,544);
  const unresolved = {state:"unresolved"};
  const missing = {...unresolved,violation:"required omission"};
  const known = editor.suggestions();
  assert.equal(known.bulkEligible,544);
  const n = known.violations.find(v => v.violation === missing.violation).count;
  assert.ok(n > 1 && n < initial.unresolved);
  const override = editor.view(missing).page[0].id;
  const individual = editor.edit(override,{checks:[{kind:"status",op:"eq",expected:409}]});
  await individual.apply();
  editor = await fresh();
  const required = {scope:{violation:"required omission"},status:400};
  const clash = editor.expectations([required,{scope:{...missing},status:422}]);
  assert.equal(clash.conflicts.length,n-1);
  await assert.rejects(clash.apply(),/conflicting/);
  const pending = editor.expectations([required]);
  assert.ok(pending.protectedIds.includes(override));
  assert.equal(pending.count,n-1);
  pending.cancel();
  await assert.rejects(pending.apply(),/cancelled/);
  assert.equal((await fresh()).view().unresolved,543);
  const applied = await editor.expectations([required]).apply();
  assert.equal((await fresh()).view().unresolved,544-n);
  await applied.undo();
  editor = await fresh();
  assert.equal(editor.view().unresolved,543);
  const begin = performance.now();
  const first = editor.expectations([required]);
  await first.apply();
  editor = await fresh();
  const scoped = editor.expectations([{scope:{...unresolved,method:"POST",endpoint:"/inventory"},status:422}]);
  assert.ok(scoped.count);
  await scoped.apply();
  editor = await fresh();
  const remainder = editor.expectations([{scope:unresolved,status:400}]);
  assert.ok(remainder.count);
  await remainder.apply();
  const prepMs = Math.round(performance.now()-begin);
  editor = await fresh();
  assert.equal(editor.view().unresolved,0);
  const report = editor.coverage();
  assert.equal(report.operations.covered,6);
  assert.ok(report.truncated);
  const plan = editor.approval({});
  assert.equal(plan.ids.length,1000);
  assert.equal(plan.unresolved,0);
  const approval = await plan.approve();
  const reopened = await createApiStore(f.root).approved(approval.id);
  const tally = {};
  for (const test of reopened.tests) {
    const a = test.chain[0].assertions[0];
    const source = a.decision?.kind ?? a.origin;
    tally[source] = (tally[source] ?? 0)+1;
    if (source === "bulk") {
      assert.ok(a.decision.rules.every(k => reopened.workspace.suites[0].rules.some(rule => rule.id === k)));
      assert.equal(a.check.expected,scoped.ids.includes(test.id) ? 422 : 400);
    }
    if (test.id === override) assert.equal(a.check.expected,409);
  }
  assert.deepEqual(tally,{documented:456,individual:1,bulk:543});
  assert.equal(f.calls.length,0);
  assert.equal((await f.store.listRuns()).length,0);
  console.log("Suite preparation",JSON.stringify({generated:initial.total,awaiting:initial.unresolved,
    conflicts:clash.conflicts.length,cancelled:true,undo:true,required:first.count,endpoint:scoped.count,
    remaining:remainder.count,unresolved:plan.unresolved,approved:reopened.tests.length,tally,prepMs,
    generationMs:batch.elapsedMs,reproduced:replay.reused,requestsSent:f.calls.length}));
  const {operations,fields,constraints,techniques,pairwise,truncated,awaitingReview} = batch.report.coverage;
  const counts = ({covered,total}) => [covered,total];
  assert.deepEqual([operations,fields,constraints,techniques,pairwise].map(counts),
    [[6,6],[32,32],[75,83],[42,42],[732,958]]);
  assert.equal(pairwise.state,"incomplete");
  assert.ok(batch.report.budget.incomplete && batch.report.budget.omittedTechniques.length);
  console.log("Suite probes",JSON.stringify({operations:counts(operations),fields:counts(fields),
    constraints:counts(constraints),techniques:counts(techniques),pairs:counts(pairwise),
    pairState:pairwise.state,truncated,awaitingReview,budget:batch.report.budget}));
  return {approval,batch,plan};
}
