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


test("#444 · current row whole-page assertion is reviewed, pinned and observed per row",async ({page,browser,request},info) => {
  test.setTimeout(150_000);
  const root = await mkdtemp(join(tmpdir(),"row-page-check-"));
  const submitted:string[] = [];
  const fixture = createServer((req,res) => {
    const url = new URL(req.url!,"http://127.0.0.1");
    if (url.pathname === "/result") {
      const value = url.searchParams.get("text") ?? "";
      submitted.push(value);
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(value === "Beta" ? "" : value));
      return;
    }
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(`<!doctype html>
      <title>Project search</title><main><h1>Project search</h1>
      <label>Project query <input id="query"></label><button id="search">Search projects</button><p id="result"></p>
      <script>document.querySelector("#search").onclick = async () => {
        const value = document.querySelector("#query").value;
        const response = await fetch("/result?text=" + encodeURIComponent(value));
        document.querySelector("#result").textContent = await response.json();
      };</script></main>`);
  });
  const home = await listen(fixture)+"/";
  const server = await createReviewServer(root,browser);
  const app = await listen(server);
  const api = (name:string,data:unknown) => request.post(app+"/api/"+name,{data,headers:{Origin:app,"X-TestLattice":"workspace"}});
  const builder = page.locator("#visual-builder");
  const command = (name:string) => builderCommand(builder,name);
  const field = (name:string) => builder.getByLabel(name,{exact:true});
  const work = ["  Alpha ","Beta","Gamma"];
  const checkTitle = "Current row text appears on page";
  const selectNode = (id:number) => builder.locator(`.vb-node[data-id="item-${id}"]`).click();
  const validate = async () => {
    const response = page.waitForResponse(r => r.url().endsWith("/visual-drafts/validate"));
    await command("Validate");
    return response;
  };
  try {
    await page.setViewportSize({width:1600,height:1100});
    await page.goto(app);
    await button(page,"Discovery").click();
    await button(page,"New suite").click();
    await page.getByRole("dialog").getByRole("textbox",{name:"Suite name"}).fill("Row text search");
    await page.getByLabel("Page 1 URL",{exact:true}).fill(home);
    await button(page,"Create suite").click();
    await button(page,"Scan a single page").click();
    await page.getByLabel("Page URL",{exact:true}).fill(home);
    await button(page,"Scan page").click();
    for (const name of ["Project query","Search projects"]) {
      const row = page.getByRole("row").filter({hasText:name}).first();
      await buttonIn(row,"Use suggested name").click();
      await row.getByRole("checkbox").check();
    }
    const saveElements = page.waitForResponse(r => r.url().endsWith("/discovery-elements/save"));
    await button(page,"Save selected elements").click();
    expect((await saveElements).ok()).toBeTruthy();
    const suiteId = await page.locator("#workspace-suite").inputValue();
    await button(page,"Visual Test Builder (Experimental)").click();
    await command("New Test");
    await field("Test name").fill("Search with generated rows");
    await command("Create test");
    await command("Add action");
    await field("Saved element").selectOption({label:"Project query (Text field)"});
    await field("Interaction").selectOption("fill");
    await expect(field("Input value")).toHaveValue("");
    await command("Add action");
    await field("Saved element").selectOption({label:"Search projects (Button)"});
    await field("Interaction").selectOption("click");
    await command("Add verification");
    await field("Expected text").fill("Project search");
    const missingManual = await validate();
    expect(missingManual.status()).toBe(409);
    expect((await missingManual.json()).error).toMatch(/nonblank value/i);

    await selectNode(1);
    const quick = page.getByRole("dialog",{name:"Generate test values"});
    await buttonIn(builder,"Generate test values").click();
    await quick.getByText("Advanced",{exact:true}).click();
    await quick.getByLabel("Seed",{exact:true}).fill(seed);
    await quick.getByLabel("Custom literals (JSON array of strings)",{exact:true}).fill(JSON.stringify(work));
    const quickOperation = async (label:string,operation:string) => {
      const response = page.waitForResponse(r => r.url().endsWith("/api/generators") &&
        r.request().method() === "POST" && r.request().postDataJSON().operation === operation);
      await buttonIn(quick,label).click();
      const result = await response;
      expect(result.ok(),await result.text()).toBeTruthy();
      return result.json();
    };
    await quickOperation("Preview","preview");
    await quick.getByLabel("Dataset name",{exact:true}).fill("Search values");
    const dataset = await quickOperation("Save to Generators","quick-save");
    for (const value of work) await quick.getByRole("row").filter({hasText:JSON.stringify(value)}).getByRole("checkbox").check();
    await quickOperation("Use values","quick-save");
    await expect(field("Input value")).toHaveValue("");
    await selectNode(2);
    await buttonIn(builder,"Add verification").click();
    await page.getByRole("dialog",{name:"Add verification"}).getByRole("button",{name:checkTitle,exact:true}).click();
    await expect(builder.locator("#vb-properties")).toContainText("Current row from Enter text on Project query");
    const quickValidation = await validate();
    expect(quickValidation.ok(),await quickValidation.text()).toBeTruthy();
    const {iterationPreview:preview} = await quickValidation.json();
    const resolved = (rows:typeof preview) => rows.map((row:{steps:{expected?:string;expectedSource?:string}[]}) =>
      row.steps.find(step => step.expectedSource)?.expected);
    expect(resolved(preview)).toEqual(["Alpha","Beta","Gamma"]);
    const approveRows = async () => {
      page.once("dialog",dialog => dialog.accept());
      const approval = page.waitForResponse(r => r.url().endsWith("/visual-drafts/approve"));
      await command("Approve");
      const response = await approval;
      expect(response.ok(),await response.text()).toBeTruthy();
      return (await response.json()).record;
    };
    const quickApproval = await approveRows();
    expect(quickApproval.version).toBe(1);
    await selectNode(1);
    page.once("dialog",dialog => dialog.accept());
    await buttonIn(builder,"Use manual value").click();
    await expect(field("Input value")).toHaveValue("");

    const edited = async (baseRevision:number, replacements:Record<string,string>) => {
      const response = await api("generators",{operation:"save",dataset:{
        datasetId:dataset.datasetId,baseRevision,rows:dataset.rows.map(({rowId,caseId,value}:{rowId:string;caseId?:string;value:string}) =>
          ({rowId,caseId,value:replacements[value] ?? value})),
      }});
      expect(response.ok(),await response.text()).toBeTruthy();
      return response.json();
    };
    const blankRows = await edited(dataset.revision,{"  Alpha ":"",Beta:"  "});
    const pick = async (revision:number, selectedValues:string[]) => {
      await selectNode(1);
      await buttonIn(builder,"Saved dataset").click();
      const dialog = page.getByRole("dialog",{name:"Select saved dataset values"});
      const datasetPicker = dialog.getByLabel("Saved dataset",{exact:true});
      await expect(datasetPicker).toBeVisible();
      await expect(dialog).not.toHaveAttribute("aria-busy","true");
      await datasetPicker.selectOption(dataset.datasetId);
      await expect(dialog.getByLabel("Dataset revision",{exact:true}).getByRole("option",{name:`Revision ${revision}`,exact:true})).toBeAttached();
      await expect(dialog).not.toHaveAttribute("aria-busy","true");
      await dialog.getByLabel("Dataset revision",{exact:true}).selectOption(String(revision));
      await expect(dialog).not.toHaveAttribute("aria-busy","true");
      for (const box of await dialog.getByRole("checkbox").all()) if (await box.isChecked()) await box.uncheck();
      for (const originalValue of selectedValues) {
        const index = dataset.rows.findIndex((row:{value:string}) => row.value === originalValue);
        expect(index).toBeGreaterThanOrEqual(0);
        const row = dialog.locator("tbody tr").nth(index);
        const revisionData = revision === blankRows.revision ? blankRows : dataset;
        expect(await row.locator("code").textContent()).toBe(JSON.stringify(revisionData.rows[index].value));
        await row.getByRole("checkbox").check();
      }
      await buttonIn(dialog,"Use values").click();
    };
    for (const value of work.slice(0,2)) {
      await pick(blankRows.revision,[value]);
      const invalid = await validate();
      expect(invalid.status()).toBe(409);
      expect((await invalid.json()).error).toMatch(/Row 1 needs visible text.*collapse/i);
    }
    const restoredRows = await edited(blankRows.revision,{});
    await pick(restoredRows.revision,work);
    await expect(field("Input value")).toHaveValue("");
    const accepted = await validate();
    expect(accepted.ok(),await accepted.text()).toBeTruthy();
    expect(resolved((await accepted.json()).iterationPreview)).toEqual(["Alpha","Beta","Gamma"]);
    const record = await approveRows();
    expect(record.version).toBe(2);
    await edited(restoredRows.revision,{"  Alpha ":"Different",Beta:"Changed",Gamma:"Latest"});
    await command("Run approved v2");
    const dialog = page.getByRole("dialog",{name:"Run approved revision"});
    const started = page.waitForResponse(r => r.url().endsWith("/api/run") && r.request().method() === "POST");
    await buttonIn(dialog,"Run this revision").click();
    const run = await started;
    expect(run.status(),await run.text()).toBe(202);
    const {id} = await run.json();
    const result = async () => (await request.get(app+"/api/runs/"+id)).json();
    await expect.poll(async () => (await result()).state,{timeout:45000}).toBe("finished");
    const {report} = await result();
    expect(report.iterationGroup.datasetRevision).toBe(restoredRows.revision);
    const rows = report.iterationGroup.rows;
    expect(rows.map((row:{verdict:string}) => row.verdict)).toEqual(["passed","assertion-failed","passed"]);
    expect(rows.map((row:{assertionId:string;steps:{id:string;expected?:string}[]}) =>
      row.steps.find(step => step.id === row.assertionId)?.expected)).toEqual(["Alpha","Beta","Gamma"]);
    expect(rows[2].steps).toContainEqual(expect.objectContaining({expected:"Project search",status:"passed"}));
    expect(submitted).toEqual(work);
    await info.attach("444-approval-and-run",{contentType:"application/json",body:JSON.stringify({quickApproval,record,preview,submitted,report},null,2)});
  } finally {
    await close(server);
    await close(fixture);
    await rm(root,{recursive:true,force:true});
  }
});

