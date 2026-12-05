import {test,expect} from "@playwright/test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import type {AddressInfo} from "node:net";
import {createReviewServer} from "../src/review-server.js";

test("discovery flow workspace API saves and restores drafts and multiple account profiles @sanity",async({browser,request})=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-flow-api-"));
 const server=await createReviewServer(root,browser,undefined,undefined,true,{experimentalMemory:true});
 try{
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const scope={origin:"https://example.test",environmentId:randomUUID()};
  const read=await request.post(url+"/api/discovery-flows/read",{data:scope});
  expect(read.status()).toBe(200);
  const initial=await read.json();
  const account={schemaVersion:1,id:randomUUID(),...scope,name:"Standard",role:"user",credentialRevision:1};
  const workspace={...initial,accounts:[account,{...account,id:randomUUID(),name:"Admin",role:"admin"}],flows:[{schemaVersion:1,id:randomUUID(),...scope,name:"Login",kind:"authentication",revision:1,entryPath:"/login",defaultAccountId:account.id,steps:[]}]};
  const save=await request.post(url+"/api/discovery-flows/save",{data:{expectedVersion:0,workspace}});
  expect(save.status()).toBe(200);
  const persisted=await save.json();
  expect(persisted.version).toBe(1);
  expect(persisted.accounts).toHaveLength(2);
  expect(await (await request.post(url+"/api/discovery-flows/read",{data:scope})).json()).toEqual(persisted);
  expect((await request.post(url+"/api/discovery-flows/save",{data:{expectedVersion:0,workspace}})).status()).toBe(409);
  expect((await request.post(url+"/api/discovery-flows/save",{data:{expectedVersion:1,workspace:{...persisted,accounts:[{...account,password:"not-stored"}]}}})).status()).toBe(400);
 }finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});
 }
});
