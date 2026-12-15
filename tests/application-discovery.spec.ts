import {test,expect,type Browser} from "@playwright/test";
// Runner-owned tracing must not overlap with Playwright worker tracing.
test.use({trace:"off"});
import {createServer,type Server} from "node:http";
import type {AddressInfo} from "node:net";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createReviewServer} from "../src/review-server.js";
import {discoverApplication,discoveryLimits,saveApplicationDiscovery,discoveryPageURLs,scanPageElements,readPinnedDiscoveryIdentity} from "../src/application-discovery.js";
import type {ModelProvider} from "../src/generation.js";
import {runDiscoveryFlow} from "../src/runner.js";

function createAdvancedDiscoveryServer(workspace: string, browser: Browser, provider?: ModelProvider) {
 return createReviewServer(workspace, browser, provider, undefined, false, {experimentalMemory:true,advancedDiscovery:true});
}

async function listen(server:Server){
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 return "http://127.0.0.1:"+(server.address() as AddressInfo).port;
}
async function close(server:Server){
 server.closeAllConnections();
 await new Promise<void>(resolve=>server.close(()=>resolve()));
}

test("independent discovery inventories a page, blocks writes and saves only structural fingerprints @sanity",async({browser,page})=>{
 const workspace=await mkdtemp(join(tmpdir(),"application-discovery-"));
 const received:string[]=[];
 const site=createServer((req,res)=>{
  received.push(req.method+" "+req.url);
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end(`<!doctype html><title>Private fixture title</title>
   <h1>Fixture</h1><form action="/submit" method="post">
   <label>Private field label<input value="PRIVATE_VALUE"></label>
   <input type="password" value="PRIVATE_PASSWORD">
   <input type="hidden" value="PRIVATE_HIDDEN">
   <button>Save</button><button disabled>Disabled</button>
   <select><option value="PRIVATE_OPTION">Choice</option></select></form>
   <a href="/next?token=PRIVATE_TOKEN">Next</a><a href="https://example.test">External</a>
   <script>try{const x=new XMLHttpRequest();x.open("POST","/write",false);x.send("PRIVATE_BODY");}catch{}</script>`);
 });
 const url=await listen(site);
 let providerCalls=0;
 const review=await createAdvancedDiscoveryServer(workspace,browser,async()=>{providerCalls++;throw Error("Discovery must not invoke AI");});
 const base=await listen(review);
 try{
  await page.goto(base);
  await page.locator("#base-url").fill(url+"/");
  await page.getByRole("button",{name:"Discover application",exact:true}).click();
  await expect(page.locator("#discovery-status")).toContainText("Observation saved locally",{timeout:20000});
  expect(providerCalls).toBe(0);
  expect(received.some(s=>s.startsWith("POST "))).toBe(false);
  expect(received.some(s=>s.includes("/next")||s.includes("/submit"))).toBe(false);
  const root=join(workspace,"application-discovery");
  const folders=await readdir(root);
  expect(folders).toHaveLength(1);
  const folder=join(root,folders[0]),files=await readdir(folder);
  expect(files).toHaveLength(1);
  const raw=await readFile(join(folder,files[0]),"utf8");
  for(const privateValue of ["PRIVATE_VALUE","PRIVATE_PASSWORD","PRIVATE_HIDDEN","PRIVATE_OPTION","PRIVATE_TOKEN","PRIVATE_BODY","Private field label","Private fixture title"])expect(raw).not.toContain(privateValue);
  const report=JSON.parse(raw);
  expect(report.status).toBe("partial");
  expect(report.blockedRequests).toBeGreaterThan(0);
  expect(report.controls).toEqual(expect.arrayContaining([
    expect.objectContaining({tag:"input",kind:"input",inputType:"password",container:"form"}),
    expect.objectContaining({tag:"button",disabled:true}),
    expect.objectContaining({tag:"select",optionCount:1}),
    expect.objectContaining({kind:"link",link:{scope:"same-origin",destinationFingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)}}),
    expect.objectContaining({kind:"link",link:{scope:"external"}})
  ]));
  expect(report.controls.some((c:any)=>c.inputType==="hidden")).toBe(false);
  await expect(page.locator("#discovery-summary")).toContainText("button: 2");
  const saveControl=report.controls.find((c:any)=>c.kind==="button"&&!c.disabled);
  expect(saveControl).toBeDefined();
  const view=page.getByRole("button",{name:"View saved application knowledge"});
  await view.click();
  await expect(page.locator("#knowledge-name-editor")).toBeVisible();
  await page.getByLabel("Captured control",{exact:true}).selectOption(String(saveControl.index));
  const label=page.getByLabel("Exact control name",{exact:true});
  await label.fill("Wrong");
  await page.getByRole("button",{name:"Approve and save name"}).click();
  await expect(page.locator("#knowledge-name-status")).toContainText("does not match");
  await label.fill("Save");
  await page.getByRole("button",{name:"Approve and save name"}).click();
  await expect(page.locator("#knowledge-name-status")).toContainText("approved and saved locally");
  await expect(page.locator("#knowledge-state-details")).toContainText("approved name: Save");
  await view.click();
  await expect(page.locator("#knowledge-state-details")).toContainText("approved name: Save");
  await page.getByLabel("Captured control",{exact:true}).selectOption(String(saveControl.index));
  await page.getByRole("button",{name:"Remove approved name"}).click();
  await expect(page.locator("#knowledge-name-status")).toContainText("Approved name removed");
  await expect(page.locator("#knowledge-state-details")).not.toContainText("approved name: Save");
  await page.locator("#base-url").fill("https://other.test/");
  await expect(page.locator("#discovery-summary")).toBeHidden();
 }finally{
  await close(review);await close(site);await rm(workspace,{recursive:true,force:true});
 }
});

