import {chromium} from "playwright";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createReviewServer} from "../dist/review-server.js";
import {createApiStore} from "../dist/api/store.js";

const folder="qa-audit/api-workspace";
await mkdir(folder,{recursive:true});
const root=await mkdtemp(join(tmpdir(),"api-journey-"));
const browser=await chromium.launch();
const server=await createReviewServer(root,browser);
server.listen(0,"127.0.0.1");
await once(server,"listening");
const context=await browser.newContext({viewport:{width:1500,height:1000}});
let page=await context.newPage();
const button = name => page.getByRole("button",{name,exact:true}).click({timeout:10000});
const shot = name => page.screenshot({path:folder+"/"+name+".png"});
const by = id => page.locator("#"+id);
const wait = selector => page.locator(selector).first().waitFor({timeout:12000});
const errors=[];
context.on("page",p=>p.on("pageerror",error=>{errors.push(error.message);console.log("Page error",error.message);}));
try {
  await page.goto("http://127.0.0.1:"+server.address().port);
  const opened=context.waitForEvent("page",{timeout:10000});
  await button("API Testing");
  page=await opened;
  await wait("#uploadFile");
  await shot("01-import");
  await button("Import warehouse demo");
  await wait("#complete");
  await shot("02-generate");
  await button("Generate tests");
  await wait("#cases tbody");
  await shot("03-review");
  const group=await by("suggest").locator("option").evaluateAll(list=>list.find(o=>o.textContent.startsWith("POST /shipments"))?.value);
  await by("suggest").selectOption(group);
  for (const [status,remaining] of [["422",453],["400",0]]) {
    if (!remaining) await by("suggest").selectOption("pending");
    await by("status").fill(status);
    await button("Preview changes");
    await wait("#affected tbody");
    await shot("04-preview-"+status);
    await button("Apply expectations");
    await page.locator("dialog").waitFor({state:"hidden"});
    await wait("#cases tbody");
    console.log("Workspace review",await page.locator(".metrics").first().innerText());
  }
  await button("Review approval");
  await wait('[data-do="approve"]');
  await shot("05-approval");
  await button("Approve 1000 tests");
  await wait("#allow");
  await by("allow").check();
  await by("post").check();
  await shot("06-execute");
  await button("Run approved tests");
  await wait("progress[value]");
  await shot("07-progress");
  await page.locator("#results tbody").waitFor({timeout:40000});
  await shot("08-results");
  const store=createApiStore(root);
  const [id]=await store.listRuns();
  const {run,audits}=await store.history(id);
  const outcomes=Object.fromEntries(Object.entries(Object.groupBy(run.results,r=>r.outcome)).map(([k,v])=>[k,v.length]));
  const observation={id,outcomes,dispatched:audits.reduce((s,a)=>s+a.count,0),errors};
  console.log("Workspace walkthrough",JSON.stringify(observation));
  await writeFile(folder+"/walkthrough.json",JSON.stringify(observation));
} catch (e) {
  console.log("Workspace stopped",page.url(),(await page.locator("body").innerText()).slice(0,760));
  await shot("stopped");
  throw e;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
  await rm(root,{recursive:true,force:true});
}
