import { expect, test, type Locator } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";
import type { MetadataV1 } from "../src/text-field-metadata.js";
import { builderCommand } from "./graphical-controls.js";
import { button, listen } from "./visual-fixture.js";

const seed = "c".repeat(32);
const values = ["Alpha","Beta","Gamma","Delta","Omega"];
const buttonIn = (scope:Locator,name:string) => scope.getByRole("button",{name,exact:true});
async function close(server:Server) {
  server.closeAllConnections();
  await new Promise<void>(done => server.close(() => done()));
}

test("R-01 and IA-01/02/05 · both editors, explicit edited selection, pinned replay and cancellation", async ({page,browser,request},info) => {
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(),"ia-field-"));
  const hits:string[] = [];
  let pageVisits = 0;
  let holdBeta = true;
  let nativeMax = 6;
  const fixture = createServer((req,res) => {
    const url = new URL(req.url!,"http://127.0.0.1");
    if (url.pathname === "/input-log") {
      hits.push(url.searchParams.get("value")!);
      res.writeHead(204).end();
      return;
    }
    if (url.pathname !== "/") { res.writeHead(404).end(); return; }
    pageVisits++;
    res.setHeader("Content-Type","text/html; charset=utf-8");
    res.end(`<!doctype html><title>Field fixture</title><main>
      <label>Project label <input id="project-label" required minlength="2" maxlength="${nativeMax}"></label>
      <label>Pattern sample <input id="pattern-sample" pattern="ABC"></label>
      <label>Optional notes <textarea id="optional-notes"></textarea></label>
      <p id="application-status">Waiting</p>
      <script>
      document.querySelector("#project-label").addEventListener("input", event => {
        const value = event.currentTarget.value;
        fetch("/input-log?value=" + encodeURIComponent(value));
        if (value === "Beta" && ${holdBeta}) return;
        document.querySelector("#application-status").textContent = "Accepted";
      });
      </script></main>`);
  });
  let metadataMax = 8;
  const provider:NonNullable<Parameters<typeof createReviewServer>[5]>["textFieldMetadata"] = ({field}) => {
    const record:MetadataV1 = {
      version:1,source:"reusable",confirmed:true,unit:"utf16",field,
      facts:{max:metadataMax,preferredPreset:"Boundary"},
    };
    return [record];
  };
  const home = await listen(fixture)+"/";
  let server = await createReviewServer(root,browser,undefined,undefined,false,{textFieldMetadata:provider});
  let app = await listen(server);
  const api = (name:string,data:unknown) => request.post(app+"/api/"+name,{data,headers:{Origin:app,"X-TestLattice":"workspace"}});
  const get = async (name:string) => (await request.get(app+"/api/"+name)).json();
  async function generator(operation:string,body:Record<string,unknown>) {
    const response = await api("generators",{operation,...body});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  const builder = page.locator("#visual-builder");
  const command = (name:string) => builderCommand(builder,name);
  const field = (name:string) => builder.getByLabel(name,{exact:true});
  const quick = page.getByRole("dialog",{name:"Generate test values"});
  const quickField = (name:string) => quick.getByLabel(name,{exact:true});
  async function quickOperation(name:string,operation:string) {
    const pending = page.waitForResponse(response => response.url().endsWith("/api/generators") &&
      response.request().method() === "POST" && response.request().postDataJSON().operation === operation);
    await buttonIn(quick,name).click();
    const response = await pending;
    expect(response.ok(),await response.text()).toBeTruthy();
    if (name !== "Use values") await expect(quick).not.toHaveAttribute("aria-busy","true");
    return response.json();
  }
  async function enterQuick(scope:Locator) {
    const prefill = page.waitForResponse(response => response.url().endsWith("/api/generators") &&
      response.request().postDataJSON().operation === "quick-context");
    await buttonIn(scope,"Generate test values").click();
    expect((await prefill).ok()).toBeTruthy();
    await expect(quickField("Maximum UTF-16 units")).toHaveValue("8");
    await quick.getByText("Advanced",{exact:true}).click();
    await quickField("Seed").fill(seed);
    return quickOperation("Preview","preview");
  }
  const triple = ({cases}:{cases:Array<{tags:string[];facts:{units:number}}>}) =>
    ["at-max","below-max","above-max"].map(tag => cases.find(row => row.tags.includes(tag))?.facts.units);
  try {
    await page.setViewportSize({width:1600,height:1100});
    await page.goto(app);
    await button(page,"Discovery").click();
    await button(page,"New suite").click();
    await page.getByRole("dialog").getByRole("textbox",{name:"Suite name"}).fill("Reviewed field");
    await page.getByLabel("Page 1 URL",{exact:true}).fill(home);
    await button(page,"Create suite").click();
    await button(page,"Scan a single page").click();
    await page.getByLabel("Page URL",{exact:true}).fill(home);
    await button(page,"Scan page").click();
    for (const caption of ["Project label","Pattern sample","Optional notes"]) {
      const row = page.getByRole("region",{name:"Found elements"}).getByRole("row").filter({hasText:caption});
      await buttonIn(row,"Use suggested name").click();
      await row.getByRole("checkbox").check();
    }
    const savedElements = page.waitForResponse(r => r.url().endsWith("/discovery-elements/save"));
    await button(page,"Save selected elements").click();
    expect((await savedElements).ok()).toBeTruthy();
    const suiteId = await page.locator("#workspace-suite").inputValue();
    const catalogue = await get("test-suites/targets?"+new URLSearchParams({suiteId,url:home}));
    const facts = Object.fromEntries(catalogue.elements.map((item:{name:string;textFieldFacts:unknown}) => [item.name,item.textFieldFacts]));
    expect(facts["Project label"]).toMatchObject({required:true,min:2,max:6,kind:"text"});
    expect(facts["Pattern sample"]).toMatchObject({required:false,pattern:"ABC"});
    expect(facts["Optional notes"]).toMatchObject({required:false,kind:"textarea"});
    expect(facts["Optional notes"]).not.toHaveProperty("max");
    expect(facts["Optional notes"]).not.toHaveProperty("min");

    await button(page,"Visual Test Builder (Experimental)").click();
    await command("New Test");
    await field("Test name").fill("Dataset fixture");
    await command("Create test");
    await command("Add action");
    await field("Saved element").selectOption({label:"Project label (Text field)"});
    await field("Interaction").selectOption("fill");
    await field("Input value").fill("Manual");
    await command("Add verification");
    await builder.getByText("Advanced options",{exact:true}).click();
    await field("Assertion").selectOption("assert-text");
    await field("Target by").selectOption("id");
    await field("Target value").fill("application-status");
    await field("Matching").selectOption("exact");
    await field("Scope").selectOption("target");
    await field("Expected text").fill("Accepted");

    await builder.locator('.vb-node[data-id="item-1"]').click();
    const visualPreview = await enterQuick(builder);
    expect(triple(visualPreview)).toEqual([8,7,9]);
    await expect(quick).toContainText("maximum 6");
    await expect(quick).toContainText("8 · Confirmed reusable fact");
    await expect(quick).toContainText("Sources differ for max");
    await quickField("Dataset name").fill("Inherited field");
    const named = await quickOperation("Save to Generators","quick-save");
    expect(named.provenance.resolution.selected).toEqual({required:"dom",min:"dom",max:"reusable",pattern:"unknown",preset:"reusable"});
    expect(named.provenance.overrides).not.toHaveProperty("max");
    await buttonIn(quick,"Close").click();

    await command("Standard editor");
    const standard = page.locator("#vb-standard-view");
    const standardPreview = await enterQuick(standard);
    expect(standardPreview.hash).toBe(visualPreview.hash);
    let releasePreview!:()=>void;
    let reachedPreview!:()=>void;
    const release = new Promise<void>(done => { releasePreview = done; });
    const reached = new Promise<void>(done => { reachedPreview = done; });
    await page.route("**/api/generators",async route => {
      if (route.request().postDataJSON().operation !== "preview") return route.continue();
      const response = await route.fetch();
      reachedPreview();
      await release;
      await route.fulfill({response});
    });
    try {
      await buttonIn(quick,"Preview").click();
      await reached;
      await quickField("Maximum UTF-16 units").fill("9");
    } finally {
      releasePreview();
    }
    await expect(quick).not.toHaveAttribute("aria-busy","true");
    await expect(quick.getByRole("table")).toHaveCount(0);
    await page.unroute("**/api/generators");
    // Explicitly choosing the DOM value still counts as an override.
    await quickField("Maximum UTF-16 units").fill("6");
    const equalDom = await quickOperation("Preview","preview");
    expect(triple(equalDom)).toEqual([6,5,7]);
    expect(equalDom.resolution.selected.max).toBe("override");
    await quickField("Maximum UTF-16 units").fill("");
    const cleared = await quickOperation("Preview","preview");
    expect(cleared.config).not.toHaveProperty("max");
    expect(cleared.resolution.selected.max).toBe("override");
    await quickOperation("Reset inherited settings","quick-context");
    await expect(quickField("Maximum UTF-16 units")).toHaveValue("8");
    const restored = await quickOperation("Preview","preview");
    expect(restored.hash).toBe(visualPreview.hash);
    await quick.getByRole("row").nth(2).getByRole("checkbox").check();
    const privateData = await quickOperation("Use values","quick-save");
    expect(privateData.provenance.resolution).toEqual(named.provenance.resolution);
    expect(privateData.name).toBeUndefined();
    const persisted = JSON.parse(await readFile(join(root,"datasets",privateData.datasetId,"1.json"),"utf8"));
    expect(persisted.contentHash).toBe(privateData.contentHash);
    expect(persisted.provenance).toEqual(privateData.provenance);
    await buttonIn(standard,"Graphical builder").click();

    const target = catalogue.elements.find((item:{name:string}) => item.name === "Project label");
    const context = {suiteId,field:{
      pageUrl:home,elementId:target.id,fingerprint:target.targetIdentity,revision:String(catalogue.elementRevision),kind:"text",
    },overrides:{preset:"Custom"}};
    const config = {seed,count:5,literals:[...values.slice(0,-1),"Sigma"]};
    const prepared = await generator("preview",{quick:context,config});
    const dataset = await generator("quick-save",{quick:context,config,selection:{name:"Five inputs",digest:prepared.digest}});
    expect(dataset.provenance.resolution.selected.max).toBe("reusable");
    const reuse = await generator("quick-save",{quick:context,config,selection:{digest:prepared.digest,saved:{
      id:dataset.datasetId,revision:dataset.revision,hash:dataset.contentHash,
    }}});
    expect(reuse.contentHash).toBe(dataset.contentHash);
    const datasetRows = (revision:{rows:Array<{rowId:string;caseId?:string;value:string}>}) =>
      revision.rows.map(({rowId,caseId,value}) => ({rowId,caseId,value}));
    const edit = await generator("save",{dataset:{
      datasetId:dataset.datasetId,baseRevision:dataset.revision,
      rows:datasetRows(dataset).map(row => row.value === "Sigma" ? {...row,value:"Omega"} : row),
    }});
    const refused = await api("generators",{operation:"quick-save",quick:context,config,selection:{
      digest:prepared.digest,saved:{id:edit.datasetId,revision:edit.revision,hash:edit.contentHash},
    }});
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error).toMatch(/fresh preview.*Saved dataset/i);
    await builder.locator('.vb-node[data-id="item-1"]').click();
    await buttonIn(builder,"Saved dataset").click();
    const picker = page.getByRole("dialog",{name:"Select saved dataset values"});
    await picker.getByLabel("Saved dataset",{exact:true}).selectOption(dataset.datasetId);
    await expect(picker.getByLabel("Dataset revision",{exact:true})).toHaveValue(String(edit.revision));
    for (const value of values) await picker.getByRole("row").filter({hasText:JSON.stringify(value)}).getByRole("checkbox").check();
    await buttonIn(picker,"Use values").click();
    const validate = page.waitForResponse(r => r.url().endsWith("/visual-drafts/validate"));
    await command("Validate");
    const validated = await validate;
    expect(validated.ok(),await validated.text()).toBeTruthy();
    page.once("dialog",dialog => dialog.accept());
    const approve = page.waitForResponse(r => r.url().endsWith("/visual-drafts/approve"));
    await command("Approve");
    const approved = await approve;
    expect(approved.ok(),await approved.text()).toBeTruthy();
    const {record} = await approved.json();
    const newer = await generator("save",{dataset:{
      datasetId:edit.datasetId,baseRevision:edit.revision,
      rows:datasetRows(edit).map(row => row.value === "Alpha" ? {...row,value:"Other"} : row),
    }});
    expect(newer.revision).toBe(3);

    await command("Run approved v1");
    const runDialog = page.getByRole("dialog",{name:"Run approved revision"});
    const started = page.waitForResponse(r => r.url().endsWith("/api/run") && r.request().method() === "POST");
    await buttonIn(runDialog,"Run this revision").click();
    const runResponse = await started;
    expect(runResponse.status(),await runResponse.text()).toBe(202);
    const {id} = await runResponse.json();
    try {
      await expect.poll(async () => {
        const job = await get("runs/"+id);
        return job.state === "running" ? [...hits] : {state:job.state,report:job.report};
      },{timeout:20000}).toEqual(values.slice(0,2));
    } catch (error) {
      await info.attach("execution-diagnostic",{contentType:"application/json",
        body:JSON.stringify({pageVisits,hits,job:await get("runs/"+id)},null,2)});
      throw error;
    }
    const cancelled = page.waitForResponse(r => r.url().endsWith("/api/run/cancel"));
    await buttonIn(runDialog,"Cancel run").click();
    expect((await cancelled).status()).toBe(202);
    await expect.poll(async () => (await get("runs/"+id)).state,{timeout:20000}).toBe("finished");
    const interrupted = (await get("runs/"+id)).report;
    expect(interrupted.status).toBe("cancelled");
    expect(interrupted.iterationGroup.rows.map((row:{verdict:string}) => row.verdict)).toEqual(["passed","cancelled","skipped","skipped","skipped"]);
    expect(hits).toEqual(values.slice(0,2));
    expect((await api("run/cancel",{id})).status()).toBe(409);
    await close(server);
    holdBeta = false;
    metadataMax = 9;
    server = await createReviewServer(root,browser,undefined,undefined,false,{textFieldMetadata:provider});
    app = await listen(server);
    expect((await get("runs/"+id)).report).toEqual(interrupted);
    const runApproved = async () => {
      const result = await api("run",{id:record.fileId,approvedRevision:record.fileId,testSuiteId:suiteId,baseURL:home});
      expect(result.status(),await result.text()).toBe(202);
      const run = await result.json();
      await expect.poll(async () => (await get("runs/"+run.id)).state,{timeout:25000}).toBe("finished");
      expect((await api("run/cancel",{id:run.id})).status()).toBe(409);
      return (await get("runs/"+run.id)).report;
    };
    hits.length = 0;
    const control = await runApproved();
    expect(control.status).toBe("passed");
    expect(control.iterationGroup.datasetRevision).toBe(edit.revision);
    expect(hits).toEqual(values);
    nativeMax = 5;
    hits.length = 0;
    const drift = await runApproved();
    expect(drift.iterationGroup.rows.map((row:{verdict:string}) => row.verdict)).toEqual(["blocked","skipped","skipped","skipped","skipped"]);
    expect(hits).toEqual([]);
    await info.attach("r-01-pinned-replay-evidence",{contentType:"application/json",body:JSON.stringify({
      dom:facts,visual:visualPreview.resolution,standard:standardPreview.resolution,override:equalDom.resolution,
      cleared:cleared.resolution,previewHash:restored.hash,named:named.provenance.resolution,
      private:privateData.provenance.resolution,unchangedReuse:reuse.contentHash,editedRevision:edit.revision,
      rejectedReuse:refused.status(),newerRevision:newer.revision,
      interrupted:interrupted.iterationGroup,control:control.iterationGroup,drift:drift.iterationGroup,
    },null,2)});
  } finally {
    await close(server);
    await close(fixture);
    await rm(root,{recursive:true,force:true});
  }
});

