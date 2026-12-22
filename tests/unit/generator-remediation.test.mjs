import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatasetStore } from "../../dist/dataset-store.js";
import { contentHash } from "../../dist/generators/contracts.js";
import { textExport } from "../../dist/generators/exports.js";
import { generateText } from "../../dist/generators/text.js";
import { runIterations } from "../../dist/iteration-run.js";
import { createQuickTextGenerator } from "../../dist/quick-text-generator.js";
import { resolveTextSettings } from "../../dist/text-field-metadata.js";

const seed = "c".repeat(32);
const field = {pageUrl:"http://127.0.0.1:3203/",elementId:"22222222-2222-4222-8222-222222222222",
  fingerprint:"a".repeat(64),revision:"7",kind:"text"};
const dom = {version:1,source:"dom",unit:"utf16",kind:"text",required:true,min:2,max:6};
const reusable = {version:1,source:"reusable",confirmed:true,unit:"utf16",field,facts:{max:8,preferredPreset:"Boundary"}};
const current = {...reusable,source:"current",facts:{max:5}};
const scope = {suiteId:"33333333-3333-4333-8333-333333333333",field};

async function store(t) {
  const root = await mkdtemp(join(tmpdir(),"dataset-remediation-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  return { root,datasets:new DatasetStore(root) };
}

test("R-01 quick-save reuse requires the exact ordered preview rows", async t => {
  const { datasets } = await store(t);
  const quick = createQuickTextGenerator({workspace:"fixture-workspace",datasets,loadTarget:async () => dom});
  const context = {...scope,overrides:{preset:"Custom"}};
  const config = {seed,count:3,literals:["Alpha","Beta","Gamma"]};
  const {generated,digest} = await quick.materialize(context,config);
  const named = await quick.save(context,config,{name:"Exact preview",digest});
  const privateRevision = await quick.save(context,config,{digest});
  const revisionRef = ({datasetId,revision,contentHash}) => ({id:datasetId,revision,hash:contentHash});
  const rows = named.rows.map(({rowId,caseId,value}) => ({rowId,caseId,value}));
  for (const original of [named,privateRevision]) {
    assert.deepEqual(original.rows.map(({rowId,value}) => [rowId,value]),generated.cases.map(({caseId,value}) => [caseId,value]));
    const reused = await quick.save(context,config,{digest,saved:revisionRef(original)});
    assert.equal(reused.contentHash,original.contentHash);
    assert.equal(reused.revision,1);
  }
  assert.equal(named.name,"Exact preview");
  assert.equal(privateRevision.name,undefined);
  const variants = {
    changed:[{...rows[0],value:"Delta"},...rows.slice(1)],
    reordered:[rows[1],rows[0],rows[2]],
    added:[...rows,{rowId:randomUUID(),value:"Delta"}],
    removed:rows.slice(1),
    replaced:[{rowId:randomUUID(),value:rows[0].value},...rows.slice(1)],
  };
  let head = named;
  for (const [difference, editedRows] of Object.entries(variants)) {
    head = await datasets.save({datasetId:named.datasetId,baseRevision:head.revision,rows:editedRows});
    assert.equal(head.generated.hash,generated.hash,difference);
    await assert.rejects(quick.save(context,config,{digest,saved:revisionRef(head)}),
      error => error.status === 409 && /fresh preview.*Saved dataset/i.test(error.message),difference);
  }
  const pinned = await quick.save(context,config,{digest,saved:revisionRef(named)});
  assert.equal(pinned.contentHash,named.contentHash);
  assert.equal((await datasets.read(named.datasetId,head.revision)).contentHash,head.contentHash);
});

// Parse one CSV column by consuming quoted records, including embedded CRLF.
function parseValueColumn(csv) {
  assert.ok(csv.startsWith("value\r\n"));
  const records = csv.slice("value\r\n".length);
  const values = [];
  let index = 0;
  while (index < records.length) {
    assert.equal(records[index++],'"');
    let value = "";
    for (;;) {
      const token = records[index++];
      assert.notEqual(token,undefined);
      if (token !== '"') { value += token; continue; }
      if (records[index] !== '"') break;
      value += records[index++];
    }
    values.push(value);
    if (index < records.length) {
      assert.equal(records.slice(index,index+2),"\r\n");
      index += 2;
    }
  }
  return values;
}

test("IA-03 save and portable export share rejection and preserve permitted values",async t => {
  const { datasets } = await store(t);
  const rejected = "api_key: synthetic-fixture";
  for (const format of ["json","csv","txt"]) {
    assert.throws(() => textExport(["Alpha",rejected],format),error =>
      /Remove possible credential/.test(error.message) && !error.message.includes(rejected));
    assert.ok(textExport(["Alpha"],format).contents.includes("Alpha"));
  }
  await assert.rejects(datasets.save({config:{seed,preset:"Custom",literals:[rejected]}}),/Remove possible credential/);
  const values = ["","  ","a,b","\"quote\"","行🌍","first\r\nsecond","\t"];
  assert.deepEqual(JSON.parse(textExport(values,"json").contents),values);
  assert.deepEqual(parseValueColumn(textExport(values,"csv").contents),values);
  assert.deepEqual(textExport(["Alpha","  行🌍  "],"txt").contents.split("\n"),["Alpha","  行🌍  "]);
  assert.throws(() => textExport(values,"txt"),/lose information/);
});

test("IA-04 edited rows retain identity and historic tags while current facts change",async t => {
  const { datasets } = await store(t);
  const original = await datasets.save({name:"Fields",config:{seed,preset:"Boundary",min:2,max:6}});
  const empty = original.rows.find(row => row.value === "");
  const rows = original.rows.map(({rowId,caseId,value}) => ({rowId,caseId,value:rowId === empty.rowId ? "Alpha" : value}));
  const revised = await datasets.save({datasetId:original.datasetId,baseRevision:1,rows});
  const opened = await datasets.read(revised.datasetId,2);
  const edited = opened.rows.find(row => row.rowId === empty.rowId);
  assert.equal(edited.origin,"edited");
  assert.equal(edited.caseId,empty.caseId);
  assert.equal(edited.value,"Alpha");
  assert.deepEqual(edited.facts,{units:5,points:5,bytes:5});
  assert.equal(edited.relations.min,"within");
  assert.deepEqual(edited.tags,[]);
  assert.deepEqual(edited.lineageTags,empty.tags);
  assert.deepEqual(opened.rows.filter(row => row.rowId !== empty.rowId),original.rows.filter(row => row.rowId !== empty.rowId));
  assert.equal((await datasets.read(original.datasetId,1)).contentHash,original.contentHash);
});

test("IA-05 setting precedence retains zero, false, suppressed bounds and safe exclusion reasons",() => {
  const inherited = resolveTextSettings(field,dom,[reusable]);
  assert.equal(inherited.settings.max,8);
  assert.equal(inherited.settings.preset,"Boundary");
  assert.deepEqual(inherited.resolution.selected,{required:"dom",min:"dom",max:"reusable",pattern:"unknown",preset:"reusable"});
  assert.deepEqual(inherited.resolution.conflicts,["max"]);
  for (const max of [9,6,null]) {
    const edited = resolveTextSettings(field,dom,[reusable],{max});
    assert.equal(edited.settings.max,max ?? undefined);
    assert.equal(edited.resolution.selected.max,"override");
    assert.deepEqual(edited.overrides,{max});
  }
  assert.equal(resolveTextSettings(field,dom,[current,reusable]).resolution.selected.max,"current");
  assert.equal(resolveTextSettings(field,dom,[current,reusable]).settings.preset,"Boundary");
  for (const [record, reason] of [
    [{...reusable,field:{...field,revision:"6"}},"stale"],
    [{...reusable,field:{...field,fingerprint:"b".repeat(64)}},"identity"],
    [{...reusable,confirmed:false},"unconfirmed"],
  ]) {
    const result = resolveTextSettings(field,dom,[record]);
    assert.equal(result.settings.max,6);
    assert.equal(result.settings.preset,"Standard");
    assert.deepEqual(result.resolution.excluded,[{source:"reusable",reason}]);
    assert.deepEqual(result.matched,{});
  }
  const unknown = resolveTextSettings(field,{...dom,min:undefined,max:undefined},[]).settings;
  assert.equal(unknown.max,undefined);
  assert.equal(generateText({seed,...unknown}).cases.some(row => row.tags.includes("at-min") || row.tags.includes("at-max")),false);
  const zero = resolveTextSettings(field,dom,[],{min:0,max:0,required:false}).settings;
  assert.deepEqual(zero,
    {required:false,min:0,max:0,pattern:undefined,preset:"Standard"});
  const zeroPreview = generateText({seed,...zero});
  const empty = zeroPreview.cases.find(row => row.value === "");
  for (const tag of ["empty","at-min","at-max"]) assert.ok(empty.tags.includes(tag));
  assert.ok(zeroPreview.omitted.some(entry => entry.rule === "below-min" && entry.reason === "Negative length."));
  assert.throws(() => resolveTextSettings(field,dom,[reusable],{min:10}),/Minimum exceeds maximum/);
  assert.throws(() => resolveTextSettings(field,dom,[reusable,reusable]),/duplicate metadata/);
  assert.throws(() => resolveTextSettings(field,dom,[{...reusable,unit:"code-point"}]),/UTF-16/);
  assert.deepEqual(resolveTextSettings(field,dom,[],{pattern:"[a-z]+"}).settings.pattern,{source:"[a-z]+",support:"review"});
});

test("IA-05 trusted preview, named and private save, stale digest, copy and regeneration",async t => {
  const { root,datasets } = await store(t);
  let records = [reusable];
  let actual = dom;
  const quick = createQuickTextGenerator({workspace:"fixture-workspace",datasets,provider:sample => {
    assert.equal(sample.workspace,"fixture-workspace");
    assert.equal(sample.suiteId,scope.suiteId);
    return records;
  },loadTarget:async () => actual});
  const inspect = sample => quick.materialize(sample,{seed});
  const inherited = await inspect(scope);
  const overridden = await inspect({...scope,overrides:{max:8}});
  assert.deepEqual(inherited.generated,overridden.generated);
  assert.notEqual(inherited.digest,overridden.digest);
  const triple = ({cases}) => ["at-max","below-max","above-max"].map(tag => cases.find(row => row.tags.includes(tag))?.facts.units);
  assert.deepEqual(triple(inherited.generated),[8,7,9]);
  const chosen = {...scope,overrides:{max:9}};
  const preview = await inspect(chosen);
  const named = await quick.save(chosen,{seed},{name:"Field",digest:preview.digest});
  const privateCopy = await quick.save(chosen,{seed},{digest:preview.digest});
  assert.deepEqual(named.provenance,privateCopy.provenance);
  assert.equal(named.provenance.overrides.max,9);
  assert.deepEqual(triple(named.generated),[9,8,10]);
  await assert.rejects(quick.save(chosen,{seed},{digest:"0".repeat(64)}),/Preview again/);
  await assert.rejects(datasets.save({config:{seed},provenance:named.provenance}),/Unrecognized key/);
  records = [{...reusable,facts:{...reusable.facts,max:7}}];
  await assert.rejects(quick.save(chosen,{seed},{digest:preview.digest}),/Preview again/);
  actual = undefined;
  await assert.rejects(inspect(scope),/rescan/);
  const copy = {id:named.datasetId,revision:1};
  const unchanged = await datasets.save({copy,name:"Plain copy"});
  const updated = await datasets.save({datasetId:named.datasetId,baseRevision:1});
  assert.deepEqual(unchanged.provenance,named.provenance);
  assert.deepEqual(updated.provenance,named.provenance);
  for (const previous of [{datasetId:named.datasetId,baseRevision:2},{copy,name:"Regenerated copy"}]) {
    const changed = await datasets.save({...previous,regenerate:true,config:{seed,max:5}});
    assert.equal(changed.generated.config.max,5);
    assert.equal(changed.provenance,undefined);
    assert.equal((await datasets.read(changed.datasetId,changed.revision)).provenance,undefined);
  }
  const path = join(root,named.datasetId,"1.json");
  const bytes = await readFile(path,"utf8");
  const tampered = JSON.parse(bytes);
  tampered.provenance.resolution.selected.max = "foreign";
  await writeFile(path,JSON.stringify(tampered));
  await assert.rejects(datasets.read(named.datasetId,1),/could not be verified/);
  const {contentHash:_,...payload} = tampered;
  await writeFile(path,JSON.stringify({...payload,contentHash:contentHash(payload)}));
  await assert.rejects(datasets.read(named.datasetId,1),/source evidence is invalid/);
  await writeFile(path,bytes);
  assert.equal((await datasets.read(named.datasetId,1)).contentHash,named.contentHash);
  const legacy = JSON.parse(bytes);
  delete legacy.provenance.resolution;
  const {contentHash:legacyHash,...legacyPayload} = legacy;
  const legacyVersion = {...legacyPayload,contentHash:contentHash(legacyPayload)};
  assert.notEqual(legacyHash,legacyVersion.contentHash);
  await writeFile(path,JSON.stringify(legacyVersion));
  assert.deepEqual(await datasets.read(named.datasetId,1),legacyVersion);
  assert.equal(legacyVersion.provenance.overrides.max,9);
  assert.equal(legacyVersion.generated.config.seed,seed);
});

for (const phase of ["before first row","between rows","active row","uncancelled"]) {
  test("IA-02 cancellation " + phase,async () => {
    const controller = new AbortController();
    const resolved = Array.from({length:5},(_,index) => ({
      row:{id:String(index),value:String(index),tags:[]},definition:{id:"base",title:"Iterations"},assertionId:"check",
    }));
    const dispatched = [];
    let terminal = false;
    const final = await runIterations({
      startedAt:new Date(0).toISOString(),approvalDigest:"synthetic",signal:controller.signal,resolved,
      plan:{selection:{dataset:{revision:1}},field:dom,fillStep:"fill",seed},
      checkpoint:async report => {
        const rows = report.iterationGroup.rows;
        if (phase === "before first row" && rows[0].attemptId ||
            phase === "between rows" && rows[0].verdict === "passed") controller.abort();
        if (report.iterationGroup.completion !== "running") assert.ok(terminal);
      },
      onTerminal:() => { terminal = true; },
      execute:async ({row},observe) => {
        dispatched.push(row.id);
        if (phase === "active row" && row.id === "1") controller.abort();
        const status = controller.signal.aborted ? "cancelled" : "passed";
        observe({method:"fill",requested:row.value,observed:row.value,difference:"exact"});
        return {status,steps:[{id:"check",actionKind:"assert-text",observed:"Accepted",status}],evidenceErrors:[]};
      },
    });
    const verdicts = final.iterationGroup.rows.map(row => row.verdict);
    if (phase === "uncancelled") {
      assert.equal(final.status,"passed");
      assert.deepEqual(verdicts,Array(5).fill("passed"));
      assert.deepEqual(dispatched,["0","1","2","3","4"]);
    } else {
      assert.equal(final.status,"cancelled");
      const completed = phase === "before first row" ? [] : phase === "between rows" ? ["passed"] : ["passed","cancelled"];
      assert.deepEqual(verdicts,[...completed,...Array(5-completed.length).fill("skipped")]);
      assert.equal(dispatched.length,completed.length);
    }
  });
}
