import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {petstoreReadGrant,authorisePlan,settingsFor} from "../../dist/api/transport.js";
import {petstoreBase} from "../../dist/api/policy.js";

test("API H only a single explicitly confirmed Petstore example can pass preflight, without sending it",() => {
  const prior = process.env.TESTLATTICE_PETSTORE_READ;
  try {
    delete process.env.TESTLATTICE_PETSTORE_READ;
    assert.throws(petstoreReadGrant);
    process.env.TESTLATTICE_PETSTORE_READ = "1";
    const target = petstoreReadGrant();
    assert.equal(settingsFor(target).rps,1);
    const permit = {target:petstoreBase,count:1,allowPublic:true,allowPost:false};
    const request = {id:randomUUID(),name:"Order",method:"GET",path:"/store/order/{orderId}",
      parameters:[{in:"path",name:"orderId",value:1}]};
    const plan = (changes={},permission={}) => authorisePlan(target,petstoreBase,[{...request,...changes}],
      {...permit,...permission},()=>{});
    assert.equal(typeof plan(),"function");
    for (const patch of [{allowPublic:false},{allowPost:true},{allowBulk:true},{count:2},{target:"http://localhost"}])
      assert.throws(()=>plan({},patch));
    for (const patch of [{method:"POST"},{path:"/store/inventory"},{parameters:[]},{body:{}},
      {auth:{kind:"basic",credentialId:randomUUID(),revision:1}},{parameters:[{...request.parameters[0],value:2}]}])
      assert.throws(()=>plan(patch));
  } finally {
    if (prior === undefined) delete process.env.TESTLATTICE_PETSTORE_READ;
    else process.env.TESTLATTICE_PETSTORE_READ = prior;
  }
});
