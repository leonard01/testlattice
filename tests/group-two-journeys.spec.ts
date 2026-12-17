import {test,expect,type Browser,type APIRequestContext,type Page} from "@playwright/test";
import {createServer,type Server} from "node:http";
import {randomUUID} from "node:crypto";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {findSavedFile} from "../src/site-storage.js";
import {createReviewServer} from "../src/review-server.js";
import {safeTransitionAddress} from "../src/browser-request-policy.js";

const groups="discovery-url-groups/", manual="manual-discovery-flows/", graph="components/";
async function listen(server:Server) {
  await new Promise<void>(ready=>server.listen(0,"127.0.0.1",ready));
  const address=server.address();
  if (!address || typeof address==="string") throw Error("No listener");
  return "http://127.0.0.1:"+address.port;
}
async function close(server:Server) {
  server.closeAllConnections();
  await new Promise<void>(done=>server.close(()=>done()));
}
const step=(url:string,elementId:string)=>({kind:"step",url,step:{id:randomUUID(),action:"click",elementId}});
const check=(url:string,value:string)=>({kind:"step",url,step:{id:randomUUID(),action:"find-text",value}});
const ref=(flowId:string)=>({kind:"flow",id:randomUUID(),flowId,revision:1});
async function workspace(browser:Browser,request:APIRequestContext) {
  const root=await mkdtemp(join(tmpdir(),"group-two-"));
  let app=await createReviewServer(root,browser), base=await listen(app);
  const requests:{url:string;cookie?:string;referrer?:string}[]=[], effects:string[]=[];
  const mode={redirect:false,slow:false};
  const bank=createServer((req,res)=>{
    if (req.url==="/confirmed") {effects.push("bank");res.end();return;}
    requests.push({url:req.url!,cookie:req.headers.cookie,referrer:req.headers.referer});
    if (mode.redirect) {res.writeHead(302,{Location:"/unexpected"}).end();return;}
    const send=()=>{res.setHeader("Content-Type","text/html");res.end(
      '<h1>Payment</h1><a href="'+shop+'">Return</a>'+
      '<button type="button" id="confirm" onclick="document.querySelector(\'h1\').textContent=\'Payment checked\';fetch(\'/confirmed\')">Confirm</button>');};
    if (mode.slow) setTimeout(send,1600); else send();
  });
  const pay=(await listen(bank)).replace("127.0.0.1","localhost")+"/pay?item=2";
  const store=createServer((req,res)=>{
    if (req.url?.startsWith("/effect/")) {effects.push(req.url);res.end();return;}
    res.setHeader("Content-Type","text/html");res.setHeader("Set-Cookie","example=fixture");
    res.end('<header><button type="button" data-testid="help" id="help-'+req.url!.slice(1)+'" onclick="fetch(\'/effect\'+location.pathname);document.querySelector(\'p\').textContent=\'Help displayed\'">Help</button></header>'+
      '<p>Shop ready</p><a href="'+pay+'">Pay</a><button type="button" id="next" onclick="location.href=\'/next\'">Next</button>');
  });
  const origin=await listen(store),shop=origin+"/shop",next=origin+"/next";
  async function post(path:string,data:object,status=200) {
    const result=await request.post(base+"/api/"+path,{data});
    expect(result.status(),path+" "+(result.status()===status?"":await result.text())).toBe(status);
    return result.json();
  }
  const contextId=(await post("test-suites",{action:"create",name:"Trade",origin:null,expectedRevision:0})).suites.find((s:{name:string})=>s.name==="Trade").id;
  const add=async (name:string,urls:string[],expectedRevision:number)=>(await post(groups+"save",{
    name,expectedRevision,initialSuiteId:contextId,pages:urls.map(url=>({url}))
  })).savedGroupId;
  const groupId=await add("Store",[shop,next],0), second=await add("Checkout",[pay],1);
  const scope={groupId,suiteId:null,contextId};
  const scan=async(url:string,names:string[])=>{
    const {report}=await post(groups+"scan",{groupId:url===pay?second:groupId,url});
    if (!names.length) return;
    const selected=report.elements.filter((e:{description?:{text:string}})=>names.includes(e.description?.text??""))
      .map((e:{id:string;description:{text:string}})=>({id:e.id,name:e.description.text}));
    expect(selected).toHaveLength(names.length);
    const saved=await post("discovery-elements/save",{url,scanId:report.scanId,expectedRevision:0,selected});
    return Object.fromEntries(saved.elements.map((e:{name:string;id:string})=>[e.name,e.id]));
  };
  const a=(await scan(shop,["Pay","Next","Help"]))!;
  const save=async(url:string,name:string,elementId:string,expectedRevision=0)=>{
    const result=await post(manual+"save",{url,expectedRevision,name,steps:[step(url,elementId).step]});
    return result.flows.find((f:{name:string})=>f.name===name).id;
  };
  const get=async(path:string)=>(await request.get(base+"/api/"+path)).json();
  const run=async (draft:any)=>{
    const approved=await post("saved-flow-tests/approve",{draftId:draft.draftId,testName:"Approved checkout",
      approvedStepIds:draft.definition.steps.map((s:{id:string})=>s.id)});
    const bytes=async()=>readFile(await findSavedFile(root,approved.id),"utf8");
    const before=await bytes();
    const launch=await post("run",{id:approved.id,baseURL:shop},202);
    await expect.poll(async()=>(await get("runs/"+launch.id)).state,{timeout:15000}).toBe("finished");
    const report=(await get("runs/"+launch.id)).report;
    expect(report.status).toBe("passed");
    expect(await bytes()).toBe(before);
    return report;
  };
  const open=async(page:Page,url:string)=>{
    await page.goto(base);
    const click=async(id:string)=>page.locator("#"+id).click();
    await click("nav-discovery");await click("discovery-open-suite");
    await page.locator("#discovery-suite-choice").selectOption(contextId);
    await click("discovery-suite-confirm");
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    await button("Flows").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(url);
    await button("Create/Edit Flows").click();
    return button;
  };
  return {root,shop,next,pay,scope,second,requests,effects,mode,post,scan,a,save,run,open,
    async restart(){await close(app); app=await createReviewServer(root,browser);base=await listen(app);},
    async stop(){await Promise.all([app,bank,store].map(close));await rm(root,{recursive:true,force:true});}};
}