test("discovery reports limits and HTTP errors rather than implying complete knowledge",async({browser})=>{
 const site=createServer((req,res)=>{
  if(req.url==="/denied"){res.writeHead(403,{"Content-Type":"text/html"});res.end("<button>Not real</button>");return;}
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end("<!doctype html>"+'<button>Repeated</button>'.repeat(discoveryLimits.controls+5)+"<iframe srcdoc='child'></iframe><div id='shadow'></div><script>document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<button>Hidden in shadow</button>'</script>");
 });
 const url=await listen(site);
 const workspace=await mkdtemp(join(tmpdir(),"discovery-limits-"));
 try{
  const result=await discoverApplication(url,browser);
  expect(result.status).toBe("partial");
  expect(result.controls).toHaveLength(discoveryLimits.controls);
  expect(result.frameCount).toBe(1);
  expect(result.openShadowRootCount).toBe(1);
  expect(result.limitations.join(" ")).toContain("Inventory limit reached");
  const denied=await discoverApplication(url+"/denied",browser);
  expect(denied.status).toBe("blocked");
  expect(denied.documentStatus).toBe(403);
  expect(denied.controls).toEqual([]);
  await expect(saveApplicationDiscovery(workspace,denied)).rejects.toThrow(/Only completed/);
 }finally{await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("Elements retains visible controls after a large hidden menu reaches the inventory cap",async({browser})=>{
 const site=createServer((_req,res)=>{
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><nav hidden>${'<a href="/menu">Menu item</a>'.repeat(discoveryLimits.controls)}</nav>
    <main><label>Comments<textarea></textarea></label><label><input type="radio" name="choice">Option one</label></main>`);
 });
 try{
  const result=await scanPageElements(await listen(site),browser);
  expect(result.status).toBe("partial");
  expect(result.elements).toHaveLength(discoveryLimits.controls);
  expect(result.elements.filter(element=>element.visible).map(element=>element.description?.text)).toEqual(["Comments","Option one"]);
 }finally{await close(site);}
});

test("a bounded inventory retains late form controls and verifies unique attributes outside the scan window", async ({ browser, page }) => {
 const effects: string[] = [];
 let duplicate = false;
 const site = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture.local");
  if (url.pathname === "/effect") { effects.push(url.searchParams.get("value")!); res.writeHead(204).end(); return; }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><nav>${Array.from({length: 220}, (_, index) => `<a href="/link-${index}">Navigation ${index}</a>`).join("")}</nav>
   <main><label for="comments">Comments</label><textarea id="comments" oninput="fetch(\'/effect?value=\'+encodeURIComponent(this.value))"></textarea>
   <label><input type="radio" name="preference" value="first" data-testid="radio-first" onchange="fetch(\'/effect?value=radio-\'+this.checked)">First choice</label>
   <button>Caption-only action</button>
   ${"<span></span>".repeat(discoveryLimits.nodes)}
   ${duplicate ? ' <textarea id="comments"></textarea><input type="radio" data-testid="radio-first">' : ""}</main>`);
 });
 const url = await listen(site) + "/";
 try {
  const scan = await scanPageElements(url, browser);
  expect(scan.status).toBe("partial");
  expect(scan.elements).toHaveLength(discoveryLimits.controls);
  expect(scan.limitations).toContain("Inventory limit reached; additional elements may exist.");
  const comments = scan.elements.find(el => el.description?.text === "Comments")!;
  const radio = scan.elements.find(el => el.description?.text === "First choice")!;
  expect(comments.identityFingerprint).toBeTruthy();
  expect(radio.identityFingerprint).toBeTruthy();
  expect(scan.elements.find(el => el.description?.text === "Caption-only action")?.identityFingerprint).toBeUndefined();
  const definition = { schemaVersion: 1, id: "bounded-identities", title: "Reviewed form", version: 1, sourceUrl: url, steps: [
   { id: "navigate", description: "Open the reviewed page", action: { kind: "navigate", url } },
   { id: "fill", description: "Fill comments", action: { kind: "fill", target: { by: "css", value: comments.locator.selector }, value: "Synthetic comments" } },
   { id: "check", description: "Select the first radio", action: { kind: "check", target: { by: "css", value: radio.locator.selector } } },
  ] };
  const targets = new Map([["fill", comments], ["check", radio]]);
  const result = await runDiscoveryFlow(definition, url, targets, browser);
  expect(result.steps.map(step => step.status)).toEqual(["passed", "passed", "passed"]);
  expect(effects).toEqual(["Synthetic comments", "radio-true"]);
  duplicate = true;
  await page.goto(url);
  const handle = await page.locator(comments.locator.selector).elementHandle();
  expect(await readPinnedDiscoveryIdentity(page, handle!, url, comments.identityFingerprint)).toBeUndefined();
  const dupe = await scanPageElements(url, browser);
  expect(dupe.elements.find(el => el.description?.text === "Comments")?.identityFingerprint).toBeUndefined();
  expect(dupe.elements.find(el => el.description?.text === "First choice")?.identityFingerprint).toBeUndefined();
  expect((await runDiscoveryFlow(definition, url, targets, browser)).steps.map(step => step.status)).toEqual(["passed", "execution-error", "skipped"]);
  expect(effects).toEqual(["Synthetic comments", "radio-true"]);
 } finally { await close(site); }
});

test("a rendered action anchor without href is reported without offering an unsupported interaction",async({browser})=>{
 const site=createServer((_req,res)=>{
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><a>Decorative anchor</a><a class="addItem" style="cursor:pointer" data-id="candy">Add to Basket</a>
    <a style="cursor:pointer" hidden>Hidden action</a><a href="/shop">Shop</a>`);
 });
 try{
  const result=await scanPageElements(await listen(site),browser);
  expect(result.status).toBe("partial");
  expect(result.limitations).toContain("1 visible action-like link without a destination or supported role was skipped.");
  expect(result.elements.map(element=>element.description?.text)).toEqual(["Shop"]);
 }finally{await close(site);}
});

test("a named ARIA checkbox has a unique pinned identity independent of its checked state",async({browser,page})=>{
 const site=createServer((_req,res)=>{
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><div role="checkbox" aria-checked="false" tabindex="0">Lettuce</div>
    <div role="checkbox" aria-checked="false" tabindex="0">Duplicate</div>
    <div role="checkbox" aria-checked="true" tabindex="0">Duplicate</div>
    <div role="checkbox" aria-checked="mixed" tabindex="0">Mixed</div>
    <script>document.querySelector('[role=checkbox]').onclick = ({currentTarget: target}) =>
      target.setAttribute('aria-checked', String(target.getAttribute('aria-checked') === 'false'));</script>`);
 });
 try{
  const url=new URL(await listen(site)).href;
  const result=await scanPageElements(url,browser);
  const [lettuce,...other]=result.elements;
  expect(lettuce.description).toEqual({text:"Lettuce",source:"Visible text"});
  expect(lettuce.identityFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(other.every(element=>!element.identityFingerprint)).toBe(true);
  await page.goto(url);
  const checkbox=page.getByRole("checkbox",{name:"Lettuce"});
  const handle=await checkbox.elementHandle();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  expect(await readPinnedDiscoveryIdentity(page,handle!,url)).toBe(lettuce.identityFingerprint);
  await checkbox.uncheck();
  await expect(checkbox).not.toBeChecked();
  await expect(page.getByRole("checkbox",{name:"Duplicate"}).first()).not.toBeChecked();
  await checkbox.evaluate(node=>node.textContent="Spinach");
  expect(await readPinnedDiscoveryIdentity(page,handle!,url)).not.toBe(lettuce.identityFingerprint);
 }finally{await close(site);}
});

test("repeated links can use a distinct same-origin destination as identity evidence",async({browser,page})=>{
 const site=createServer((_req,res)=>{
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><div class="card"><p>Blue Top</p><p>Blue Top</p><div><ul><li><a href="/products/blue">View Product</a></li></ul></div></div>
    <div class="card"><p>Red Top</p><div><ul><li><a href="/products/red">View Product</a></li></ul></div></div>
    <a href="/books">Books</a><a href="/books">Books</a>
    <a href="/search?token=private-marker">Search</a><a href="https://other.example/search">Search</a>`);
 });
 try{
  const url=new URL(await listen(site)).href;
  const result=await scanPageElements(url,browser);
  const [blue,red,...ambiguous]=result.elements;
  expect(blue.description).toEqual({text:"View Product",source:"Visible text",context:"Blue Top"});
  expect(red.description).toEqual({text:"View Product",source:"Visible text",context:"Red Top"});
  expect(blue.identityFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(red.identityFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(blue.identityFingerprint).not.toBe(red.identityFingerprint);
  expect(ambiguous.every(element=>!element.identityFingerprint)).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private-marker");
  await page.goto(url);
  const link=await page.locator('a[href="/products/blue"]').elementHandle();
  expect(await readPinnedDiscoveryIdentity(page,link!,url)).toBe(blue.identityFingerprint);
  await link!.evaluate(node=>{
   const card=node.closest(".card")!;
   card.parentElement!.append(card);
  });
  expect(await readPinnedDiscoveryIdentity(page,link!,url)).toBe(blue.identityFingerprint);
  await link!.evaluate(node=>node.setAttribute("href","/products/red"));
  expect(await readPinnedDiscoveryIdentity(page,link!,url)).toBeUndefined();
 }finally{await close(site);}
});

test("an empty initial scan observes delayed main-document controls without allowing writes",async({browser})=>{
 let writes=0;
 const site=createServer((req,res)=>{
  if (req.method==="POST") writes++;
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><main></main><script>
    fetch('/write',{method:'POST'}).catch(()=>{});
    setTimeout(() => document.querySelector('main').innerHTML = '<label>Quantity <input type="number"></label>', 250);
  </script>`);
 });
 try{
  const result=await scanPageElements(await listen(site),browser);
  expect(result.elements).toEqual([expect.objectContaining({type:"number", visible:true})]);
  expect(result.status).toBe("partial");
  expect(result.limitations).toContain("Some browser requests were blocked by the discovery policy.");
  expect(writes).toBe(0);
 }finally{await close(site);}
});

test("native checkbox and radio in a protected form fail before the page receives an interaction",async({browser})=>{
 const triggered:string[]=[];
 const site=createServer((req,res)=>{
  if (req.url?.startsWith("/clicked/")) triggered.push(req.url);
  res.setHeader("Content-Type","text/html");
  res.end(`<!doctype html><form><input type="password">
    <label><input id="water" type="checkbox" onclick="fetch('/clicked/water')">Water</label>
    <label><input id="blue" type="radio" onclick="fetch('/clicked/blue')">Blue</label></form>`);
 });
 try{
  const url=new URL(await listen(site)).href;
  const scan=await scanPageElements(url,browser);
  for(const element of scan.elements.filter(element=>element.type==="checkbox"||element.type==="radio")) {
   expect(element).toMatchObject({visible:true,disabled:false,identityFingerprint:expect.stringMatching(/^[a-f0-9]{64}$/)});
   const report=await runDiscoveryFlow({schemaVersion:1,id:"protected-control",version:1,title:"Protected control",steps:[
    {id:"open",description:"Open the fixture",action:{kind:"navigate",url}},
    {id:"check",description:"Select the saved control",action:{kind:"check",target:{by:"css",value:element.locator.selector}}},
   ]},url,new Map([["check",{type:element.type,identityFingerprint:element.identityFingerprint}]]),browser);
   expect(report.steps.map(step=>step.status)).toEqual(["passed","execution-error"]);
   expect(report.steps[1].error).toContain("This control belongs to a form with a password or sensitive field.");
  }
  expect(triggered).toEqual([]);
 }finally{await close(site);}
});

test("page-list validation normalizes exact same-origin routes before discovery",()=>{
 const base="https://example.test/app/";
 expect(discoveryPageURLs(base,["/","/products?sort=name#list","https://example.test/app/","/products?sort=name#list"])).toEqual([
  base,"https://example.test/","https://example.test/products?sort=name#list"
 ]);
 for(const invalid of [["https://elsewhere.test/"],["//elsewhere.test/"],["https://user:secret@example.test/"],["javascript:alert(1)"],["products"],[1],["/a","/b","/c","/d","/e"]]){
  expect(()=>discoveryPageURLs(base,invalid)).toThrow();
 }
});

test("user-supplied pages are discovered separately, without learning redirected or blocked pages",async({browser,page})=>{
 const workspace=await mkdtemp(join(tmpdir(),"discovery-pages-"));
 const requests:Array<{path:string;cookie:string|undefined}>=[];
 const site=createServer((req,res)=>{
  requests.push({path:req.url??"",cookie:req.headers.cookie});
  if(req.url==="/protected"){res.writeHead(302,{Location:"/login"});res.end();return;}
  if(req.url==="/denied"){res.writeHead(403,{"Content-Type":"text/html"});res.end("<button>Denied</button>");return;}
  res.writeHead(200,{"Content-Type":"text/html",...(req.url==="/"?{"Set-Cookie":"session=PRIVATE_SESSION; Path=/"}:{})});
  res.end(req.url==="/products"?'<button>Add product</button><select><option>One</option></select>':
   req.url==="/login"?'<input type="password"><button>Login</button>':'<h1>Home</h1><a href="/not-requested">Unrequested link</a>');
 });
 const url=await listen(site);
 let providerCalls=0;
 const review=await createAdvancedDiscoveryServer(workspace,browser,async()=>{providerCalls++;throw Error("No AI");});
 const api=await listen(review);
 try{
  await page.goto(api);
  await page.locator("#base-url").fill(url+"/");
  await page.getByLabel("Additional pages (optional)").fill("/products\n/protected\n/denied\n"+url+"/products");
  await page.getByRole("button",{name:"Discover application",exact:true}).click();
  await expect(page.locator("#discovery-status")).toContainText("2 of 4 page observations saved locally",{timeout:20000});
  const summary=page.locator("#discovery-summary");
  await expect(summary).toContainText(url+"/products — observed");
  await expect(summary).toContainText(url+"/protected — redirected (requested page not discovered)");
  await expect(summary).toContainText(url+"/denied — blocked");
  expect(requests.filter(r=>r.path==="/products")).toHaveLength(1);
  expect(requests.some(r=>r.path==="/not-requested")).toBe(false);
  expect(requests.find(r=>r.path==="/products")?.cookie).toBeUndefined();
  expect(providerCalls).toBe(0);
  const root=join(workspace,"application-discovery"),[folder]=await readdir(root);
  const files=await readdir(join(root,folder));
  expect(files).toHaveLength(2);
  for(const file of files){
    const raw=await readFile(join(root,folder,file),"utf8"),report=JSON.parse(raw);
    expect(report.requestedPageFingerprint).toBe(report.pageFingerprint);
    expect(raw).not.toContain("PRIVATE_SESSION");
    expect(raw).not.toContain("/products");
  }
  const before=requests.length;
  const response=await page.request.post(api+"/api/discover-pages",{data:{baseURL:url,additionalURLs:["/products","https://elsewhere.test/"]}});
  expect(response.status()).toBe(400);
  expect(requests.length).toBe(before);
  await page.getByLabel("Additional pages (optional)").fill("/other");
  await expect(summary).toBeHidden();
 }finally{await close(review);await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("guided discovery observes manually authenticated pages and distinct same-URL states without persisting session data @sanity",async({browser,page})=>{
 const workspace=await mkdtemp(join(tmpdir(),"guided-discovery-"));
 const site=createServer((req,res)=>{
  if(req.url==="/login"&&req.method==="POST"){
   req.resume();
   req.on("end",()=>{
    res.writeHead(303,{Location:"/protected","Set-Cookie":"session=PRIVATE_GUIDED_SESSION; Path=/; HttpOnly"});
    res.end();
   });
   return;
  }
  if(req.url==="/protected"||req.url==="/account"){
   if(!req.headers.cookie?.includes("session=PRIVATE_GUIDED_SESSION")){
    res.writeHead(302,{Location:"/"});res.end();return;
   }
   res.writeHead(200,{"Content-Type":"text/html"});
   res.end(req.url==="/account"
    ?'<h1>Account</h1><input aria-label="Private account label" value="PRIVATE_ACCOUNT_VALUE">'
    :'<h1>Protected</h1><button onclick="document.querySelector(\'#panel\').hidden=false">Open panel</button><section id="panel" hidden><button>Save changes</button></section><a href="/account">Account</a>');
   return;
  }
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end('<form action="/login" method="POST"><label>Password<input name="password" type="password"></label><button>Sign in</button></form>');
 });
 const url=await listen(site);
 let providerCalls=0;
 const review=await createAdvancedDiscoveryServer(workspace,browser,async()=>{providerCalls++;throw Error("No AI");});
 const api=await listen(review);
 try{
  await page.goto(api);
  await page.locator("#base-url").fill(url+"/");
  await page.getByRole("button",{name:"Open guided browser",exact:true}).click();
  await expect(page.locator("#guided-discovery-status")).toContainText("Browser open for",{timeout:20000});
  const guided=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===url+"/");
  expect(guided).toBeDefined();
  const second=await page.request.post(api+"/api/guided-discovery/start",{data:{baseURL:url}});
  expect(second.status()).toBe(409);
  // Synthetic human interaction: credentials are entered only in the target application.
  await guided!.getByLabel("Password").fill("PRIVATE_GUIDED_PASSWORD");
  await guided!.getByRole("button",{name:"Sign in"}).click();
  await expect(guided!).toHaveURL(url+"/protected");
  const capture=page.getByRole("button",{name:"Capture current page",exact:true});
  await capture.click();
  await expect(page.locator("#guided-discovery-status")).toContainText("1/20 captures");
  await guided!.getByRole("button",{name:"Open panel"}).click();
  await capture.click();
  await expect(page.locator("#guided-discovery-status")).toContainText("2/20 captures");
  const name=page.getByLabel("Clicked button or link name");
  const attest=page.getByRole("button",{name:"Confirm single-click relationship"});
  await name.fill("Wrong control");
  await attest.click();
  await expect(page.locator("#guided-attest-status")).toContainText("must match one visible");
  await name.fill("Open panel");
  await attest.click();
  await expect(page.locator("#guided-discovery-status")).toContainText("tester-attested");
  await expect(attest).toBeHidden();
  await guided!.getByRole("link",{name:"Account"}).click();
  await expect(guided!).toHaveURL(url+"/account");
  await capture.click();
  await expect(page.locator("#guided-discovery-status")).toContainText("3/20 captures");
  const root=join(workspace,"application-discovery"),[folder]=await readdir(root);
  const files=await readdir(join(root,folder));
  expect(files).toHaveLength(3);
  const reports=[];
  for(const file of files){
    const raw=await readFile(join(root,folder,file),"utf8");
    for(const value of ["PRIVATE_GUIDED_PASSWORD","PRIVATE_GUIDED_SESSION","PRIVATE_ACCOUNT_VALUE","Private account label","/protected","/account"])expect(raw).not.toContain(value);
    const report=JSON.parse(raw);
    expect(report.source).toBe("guided-dom-observation");
    reports.push(report);
  }
  expect(new Set(reports.map(r=>r.pageFingerprint)).size).toBe(2);
  expect(new Set(reports.map(r=>r.stateFingerprint)).size).toBe(3);
  const sequenceRoot=join(workspace,"application-discovery-sequences");
  const [sequenceFolder]=await readdir(sequenceRoot);
  const sequenceFiles=await readdir(join(sequenceRoot,sequenceFolder));
  expect(sequenceFiles).toHaveLength(1);
  const rawSequence=await readFile(join(sequenceRoot,sequenceFolder,sequenceFiles[0]),"utf8");
  for(const value of ["PRIVATE_GUIDED_PASSWORD","PRIVATE_GUIDED_SESSION","PRIVATE_ACCOUNT_VALUE","Private account label","/protected","/account"])expect(rawSequence).not.toContain(value);
  const sequence=JSON.parse(rawSequence);
  expect(sequence.source).toBe("guided-capture-order");
  expect(sequence.captures.map((r:any)=>r.capture)).toEqual([1,2,3]);
  expect(sequence.relationships.map((r:any)=>r.kind)).toEqual(["same-url-structural-change","different-url-observed"]);
  expect(sequence.relationships.every((r:any)=>r.evidence==="consecutive-human-captures")).toBe(true);
  expect(sequence.relationships[0].interaction).toMatchObject({kind:"click",controlKind:"button",provenance:"tester-attested"});
  expect(sequence.relationships[1].interaction).toBeUndefined();
  expect(rawSequence).not.toContain("Open panel");
  for(const reference of sequence.captures)expect(reports.some(r=>r.pageFingerprint===reference.pageFingerprint&&r.stateFingerprint===reference.stateFingerprint)).toBe(true);
  await expect(page.locator("#guided-discovery-status")).toContainText("Observed state relationships: 2.");
  expect(providerCalls).toBe(0);
  await page.getByRole("button",{name:"Close guided browser",exact:true}).click();
  await expect(page.locator("#guided-discovery-status")).toContainText("Guided browser closed");
  expect(guided!.isClosed()).toBe(true);
  await expect(capture).toBeDisabled();
  const browserCount=browser.contexts().length;
  await page.getByRole("button",{name:"View saved application knowledge"}).click();
  await expect(page.locator("#knowledge-status")).toContainText("3 observations · 2 page identities · 2 relationships · 1 tester-attested clicks.");
  await expect(page.locator("#knowledge-state option")).toHaveCount(3);
  await expect(page.locator("#knowledge-relationships")).toContainText("tester-attested click on button");
  await expect(page.locator("#knowledge-relationships")).toContainText("observation order only");
  await page.locator("#knowledge-state").selectOption({index:1});
  await expect(page.locator("#knowledge-state-details")).toContainText("State fingerprint:");
  expect(browser.contexts().length).toBe(browserCount);
  const other=await page.request.post(api+"/api/discovery-knowledge",{data:{baseURL:"https://other.test/"}});
  expect(other.status()).toBe(200);
  expect((await other.json()).states).toEqual([]);
  await page.locator("#base-url").fill("https://other.test/");
  await expect(page.locator("#knowledge-panel")).toBeHidden();
 }finally{await close(review);await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("discovery memory supplies relevant historical state hints to review-only generation and honors opt-out @sanity",async({browser})=>{
 const workspace=await mkdtemp(join(tmpdir(),"discovery-generation-e2e-"));
 const site=createServer((req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end(req.url==="/details"?'<h1>Details ready</h1>':'<button onclick="location.href=\'/details\'">Open details</button>');
 });
 const base=(await listen(site))+"/",prompts:string[]=[];
 const provider: ModelProvider = async request=>{
  prompts.push(request.prompt);
  return JSON.stringify({schemaVersion:1,id:"discovery-generated",title:"Discover details",version:1,steps:[
   {id:"open",description:"Open application",action:{kind:"navigate",url:base},requirementIds:[]},
   {id:"click",description:"Click Open details",action:{kind:"click",target:{by:"role",role:"button",name:"Open details"}},requirementIds:["R1"]},
   {id:"verify",description:"Verify Details ready",action:{kind:"assert-visible",target:{by:"intent",value:"Details ready"},provenance:"requirements"},requirementIds:["R2"]}
  ]});
 };
 const review=await createAdvancedDiscoveryServer(workspace,browser,provider);
 const api=await listen(review);
 const post=async(path:string,body:unknown)=>{
  const response=await fetch(api+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();expect(response.status,JSON.stringify(data)).toBe(200);return data;
 };
 const generate=(useApplicationMemory:boolean)=>post("/api/generate",{baseURL:base,requirements:"Click Open details. Verify Details ready is visible.",provider:"groq",useApplicationMemory});
 try{
  const cold=await generate(true);
  expect(cold.discoveryMemoryHintCount).toBe(0);
  expect(prompts.at(-1)).not.toContain("HISTORICAL APPLICATION DISCOVERY");
  const session=await post("/api/guided-discovery/start",{baseURL:base});
  const guided=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===base);
  expect(guided).toBeDefined();
  const capture=()=>post("/api/guided-discovery/capture",{sessionId:session.id});
  const before=await capture();
  expect(before.saved).toBe(true);
  await guided!.getByRole("button",{name:"Open details"}).click();
  await expect(guided!).toHaveURL(new URL("details",base).href);
  const after=await capture();
  expect(after.saved).toBe(true);
  await post("/api/guided-discovery/attest",{sessionId:session.id,...after.attestation,controlName:"Open details"});
  await post("/api/guided-discovery/close",{sessionId:session.id});
  expect((await generate(true)).discoveryMemoryHintCount).toBe(0);
  for(const [row,name,kind] of [[before,"Open details","button"],[after,"Details ready","heading"]] as const){
   const report=row.discovery;
   await post("/api/discovery-knowledge/name",{baseURL:base,stateId:report.pageFingerprint+"-guided-"+report.stateFingerprint,
    stateFingerprint:report.stateFingerprint,controlIndex:report.controls.find((c:any)=>c.kind===kind).index,name,confirmed:true});
  }
  const off=await generate(false);
  expect(off.discoveryMemoryHintCount).toBe(0);
  expect(prompts.at(-1)).not.toContain("HISTORICAL APPLICATION DISCOVERY");
  const warm=await generate(true);
  expect(warm.discoveryMemoryHintCount).toBe(2);
  expect(warm.needsReview).toBe(true);
  expect(prompts.at(-1)).toContain("HISTORICAL APPLICATION DISCOVERY");
  expect(prompts.at(-1)).toContain(JSON.stringify({control:"Details ready",observedKind:"heading",context:"historical subsequent state",previousControl:"Open details",previousInteraction:"tester-attested click",provenance:"tester-approved-name"}));
  expect(prompts.at(-1)).toContain("Never introduce additional actions");
  expect(warm.definition.steps).toHaveLength(3);
  expect(warm.definition.steps.at(-1).action.provenance).toBe("requirements");
  const paused=await createReviewServer(workspace,browser,provider);
  try {
   const response=await fetch((await listen(paused))+"/api/generate", {method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({baseURL:base,requirements:"Click Open details. Verify Details ready is visible.",provider:"groq",useApplicationMemory:true})});
   expect(response.status).toBe(200);
   expect((await response.json()).discoveryMemoryHintCount).toBe(0);
   expect(prompts.at(-1)).not.toContain("HISTORICAL APPLICATION DISCOVERY");
  } finally { await close(paused); }
 }finally{await close(review);await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("automatic name candidates are transient and bulk approval saves only selected labels @sanity",async({browser,page})=>{
 const workspace=await mkdtemp(join(tmpdir(),"discovery-bulk-review-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end('<h1>Welcome</h1><button>Open details</button><button>Cancel</button><button>Repeat</button><button>Repeat</button><button disabled>Disabled</button><label>Password<input type="password" value="PRIVATE_PASSWORD"></label><input value="PRIVATE_VALUE" aria-label="Email address">');
 });
 const base=(await listen(site))+"/";
 let calls=0;
 const review=await createAdvancedDiscoveryServer(workspace,browser,async()=>{calls++;throw Error("No model expected");});
 const api=await listen(review);
 const post=async(path:string,body:unknown)=>page.request.post(api+path,{data:body});
 try{
  await page.goto(api);
  await page.locator("#base-url").fill(base);
  await page.getByRole("checkbox",{name:"Offer control names for review"}).check();
  await page.getByRole("button",{name:"Discover application",exact:true}).click();
  const panel=page.locator("#discovery-bulk-review");
  await expect(panel).toBeVisible({timeout:20000});
  await expect(panel).not.toContainText("PRIVATE_");
  await expect(page.locator("#discovery-candidate-list")).not.toContainText(/Password|Repeat|Disabled/);
  await expect(panel.getByRole("checkbox",{name:"button · Open details"})).not.toBeChecked();
  const knowledge=async()=>await (await post("/api/discovery-knowledge",{baseURL:base})).json();
  const cold=await knowledge();
  expect(cold.states[0].approvedNames).toEqual([]);
  const state=cold.states[0];
  const open=state.controls.find((c:any)=>c.kind==="button"&&!c.disabled);
  const invalid=await post("/api/discovery-knowledge/names",{baseURL:base,stateId:state.id,stateFingerprint:state.stateFingerprint,confirmed:true,edits:[{controlIndex:open.index,name:"Open details"},{controlIndex:199,name:"Wrong"}]});
  expect(invalid.status()).toBe(422);
  expect((await knowledge()).states[0].approvedNames).toEqual([]);
  await page.getByRole("button",{name:"Select all candidates"}).click();
  await expect(panel.getByRole("checkbox",{name:"button · Cancel"})).toBeChecked();
  await page.getByRole("button",{name:"Deselect all"}).click();
  await panel.getByRole("checkbox",{name:"button · Open details"}).check();
  await panel.getByRole("checkbox",{name:"heading · Welcome"}).check();
  await page.getByRole("button",{name:"Approve selected names"}).click();
  await expect(panel).toBeHidden();
  const warm=await knowledge();
  expect(warm.states[0].approvedNames.map((n:any)=>n.name).sort()).toEqual(["Open details","Welcome"]);
  expect(calls).toBe(0);
 }finally{await close(review);await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("opt-in guided recorder proposes one click and requires explicit confirmation before generation @sanity",async({browser,page})=>{
 const workspace=await mkdtemp(join(tmpdir(),"guided-recorder-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end('<button onclick="document.querySelector(\'#panel\').hidden=false">Open panel</button><section id="panel" hidden><h1>Panel ready</h1><button onclick="document.querySelector(\'#next\').hidden=false">Open next</button><input aria-label="Text"></section><section id="next" hidden><h1>Next ready</h1></section>');
 });
 const base=(await listen(site))+"/";
 const review=await createAdvancedDiscoveryServer(workspace,browser,async()=>{throw Error("No model expected");});
 const api=await listen(review);
 const post=async(path:string,body:unknown)=>{const response=await page.request.post(api+path,{data:body});expect(response.status()).toBe(200);return response.json();};
 try{
  await page.goto(api);
  await page.locator("#base-url").fill(base);
  await page.getByRole("checkbox",{name:"Record candidate clicks between captures"}).check();
  await page.getByRole("button",{name:"Open guided browser",exact:true}).click();
  await expect(page.locator("#guided-discovery-status")).toContainText("Browser open for",{timeout:20000});
  const guided=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===base);
  expect(guided).toBeDefined();
  const capture=page.getByRole("button",{name:"Capture current page",exact:true});
  await capture.click();await expect(page.locator("#guided-discovery-status")).toContainText("1/20 captures");
  await guided!.getByRole("button",{name:"Open panel"}).click();
  await capture.click();await expect(page.locator("#guided-discovery-status")).toContainText("2/20 captures");
  const confirm=page.getByRole("button",{name:"Confirm recorded click",exact:true});
  await expect(confirm).toBeVisible();
  const knowledge=async()=>post("/api/discovery-knowledge",{baseURL:base});
  let result=await knowledge();
  expect(result.relationships[0].recordedClick.provenance).toBe("browser-reported-click");
  expect(result.relationships[0].interaction).toBeUndefined();
  await confirm.click();
  await expect(page.locator("#guided-discovery-status")).toContainText("Recorded click confirmed as tester-attested");
  result=await knowledge();
  expect(result.relationships[0].interaction.provenance).toBe("tester-attested");
  await guided!.getByRole("textbox",{name:"Text"}).fill("PRIVATE_TYPED_VALUE");
  await guided!.getByRole("button",{name:"Open next"}).click();
  await capture.click();await expect(page.locator("#guided-discovery-status")).toContainText("3/20 captures");
  await expect(confirm).toBeHidden();
  result=await knowledge();
  expect(result.relationships[1].recordedClick).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("PRIVATE_TYPED_VALUE");
  await page.getByRole("button",{name:"Close guided browser",exact:true}).click();
  await expect(page.locator("#guided-discovery-status")).toContainText("Guided browser closed");
 }finally{await close(review);await close(site);await rm(workspace,{recursive:true,force:true});}
});

test("discovery memory benchmark seeds real observations and matches all three conditions without live inference @sanity",async({browser})=>{
 test.setTimeout(120000);
 const root=await mkdtemp(join(tmpdir(),"discovery-benchmark-offline-"));
 // @ts-expect-error The benchmark is a Node ESM developer script, not production TypeScript.
 const {runDiscoveryMemoryBenchmark,pairedSchedule}=await import("../scripts/discovery-memory-benchmark.mjs");
 // @ts-expect-error The frozen oracle is a Node ESM developer script.
 const {discoveryBenchmarkCases}=await import("../scripts/discovery-benchmark-cases.mjs");
 const schedule=pairedSchedule(discoveryBenchmarkCases);
 let calls=0;
 try{
  const summary=await runDiscoveryMemoryBenchmark({output:join(root,"run"),browser,intervalMs:0,
   provider:async(request:{prompt:string;system:string})=>{
    const row=schedule[calls++];
    expect(row).toBeDefined();
    const scenario=discoveryBenchmarkCases.find((c:any)=>c.id===row.caseId);
    const base=request.system.match(/http:\/\/127\.0\.0\.1:\d+\/(?:orders|account|catalogue)(?=")/)?.[0];
    expect(base?.endsWith(scenario.entry)).toBe(true);
    expect(request.prompt.includes("HISTORICAL APPLICATION DISCOVERY")).toBe(row.condition==="populated");
    if(row.caseId==="DM01"&&row.condition==="populated")expect(request.prompt).toContain('"precedingControls":["Open order","Review delivery"]');
    if(row.caseId==="DM05"&&row.condition==="populated"){
     const hints=request.prompt.split("\n").filter(line=>line.startsWith('{"control":')).map(line=>JSON.parse(line));
     expect(hints.map((h:any)=>[h.control,h.context])).toEqual([
      ["Open filters","historical entry state"],["Filter options","historical subsequent state"],
      ["Category","historical subsequent state"],["Apply filters","historical subsequent state"]
     ]);
     expect(hints.slice(1).every((h:any)=>h.previousControl==="Open filters")).toBe(true);
    }
    // Inject a fixed schema-valid draft only to exercise the harness. This
    // does not evaluate the quality of a live model or seed any knowledge.
    return JSON.stringify({schemaVersion:1,id:"benchmark-mock",title:"Synthetic draft",version:1,steps:[
     {id:"open",description:"Open",action:{kind:"navigate",url:base},requirementIds:[]},
     ...scenario.expected.map((e:any,i:number)=>({id:"step-"+(i+1),description:e.kind+" "+e.name,
      action:{kind:e.kind,target:row.caseId==="DM03"&&i===1?{by:"role",role:"button",name:e.name}:{by:"intent",value:e.name},...(e.kind.startsWith("assert-")?{provenance:"requirements"}:{}),...("value" in e?{value:e.value}:{})},requirementIds:[]}))
    ]});
   }});
  expect(summary.memorySeed.states).toBe(9);
  expect(summary.memorySeed.relationships).toBe(6);
  expect(summary.providerOperations).toBe(18);
  expect(calls).toBe(18);
  expect(summary.complete).toBe(true);
  expect(summary.comparison.matchedTriplets).toBe(6);
  expect(summary.rows.filter((r:any)=>r.caseId==="DM03").map((r:any)=>[r.condition,r.outcome])).toEqual([["populated","GEN-VALID"],["off","GEN-FIDELITY-FAIL"],["empty","GEN-FIDELITY-FAIL"]]);
  expect(summary.rows.filter((r:any)=>r.caseId!=="DM03").every((r:any)=>r.outcome==="GEN-VALID")).toBe(true);
  expect(summary.comparison.populatedMinusOffPasses).toBe(1);
  expect(summary.rows.filter((r:any)=>r.condition!=="populated").every((r:any)=>r.discoveryHintCount===0)).toBe(true);
  expect(summary.rows.filter((r:any)=>r.condition==="populated").every((r:any)=>r.discoveryHintCount>0)).toBe(true);
  expect(summary.rows.every((r:any)=>r.totalTokens===null)).toBe(true);
 }finally{await rm(root,{recursive:true,force:true});}
});


test("successful live intent execution teaches a reusable exact locator without learning expectations @sanity",async({browser})=>{
 const {runTest}=await import("../src/runner.js");
 const {recordVerifiedControls,retainApprovedControls,getControlMemoryHints}=await import("../src/control-memory.js");
 const {makeExecutionApproval}=await import("../src/execution-approval.js");
 const root=await mkdtemp(join(tmpdir(),"intent-learning-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end('<!doctype html><button>Save preferences</button><h1>Settings ready</h1>');
 });
 const url=(await listen(site))+"/";
 const definition={schemaVersion:1,id:"intent-learning",title:"Learn a locator",version:1,steps:[
  {id:"open",description:"Open settings",action:{kind:"navigate",url}},
  {id:"click",description:"Click Save preferences",action:{kind:"click",target:{by:"intent",value:"Save preferences"}}},
  {id:"verify",description:"Verify Settings ready",action:{kind:"assert-visible",target:{by:"intent",value:"Settings ready"},provenance:"requirements"}}
 ]};
 try{
  const observations:import("../src/control-memory.js").ControlObservation[]=[];
  const report=await runTest(definition,{baseURL:url,outputDir:join(root,"pass"),onVerifiedControl:o=>observations.push(o)},browser);
  expect(report.status,JSON.stringify({error:report.error,steps:report.steps.map(s=>({id:s.id,status:s.status,error:s.error}))})).toBe("passed");
  expect(observations.some(o=>o.operation==="click"&&o.role==="button")).toBe(true);
  const failed={...definition,steps:definition.steps.map((s,i)=>i===2?{...s,action:{...s.action,target:{by:"intent",value:"Missing confirmation"}}}:s)};
  const rejected:typeof observations=[];
  const failure=await runTest(failed,{baseURL:url,outputDir:join(root,"fail"),timeoutMs:500,onVerifiedControl:o=>rejected.push(o)},browser);
  expect(failure.status).not.toBe("passed");
  expect(await recordVerifiedControls(root,url,failure,rejected)).toBe(0);
  expect(await getControlMemoryHints(root,url,"Click Save preferences.")).toEqual([]);
  expect(await recordVerifiedControls(root,url,report,observations)).toBeGreaterThan(0);
  expect(await getControlMemoryHints(root,url,"Click Save preferences.")).toEqual([]);
  for(const observation of observations){
   const stepId=observation.operation==="click"?"click":"verify";
   await retainApprovedControls(root,url,[observation],makeExecutionApproval("8f22b9ae-9d52-4bca-8293-8b9bc87025df",report,stepId));
  }
  const hints=(await getControlMemoryHints(root,url,"Click Save preferences.")).map(s=>JSON.parse(s));
  expect(hints).toContainEqual({operation:"click",target:{by:"role",role:"button",name:"Save preferences"},successfulRuns:1});
  const folder=join(root,"control-memory");
  const stored=await readFile(join(folder,(await readdir(folder))[0]),"utf8");
  expect(stored).not.toContain("Save preferences");
  expect(stored).not.toContain("Settings ready");
  expect(stored).not.toContain(url);
 }finally{await close(site);await rm(root,{recursive:true,force:true});}
});


test("approved locator repair requires explicit memory retention after rerun and is reused by generation @sanity",async({browser,request})=>{
 const {getControlMemoryHints}=await import("../src/control-memory.js");
 const root=await mkdtemp(join(tmpdir(),"repair-learning-"));
 const site=createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html"});
  res.end('<!doctype html><button onclick="document.querySelector(\'h1\').textContent=\'Preferences saved\'">Save preferences</button><h1>Settings ready</h1>');
 });
 const baseURL=(await listen(site))+"/";
 const original={schemaVersion:1,id:"repair-learning",title:"Save settings",version:1,steps:[
  {id:"open",description:"Open settings",action:{kind:"navigate",url:baseURL}},
  {id:"click",description:"Click Save preferences",action:{kind:"click",target:{by:"label",value:"Save preferences"}}},
  {id:"verify",description:"Verify Preferences saved",action:{kind:"assert-visible",target:{by:"role",role:"heading",name:"Preferences saved"},provenance:"requirements"}}
 ]};
 const prompts:string[]=[];
 const review=await createAdvancedDiscoveryServer(root,browser,async(input)=>{
  prompts.push(input.prompt);
  return JSON.stringify({...original,steps:original.steps.map((s,i)=>i===1?{...s,action:{kind:"click",target:{by:"role",role:"button",name:"Save preferences"}}}:s)});
 });
 const url=await listen(review);
 const requirements="Click Save preferences. Verify Preferences saved is visible.";
 const hints=()=>getControlMemoryHints(root,baseURL,requirements);
 const post=async(path:string,data:unknown,status:number)=>{
  const response=await request.post(url+path,{data:data as object});
  expect(response.status(),await response.text()).toBe(status);
  return response.json();
 };
 const run=async(id:string)=>{
  const job=await post("/api/run",{id,baseURL,timeoutMs:1000},202);
  let current:any;
  await expect.poll(async()=>{
   const response=await request.get(url+"/api/runs/"+job.id);
   current=await response.json();
   return current.state;
  },{timeout:15000}).toBe("finished");
  return current;
 };
 try{
  const saved=await post("/api/save",{definition:original,baseURL,testName:"Repair learning"},200);
  const failed=await run(saved.id);
  expect(failed.report.status).toBe("execution-error");
  expect(await hints()).toEqual([]);
  await expect(readdir(join(root,"execution-transition-memory"))).rejects.toMatchObject({code:"ENOENT"});
  const candidates=failed.report.steps[1].locatorAlternatives?.candidates??[];
  const candidateIndex=candidates.findIndex((c:any)=>c.role==="button"&&c.name==="Save preferences");
  expect(candidateIndex).toBeGreaterThanOrEqual(0);
  const corrected=await post("/api/repair-target",{runId:failed.id,stepId:"click",candidateIndex,scope:"single"},201);
  expect(corrected.approvedTarget).toEqual({by:"role",role:"button",name:"Save preferences"});
  expect(await hints()).toEqual([]);
  await expect(readdir(join(root,"execution-transition-memory"))).rejects.toMatchObject({code:"ENOENT"});
  const stored=await (await request.get(url+"/api/tests/"+corrected.id)).json();
  expect(stored.definition.steps[2]).toEqual(original.steps[2]);
  const passed=await run(corrected.id);
  expect(passed.report.status,JSON.stringify(passed.report.steps)).toBe("passed");
  expect(await hints()).toEqual([]);
  await expect(readdir(join(root,"execution-transition-memory"))).rejects.toMatchObject({code:"ENOENT"});
  expect(passed.learningCandidates).toEqual(expect.arrayContaining([
    expect.objectContaining({stepId:"click",control:true,transition:true,retained:false,status:"new"})
  ]));
  await post("/api/learning/approve",{runId:passed.id,stepIds:["click","verify"]},200);
  const transitionFolder=join(root,"execution-transition-memory");
  const raw=await readFile(join(transitionFolder,(await readdir(transitionFolder))[0]),"utf8");
  const evidence=JSON.parse(raw);
  expect(evidence.transitions).toHaveLength(1);
  expect(evidence.transitions[0].provenance).toBe("successful-run-observation");
  expect(evidence.transitions[0].before.page).toBe(evidence.transitions[0].after.page);
  expect(evidence.transitions[0].before.state).not.toBe(evidence.transitions[0].after.state);
  for(const value of ["Save preferences","Settings ready","Preferences saved",baseURL])expect(raw).not.toContain(value);
  expect((await hints()).map(s=>JSON.parse(s))).toContainEqual({operation:"click",target:{by:"role",role:"button",name:"Save preferences"},successfulRuns:1});
  const warm=await post("/api/generate",{baseURL,requirements,provider:"groq",useApplicationMemory:true},200);
  const off=await post("/api/generate",{baseURL,requirements,provider:"groq",useApplicationMemory:false},200);
  expect(warm.executionTransitionHintCount).toBe(1);
  expect(off.executionTransitionHintCount).toBe(0);
  const transitionTrace=warm.memoryProvenance.entries.filter((e:any)=>e.kind==="execution-transition");
  expect(transitionTrace).toHaveLength(1);
  expect(transitionTrace[0].sources[0].approval.runId).toBe(passed.id);
  expect(off.memoryProvenance.entries).toEqual([]);
  const audit=await (await request.get(url+"/api/generation-memory/"+warm.memoryProvenance.operationId)).json();
  expect(audit.entries).toEqual(warm.memoryProvenance.entries);
  expect(JSON.stringify(audit)).not.toContain("Save preferences");
  expect(prompts[0]).toContain('"control":"Preferences saved","observedKind":"heading"');
  expect(prompts[0]).toContain('"provenance":"successful-run-observation"');
  expect(prompts[1]).not.toContain("HISTORICAL APPLICATION DISCOVERY");
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain("HISTORICAL CONTROL LOCATORS");
  expect(prompts[0]).toContain('"target":{"by":"role","role":"button","name":"Save preferences"}');
  expect(prompts[1]).not.toContain("HISTORICAL CONTROL LOCATORS");
 }finally{await close(review);await close(site);await rm(root,{recursive:true,force:true});}
});

test("execution memory benchmark isolates explicitly approved training evidence from the cold conditions @sanity",async({browser})=>{
 test.setTimeout(120000);
 const root=await mkdtemp(join(tmpdir(),"execution-benchmark-offline-"));
 // @ts-expect-error Node ESM developer script.
 const {runDiscoveryMemoryBenchmark,pairedSchedule}=await import("../scripts/discovery-memory-benchmark.mjs");
 // @ts-expect-error Frozen Node ESM oracle.
 const {discoveryBenchmarkCases}=await import("../scripts/discovery-benchmark-cases.mjs");
 const cases=discoveryBenchmarkCases.filter((c:any)=>["DM01","DM03","DM05","DM06"].includes(c.id));
 const schedule=pairedSchedule(cases);
 let calls=0;
 try{
  const summary=await runDiscoveryMemoryBenchmark({output:join(root,"run"),browser,intervalMs:0,cases,memorySource:"execution",
   provider:async(request:{prompt:string;system:string})=>{
    const row=schedule[calls++];
    const scenario=cases.find((c:any)=>c.id===row.caseId);
    const base=request.system.match(/http:\/\/127\.0\.0\.1:\d+\/(?:orders|account|catalogue)(?=")/)?.[0];
    expect(base?.endsWith(scenario.entry)).toBe(true);
    const populated=row.condition==="populated";
    expect(request.prompt.includes("HISTORICAL CONTROL LOCATORS")).toBe(populated&&row.caseId!=="DM01");
    expect(request.prompt.includes("HISTORICAL APPLICATION DISCOVERY")).toBe(populated&&["DM03","DM05"].includes(row.caseId));
    return JSON.stringify({schemaVersion:1,id:"execution-benchmark-mock",title:"Synthetic draft",version:1,steps:[
     {id:"open",description:"Open",action:{kind:"navigate",url:base},requirementIds:[]},
     ...scenario.expected.map((e:any,i:number)=>({id:"step-"+(i+1),description:e.kind+" "+e.name,
      action:{kind:e.kind,target:row.caseId==="DM03"&&i===1?{by:"role",role:"button",name:e.name}:{by:"intent",value:e.name},...(e.kind.startsWith("assert-")?{provenance:"requirements"}:{}),...("value" in e?{value:e.value}:{})},requirementIds:[]}))
    ]});
   }});
  expect(summary.memorySource).toBe("execution");
  expect(summary.memorySeed.runs).toBe(3);
  expect(summary.memorySeed.approvedSteps).toBeGreaterThan(0);
  expect(summary.memorySeed.transitions).toBeGreaterThan(0);
  expect(summary.complete).toBe(true);
  expect(summary.comparison.matchedTriplets).toBe(4);
  expect(summary.providerOperations).toBe(12);
  // Reproduce the live DM03 incorrect link role in every condition. Only
  // approved execution memory is eligible to correct this synthetic draft.
  expect(summary.rows.filter((r:any)=>r.caseId==="DM03").map((r:any)=>[r.condition,r.outcome])).toEqual([["populated","GEN-VALID"],["off","GEN-FIDELITY-FAIL"],["empty","GEN-FIDELITY-FAIL"]]);
  expect(summary.comparison.populatedMinusOffPasses).toBe(1);
  expect(summary.rows.filter((r:any)=>r.condition!=="populated").every((r:any)=>r.controlHintCount===0&&r.executionTransitionHintCount===0)).toBe(true);
  expect(summary.rows.find((r:any)=>r.caseId==="DM01"&&r.condition==="populated").eligibleHintCoverage).toBe(false);
 }finally{await rm(root,{recursive:true,force:true});}
});

for(const source of ["guided","execution"] as const){
 test(`approved ${source} memory cannot bypass a changed downstream route or new prerequisite @sanity`,async({browser})=>{
  test.setTimeout(120000);
  const root=await mkdtemp(join(tmpdir(),"downstream-memory-"));
  const empty=await mkdtemp(join(tmpdir(),"downstream-empty-"));
  let mutation="original";
  const requests:string[]=[];
  // @ts-expect-error Synthetic Node ESM site.
  const {createDiscoveryBenchmarkSite}=await import("../scripts/discovery-benchmark-site.mjs");
  // @ts-expect-error Independent Node ESM training helper.
  const {seedDiscoveryBenchmark}=await import("../scripts/seed-discovery-benchmark.mjs");
  // @ts-expect-error Independent Node ESM training helper.
  const {seedExecutionBenchmark}=await import("../scripts/seed-execution-benchmark.mjs");
  const site:Server=createDiscoveryBenchmarkSite({getAccountMutation:()=>mutation,onRequest:(url:string)=>requests.push(url)});
  const origin=await listen(site),baseURL=origin+"/account";
  const requirements="Click Open settings. Click Manage notifications. Verify Notification preferences is visible.";
  const steps=[
   {id:"open",description:"Open account",action:{kind:"navigate",url:baseURL}},
   {id:"settings",description:"Click Open settings",action:{kind:"click",target:{by:"role",role:"button",name:"Open settings"}}},
   {id:"notifications",description:"Click Manage notifications",action:{kind:"click",target:{by:"intent",value:"Manage notifications"}}},
   {id:"verify",description:"Verify Notification preferences is visible",action:{kind:"assert-visible",target:{by:"role",role:"heading",name:"Notification preferences"},provenance:"requirements"}}
  ];
  const provider=async()=>JSON.stringify({schemaVersion:1,id:"downstream-mutation",title:"Downstream mutation",version:1,steps:steps.map((s,i)=>({...s,requirementIds:i?["R"+i]:[]}))});
  const dirs=source==="guided"?["application-discovery","application-discovery-sequences","application-discovery-names"]:["control-memory","execution-transition-memory"];
  async function captureMemory(){
   const records:Record<string,string>={};
   async function visit(relative:string){
    const entries=await readdir(join(root,relative),{withFileTypes:true});
    for(const entry of entries){
     const path=join(relative,entry.name);
     if(entry.isDirectory())await visit(path);
     else if(entry.isFile())records[path]=await readFile(join(root,path),"utf8");
    }
   }
   for(const dir of dirs)await visit(dir);
   return records;
  }
  let warm:Server|undefined,cold:Server|undefined;
  const post=async(url:string,path:string,body:unknown,status=200)=>{
   const response=await fetch(url+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const data=await response.json();expect(response.status,JSON.stringify(data)).toBe(status);return data;
  };
  try{
   if(source==="guided")await seedDiscoveryBenchmark(root,origin,browser);
   else await seedExecutionBenchmark(root,origin,browser);
   const frozen=await captureMemory();
   expect(Object.keys(frozen).length).toBeGreaterThan(0);
   warm=await createAdvancedDiscoveryServer(root,browser,provider);
   cold=await createAdvancedDiscoveryServer(empty,browser,provider);
   const warmURL=await listen(warm),coldURL=await listen(cold);
   const compare=async(condition:"off"|"empty"|"populated",suffix:string)=>{
    const api=condition==="empty"?coldURL:warmURL;
    requests.length=0;
    const draft=await post(api,"/api/generate",{baseURL,requirements,provider:"groq",useApplicationMemory:condition!=="off"});
    if(condition==="populated"){
     expect(draft.discoveryMemoryHintCount).toBeGreaterThan(0);
     expect(draft.executionTransitionHintCount>0).toBe(source==="execution");
    }else{
     expect(draft.discoveryMemoryHintCount).toBe(0);
     expect(draft.controlMemoryHintCount).toBe(0);
    }
    expect(draft.withheldMemoryHintCount).toBe(0);
    // No exploratory click or navigation occurred during generation.
    expect(requests).not.toContain("/account/settings");
    expect(requests).not.toContain("/account/review");
    expect(requests).not.toContain("/account/unlock");
    expect(draft.definition.steps.map((s:any)=>s.action)).toEqual(steps.map(s=>s.action));
    const reviewed={...draft.definition,instructionCoverage:{...draft.definition.instructionCoverage,proceedAccepted:true}};
    const saved=await post(api,"/api/save",{baseURL,testName:mutation+" "+condition+" "+suffix,definition:reviewed});
    const job=await post(api,"/api/run",{id:saved.id,baseURL,timeoutMs:1000},202);
    let result:any;
    await expect.poll(async()=>{result=await(await fetch(api+"/api/runs/"+job.id)).json();return result.state;},{timeout:20000}).toBe("finished");
    expect(result.report.steps.find((s:any)=>s.id==="settings").status).toBe("passed");
    if(mutation==="original"){
     expect(result.report.status,JSON.stringify(result.report.steps)).toBe("passed");
     expect(requests).toContain("/account/notifications");
    }else{
     expect(result.report.status,JSON.stringify(result.report.steps)).toBe("execution-error");
     expect(result.report.steps.find((s:any)=>s.id==="notifications").status).toBe("execution-error");
     expect(result.report.steps.find((s:any)=>s.id==="verify").status).toBe("skipped");
     expect(requests).toContain(mutation==="redirect"?"/account/review":"/account/settings");
     expect(requests).not.toContain("/account/notifications");
     expect(requests).not.toContain("/account/unlock");
    }
    expect(await captureMemory()).toEqual(frozen);
   };
   for(const change of ["original","redirect","prerequisite"]){
    mutation=change;
    for(const condition of ["off","empty","populated"] as const)await compare(condition,"initial");
   }
   mutation="original";
   await compare("populated","restored");
  }finally{if(warm)await close(warm);if(cold)await close(cold);await close(site);await rm(root,{recursive:true,force:true});await rm(empty,{recursive:true,force:true});}
 });
}

test("mutation benchmark records runtime separately from generation fidelity and rejects unrequested drafts @sanity",async({browser})=>{
 test.setTimeout(120000);
 const root=await mkdtemp(join(tmpdir(),"mutation-benchmark-"));
 // @ts-expect-error Node ESM benchmark.
 const {runDiscoveryMemoryBenchmark,selectDiscoveryCases}=await import("../scripts/discovery-memory-benchmark.mjs");
 const cases=selectDiscoveryCases("DM03");
 try{
  for(const [source,mutation] of [["execution","redirect"],["guided","prerequisite"]] as const){
   let calls=0;
   const summary=await runDiscoveryMemoryBenchmark({output:join(root,source),browser,intervalMs:0,cases,memorySource:source,accountMutation:mutation,
    provider:async(request:{system:string})=>{
     const base=request.system.match(/http:\/\/127\.0\.0\.1:\d+\/account(?=")/)?.[0];
     expect(base).toBeDefined();
     const wrong=++calls===2;
     return JSON.stringify({schemaVersion:1,id:"mutation-benchmark",title:"Mutation draft",version:1,steps:[
      {id:"open",description:"Open",action:{kind:"navigate",url:base},requirementIds:[]},
      ...cases[0].expected.map((e:any,i:number)=>({id:"step-"+i,description:e.kind+" "+e.name,
       action:{kind:e.kind,target:{by:"intent",value:wrong&&i===1?"Unlock notifications":e.name},...(e.kind.startsWith("assert-")?{provenance:"requirements"}:{})},requirementIds:[]}))
     ]});
    }});
   expect(summary.complete).toBe(true);
   expect(summary.accountMutation).toBe(mutation);
   expect(summary.providerOperations).toBe(3);
   expect(summary.rows.find((r:any)=>r.condition==="off")).toMatchObject({outcome:"GEN-FIDELITY-FAIL",runtime:{executed:false,reason:"draft-fidelity-failure"}});
   for(const condition of ["populated","empty"]){
    expect(summary.rows.find((r:any)=>r.condition===condition)).toMatchObject({outcome:"GEN-VALID",runtime:{executed:true,status:"execution-error",expectedOutcome:true,unexpectedPass:false,unexpectedNavigation:false}});
   }
  }
 }finally{await rm(root,{recursive:true,force:true});}
});

test("Discovery inventories visible controls while a parser-blocking script is still loading", async ({ browser }) => {
  const server = createServer((req, res) => {
    if (req.url === "/pending.js") return;
    res.setHeader("Content-Type", "text/html");
    res.end('<!doctype html><button id="change">Change Content</button><script src="/pending.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  try {
    const address=server.address();
    if (!address || typeof address==="string") throw Error("Missing listener");
    const result=await scanPageElements("http://127.0.0.1:"+address.port+"/ajax",browser);
    expect(result.status).toBe("partial");
    expect(result.limitations).toContain("The page was still loading. Discovery scanned the rendered controls; previews were skipped.");
    expect(result.elements.find(e=>e.description?.text==="Change Content")).toMatchObject({
      type:"button",visible:true,actions:["Click"],identityFingerprint:expect.any(String),
    });
  } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