test("#442, R-02 and IA-03/04 · Generators toolbar and consistent row provenance",async ({page,browser},info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(),"ia-generator-"));
  const server = await createReviewServer(root,browser);
  const app = await listen(server);
  try {
    await page.goto(app);
    await button(page,"Generators").click();
    const workspace = page.locator("#generators-panel");
    const remove = buttonIn(workspace,"Remove selected");
    await expect(remove).toBeDisabled();
    const edit = async (index:number,value:string) => {
      const input = workspace.getByLabel(`Value for row ${index}`,{exact:true});
      await input.fill(JSON.stringify(value));
      await input.press("Tab");
    };
    const response = async (label:string,operation:string) => {
      if (operation === "export") await buttonIn(workspace,"Export").click();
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
    const firstRow = workspace.getByLabel("Select row 1",{exact:true});
    await firstRow.check();
    await expect(remove).toBeEnabled();
    await firstRow.uncheck();
    await expect(remove).toBeDisabled();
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
    await expect(workspace.locator('[aria-label="Dataset results actions"] > button').nth(1)).toHaveText("Save as new");
    const duplicate = await response("Save as new","save");
    const duplicateData = await duplicate.json();
    expect(duplicate.ok(),duplicateData.error).toBeTruthy();
    expect(duplicateData.datasetId).not.toBe(restored.datasetId);
    expect(duplicateData.revision).toBe(1);
    expect(duplicateData.rows.map((row:{value:string}) => row.value)).toEqual(restored.rows.map((row:{value:string}) => row.value));
    const allDownload = page.waitForEvent("download");
    expect((await response("Export JSON","export")).ok()).toBeTruthy();
    expect(JSON.parse(await readFile(await (await allDownload).path(),"utf8"))).toEqual(duplicateData.rows.map((row:{value:string}) => row.value));
    const csvDownload = page.waitForEvent("download",{timeout:10000});
    page.once("dialog",dialog => dialog.message().includes("interpreted as formulas") ? dialog.accept() : dialog.dismiss());
    expect((await response("Export CSV","export")).ok()).toBeTruthy();
    expect(await readFile(await (await csvDownload).path(),"utf8")).toContain("Beta");
    const exportButton = buttonIn(workspace,"Export");
    const menu = workspace.getByRole("group",{name:"Export formats"});
    const manifestDownload = page.waitForEvent("download");
    await exportButton.click();
    await buttonIn(menu,"Export manifest").click();
    const manifest = JSON.parse(await readFile(await (await manifestDownload).path(),"utf8"));
    expect(manifest).toMatchObject({revision:1,contentHash:duplicateData.contentHash});
    for (const width of [1440, 850]) {
      await page.setViewportSize({width,height:1000});
      await exportButton.focus();
      await exportButton.press("Enter");
      await expect(buttonIn(menu,"Export JSON")).toBeFocused();
      const bounds = await menu.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await info.attach(`442-toolbar-${width}`,{contentType:"image/png",body:await page.screenshot()});
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(exportButton).toBeFocused();
    }
    const previousCount = await workspace.getByRole("row").count();
    await firstRow.check();
    await remove.click();
    await expect(workspace.getByRole("row")).toHaveCount(previousCount - 1);
    await expect(remove).toBeDisabled();
    await info.attach("r-02-provenance-evidence",{contentType:"application/json",body:JSON.stringify({
      approvedSelection:downloadedValues,original:originalData.rows[0],edited:revised.rows[0],
      restored:restored.rows[0],remainedEdited:restored.rows[1],beforeSave,editedDetails,
    },null,2)});
  } finally {
    await close(server);
    await rm(root,{recursive:true,force:true});
  }
});