test("reviewed website pairs keep exact public HTTPS and isolated loopback fixtures",()=>{
  const a="https://shop.example.org/start", b="https://pay.example.com/pay?item=2";
  expect(safeTransitionAddress(a,b)).toBe(true);
  for (const address of ["https://localhost:443/pay","http://pay.example.com/","https://127.0.0.1:3456/",
    "https://169.254.169.254/","https://admin.internal/","https://10.0.0.1/","https://pay.example.com/?token=abc",
    "https://user@pay.example.com/","https://pay.example.com/#fragment"]) expect(safeTransitionAddress(a,address)).toBe(false);
});

test("one popup reviews a terminal click, discovers controls, cancels cleanly and approves an exact cross-site journey",async({browser,page,request},info)=>{
  test.setTimeout(90000);
  const w=await workspace(browser,request);
  const {shop,pay,open,post}=w;
  try {
    const button=await open(page,shop);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Checkout");
    const field=(n:number)=>page.getByLabel("Step "+n+" element",{exact:true});
    await button("Add step").click();
    await field(1).selectOption({label:"Pay (Link)"});
    await page.getByLabel("Step 1 interaction",{exact:true}).selectOption("click");
    await button("Configure transition").click();
    const address=page.locator("#transition-url");
    await expect(address).toHaveValue(pay);
    expect(w.requests).toHaveLength(0);
    const replay=button("Replay steps and discover");
    w.mode.slow=true;
    await replay.click();
    await expect.poll(()=>w.requests.length).toBe(1);
    await button("Cancel replay").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".transition-band")).toHaveCount(0);
    w.mode.slow=false;
    w.mode.redirect=true;
    await button("Configure transition").click();
    await expect(address).toHaveValue(pay);
    const waitForReplay=async()=>{
      const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith("/components/reviewPrefix")),replay.click()]);
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    const rejected=await waitForReplay();
    expect(rejected.report.status).not.toBe("passed");
    expect(rejected.scanId).toBeUndefined();
    await expect(page.getByRole("dialog")).toContainText("Arrival was not confirmed");
    expect(w.requests.map(r=>r.url)).not.toContain("/unexpected");
    await page.screenshot({path:info.outputPath("rejected.png")});
    w.mode.redirect=false;
    const arrived=await waitForReplay();
    expect(arrived.report.steps.at(-1).transition.actualUrl).toBe(pay);
    const dialog=page.getByRole("dialog");
    await expect(dialog.getByText("Reached · "+pay,{exact:true}).first()).toBeVisible();
    await dialog.getByRole("checkbox",{name:/Confirm · button/}).check();
    await dialog.getByLabel("Name for Confirm").fill("Confirm");
    await page.screenshot({path:info.outputPath("discovery.png")});
    await button("Save selected controls and confirm transition").click();
    const bands=page.locator("#manual-flow-steps .transition-band");
    await expect(bands).toHaveCount(1);
    await expect(bands).toContainText("Reviewed");
    expect(w.requests.every(r=>!r.cookie && !r.referrer)).toBe(true);
    await button("Add step").click();
    await field(2).selectOption({label:"Confirm (Button)"});
    await page.getByLabel("Step 2 interaction",{exact:true}).selectOption("click");
    await button("Add step").click();
    await field(3).selectOption({label:"Visible page text"});
    await page.getByLabel("Step 3 expected text",{exact:true}).fill("Payment checked");
    const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith("/saveDraft")),button("Save flow").click()]);
    expect(saved.ok()).toBeTruthy();
    await w.restart();
    const again=await open(page,shop);
    await page.locator("#manual-flow-selection").selectOption({label:"Checkout"});
    await expect(bands).toHaveCount(2);
    await expect(bands.last()).toContainText("First step after page switch · Reviewed");
    await page.locator("#manual-flow-steps").screenshot({path:info.outputPath("reopened.png")});
    page.once("dialog",d=>d.accept());
    const [verify]=await Promise.all([page.waitForResponse(r=>r.url().endsWith("/verify")),again("Verify with test run").click()]);
    expect((await verify.json()).status).toBe("passed");
    expect(w.effects).toEqual(["bank"]);
    const source=await post(manual+"recall",{url:shop});
    const staged=await post("saved-flow-tests/draft",{url:shop,id:source.flows[0].id,
      expectedRevision:source.revision,expectedElementRevision:source.elementRevision,testName:"Checkout"});
    const report=await w.run(staged);
    expect(report.steps[0].transition.actualUrl).toBe(pay);
    expect(w.effects).toEqual(["bank","bank"]);
  } finally { await w.stop(); }
});

