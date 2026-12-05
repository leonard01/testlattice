import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {mkdtemp,readdir,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createDiscoveryCredentialVault as vault} from "../../dist/discovery-credential-vault.js";
const key=()=>randomBytes(32).toString("base64");
const scope={origin:"https://example.test",environmentId:randomUUID()};
const account={schemaVersion:1,id:randomUUID(),...scope,name:"Standard",role:"user",credentialRevision:1};
const secret={username:"synthetic-user-unique",password:"synthetic-password-unique"};
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),"credential-vault-"));
 try{await fn(root,key())}finally{await rm(root,{recursive:true,force:true})}
}
test("encrypted credentials survive restart and status contains no secret values",()=>fixture(async(root,k)=>{
 const first=vault(root,k);
 assert.deepEqual(await first.status(account),{configured:false,version:null});
 const saved=await first.save(account,secret,null);
 assert.equal(saved.configured,true);
 const dir=join(root,"discovery-credentials"),names=await readdir(dir);
 assert.equal(names.length,1);
 const bytes=await readFile(join(dir,names[0]),"utf8");
 for(const value of [secret.username,secret.password,k])assert.equal(bytes.includes(value),false);
 const second=vault(root,k);
 assert.deepEqual(await second.status(account),saved);
 assert.deepEqual(await second.resolve(account,saved.version),secret);
}));
test("multiple accounts and environments isolated; wrong key fails closed",()=>fixture(async(root,k)=>{
 const v=vault(root,k),a=await v.save(account,secret,null);
 const other={...account,id:randomUUID(),name:"Admin",role:"admin"};
 const b=await v.save(other,{username:"admin",password:"another"},null);
 assert.notEqual(a.version,b.version);
 assert.deepEqual(await v.resolve(account,a.version),secret);
 assert.equal((await v.resolve(other,b.version)).username,"admin");
 assert.equal((await v.status({...account,environmentId:randomUUID()})).configured,false);
 assert.equal((await v.status({...account,origin:"https://other.test"})).configured,false);
 await assert.rejects(vault(root,key()).status(account),{code:"unavailable"});
 await assert.rejects(vault(root,key()).save(account,secret,a.version),{code:"unavailable"});
 assert.deepEqual(await v.resolve(account,a.version),secret);
}));
test("rotation and deletion require exact versions; recreated credentials have new identity",()=>fixture(async(root,k)=>{
 const v=vault(root,k),first=await v.save(account,secret,null);
 await assert.rejects(v.save(account,secret,null),{code:"conflict"});
 const next=await v.save(account,{...secret,password:"rotated"},first.version);
 await assert.rejects(v.resolve(account,first.version),{code:"conflict"});
 await assert.rejects(v.remove(account,first.version),{code:"conflict"});
 assert.equal((await v.resolve(account,next.version)).password,"rotated");
 await v.remove(account,next.version);
 await assert.rejects(v.resolve(account,next.version),{code:"unavailable"});
 const latest=await v.save(account,secret,null);
 assert.notEqual(latest.version,next.version);
}));
test("tampered ciphertext and record transplantation cannot be read or overwritten",()=>fixture(async(root,k)=>{
 const v=vault(root,k),a=await v.save(account,secret,null);
 const other={...account,id:randomUUID(),name:"Other"};
 const b=await v.save(other,secret,null);
 const dir=join(root,"discovery-credentials"),files=await readdir(dir);
 const entries=await Promise.all(files.map(async name=>({name,data:JSON.parse(await readFile(join(dir,name),"utf8"))})));
 const af=entries.find(x=>x.data.version===a.version),bf=entries.find(x=>x.data.version===b.version);
 await writeFile(join(dir,bf.name),JSON.stringify(af.data));
 await assert.rejects(v.status(other),{code:"unavailable"});
 af.data.tag=(af.data.tag[0]==="A"?"B":"A")+af.data.tag.slice(1);
 await writeFile(join(dir,af.name),JSON.stringify(af.data));
 await assert.rejects(v.resolve(account,a.version),{code:"unavailable"});
 await assert.rejects(v.save(account,secret,a.version),{code:"unavailable"});
}));
test("invalid key, raw extra fields and overlapping writes rejected",()=>fixture(async(root,k)=>{
 assert.throws(()=>vault(root,""),{code:"unconfigured"});
 assert.throws(()=>vault(root,"not-a-key"),{code:"unconfigured"});
 const v=vault(root,k);
 await assert.rejects(v.save(account,{...secret,unexpected:"secret"},null),{code:"invalid"});
 const results=await Promise.allSettled([v.save(account,secret,null),v.save(account,secret,null)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(results.filter(x=>x.status==="rejected"&&x.reason.code==="conflict").length,1);
}));