test("R-02 and IA-03/04 · restored and edited rows retain consistent provenance",async ({page,browser},info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(),"ia-generator-"));
  const server = await createReviewServer(root,browser);
  const app = await listen(server);
  try {
    await page.goto(app);
    await button(page,"Generators").click();
    const workspace = page.locator("#generators-panel");
    const edit = async (index:number,value:string) => {
      const input = workspace.getByLabel(`Value for row ${index}`,{exact:true});
      await input.fill(JSON.stringify(value));
      await input.press("Tab");
    };
    const response = async (label:string,operation:string) => {
      const wait = page.waitForResponse(r => r.url().endsWith("/api/generators") &&
        r.request().postDataJSON().operation === operation);
      await buttonIn(workspace,label).click();
      const result = await wait;
      await expect(workspace.locator("#text-generators")).not.toHaveAttribute("aria-busy","true");
      return result;
    };
    const rejected = "api_key: synthetic-fixture";
    await workspace.getByLabel("Dataset name",{exact:true}).fill("Portable values");
    for (const value of ["", "  ", "æ🌍", rejected]) {
      await buttonIn(workspace,"Add row").click();
      await edit(await workspace.getByRole("row").count()-1,value);
    }
    expect((await response("Save dataset","save")).status()).toBe(400);
    for (const format of ["JSON","CSV","TXT"]) {
      const result = await response("Export "+format,"export");
      expect(result.status()).toBe(400);
      expect(await result.text()).not.toContain(rejected);
    }
    await workspace.getByLabel("Select row 4",{exact:true}).check();
    for (const format of ["JSON","CSV","TXT"]) {
      expect((await response("Export "+format,"export")).status()).toBe(400);
    }
    await workspace.getByLabel("Select row 4",{exact:true}).uncheck();
    for (const index of [1,2,3]) await workspace.getByLabel(`Select row ${index}`,{exact:true}).check();
    const downloaded = page.waitForEvent("download");
    expect((await response("Export JSON","export")).ok()).toBeTruthy();
    const downloadedValues = JSON.parse(await readFile(await (await downloaded).path(),"utf8"));
    expect(downloadedValues).toEqual(["","  ","æ🌍"]);
    expect((await response("Export TXT","export")).status()).toBe(400);
    await workspace.getByLabel("Select row 1",{exact:true}).uncheck();
    const textDownload = page.waitForEvent("download");
    expect((await response("Export TXT","export")).ok()).toBeTruthy();
    expect(await readFile(await (await textDownload).path(),"utf8")).toBe("  \næ🌍");

    page.once("dialog",dialog => dialog.accept());
    await buttonIn(workspace,"New dataset").click();
    await workspace.getByLabel("Dataset name",{exact:true}).fill("Edited cases");
    await workspace.getByLabel("Minimum UTF-16 units",{exact:true}).fill("2");
    await workspace.getByLabel("Maximum UTF-16 units",{exact:true}).fill("4");
    const original = await response("Generate","preview");
    expect(original.ok()).toBeTruthy();
    await expect(workspace.getByLabel("Value for row 1",{exact:true})).toHaveValue('""');
    const first = await response("Save dataset","save");
    const originalData = await first.json();
    expect(first.ok(),originalData.error).toBeTruthy();
    await edit(1,"Alpha");
    await edit(2,"Beta");
    const editedRow = workspace.getByRole("row").nth(1);
    await expect(editedRow).toContainText("5 UTF-16");
    await expect(editedRow).toContainText("Original generation tags: empty");
    await expect(editedRow).toContainText("Above configured maximum");
    const update = await response("Save dataset","save");
    const revised = await update.json();
    expect(update.ok(),revised.error).toBeTruthy();
    expect(revised.rows[0]).toMatchObject({rowId:originalData.rows[0].rowId,value:"Alpha",tags:[],lineageTags:["empty"]});
    expect(revised.rows[1]).toMatchObject({
      rowId:originalData.rows[1].rowId,caseId:originalData.rows[1].caseId,origin:"edited",
      value:"Beta",tags:[],lineageTags:originalData.rows[1].tags,facts:{units:4,points:4,bytes:4},
    });
    await workspace.getByRole("button",{name:/^Edited cases · v2/}).click();
    await expect(workspace.getByRole("status")).toContainText("Opened revision 2");
    await expect(workspace.getByLabel("Value for row 1",{exact:true})).toHaveValue('"Alpha"');
    const details = (index:number) => workspace.getByRole("row").nth(index).getByRole("cell").nth(2);
    const editedDetails = await details(2).innerText();
    expect(editedDetails).toContain("4 UTF-16 · 4 points · 4 bytes · edited · Original generation tags:");
    await edit(1,"");
    await expect(details(1)).toHaveText("0 UTF-16 · 0 points · 0 bytes · generated · empty");
    await expect(details(2)).toHaveText(editedDetails);
    const beforeSave = await details(1).innerText();
    const restoredResponse = await response("Save dataset","save");
    const restored = await restoredResponse.json();
    expect(restoredResponse.ok(),restored.error).toBeTruthy();
    expect(restored.rows[0]).toEqual(originalData.rows[0]);
    expect(restored.rows[1]).toEqual(revised.rows[1]);
    await expect(details(1)).toHaveText(beforeSave);
    await expect(details(2)).toHaveText(editedDetails);
    await workspace.getByRole("button",{name:/^Edited cases · v3/}).click();
    await expect(workspace.getByRole("status")).toContainText("Opened revision 3");
    await expect(details(1)).toHaveText(beforeSave);
    await expect(details(2)).toHaveText(editedDetails);
    await info.attach("r-02-provenance-evidence",{contentType:"application/json",body:JSON.stringify({
      approvedSelection:downloadedValues,original:originalData.rows[0],edited:revised.rows[0],
      restored:restored.rows[0],remainedEdited:restored.rows[1],beforeSave,editedDetails,
    },null,2)});
  } finally {
    await close(server);
    await rm(root,{recursive:true,force:true});
  }
});