test("suite pages in separate collections offer exact ordinary and reusable choices, including unresolved drafts",async({browser,page,request},info)=>{
  const w=await workspace(browser,request);
  const {shop,next,pay,post,scope,second}=w;
  try {
    const b=(await w.scan(pay,["Confirm"]))!;
    const ordinary=await w.save(pay,"Bank action",b.Confirm);
    const source=await w.save(shop,"Next page",w.a.Next);
    await post("discovery-two-page/saveDraft",{
      entry:{url:shop,id:source,expectedRevision:1,expectedElementRevision:1},destination:next,
      draftId:randomUUID(),destinationRevision:0,title:"Next page",steps:[],expectedDraftRevision:0,needsReview:true,reviewedSegments:[]
    });
    const pending=await post(graph+"reuse",{...scope,url:shop,id:source,pageRevision:1,elementRevision:1,journeyRevision:1,expectedRevision:0});
    await post(graph+"verify",{...scope,id:pending.id,expectedRevision:1},409);
    await post(graph+"draft",{...scope,id:pending.id,expectedRevision:1},409);
    const bank=await post(graph+"change",{...scope,groupId:second,expectedRevision:1,mode:"save",name:"Bank text",nodes:[check(pay,"Payment")]});
    const button=await w.open(page,shop);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Parent");
    await button("Add Flow").click();
    const options=page.locator("#gf-source");
    await expect(options).toContainText("Bank action");
    await expect(options).toContainText("Bank text");
    await expect(options.locator("option").filter({hasText:"Bank text"})).toContainText("Incompatible");
    await expect(options.locator("option").filter({hasText:"Next page"})).toHaveCount(1);
    await expect(options.locator("option").filter({hasText:"Next page"})).toContainText("Unverified");
    await options.selectOption(pay+"|"+ordinary);
    await expect(page.locator("#gf-steps")).toContainText("Incompatible");
    await page.screenshot({path:info.outputPath("incompatible.png")});
    const result=await post(graph+"change",{...scope,name:"Broken order",mode:"save",expectedRevision:bank.revision+1,
      nodes:[check(shop,"Shop ready"),ref(bank.id)]});
    const current={...scope,id:result.id,expectedRevision:result.revision};
    await post(graph+"draft",current,400);
    await post(graph+"verify",current,400);
    expect(w.effects).toEqual([]);
  } finally { await w.stop(); }
});

