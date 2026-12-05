import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDiscoveryFlowWorkspace as read,saveDiscoveryFlowWorkspace as save } from "../../dist/discovery-flow-storage.js";
const scope={origin:"https://example.test",environmentId:randomUUID()};
const account={schemaVersion:1,id:randomUUID(),...scope,name:"Standard",role:"user",credentialRevision:1};
const flow={schemaVersion:1,id:randomUUID(),...scope,name:"Login",kind:"authentication",revision:1,entryPath:"/login",defaultAccountId:account.id,steps:[]};
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),"discovery-flows-"));
 try{await fn(root)}finally{await rm(root,{recursive:true,force:true})}
}
const write=(root,workspace)=>save(root,{workspace,expectedVersion:workspace.version});
test("persist multiple account metadata and incomplete reusable drafts; version updates and scope isolation",()=>fixture(async root=>{
 const initial=await read(root,scope);
 const first=await write(root,{...initial,accounts:[account,{...account,id:randomUUID(),name:"Admin",role:"admin"}],flows:[flow]});
 assert.equal(first.version,1);
 assert.deepEqual(await read(root,scope),first);
 const next=await write(root,{...first,flows:[{...first.flows[0],name:"Email login"}]});
 assert.equal(next.flows[0].revision,2);
 assert.equal(next.version,2);
 assert.deepEqual((await read(root,{...scope,environmentId:randomUUID()})).accounts,[]);
 assert.deepEqual((await read(root,{...scope,origin:"https://other.test"})).flows,[]);
 await assert.rejects(write(root,first),{status:409});
}));
test("reject duplicates, scope violations, secret fields and orphan default accounts without modifying saved data",()=>fixture(async root=>{
 const first=await write(root,{...await read(root,scope),accounts:[account],flows:[flow]});
 for(const change of [
  {accounts:[]},{accounts:[account,{...account,id:randomUUID()}]},
  {accounts:[{...account,origin:"https://other.test"}]},
  {accounts:[{...account,password:"not-stored"}]},
  {flows:[{...flow,steps:[{id:randomUUID(),kind:"fill-credential",field:"password",target:{strategy:"label",name:"Password"},value:"not-stored"}]}]}
 ])await assert.rejects(write(root,{...first,...change}),{status:400});
 await assert.rejects(write(root,{...first,accounts:[{...account,credentialRevision:2}]}),{status:409});
 assert.deepEqual(await read(root,scope),first);
}));
test("concurrent editing rejects one writer and corrupted storage fails closed",()=>fixture(async root=>{
 const initial=await read(root,scope);
 const outcomes=await Promise.allSettled([write(root,{...initial,accounts:[account]}),write(root,initial)]);
 assert.equal(outcomes.filter(o=>o.status==="fulfilled").length,1);
 assert.equal(outcomes.filter(o=>o.status==="rejected"&&o.reason.status===409).length,1);
 const dir=join(root,"discovery-flows"),files=await readdir(dir);
 assert.equal(files.length,1);
 const file=join(dir,files[0]);
 await writeFile(file,"{invalid");
 await assert.rejects(read(root,scope),{status:500});
 await assert.rejects(write(root,initial),{status:500});
 assert.equal(await readFile(file,"utf8"),"{invalid");
}));
