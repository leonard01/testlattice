import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { createReviewServer } from "../src/review-server.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Discovery Flows edits multiple revision-pinned subsets inline", async ({ page, browser, request }) => {
  const root = await mkdtemp(join(tmpdir(), "group-flow-handoff-"));
  const server = await createReviewServer(root, browser);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing server port");
  const base = "http://127.0.0.1:" + address.port;
  const pages = [{url:base + "/basket"},{url:base + "/checkout"}];
  const save = async (name:string, expectedRevision:number) => {
    const r = await request.post(base + "/api/discovery-url-groups/save", {data:{name,expectedRevision,pages}});
    expect(r.ok()).toBeTruthy();
  };
  try {
    await save("Book shop",0);
    await save("Music shop",1);
    await page.goto(base);
    await page.getByRole("button",{name:"Discovery",exact:true}).click();
    const selection = page.locator("#element-group-select");
    await expect(selection.locator("option")).toHaveCount(3);
    await selection.selectOption({label:"Music shop"});
    const music = await selection.inputValue();
    await page.getByRole("button",{name:"Review " + pages[1].url,exact:true}).click();
    await page.getByRole("button",{name:"Flows",exact:true}).click();
    const group = page.locator("#gf-group"), current = page.locator("#gf-page"), name = page.locator("#gf-name");
    await expect(page.locator("#manual-flow-page-form")).toBeVisible();
    await expect(page.locator("#manual-flow-editor #gf-controls")).toHaveCount(1);
    await expect(group).toBeHidden();
    await page.getByRole("button",{name:"Saved suite flows"}).click();
    await expect(group).toBeVisible();
    await expect(group).toHaveValue(music);
    await expect(current).toHaveValue(pages[1].url);
    const editor = page.locator("#gf-step-editor"), insert = editor.getByRole("button",{name:"Insert step"});
    await expect(page.getByLabel("Insert at",{exact:true})).toHaveCount(0);
    await expect(current).toBeHidden();
    await editor.locator("summary").click();
    await expect(editor.getByLabel("Saved element")).toHaveValue("");
    await expect(insert).toBeDisabled();
    await editor.getByLabel("Saved element").selectOption("find-text");
    await expect(editor.getByLabel("Interaction")).toHaveValue("find-text");
    await editor.getByLabel("Expected text",{exact:true}).fill("Order total");
    await insert.click();
    await expect(current).toBeHidden();
    await expect(page.locator("#gf-steps > li")).toHaveCount(1);
    await expect(page.locator("#gf-steps")).toContainText("Order total");
    await editor.locator("summary").click();
    await expect(insert).toBeDisabled();
    await editor.getByLabel("Saved element").selectOption("find-text");
    await editor.getByLabel("Expected text",{exact:true}).fill("Payment method");
    await insert.click();
    const steps=page.locator("#gf-steps > li");
    await expect(steps.nth(1)).toContainText("Payment method");
    await steps.nth(1).getByRole("button",{name:"Move up"}).click();
    await expect(steps.first()).toContainText("Payment method");
    await steps.first().getByRole("button",{name:"Move down"}).click();
    await expect(steps.first()).toContainText("Order total");
    await name.fill("Checkout source");
    await page.locator("#gf-save").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    const source = await page.locator("#gf-flow").inputValue();
    await page.locator("#gf-flow").selectOption("");
    await page.locator("#gf-add-flow").click();
    await page.getByLabel("Search saved flows").fill("Checkout");
    await page.locator("#gf-cancel-picker").click();
    await expect(steps).toHaveCount(0);
    await page.getByRole("button", {name:"Add Flow"}).click();
    await page.locator("#gf-source").selectOption(source);
    await expect(steps.first().locator("summary").first()).toContainText("Flow subset (reusable) · 2 steps · Checkout source");
    await page.locator("#gf-editor").screenshot({path:test.info().outputPath("component-summary.png")});
    const nested = steps.first().locator("ol > li").first();
    const nestedSummary = nested.locator("summary").first();
    await steps.first().locator("summary").first().click();
    await nestedSummary.click();
    await nested.getByRole("textbox").fill("");
    await expect(nestedSummary).toContainText("Value required");
    await nested.getByRole("textbox").fill("Catalogue");
    await expect(nestedSummary).toContainText("Catalogue");
    await name.fill("Checkout parent");
    await page.locator("#gf-save").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    const parent = await page.locator("#gf-flow").inputValue();
    await page.locator("#gf-flow").selectOption(source);
    await expect(steps.first()).toContainText("Order total");
    await page.locator("#gf-flow").selectOption(parent);
    await expect(nestedSummary).toHaveText("find-text · Catalogue");
    await page.locator("#gf-flow").selectOption("");
    await page.locator("#gf-add-flow").click();
    await page.locator("#gf-source").selectOption(parent);
    await expect(steps.first().locator("ol ol > li").first().locator("summary")).toHaveText("find-text · Catalogue");
    await name.fill("Unsaved checkout");
    page.once("dialog", dialog => dialog.dismiss());
    await page.locator("#gf-close").click();
    await expect(name).toHaveValue("Unsaved checkout");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#gf-close").click();
    const book = await page.locator("#workspace-suite option").filter({hasText:"Book shop"}).getAttribute("value");
    await page.locator("#workspace-suite").selectOption(book!);
    await page.getByRole("button",{name:"Saved suite flows"}).click();
    await expect(group).toHaveValue(book!);
    await expect(name).toHaveValue("");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    await rm(root,{recursive:true,force:true});
  }
});

