import assert from "node:assert/strict";
import {stock} from "../tests/fixtures/api/fixture.mjs";
import {createApiStore} from "../dist/api/store.js";
import {executeApproved} from "../dist/api/execution.js";

// Scripted acceptance of one fixed synthetic case. No command-line target,
// credentials, pre-existing workspace or external network service.
const f = await stock();
try {
  assert.deepEqual(f.calls.map(c => c.path),["/stock.yaml"]);
  console.log("Imported",f.spec.catalogue.title,"from",f.source.url);
  console.log("Selected",f.spec.catalogue.operations.filter(o => o.selected).map(o => o.key));
  console.log("Warnings",f.spec.catalogue.warnings);
  console.log("Reviewed synthetic request",f.post.method,f.post.path,JSON.stringify(f.post.body));
  const approval = await f.approve();
  const run = await executeApproved(f.store,f.access,approval.id,f.permit(2,true));
  const reopened = await createApiStore(f.root).history(run.id);
  const [result] = reopened.run.results;
  for (const [i,step] of result.steps.entries()) {
    const {method,path} = f.calls[i+1];
    console.log(method,path,step.statusCode,step.responseBytes,"bytes",step.durationMs,"ms");
    console.log(JSON.stringify(step.response));
    console.log(JSON.stringify(step.assertions.map(({passed,expected,actual}) => ({passed,expected,actual}))));
  }
  assert.equal(result.outcome,"passed");
  assert.deepEqual(f.items.get(17),{id:17,name:"sample",quantity:2,colour:"green"});
  assert.deepEqual(f.calls.map(c => c.path),["/stock.yaml","/items","/items/17"]);
  console.log("Verified one stored item and reopened approved history.");
} finally {
  await f.close();
}