test("reviewed shared insertion uses only the destination ID, blocks a forged binding and preserves pins",async({browser,request,page},info)=>{
  const w=await workspace(browser,request);
  const {shop,next,scope,post}=w;
  try {
    await w.scan(next,[]);
    const proposed=await post(groups+"proposeShared",{groupId:scope.groupId,url:shop});
    const {sourceId,observedId,expectedRevision}=proposed.proposals.find((p:{url:string})=>p.url===next);
    expect(sourceId).toBe(w.a.Help);
    await post(groups+"saveShared",{groupId:scope.groupId,url:shop,expectedRevision:proposed.revision,
      sourceRevision:proposed.sourceRevision,confirmed:true,selected:[{url:next,sourceId,observedId,expectedRevision}]});
    const ordinary=await w.save(shop,"Header help",sourceId);
    const button=await w.open(page,next);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Destination help");
    await button("Add Flow").click();
    const source=page.locator("#gf-source");
    await expect(source.locator("option").filter({hasText:"Header help"})).toContainText("Reviewed shared");
    await source.selectOption(shop+"|"+ordinary);
    await button("Use reviewed shared controls on "+next).click();
    await expect(page.locator("#gf-steps")).toContainText("Using reviewed shared controls on "+next);
    await page.screenshot({path:info.outputPath("shared.png")});
    await page.locator("#gf-save").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    const id=await page.locator("#gf-flow").inputValue();
    const current={anchorUrl:next,groupId:null,suiteId:null,catalogUrls:[shop,next],contextId:scope.contextId};
    const graphData=await post(graph+"list",current);
    const parent=graphData.flows.find((f:{id:string})=>f.id===id);
    const insertion=parent.versions[0].nodes[0];
    expect(insertion.revision).toBe(1);
    expect(insertion.binding.targets[0].id).not.toBe(sourceId);
    const verified=await post(graph+"verify",{...current,id,expectedRevision:graphData.revision});
    expect(verified.status).toBe("passed");
    expect(w.effects).toEqual(["/effect/next"]);
    insertion.binding.targets[0].id=sourceId;
    const forged=await post(graph+"change",{...current,id,expectedRevision:graphData.revision,mode:"save",name:"Destination help",nodes:[insertion]});
    await post(graph+"verify",{...current,id,expectedRevision:forged.revision},409);
    await post(graph+"draft",{...current,id,expectedRevision:forged.revision},409);
    expect(w.effects).toEqual(["/effect/next"]);
  } finally {await w.stop();}
});

test("an unknown button destination is only an attempt until explicit replay confirms the URL",async({browser,page,request},info)=>{
  const w=await workspace(browser,request);
  try {
    const button=await w.open(page,w.shop);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Check next");
    await button("Add step").click();
    await page.getByLabel("Step 1 element",{exact:true}).selectOption({label:"Next (Button)"});
    await page.getByLabel("Step 1 interaction",{exact:true}).selectOption({label:"Click"});
    await button("Configure transition").click();
    const popup=page.getByRole("dialog");
    const replay=button("Replay steps and discover");
    await replay.click();
    await expect(popup).toContainText("Attempted only · "+w.next);
    await expect(button("Confirm transition")).toHaveCount(0);
    await popup.screenshot({path:info.outputPath("attempt.png")});
    await button("Review this URL").click();
    await expect(page.locator("#transition-url")).toHaveValue(w.next);
    await replay.click();
    await expect(popup).toContainText("Reached · "+w.next);
    await button("Confirm transition").click();
    await expect(page.locator("#manual-flow-steps .transition-band")).toHaveCount(1);
    expect(w.effects).toEqual([]);
  } finally {await w.stop();}
});