test("each legacy group receives a distinct editable test suite and keeps its assignment across restart", async ({page,browser,request}) => {
  const root = await mkdtemp(join(tmpdir(),"suite-group-defaults-"));
  const {writeFile} = await import("node:fs/promises");
  const groupA = crypto.randomUUID(), groupB = crypto.randomUUID(), existing = crypto.randomUUID();
  const pageUrl = "https://shop.example.test/home", origin = new URL(pageUrl).origin;
  await writeFile(join(root,"discovery-url-groups.json"),JSON.stringify({schemaVersion:1,revision:2,
    groups:[{id:groupA,name:"Books",pages:[{url:pageUrl}]},{id:groupB,name:"Music",pages:[{url:pageUrl}]}]}));
  await writeFile(join(root,"test-suites.json"),JSON.stringify({schemaVersion:1,revision:1,
    suites:[{id:existing,name:"Books",origin}],memberships:[]}));
  let server = await createReviewServer(root,browser);
  const listen = async () => {
    await new Promise<void>(done => server.listen(0,"127.0.0.1",done));
    const addr = server.address();
    if(!addr || typeof addr === "string") throw Error("Missing server port");
    return "http://127.0.0.1:"+addr.port;
  };
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
  };
  let base = await listen();
  const catalogue = () => request.get(base+"/api/test-suites").then(r=>r.json());
  const post = async (route:string, data:object) => {
    const response = await request.post(base+"/api/"+route, {data});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  };
  try {
    let saved = await catalogue();
    expect(saved.suites).toHaveLength(3);
    expect(saved.suites.find((s:{id:string})=>s.id===groupA).name).toBe("Books (2)");
    expect(saved.groupAssignments).toEqual([{groupId:groupA,suiteId:groupA},{groupId:groupB,suiteId:groupB}]);
    const scope = {groupId:groupA,suiteId:null};
    const flow = await post("components/change",{...scope,expectedRevision:0,mode:"save",name:"Check basket",
      nodes:[{kind:"step",url:pageUrl,step:{id:crypto.randomUUID(),action:"find-text",value:"Basket"}}]});
    const approve = async (name:string, suiteId:string) => {
      const draft = await post("components/draft",{...scope,id:flow.id,expectedRevision:flow.revision});
      expect(draft.suiteChoice.id).toBe(suiteId);
      return post("saved-flow-tests/approve",{draftId:draft.draftId,testName:name,
        approvedStepIds:draft.definition.steps.map((s:{id:string})=>s.id)});
    };
    const first = await approve("Before moving",groupA);
    await page.goto(base);
    await page.getByRole("button",{name:"Test Management",exact:true}).click();
    await page.locator("#edit-suite").selectOption(groupA);
    await page.getByText("Manage page groups",{exact:true}).click();
    await page.getByLabel("Move group to test suite",{exact:true}).selectOption(existing);
    await page.getByRole("button",{name:"Move group",exact:true}).click();
    await expect(page.locator("#suite-catalogue-status")).toHaveText("Page group moved to Books.");
    await close();
    server=await createReviewServer(root,browser);
    base=await listen();
    saved=await catalogue();
    expect(saved.groupAssignments).toEqual([{groupId:groupA,suiteId:existing},{groupId:groupB,suiteId:groupB}]);
    const second = await approve("After moving",existing);
    saved = await catalogue();
    const testsIn = (id:string) => saved.suites.find((s:{id:string})=>s.id===id).tests.map((t:{id:string})=>t.id);
    expect(testsIn(groupA)).toEqual([first.id]);
    expect(testsIn(existing)).toEqual([second.id]);
    const response=await request.post(base+"/api/transfer/export",{data:{selected:["suite:"+existing]}});
    expect(response.ok()).toBeTruthy();
    const bundle=await response.json();
    expect(bundle.entries.find((e:{kind:string})=>e.kind==="groups").data.groups.map((g:{id:string})=>g.id)).toEqual([groupA]);
    expect(bundle.entries.find((e:{kind:string})=>e.kind==="suites").data.groupAssignments).toEqual([{groupId:groupA,suiteId:existing}]);
    const fresh = await post("discovery-url-groups/save",{expectedRevision:2,name:"New group",pages:[{url:"https://other.example.test/"}]});
    const newGroup = fresh.groups.find((g:{name:string}) => g.name === "New group");
    const latest = await catalogue();
    expect(latest.groupAssignments).toContainEqual({groupId:newGroup.id,suiteId:newGroup.id});
    const foreign = await request.post(base+"/api/test-suites",{data:{action:"assignGroup",groupId:newGroup.id,suiteId:existing,expectedRevision:latest.revision}});
    expect(foreign.status()).toBe(400);
    expect((await catalogue()).revision).toBe(latest.revision);
  } finally {
    await close();
    await rm(root,{recursive:true,force:true});
  }
});

async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing server port");
  return "http://127.0.0.1:" + address.port;
}

