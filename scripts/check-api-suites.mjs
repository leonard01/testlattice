import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

const out="qa-audit/api-workspace/suites";
await mkdir(out,{recursive:true});
const journal=[],errors=[],external=[];
const root=await mkdtemp(join(tmpdir(),"api-review-"));
const store=createApiStore(root);
const browser=await chromium.launch();
const server=await createReviewServer(root,browser);
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
const context=await browser.newContext({viewport:{width:1536,height:1050}});
context.setDefaultTimeout(10000);
await context.route("**/*",route=>{
  if(new URL(route.request().url()).origin!==origin) {
    external.push(new URL(route.request().url()).hostname);
    return route.abort();
  }
  return route.continue();
});
context.on("page",p=>{
  p.on("pageerror",e=>errors.push(e.message));
  p.on("response",r=>{
    if(r.url().endsWith("/api/workbench")) journal.push({at:new Date().toISOString(),action:r.request().postDataJSON().action,http:r.status()});
  });
});
const main=await context.newPage();
let p=main;
const by=id=>p.locator("#"+id);
const ready=async()=>p.locator("body[aria-busy=true]").waitFor({state:"detached"});
const go=async action=>{
  await ready();
  await p.locator('[data-do="'+action+'"]:visible').first().click();
  await ready();
};
const wait=selector=>p.locator(selector).first().waitFor();
const text=()=>by("main").innerText();
const proof=async(name,details={})=>{
  await p.screenshot({path:out+"/"+name+".png"});
  journal.push({checkpoint:name,...details,at:new Date().toISOString()});
  console.log("Shell",name,JSON.stringify(details));
};
try {
  await p.goto(origin+"/api-testing");await wait("#uploadFile");
  await go("warehouse");await wait("#complete");await go("generate");await wait("#cases tbody");
  for (const [key,value] of Object.entries({endpoint:"/reservations",method:"GET",state:"unresolved"})) {
    await by(key).selectOption(value);await ready();
  }
  await p.locator("#cases [data-case]").first().check();
  await proof("before-selection");
  await go("approval");await wait('[data-do="approve"]');
  assert.match(await text(),/Approve 0 tests/);
  await proof("before-empty-plan");
  await go("backReview");await wait("#cases tbody");
  assert.equal(await p.locator("#cases :checked").count(),0);
  await p.reload();await wait("#cases tbody");
  await proof("before-restored",{checked:0,automaticRestore:true});
  assert.deepEqual(await store.listAudits(),[]);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
} catch(e) {
  await proof("stopped");
  throw e;
} finally {
  await writeFile(out+"/journal.json",JSON.stringify(journal,null,2));
  await browser.close();server.closeAllConnections();
  await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});
}