test("a suggested ordinary bridge requires acceptance and review, and moving it reassesses compatibility",async({browser,request,page},info)=>{
  const w=await workspace(browser,request);
  try {
    const {shop,pay,post}=w;
    const dest=(await w.scan(pay,["Confirm"]))!;
    const second=await w.save(pay,"Bank action",dest.Confirm);
    const first=await w.save(shop,"Go to pay",w.a.Pay);
    await post("saved-flow-tests/draft",{url:shop,id:first,expectedRevision:1,expectedElementRevision:1,testName:"Incomplete"},400);
    const before=w.requests.length;
    const button=await w.open(page,shop);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Bridged payment");
    await button("Add Flow").click();
    await page.locator("#gf-source").selectOption(pay+"|"+second);
    const rows=page.locator("#gf-steps > li");
    await expect(rows).toHaveCount(1);
    await button("Insert bridge · Go to pay").click();
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("Unverified");
    expect(w.requests).toHaveLength(before);
    await rows.first().getByRole("button",{name:"Configure transition"}).click();
    await button("Replay steps and discover").click();
    await button("Confirm transition").click();
    await expect(rows.last()).toContainText("First step after page switch · Reviewed");
    await rows.first().getByRole("button",{name:"Move down"}).click();
    await expect(rows.first()).toContainText("Incompatible");
    await expect(rows.last()).toContainText("Earlier steps changed");
    await rows.last().getByRole("button",{name:"Move up"}).click();
    await expect(rows.first()).toContainText("Switches page after this step · Reviewed");
    await page.locator("#gf-steps").screenshot({path:info.outputPath("bridge.png")});
    await page.locator("#gf-save").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    await page.locator("#gf-verify").click();
    await expect(page.locator("#gf-status")).toContainText("Verification passed");
    expect(w.effects).toEqual(["bank"]);
    const standalone=await post(graph+"list",{groupId:null,suiteId:null,anchorUrl:shop,catalogUrls:[shop,pay]});
    const parent=standalone.flows.find((item:{versions:{name:string}[]})=>item.versions[0].name==="Bridged payment");
    expect(parent.eligible).toBe(true);
    expect(parent.versions[0].nodes[0].transition.url).toBe(pay);
  } finally {await w.stop();}
});

test("two reviewed transitions return to the exact entry, repeated as a nested flow, stale prefix fails without visiting",async({browser,request})=>{
  const w=await workspace(browser,request);
  const {shop,pay,post,scope}=w;
  try {
    const dest=(await w.scan(pay,["Return"]))!;
    const out=step(shop,w.a.Pay), back=step(pay,dest.Return);
    const review=async (nodes:object[],destination:string)=>{
      const body={...scope,nodes,destination,confirmed:true,windowMs:1000,expectedRevision:0};
      const result=await post(graph+"reviewPrefix",body);
      expect(result.report.status).toBe("passed");
      expect(result.report.steps.at(-1).transition.actualUrl).toBe(destination);
      const confirm={...body,proof:result.proof,scanId:result.scanId};
      await post(graph+"reviewPrefix",{...confirm,proof:"0".repeat(64)},409);
      return post(graph+"reviewPrefix",confirm);
    };
    const first={...out,transition:await review([out],pay)};
    const last={...back,transition:await review([first,back],shop)};
    const save=(name:string,nodes:object[],expectedRevision:number)=>post(graph+"change",{...scope,name,nodes,mode:"save",expectedRevision});
    const child=await save("Round trip",[first,last],0);
    const terminal=await post(graph+"verify",{...scope,id:child.id,expectedRevision:child.revision});
    expect(terminal.steps.map((s:{transition:{actualUrl:string}})=>s.transition.actualUrl)).toEqual([pay,shop]);
    const parent=await save("Back in store",[ref(child.id),check(shop,"Shop ready")],child.revision);
    const selection={...scope,id:parent.id,expectedRevision:parent.revision};
    const verified=await post(graph+"verify",selection);
    expect(verified.steps.map((s:{status:string})=>s.status)).toEqual(["passed","passed","passed"]);
    const draft=await post(graph+"draft",selection);
    expect((await w.run(draft)).steps[1].transition.actualUrl).toBe(shop);
    const changed=await save("Changed",[check(shop,"Shop ready"),first,last],parent.revision);
    const before=w.requests.length;
    await post(graph+"draft",{...scope,id:changed.id,expectedRevision:changed.revision},409);
    await post(graph+"verify",{...scope,id:changed.id,expectedRevision:changed.revision},409);
    await post(graph+"reviewPrefix",{...scope,nodes:[out],destination:pay.replace("item=2","item=3"),confirmed:true,windowMs:1000},400);
    expect(w.requests).toHaveLength(before);
  } finally {await w.stop();}
});