async function closeServer(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

test("opening Discovery starts without a suite after navigation or reload", async ({page, browser, request}) => {
  const root = await mkdtemp(join(tmpdir(), "discovery-no-active-suite-"));
  const app = await createReviewServer(root, browser);
  const base = await listen(app);
  try {
    const url = base + "/books";
    const response = await request.post(base + "/api/discovery-url-groups/save", {
      data: {name: "Book shop", expectedRevision: 0, pages: [{url}]},
    });
    expect(response.ok()).toBe(true);
    const {savedGroupId} = await response.json();
    const suite = page.getByLabel("Active test suite", {exact: true});
    const group = page.locator("#element-group-select");
    const reviewPage = page.getByRole("button", {name: "Review " + url, exact: true});
    async function expectEmptyDiscovery() {
      await page.locator("#nav-discovery").click();
      await expect(group.locator("option")).toHaveCount(2);
      await expect(suite).toHaveValue("");
      await expect(group).toHaveValue("");
      await expect(reviewPage).toHaveCount(0);
      await expect(page.getByRole("button", {name: "Scan pages", exact: true})).toBeDisabled();
    }
    await page.goto(base);
    await page.locator("#nav-existing").click();
    await suite.selectOption(savedGroupId);
    await expectEmptyDiscovery();
    await group.selectOption(savedGroupId);
    await expect(suite).toHaveValue(savedGroupId);
    await reviewPage.click();
    await page.locator("#nav-existing").click();
    await expect(suite).toHaveValue(savedGroupId);
    await expectEmptyDiscovery();
    await suite.selectOption(savedGroupId);
    await expect(reviewPage).toBeVisible();
    await page.reload();
    await expectEmptyDiscovery();
  } finally {
    await closeServer(app);
    await rm(root, {recursive: true, force: true});
  }
});

test("suite pages keep scan progress, suggestions and selection with their suite", async ({page, browser, request}) => {
  const visits: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const fixture = createServer(async (req,res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    if (req.url === "/shop") {
      await gate;
      res.end('<a href="/basket">Basket</a><a href="/basket">View basket</a>' +
        '<a href="/shop">Home</a><a href="/secret?token=1">Session</a><a href="https://example.org">Other site</a>');
    } else res.end("<button>Continue</button>");
  });
  const root=await mkdtemp(join(tmpdir(),"suite-page-manager-"));
  const app=await createReviewServer(root,browser);
  const site=await listen(fixture), home=await listen(app);
  const listing=async () => (await request.post(home+"/api/discovery-url-groups/list",{data:{}})).json();
  try {
    await request.post(home+"/api/discovery-url-groups/save",{data:{name:"Other",pages:[{url:site+"/shop"}],expectedRevision:0}});
    await page.goto(home);
    await page.locator("#nav-discovery").click();
    await page.getByRole("button",{name:"New suite",exact:true}).click();
    await page.getByRole("dialog").getByLabel("Suite name",{exact:true}).fill("Shop");
    const first=page.getByLabel("Page 1 URL",{exact:true});
    await first.fill(site+"/shop");
    expect(visits).toEqual([]);
    await page.getByRole("button",{name:"Create suite",exact:true}).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    const suite=page.locator("#workspace-suite");
    const id=await suite.inputValue();
    expect(visits).toEqual([]);
    expect((await request.post(home+"/api/discovery-url-groups/queue",{data:{groupId:id,url:site+"/shop"}})).ok()).toBe(true);
    await page.reload();
    await page.locator("#nav-discovery").click();
    await suite.selectOption(id);
    const feedback=page.locator("#suite-scan-feedback");
    await expect(feedback).toContainText("Scanning");
    expect(id).toBeTruthy();
    const duplicate = await request.post(home+"/api/discovery-url-groups/queue",{data:{groupId:id,url:site+"/shop"}});
    expect(duplicate.ok()).toBe(true);
    await page.getByRole("button",{name:"Add page",exact:true}).click();
    await page.getByLabel("Page 1 URL",{exact:true}).fill(site+"/sale");
    await page.getByRole("button",{name:"Add to group",exact:true}).click();
    await page.getByRole("button",{name:"Review "+site+"/sale",exact:true}).click();
    await expect(page.locator("#element-group-page-state")).toContainText("Not scanned");
    const groups=await listing();
    const other=groups.groups.find((g:{name:string})=>g.name==="Other").id;
    await suite.selectOption(other);
    await expect(page.locator("#element-group-select")).toHaveValue(other);
    await expect(feedback).toHaveText("0 of 1 scanned");
    await page.reload();
    await page.locator("#nav-discovery").click();
    await suite.selectOption(id);
    await expect(feedback).toContainText("Scanning");
    release();
    await expect(feedback).toContainText("1 of 2 scanned");
    const suggestions=page.locator("#suite-suggestions");
    await suggestions.locator(":scope > summary").click();
    await expect(suggestions.getByRole("checkbox")).toHaveCount(1);
    await expect(suggestions).toContainText("/shop");
    await suggestions.getByRole("checkbox").check();
    await suggestions.getByRole("button",{name:"Add 1 page",exact:true}).click();
    await expect(page.locator("#element-group-results tr")).toHaveCount(3);
    await expect(suggestions).toBeHidden();
    const saved=(await listing()).groups.find((g:{id:string})=>g.id===id);
    expect(saved.pages.map((p:{startingPage?:false})=>p.startingPage!==false)).toEqual([true,false,false]);
    expect(visits).toEqual(["/shop"]);
    await page.locator("#show-manual-flows").click();
    await expect(page.locator("#gf-editor")).toBeHidden();
    await expect(page.locator("#workspace-suite")).toHaveValue(id);
    await page.locator("#nav-existing").click();
    await expect(page.locator("#edit-suite")).toHaveValue(id);
    await page.locator("#nav-run").click();
    await expect(page.locator("#suite-site")).toHaveValue(id);
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-site")).toHaveValue("current:"+id);
    await expect(page.locator("#history-metrics")).toContainText("0");
  } finally {
    release();
    await Promise.all([closeServer(app), closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("a named suite's first page survives a failed scan and retries without adding a second suite", async ({page,browser,request}) => {
  let visits=0;
  const fixture=createServer((req,res)=>{
    if(req.url!=="/entry"){res.writeHead(204).end();return;}
    if(++visits===1) res.writeHead(503).end("Unavailable");
    else res.end("<button>Continue</button>");
  });
  const root=await mkdtemp(join(tmpdir(),"suite-scan-retry-"));
  const app=await createReviewServer(root,browser);
  const origin=await listen(fixture),home=await listen(app);
  try {
    const result=await request.post(home+"/api/test-suites",{data:{action:"create",expectedRevision:0,name:"Checkout",origin}});
    const suite=(await result.json()).suites[0].id;
    await page.goto(home);
    await page.locator("#nav-discovery").click();
    await page.locator("#workspace-suite").selectOption(suite);
    await page.getByRole("button",{name:"Add first page"}).click();
    await page.getByLabel("Page 1 URL",{exact:true}).fill(origin+"/entry");
    await page.getByRole("dialog").getByRole("button",{name:"Add page",exact:true}).click();
    const feedback=page.locator("#suite-scan-feedback");
    await expect(feedback).toContainText("1 failed");
    await expect(page.locator("#element-group-page-state")).toContainText("HTTP error");
    expect(visits).toBe(1);
    await page.getByRole("button",{name:"Retry scan"}).click();
    await expect(feedback).toContainText("1 of 1 scanned");
    expect(visits).toBe(2);
    const catalogue=await (await request.get(home+"/api/test-suites")).json();
    expect(catalogue.suites).toHaveLength(1);
    expect(catalogue.groupAssignments[0].suiteId).toBe(suite);
  } finally {
    await Promise.all([closeServer(app), closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("a confirmed step rescan offers a newly revealed link in the originating suite", async ({page,browser,request}) => {
  let destinationVisits = 0;
  const fixture = createServer((req,res) => {
    if (req.url === "/details") destinationVisits++;
    res.setHeader("Content-Type","text/html");
    res.end('<button id="reveal" onclick="document.querySelector(\'a\').hidden=false">Show details</button><a hidden href="/details">Details</a>');
  });
  const root = await mkdtemp(join(tmpdir(),"suite-step-links-"));
  const app = await createReviewServer(root,browser);
  const site = await listen(fixture), url=site+"/", home=await listen(app);
  async function post(route:string,data:object) {
    const response=await request.post(home+"/api/"+route,{data});
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  try {
    const group = (await post("discovery-url-groups/save",{name:"Detail shop",expectedRevision:0,pages:[{url}]})).groups[0];
    const scan=await post("discovery-elements/scan",{url});
    const button=scan.elements.find((e:{type:string})=>e.type==="button");
    const saved=await post("discovery-elements/save",{url,scanId:scan.scanId,expectedRevision:0,selected:[{id:button.id,name:"Show details"}]});
    await post("manual-discovery-flows/save",{url,name:"Reveal details",expectedRevision:0,steps:[
      {id:crypto.randomUUID(),elementId:saved.elements[0].id,action:"click"}
    ]});
    await page.goto(home);
    await page.locator("#nav-discovery").click();
    await page.locator("#workspace-suite").selectOption(group.id);
    await expect(page.locator("#element-group-select")).toHaveValue(group.id);
    await page.locator("#show-manual-flows").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(url);
    await page.getByRole("button",{name:"Create/Edit Flows",exact:true}).click();
    await page.getByLabel("Saved flow",{exact:true}).selectOption({label:"Reveal details"});
    await page.getByRole("button",{name:"Rescan after all steps",exact:true}).click();
    await page.getByRole("button",{name:"Run and scan",exact:true}).click();
    await page.locator("#step-link-review").click();
    await expect(page.locator("#suite-suggestions-list")).toContainText("Home · after step 1");
    await page.locator("#suite-suggestions-list input[type=checkbox]").check();
    await page.locator("#suite-suggestions-add").click();
    await expect(page.locator("#element-group-results tr")).toHaveCount(2);
    expect(destinationVisits).toBe(0);
  } finally {
    await Promise.all([closeServer(app), closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("identically named suites on two websites retain their groups and can add six suggested pages", async ({page,browser,request}) => {
  const visits: string[] = [];
  const firstSite = createServer((_req,res) => res.end("<button>Continue</button>"));
  const secondSite = createServer((req,res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    res.setHeader("Content-Type","text/html");
    res.end(req.url === "/" ? Array.from({length:6},(_,i) => '<a href="/p'+(i+1)+'">Page '+(i+1)+'</a>').join("") : "<button>Continue</button>");
  });
  const root = await mkdtemp(join(tmpdir(),"suite-origin-coverage-"));
  const app = await createReviewServer(root,browser);
  const first = await listen(firstSite), second = await listen(secondSite), base = await listen(app);
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  async function newSuite(origin:string, discover=true) {
    await button("New suite").click();
    const editor = page.getByRole("dialog");
    await editor.getByLabel("Suite name",{exact:true}).fill("Checkout");
    await editor.getByLabel("Page 1 URL",{exact:true}).fill(origin+"/");
    if (discover) {
      await button("Find linked pages").click();
      await expect(editor.locator("#draft-scan-status")).toContainText(/suggested pages|No eligible/);
    }
    await button("Create suite").click();
  }
  try {
    await page.goto(base);
    await button("Discovery").click();
    await newSuite(first);
    await expect(page.locator("#suite-scan-feedback")).toContainText("1 of 1 scanned");
    const firstId = await page.locator("#workspace-suite").inputValue();
    await newSuite(second);
    await expect(page.locator("#suite-suggestions-title")).toContainText("Suggested pages (6)");
    const secondId = await page.locator("#workspace-suite").inputValue();
    expect(secondId).not.toBe(firstId);
    await newSuite(second,false);
    await expect(page.locator("#element-group-editor-error")).toContainText("already exists for this website");
    await page.getByRole("dialog").getByRole("button",{name:"Cancel",exact:true}).click();
    const suggestions = page.locator("#suite-suggestions");
    await suggestions.locator(":scope > summary").click();
    for (const checkbox of await suggestions.getByRole("checkbox").all()) await checkbox.check();
    await button("Add 6 pages").click();
    await expect(page.locator("#element-group-results tr")).toHaveCount(7);
    expect(visits).toEqual(["/"]);
    await button("Scan pages").click();
    const picker = page.getByRole("dialog",{name:"Choose pages to scan"});
    for (let i=1;i<=5;i++) await picker.getByRole("checkbox",{name:"Page "+i+" · "+second+"/p"+i,exact:true}).check();
    await expect(picker.getByRole("checkbox",{name:"Page 6 · "+second+"/p6",exact:true})).toBeDisabled();
    await button("Scan selected pages").click();
    await expect(page.locator("#suite-scan-feedback")).toContainText("6 of 7 scanned");
    expect(visits).toEqual(["/","/p1","/p2","/p3","/p4","/p5"]);
    await button("Review Page 6 · "+second+"/p6").click();
    await button("Scan selected URL").click();
    await expect(page.getByLabel("Select button1",{exact:true})).toBeEnabled();
    expect(visits.at(-1)).toBe("/p6");
    const importedRoot = await mkdtemp(join(tmpdir(),"suite-origin-import-"));
    const imported = await createReviewServer(importedRoot,browser);
    try {
      const target = await listen(imported);
      for (const suiteId of [firstId,secondId]) {
        const outgoing = await request.post(base+"/api/transfer/export",{data:{selected:["suite:"+suiteId]}});
        expect(outgoing.ok()).toBe(true);
        const result = await request.post(target+"/api/transfer/import",{data:await outgoing.json()});
        expect(result.ok(), await result.text()).toBe(true);
      }
      const catalogue = await (await request.post(target+"/api/discovery-url-groups/list",{data:{}})).json();
      expect(catalogue.groups.map((g:{name:string}) => g.name)).toEqual(["Checkout","Checkout"]);
      expect(catalogue.groups.find((g:{id:string}) => g.id===secondId).pages).toHaveLength(7);
    } finally {
      await closeServer(imported);
      await rm(importedRoot,{recursive:true,force:true});
    }
    await button("Manage pages").click();
    await expect(page.locator("#element-group-guidance")).toContainText("Test Management");
    await page.getByRole("dialog").getByLabel("Group name",{exact:true}).fill("Second site pages");
    await button("Save page group").click();
    await expect(page.locator("#element-group-select option:checked")).toHaveText("Second site pages");
    await expect(page.locator("#workspace-suite option:checked")).toContainText("Checkout");
    const state=await (await request.post(base+"/api/discovery-url-groups/list",{data:{}})).json();
    expect(state.groups.find((g:{id:string})=>g.id===firstId)).toMatchObject({name:"Checkout",pages:[{url:first+"/"}]});
    expect(state.groups.find((g:{id:string})=>g.id===secondId).pages).toHaveLength(7);
  } finally {
    await Promise.all([closeServer(app),closeServer(firstSite),closeServer(secondSite)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("a draft discovers 73 pages, retains filtered selections and reuses the first scan on create", async ({page,browser,request}) => {
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const visits: string[] = [];
  const fixture = createServer(async (req,res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    await gate;
    res.setHeader("Content-Type","text/html");
    res.end(Array.from({length:73}, (_,i) => '<a href="/p'+i+'">Destination '+i+'</a>').join(" ")
      + '<a href="/p0">Duplicate</a><a href="/">Home</a><a href="https://example.org">External</a>');
  });
  const root = await mkdtemp(join(tmpdir(),"suite-draft-discovery-"));
  const app = await createReviewServer(root,browser);
  const origin = await listen(fixture), base = await listen(app);
  const editor = page.getByRole("dialog");
  const list = editor.locator("#draft-results");
  const catalogue = async () => (await request.post(base+"/api/discovery-url-groups/list",{data:{}})).json();
  try {
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    await page.getByRole("button",{name:"New suite",exact:true}).click();
    await editor.getByLabel("Suite name",{exact:true}).fill("Browse destinations");
    await editor.getByLabel("Page 1 URL",{exact:true}).fill(origin+"/");
    expect(visits).toEqual([]);
    await editor.getByRole("button",{name:"Find linked pages"}).click();
    await expect(editor.locator("#draft-scan-status")).toContainText("Scanning Page 1");
    await expect(editor.getByRole("button",{name:"Create suite"})).toBeDisabled();
    await editor.getByRole("button",{name:"Add URL",exact:true}).click();
    await editor.getByLabel("Page 2 URL",{exact:true}).fill(origin+"/manual");
    expect((await catalogue()).groups).toHaveLength(0);
    release();
    await expect(editor.locator("#draft-scan-status")).toContainText("73 suggested pages");
    await expect(list.getByRole("checkbox")).toHaveCount(10);
    const search = list.getByRole("searchbox");
    await list.getByRole("checkbox").first().check();
    await list.getByRole("button",{name:"Next suggestions"}).click();
    await expect(list).toContainText("11–20 of 73");
    await expect(list).toContainText("1 selected");
    await search.fill("destination 72");
    await list.getByRole("checkbox").check();
    await search.fill("no match");
    await expect(list).toContainText("No matching pages");
    await expect(list).toContainText("2 selected");
    await list.getByRole("button",{name:"Add 2 pages",exact:true}).click();
    await expect(editor.getByLabel("Page 4 URL",{exact:true})).toBeVisible();
    await expect(editor.getByLabel("Starting page",{exact:true}).first()).toBeChecked();
    for (const entry of (await editor.getByLabel("Starting page",{exact:true}).all()).slice(1)) await expect(entry).not.toBeChecked();
    await search.fill("destination 68");
    await list.getByRole("checkbox").check();
    await editor.getByRole("button",{name:"Create suite"}).click();
    await expect(editor).toBeHidden();
    await expect(page.locator("#element-group-results tr")).toHaveCount(5);
    const [group] = (await catalogue()).groups;
    expect(group.pages[0]).toMatchObject({url:origin+"/",foundCount:expect.any(Number)});
    expect(group.pages.slice(1).map((p:{url:string}) => p.url)).toEqual([origin+"/manual",origin+"/p0",origin+"/p72",origin+"/p68"]);
    expect(visits).toEqual(["/"]);
  } finally {
    release();
    await Promise.all([closeServer(app),closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("changing the first URL discards a pending scan and a failed draft scan can be retried", async ({page,browser,request}) => {
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  let attempts = 0;
  const fixture = createServer(async (req,res) => {
    if (req.url === "/empty") { res.end("<h1>Information</h1>"); return; }
    if (req.url === "/old") { await gate; res.end('<a href="/stale">Stale</a>'); return; }
    if (req.url === "/new") {
      if (++attempts === 1) res.writeHead(503).end("Unavailable");
      else res.end('<a href="/fresh">Fresh</a>');
      return;
    }
    res.writeHead(204).end();
  });
  const root = await mkdtemp(join(tmpdir(),"suite-draft-retry-"));
  const app = await createReviewServer(root,browser);
  const origin = await listen(fixture), base = await listen(app);
  const editor = page.getByRole("dialog");
  try {
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    await page.getByRole("button",{name:"New suite",exact:true}).click();
    const address = editor.getByLabel("Page 1 URL");
    const discover = editor.getByRole("button",{name:"Find linked pages"});
    await address.fill(origin+"/old");
    const sent = page.waitForRequest(r => r.url().endsWith("/scanDraft"));
    const old = page.waitForResponse(r => r.url().endsWith("/scanDraft"));
    await discover.click();
    await sent;
    await address.fill(origin+"/new");
    release();
    await old;
    await expect(editor.locator("#draft-results")).toBeHidden();
    await discover.click();
    await expect(editor.locator("#draft-scan-status")).toContainText("Retry or enter pages manually");
    await expect(editor.getByRole("button",{name:"Create suite"})).toBeEnabled();
    await discover.click();
    await expect(editor.locator("#draft-results").getByRole("checkbox",{name:/Fresh/})).toBeVisible();
    await expect(editor).not.toContainText("Stale");
    await editor.getByRole("button",{name:"Cancel",exact:true}).click();
    const catalogue = await (await request.post(base+"/api/discovery-url-groups/list",{data:{}})).json();
    expect(catalogue.groups).toEqual([]);
    await page.getByRole("button",{name:"New suite",exact:true}).click();
    await editor.getByLabel("Suite name").fill("Information");
    await address.fill(origin+"/empty");
    await discover.click();
    await expect(editor.locator("#draft-scan-status")).toContainText("No eligible linked pages");
    await editor.getByRole("button",{name:"Create suite"}).click();
    await expect(editor).toBeHidden();
    const saved = await (await request.post(base+"/api/discovery-url-groups/list",{data:{}})).json();
    expect(saved.groups[0].pages[0]).toMatchObject({url:origin+"/empty",foundCount:0});
  } finally {
    release();
    await Promise.all([closeServer(app),closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("suite and suggestion tables page independently and retain source-aware selections", async ({page,browser,request}) => {
  const visits:string[] = [];
  const fixture = createServer((req,res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
    visits.push(req.url!);
    const links = req.url === "/s0" ? Array.from({length:21},(_,i)=>i) : [0,21];
    res.end(links.map(i=>'<a href="/category/c'+i+'">Category '+i+'</a>').join(" "));
  });
  const root = await mkdtemp(join(tmpdir(),"suite-tables-"));
  const app = await createReviewServer(root,browser);
  const origin=await listen(fixture), base=await listen(app);
  try {
    const pages = Array.from({length:12},(_,i)=>({url:origin+"/s"+i,label:"Source "+i,...(i > 0 && {startingPage:false})}));
    const post = async (action:string,data:object) => {
      const result=await request.post(base+"/api/discovery-url-groups/"+action,{data});
      expect(result.ok(),await result.text()).toBe(true);
      return result.json();
    };
    const group=(await post("save",{name:"Catalogue",pages,expectedRevision:0})).savedGroupId;
    for(const {url} of pages.slice(0,2)) await post("scan",{groupId:group,url});
    await page.goto(base);
    await page.locator("#nav-discovery").click();
    await page.locator("#element-group-select").selectOption(group);
    const rows=page.locator("#element-group-results tr");
    await expect(rows).toHaveCount(10);
    await rows.first().getByRole("button").click();
    const picker = page.locator("#review-page-picker");
    await picker.locator("summary").click();
    await picker.getByRole("searchbox").fill("Source 11");
    await picker.getByRole("button",{name:/Source 11/}).click();
    await expect(page.locator("#element-group-page-url")).toHaveText(pages[11].url);
    await expect(page.locator("#element-group-page-state")).toContainText("Not scanned");
    await picker.locator("summary").click();
    await picker.getByRole("searchbox").fill("Source 0");
    await picker.getByRole("button",{name:/Source 0/}).click();
    await expect(page.locator("#element-group-page-url")).toHaveText(pages[0].url);
    expect(visits).toEqual(["/s0","/s1"]);
    await page.locator("#suite-page-next").click();
    await expect(rows).toHaveCount(2);
    await expect(page.locator("#element-group-page-url")).toHaveText(pages[0].url);
    await page.getByRole("searchbox",{name:"Search suite pages"}).fill("/s5");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Source 5");
    await expect(page.locator("#suite-scan-feedback")).toHaveText("2 of 12 scanned");
    const panel=page.locator("#suite-suggestions");
    await panel.locator("summary").first().click();
    await expect(panel.locator("#suite-suggestions-title")).toContainText("(22)");
    const results=panel.getByRole("table",{name:"Suggested pages"});
    await expect(results.getByRole("checkbox")).toHaveCount(10);
    const first=results.getByRole("row").filter({has:page.getByRole("checkbox",{name:"Category 0",exact:true})});
    await first.getByText("Source 0 +1").click();
    await expect(first.getByText("Source 1",{exact:true})).toBeVisible();
    await first.getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Next suggestions"}).click();
    await expect(panel).toContainText("11–20 of 22");
    await panel.getByRole("combobox").selectOption(pages[1].url);
    await expect(results.getByRole("checkbox")).toHaveCount(2);
    await expect(results.getByRole("checkbox",{name:"Category 0",exact:true})).toBeChecked();
    await results.getByRole("checkbox",{name:"Category 21",exact:true}).check();
    await panel.getByRole("searchbox").fill("missing");
    await expect(panel).toContainText("No matching pages");
    await panel.getByRole("button",{name:"Add 2 pages",exact:true}).click();
    await expect(panel.locator("#suite-suggestions-title")).toContainText("(20)");
    await expect(page.locator("#suite-scan-feedback")).toHaveText("2 of 14 scanned");
    await page.getByRole("button",{name:"Add page",exact:true}).click();
    const editor=page.getByRole("dialog");
    await editor.getByLabel("Page 1 URL").fill(origin+"/manual");
    await editor.getByRole("button",{name:"Add to group"}).click();
    await expect(page.locator("#element-group-page-url")).toHaveText(origin+"/manual");
    await expect(page.locator("#suite-page-range")).toHaveText("11–15 of 15");
    await expect(rows.getByRole("button",{name:"Review "+origin+"/manual"})).toHaveAttribute("aria-current","page");
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(visits).toEqual(["/s0","/s1"]);
  } finally {
    await Promise.all([closeServer(app),closeServer(fixture)]);
    await rm(root,{recursive:true,force:true});
  }
});

test("empty workspace composes three subsets in Flows, extracts a range and runs its approved revision", async ({page,browser}) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(),"unified-flow-"));
  let visits = 0;
  const fixture = createServer((_req,res) => {
    visits++;
    res.setHeader("Content-Type","text/html");
    res.end("<h1>Inventory</h1><p>Parcel ready</p><p>Warehouse open</p>");
  });
  const site = await listen(fixture) + "/stock";
  let server = await createReviewServer(root,browser);
  let app = await listen(server);
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  const gf = (id:string) => page.locator("#gf-"+id);
  const rows = gf("steps").locator(":scope > li");
  const step = async (value:string) => {
    await gf("step-editor").locator("summary").click();
    await gf("element").selectOption("find-text");
    await gf("value").fill(value);
    await gf("add-step").click();
  };
  const save = async () => {
    const response = page.waitForResponse(r => r.url().endsWith("/components/change"));
    await gf("save").click();
    expect((await response).ok()).toBe(true);
    await expect(gf("status")).toContainText("Flow saved.");
  };
  try {
    await page.goto(app);
    await button("Discovery").click();
    await button("New suite").click();
    await page.getByRole("dialog").getByLabel("Suite name",{exact:true}).fill("Warehouse");
    await page.getByLabel("Page 1 URL",{exact:true}).fill(site);
    await button("Create suite").click();
    await expect(page.getByRole("dialog")).toBeHidden();
    const suite = await page.locator("#workspace-suite").inputValue();
    await button("Flows").click();
    await button("Saved suite flows").click();
    const ids = [];
    for (const text of ["Inventory","Parcel ready","Warehouse open"]) {
      await gf("new").click();
      await gf("name").fill(text);
      await step(text);
      await save();
      ids.push(await gf("flow").inputValue());
    }
    await gf("close").click();
    await page.getByLabel("Flow page URL",{exact:true}).fill(site);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Stock review");
    await button("Add Flow").click();
    await gf("source").selectOption(ids[0]);
    await step("Inventory");
    for (const id of ids.slice(1)) {
      await button("Add Flow").click();
      await gf("source").selectOption(id);
    }
    await expect(rows).toHaveCount(4);
    const subset = (i:number) => rows.nth(i).locator(":scope > details");
    await subset(0).locator("summary").first().click();
    await subset(2).locator("summary").first().click();
    await expect(subset(0)).toHaveAttribute("open","");
    await expect(subset(2)).toHaveAttribute("open","");
    await subset(0).locator("summary").first().click();
    await expect(subset(2)).toHaveAttribute("open","");
    await rows.nth(3).getByRole("button",{name:"Move up"}).click();
    await expect(rows.nth(2)).toContainText("Warehouse open");
    await page.getByLabel("Select step 1",{exact:true}).check();
    await page.getByLabel("Select step 3",{exact:true}).check();
    await button("Save as Flow").click();
    await expect(gf("status")).toContainText("consecutive");
    await page.getByLabel("Select step 3",{exact:true}).uncheck();
    await page.getByLabel("Select step 2",{exact:true}).check();
    page.once("dialog",d=>d.accept("Inventory pair"));
    await button("Save as Flow").click();
    await expect(gf("status")).toContainText("Saved subset: Inventory pair");
    await expect(rows).toHaveCount(4);
    await page.getByLabel("Select step 1",{exact:true}).check();
    await page.getByLabel("Select step 2",{exact:true}).check();
    await gf("replace").check();
    page.once("dialog",d=>d.accept("Inventory pair replacement"));
    await button("Save as Flow").click();
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText("2 steps");
    await save();
    await page.setViewportSize({width:390,height:844});
    await expect(gf("editor")).toBeVisible();
    expect(await gf("editor").evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.setViewportSize({width:1280,height:900});
    await gf("editor").screenshot({path:test.info().outputPath("unified-subsets.png")});
    await closeServer(server);
    server = await createReviewServer(root,browser);
    app = await listen(server);
    await page.goto(app);
    await button("Discovery").click();
    await page.locator("#workspace-suite").selectOption(suite);
    await button("Flows").click();
    await button("Saved suite flows").click();
    await gf("flow").selectOption({label:"Stock review"});
    await expect(rows).toHaveCount(3);
    const before = visits;
    const [verification] = await Promise.all([page.waitForResponse(r => r.url().endsWith("/components/verify")),gf("verify").click()]);
    const verdict = await verification.json();
    expect(verdict.steps.map((s:{status:string}) => s.status)).toEqual(["passed","passed","passed","passed"]);
    await expect(gf("status")).toContainText("Verification passed");
    expect(visits).toBeGreaterThan(before);
    await gf("review").click();
    await button("Approve all steps").click();
    await button("Save Test").click();
    await expect(page.getByText("Approved test saved",{exact:true})).toBeVisible();
    await page.goto(app);
    await button("Run Tests").click();
    await page.locator("#suite-site").selectOption(suite);
    await button("Select first 10").click();
    const beforeRun = visits;
    await button("Run selected suite").click();
    await expect(page.locator("#suite-results [data-status=passed]")).toHaveCount(1);
    await expect(page.locator("#suite-results")).toContainText("Stock review");
    expect(visits).toBeGreaterThan(beforeRun);
  } finally {
    await closeServer(server);
    await closeServer(fixture);
    await rm(root,{recursive:true,force:true});
  }
});
