import assert from "node:assert/strict";
import {channel} from "node:diagnostics_channel";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

const out="qa-audit/api-workspace/shell";
await mkdir(out,{recursive:true});
const calls=[],journal=[],errors=[],external=[];
channel("testlattice.items").subscribe(event=>calls.push(event));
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
const views=["discovery","existing","run","diagnostics","api"];
async function capture(theme,view){
  await p.evaluate(()=>document.fonts.ready);
  await p.mouse.move(0,0);
  const metrics=await p.evaluate(()=>Object.fromEntries(["header",".brand svg",".brand h1","#main-navigation","#nav-existing","#nav-api","#appearance","#help-open",".workspace"].map(s=>{
    const e=document.querySelector(s);
    if(!e)return [s,null];
    const {x,y,width,height}=e.getBoundingClientRect();
    const {fontFamily,fontWeight,fontSize}=getComputedStyle(e);
    return [s,{x,y,width,...(s===".workspace"?{}:{height}),fontFamily,fontWeight,fontSize}];
  })));
  await proof(theme+"-"+view,{metrics});
  return metrics;
}
try {
  for(const theme of ["dark","light"]) {
    await p.goto(origin);
    await wait("#appearance");
    if(await by("welcome-dismiss").isVisible()) await by("welcome-dismiss").click();
    await by("appearance").selectOption(theme);
    for(const view of views){
      await by("nav-"+view).click();
      if(view==="api") await wait("#uploadFile");
      else await wait('#nav-'+view+'[aria-current="page"]');
      await capture(theme,view);
    }
    assert.equal(context.pages().length,1);
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
} catch(e) {
  await proof("stopped");
  throw e;
} finally {
  await writeFile(out+"/journal.json",JSON.stringify(journal,null,2));
  await browser.close();server.closeAllConnections();
  await new Promise(done=>server.close(done));await rm(root,{recursive:true,force:true});
}
