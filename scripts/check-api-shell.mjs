import assert from "node:assert/strict";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";
import {openSuite} from "../dist/api/suite.js";
import {generate} from "../dist/api/generation/generator.js";
import {configurationFor} from "../dist/api/generation/config.js";
import {createApiStore} from "../dist/api/store.js";

const out="qa-audit/api-workspace/shell";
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
const views=["discovery","existing","run","diagnostics","api"];
async function capture(theme,view){
  await p.evaluate(()=>document.fonts.ready);
  await p.mouse.move(0,0);
  const metrics=await p.evaluate(()=>Object.fromEntries(["header",".brand svg",".brand h1","#main-navigation","#nav-existing","#nav-api","#appearance","#help-open",".workspace","#nav-discovery","#nav-run","#nav-diagnostics","#nav-new","#nav-ai-usage"].map(s=>{
    const e=document.querySelector(s);
    if(!e)return [s,null];
    const {x,y,width,height}=e.getBoundingClientRect();
    const {fontFamily,fontWeight,fontSize,padding}=getComputedStyle(e);
    return [s,{x,y,width,...(s===".workspace"||s==="#main-navigation"?{}:{height}),fontFamily,fontWeight,fontSize,padding}];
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
    const captures={};
    for(const view of views){
      await by("nav-"+view).click();
      if(view==="api") await wait("#uploadFile");
      else await wait('#nav-'+view+'[aria-current="page"]');
      captures[view]=await capture(theme,view);
    }
    assert.equal(context.pages().length,1);
    assert.equal(await by("appearance").inputValue(),theme);
    assert.equal(await by("nav-api").getAttribute("aria-current"),"page");
    assert.equal((await store.list()).length,0);
    const info=p.getByRole("button",{name:"Read more"});
    const before=await by("uploadFile").boundingBox();
    await info.focus();await info.press("Enter");
    await wait("#modal[open]");
    assert.match(await by("modal").innerText(),/Planned enhancements/);
    assert.equal(await p.locator("#modal a[href]").count(),3);
    await proof(theme+"-capabilities");
    await p.keyboard.press("Escape");
    await wait("button.info-link:focus");
    await info.click();await go("close");
    await wait("button.info-link:focus");
    assert.deepEqual(await by("uploadFile").boundingBox(),before);
    const imported=()=>journal.filter(event=>event.action==="import").length;
    const beforeSelection=imported();
    await by("byUrl").check();
    assert.equal(await by("url").inputValue(),"");
    const approved=await p.locator("select#url option:not([value=''])").evaluateAll(items=>items.map(o=>[o.value,o.textContent]));
    assert.equal(approved.length,6);
    for(const [i,name] of ["Swagger Petstore v2","Swagger Petstore v3","Fake REST API","DummyJSON","HTTPBin","Expand Testing"].entries()){
      const [url,label]=approved[i];
      assert.ok(label.startsWith(name)&&label.endsWith(url));
      await by("url").selectOption(url);
      assert.equal(await by("url").inputValue(),url);
    }
    assert.equal(imported(),beforeSelection);
    await proof(theme+"-approved-urls",{approved});
    await by("byUrl").uncheck();
    await p.locator("#examples summary").click();
    const urls=await p.locator("#examples a[target=_blank]").evaluateAll(links=>links.map(x=>x.href));
    assert.deepEqual(urls,["https://github.com/kasuken/fakerestapi","https://fakerestapi.azurewebsites.net/index.html",
      "https://fakerestapi.azurewebsites.net/swagger/v1/swagger.json","https://github.com/swagger-api/swagger-petstore",
      "https://petstore3.swagger.io/","https://petstore3.swagger.io/api/v3/openapi.json",
      "https://dummyjson.com/","https://dummyjson.com/docs","https://dummyjson.com/openapi.json",
      "https://httpbin.org/","https://httpbin.org/","https://httpbin.org/spec.json",
      "https://practice.expandtesting.com/","https://practice.expandtesting.com/api/api-docs/",
      "https://practice.expandtesting.com/api/api-docs/swagger-ui-init.js"]);
    await p.screenshot({path:out+"/"+theme+"-examples.png",fullPage:true});
    await by("nav-existing").click();
    await wait('#nav-existing[aria-current="page"]');
    await by("nav-api").click();await wait("#uploadFile");
    assert.equal(context.pages().length,1);
    for(const view of views) assert.deepEqual(captures[view],captures.existing,theme+" "+view);
  }
  await by("uploadFile").setInputFiles("examples/api-specifications/public/petstore-v3.json");
  await p.locator("summary").filter({hasText:/^Override base URL$/}).click();
  await by("base").fill("https://petstore3.swagger.io/api/v3");
  await go("upload");
  await wait("#provenance");
  assert.equal(await p.locator("button.info-link").count(),0);
  const [entry]=await store.list();
  const {workspace}=await store.open(entry.id,entry.revision);
  assert.deepEqual(workspace.specifications[0].source,{kind:"file",name:"petstore-v3.json"});
  assert.equal(workspace.specifications[0].digest,"00441c05add60f28da55eb4563d3fb6bbda364ba8eb7b381e2e2c98613005c82");
  assert.match(await text(),/External execution disabled/);
  await proof("file-import");
  await go("saveSuite");await by("suiteName").fill("Petstore");await go("confirmName");
  await p.reload();await wait("#named");assert.equal(await by("named").inputValue(),"");
  await by("named").selectOption(entry.id);await go("openNamed");await wait("#provenance");
  assert.deepEqual(await store.listAudits(),[]);
  assert.deepEqual(await store.listApprovals(),[]);
  await by("limit").fill("1000");
  await go("generate");await wait("#policy-invalid");await proof("first-policy");
  await by("policy-invalid").selectOption("manual");await by("policy-schema").selectOption("strict");
  await go("savePolicy");await wait("#cases tbody");
  const saved=await store.open(entry.id);
  const spec=saved.workspace.specifications[0],suite=saved.workspace.suites[0];
  const editor=await openSuite(store,entry.id,suite.id);
  const plan=editor.approval({});
  const happy=generate(spec,configurationFor({...Object.fromEntries(Object.entries(suite.generation.configuration)
    .filter(([key])=>key!=="id")),techniques:["happy"]}));
  const samples=happy.suite.tests.map((t,i)=>({operation:t.name,parameters:happy.requests[i].parameters,
    rationale:t.generated.rationale,review:t.reviewRequired,checks:t.chain[0].assertions.map(a=>a.check.kind)}));
  const report={commit:process.env.GITHUB_SHA,digest:spec.digest,settings:suite.generation.configuration,
    selected:suite.generation.selected,distribution:suite.generation.distribution,warnings:spec.catalogue.warnings,
    total:suite.tests.length,generatedReview:suite.generation.review,unresolved:plan.unresolved,
    ready:plan.ids.length,reasons:plan.breakdown.reasons,happy:samples,
    operations:suite.generation.selected.map(key=>{
      const rows=suite.tests.filter(t=>t.generated.operation.method+" "+t.generated.operation.path===key);
      const ids=rows.map(t=>t.id);
      if(!ids.length) return {key,total:0};
      const detail=editor.approval({ids});
      return {key,total:ids.length,eligible:detail.ids.length,reasons:detail.breakdown.reasons};
    })};
  await writeFile(out+"/petstore.json",JSON.stringify(report,null,2));
  await proof("petstore",{total:report.total,unresolved:plan.unresolved,ready:report.ready,reasons:report.reasons});
  console.log("Petstore happy",JSON.stringify(samples));
  assert.equal(report.total,1000);
  assert.equal(report.selected.length,14);
  assert.equal(report.ready+plan.unresolved,report.total);
  assert.equal(await p.locator(".metrics strong").nth(2).innerText(),String(plan.unresolved));
  assert.deepEqual(await store.listAudits(),[]);
  assert.equal(report.generatedReview,report.unresolved);
  assert.match(await text(),/External execution disabled/);
  assert.ok(await by("reviewReasons").evaluate(el=>el.open));
  await proof("petstore-reasons");
  const first=(endpoint,kind)=>suite.tests.find(t=>t.generated.operation.path===endpoint &&
    (kind==="invalid"?t.generated.rationale.startsWith("Violates"):t.generated.variations.some(v=>v.technique==="happy")));
  for(const [path,label,codes] of [
    ["/pet/{petId}","pet",["resource"]],
    ["/user/login","login",["protected"]],
    ["/store/order/{orderId}","order",["resource"]],
    ["/user/logout","logout",[]]
  ]) {
    const test=first(path,"happy"),row=editor.inspect(test.id).context[0];
    assert.deepEqual(row.reasonCodes,codes);
    assert.equal(row.authored,200);
    assert.equal(plan.ids.includes(test.id),!codes.length);
    await by("endpoint").selectOption(path);await ready();
    await p.locator('[data-do="inspect"][data-id="'+test.id+'"]').click();await ready();
    await wait("#modalTitle");
    const detail=await by("modal").innerText();
    if(label!=="order") assert.match(detail,/Public policy excludes this request/);
    if(label==="login") assert.doesNotMatch(detail,/password/i);
    if(label==="pet") {assert.match(detail,/authentication required/);assert.equal(row.restricted,true);}
    assert.equal(await p.locator('[data-do="approveOne"]').isDisabled(),!!codes.length);
    await proof("petstore-"+label,{path,codes,expected:row.authored});
    await go("close");
  }
  // Author one decision, then resolve equivalent unblocked cases on the same operation.
  await by("endpoint").selectOption("/store/order");await ready();
  const match=await p.locator("#cases tbody tr").filter({hasText:"Intentional violation"}).first();
  const id=await match.locator("[data-case]").getAttribute("data-case");
  await match.locator('[data-do="inspect"]').click();await ready();
  await go("editStep");await by("override").fill("422");
  await proof("petstore-individual",{id});
  await go("saveEdit");await wait("#cases tbody");
  const changed=await openSuite(store,entry.id,suite.id);
  const options=changed.suggestions().reasonGroups;
  const group=options.find(g=>g.label.startsWith("POST /store/order · Unmapped violation · "));
  assert.ok(group && group.ids.every(x=>changed.inspect(x).context[0].operation==="POST /store/order"));
  assert.ok(options.filter(g=>g!==group).every(g=>g.ids.every(x=>!group.ids.includes(x))));
  assert.ok(group.ids.length>1 && !group.ids.includes(id));
  await by("suggest").selectOption("r"+options.indexOf(group));await by("status").fill("400");
  await go("preview");await wait("#affected tbody");
  await proof("petstore-bulk",{count:group.ids.length});
  await go("apply");await wait("#cases tbody");
  const final=await openSuite(store,entry.id,suite.id);
  assert.equal(final.approval({}).unresolved,plan.unresolved-group.ids.length-1);
  assert.equal(final.inspect(id).context[0].authored,422);
  for(const item of group.ids) assert.equal(final.inspect(item).context[0].authored,400);
  assert.deepEqual((await store.open(entry.id,saved.revision)).workspace,saved.workspace);
  await proof("petstore-reviewed",{remaining:final.approval({}).unresolved});
  assert.deepEqual(await store.listAudits(),[]);
  assert.deepEqual(await store.listApprovals(),[]);
  assert.equal(context.pages().length,1);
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
