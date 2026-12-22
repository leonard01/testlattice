const generatorPresets = ["Standard", "Boundary", "Character diversity", "Whitespace", "Pattern", "Custom", "Comprehensive"];
const generatorCategories = ["boundary", "whitespace", "characters", "long", "pattern", "custom", "seeded"];
const generatorPageSize = 50;
const generatorSourceLabels = {override:"Your override",current:"Confirmed current fact",reusable:"Confirmed reusable fact",
  dom:"DOM observation",default:"Generator default",unknown:"Unknown"};
const generatorSeed = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,"0")).join("");

async function generatorRequest(operation, data = {}) {
  const response = await fetch("/api/generators", {
    method:"POST", headers:{"Content-Type":"application/json","X-TestLattice":"workspace"},
    body:JSON.stringify({operation,...data}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "The generator could not complete the request.");
  return result;
}

async function openGeneratorRevision(id, revision, {includeOriginals = false} = {}) {
  const request = {id,revision,...(includeOriginals && {includeOriginals})};
  const first = await generatorRequest("open",request);
  const rows = first.rows;
  for (let offset = first.nextOffset; offset !== null;) {
    const page = await generatorRequest("open",{...request,offset});
    rows.push(...page.rows);
    offset = page.nextOffset;
  }
  return first;
}

function generatorButton(text, action, style = "secondary") {
  const control = make("button", text, style);
  control.type = "button";
  control.onclick = action;
  return control;
}

function generatorFields(config = {}, { quick = false, field } = {}) {
  const node = make("div");
  const common = make("div", null, "generator-fields");
  const advanced = make("details", null, "workspace-section");
  advanced.append(make("summary", quick ? "Advanced" : "Advanced settings"));
  const extra = make("div", null, "generator-fields");
  advanced.append(extra);
  const fields = {};
  function add(name, title, kind, value, { options, host = extra, min, max } = {}) {
    const label = make("label", title);
    const input = make(options ? "select" : kind === "textarea" ? "textarea" : "input");
    if (options) input.replaceChildren(...options.map(entry => new Option(entry[0],entry[1])));
    else if (kind !== "textarea") input.type = kind;
    if (min !== undefined) input.min = min;
    if (max !== undefined) input.max = max;
    input.setAttribute("aria-label",title);
    input.autocomplete = "off";
    input.value = value ?? "";
    label.append(input);
    host.append(label);
    fields[name] = input;
    return input;
  }
  const options = values => values.map(value => [value,value]);
  const preset = add("preset","Preset","select",config.preset ?? "Standard",{options:options(generatorPresets),host:common});
  add("min","Minimum UTF-16 units","number",config.min ?? field?.min,{min:0,host:common});
  add("max","Maximum UTF-16 units","number",config.max ?? field?.max,{min:0,host:common});
  add("count","Cases","number",config.count ?? 20,{min:1,max:5000,host:common});
  add("seed","Seed","text",config.seed ?? generatorSeed());
  add("control","Control","select",field?.kind ?? config.control ?? "generic",{options:options(["generic","text","search","textarea"])}).disabled = !!field;
  add("required","Required","select",String(config.required ?? field?.required ?? ""),{options:[["Unknown",""],["Required","true"],["Optional","false"]]});
  add("pattern","Pattern","text",config.pattern?.source ?? field?.pattern);
  add("patternSupport","Pattern handling","select",config.pattern?.support ?? (field?.pattern && /^[A-Za-z0-9]+$/.test(field.pattern) ? "literal-v1" : "review"),{
    options:[["Review only","review"],["Whole-string ASCII alphanumeric literal","literal-v1"]],
  });
  add("multiline","Generic multiline values","select",String(config.multiline ?? false),{options:[["Off","false"],["On","true"]]});
  add("maxUnits","Generated value limit (UTF-16 units)","number",config.maxUnits ?? 256,{min:0,max:10000});
  add("maxBytes","Combined value limit (UTF-8 bytes)","number",config.maxBytes ?? 8388608,{min:1,max:8388608});
  add("alphabets","Alphabets (JSON array of strings)","textarea",JSON.stringify(config.alphabets ?? []));
  add("literals","Custom literals (JSON array of strings)","textarea",JSON.stringify(config.literals ?? []));
  const categoryChoices = make("fieldset");
  categoryChoices.append(make("legend","Categories"));
  const checks = generatorCategories.map(category => {
    const label = make("label",category);
    const checkbox = make("input");
    checkbox.type = "checkbox";
    checkbox.checked = config.categories?.includes(category) ?? false;
    label.prepend(checkbox);
    categoryChoices.append(label);
    return checkbox;
  });
  const update = () => { categoryChoices.disabled = preset.value === "Comprehensive"; };
  preset.addEventListener("change", update);
  update();
  advanced.append(categoryChoices);
  node.append(common,advanced);
  function read() {
    const value = name => fields[name].value;
    const number = name => value(name) === "" ? undefined : Number(value(name));
    const pattern = value("pattern");
    return {
      seed:value("seed"), control:value("control"), preset:value("preset"),
      min:number("min"), max:number("max"), count:number("count"),
      required:value("required") ? value("required") === "true" : undefined,
      pattern:pattern === "" && field?.pattern !== "" && config.pattern?.source !== "" ? undefined :
        {source:pattern,support:value("patternSupport")},
      multiline:value("multiline") === "true",
      maxUnits:number("maxUnits"), maxBytes:number("maxBytes"),
      categories:categoryChoices.disabled ? [] : generatorCategories.filter((_,index) => checks[index].checked),
      alphabets:JSON.parse(value("alphabets")), literals:JSON.parse(value("literals")),
    };
  }
  return { node, read, fields, update };
}

function generatorRows(cases) {
  return cases.map(row => ({ rowId:row.caseId, caseId:row.caseId, value:row.value, tags:row.tags,
    relations:row.relations, origin:"generated" }));
}

function describeCurrentConstraints(value,config) {
  if (!config) return "";
  return [
    config.required && !value ? "Required value missing" : "",
    config.min !== undefined && value.length < config.min ? "Below configured minimum" : "",
    config.max !== undefined && value.length > config.max ? "Above configured maximum" : "",
    config.pattern?.support === "literal-v1" && value && value !== config.pattern.source ? "Outside configured pattern" : "",
  ].filter(Boolean).join(" · ") || "No known generation constraint violations";
}

function describeRowLineage(row) {
  if (row.origin !== "edited") return row.tags?.join(", ");
  const original = row.lineageTags ?? row.tags;
  return original?.length ? "Original generation tags: " + original.join(", ") : "";
}

function generatorRowPayload(rows) {
  return rows.map(({rowId,caseId,value}) => ({rowId,caseId,value}));
}

function generatorOmissions(generated) {
  const details = make("details", null, "workspace-help");
  details.append(make("summary", `Omitted rules (${generated.omitted.length})`));
  const list = make("ul");
  list.append(...generated.omitted.map(entry => make("li", `${entry.rule} · ${entry.reason}`)));
  details.append(list);
  return details;
}

function generatorDownload(contents,type,filename) {
  const url = URL.createObjectURL(new Blob([contents],{type:type + ";charset=utf-8"}));
  const anchor = make("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function textValueControls(block) {
  const controls = make("div",null,"actions");
  const active = draft?.iterations;
  const bound = active?.fill === block.key;
  controls.append(make("span",bound ? `Dataset v${active.dataset.revision} · ${active.rows.length} selected` : "Manual value"));
  if (bound) controls.append(generatorButton("Use manual value",() => {
    if (!confirm("Detach this dataset and use the saved manual value from the Enter text step?")) return;
    remember();
    draft = {...draft,iterations:undefined};
    draw(true);
    controls.replaceWith(textValueControls(block));
  }));
  if (!draft || hasBranches() || !block.target || block.action !== "fill") return controls;
  if (active && !bound) return controls;
  const page = new URL(block.target.page);
  if (!["127.0.0.1","localhost","[::1]"].includes(page.hostname)) return controls;
  if (!block.target.textFieldFacts) {
    controls.append(make("span","Rescan the saved text field to review its constraints.","muted"));
    return controls;
  }
  controls.append(
    generatorButton("Saved dataset",() => openTextValues(block,false,controls)),
    generatorButton("Generate test values",() => openTextValues(block,true,controls)),
  );
  return controls;
}

function openTextValues(block, quick, anchor) {
  const initial = draft;
  const target = block.target;
  const field = target.textFieldFacts;
  const previous = draft.iterations?.fill === block.key ? draft.iterations : undefined;
  const dialog = make("dialog");
  dialog.className = "workspace";
  dialog.setAttribute("aria-label",quick ? "Generate test values" : "Select saved dataset values");
  const header = make("div",null,"actions");
  header.append(make("h3",quick ? "Generate test values" : "Saved dataset"),generatorButton("Close",() => dialog.close()));
  const status = make("p",null,"muted");
  status.setAttribute("role","status");
  const content = make("div");
  const datasetChoices = make("div",null,"actions");
  const tableHost = make("div");
  const footer = make("div",null,"actions");
  const observed = [
    field.required ? "required" : "optional",
    field.min === undefined ? "minimum unknown" : `minimum ${field.min}`,
    field.max === undefined ? "maximum unknown" : `maximum ${field.max}`,
    field.patternUnavailable ? "pattern requires review" : field.pattern === undefined ? "no observed pattern" :
      `pattern ${JSON.stringify(field.pattern)}`,
  ].join(" · ");
  dialog.append(header,make("p",`Current DOM observation · ${field.kind} · ${observed}`),
    status,content,datasetChoices,tableHost,footer);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  let dataset, preview, rows = [], index = 0, working = false;
  const selection = new Map();
  const assertion = make("select");
  assertion.setAttribute("aria-label","Per-row expected rendered text");
  assertion.append(new Option("Keep application assertions fixed",""));
  const after = graph.next;
  const available = new Set();
  for (let key = after.get(block.key); key && key !== "end" && !available.has(key); key = after.get(key)) {
    available.add(key);
    const item = currentBlock(key);
    if (item?.assertion === "assert-text" && item.match !== "contains" && item.scope !== "search-results")
      assertion.append(new Option(item.description || `Exact rendered text · ${item.key}`,item.key));
  }
  const assertLabel = make("label","Per-row expectation");
  assertLabel.append(assertion);
  footer.append(assertLabel);

  async function operation(task) {
    if (working) return;
    working = true;
    dialog.setAttribute("aria-busy","true");
    status.textContent = "";
    status.className = "muted";
    try { await task(); }
    catch (error) { status.textContent = error.message; status.className = "error"; }
    finally { working = false; dialog.removeAttribute("aria-busy"); }
  }

  function setRows(next, revision) {
    rows = next;
    dataset = revision;
    selection.clear();
    index = 0;
    if (previous?.dataset.hash === revision?.contentHash && previous) {
      assertion.value = previous.assertion ?? "";
      for (const row of previous.rows) selection.set(row.id,row.expected === undefined ? undefined : JSON.stringify(row.expected));
    }
    renderRows();
  }

  function renderRows() {
    tableHost.replaceChildren();
    if (preview?.omitted.length) tableHost.append(generatorOmissions(preview));
    if (!rows.length) return;
    const table = make("table",null,"generator-table");
    const head = table.createTHead().insertRow();
    for (const caption of ["Run order","Exact input","Details",...(assertion.value ? ["Expected rendered text (JSON string)"] : [])])
      head.append(make("th",caption));
    const body = table.createTBody();
    for (const row of rows.slice(index,index+generatorPageSize)) {
      const tr = body.insertRow();
      const label = make("label");
      const choose = make("input");
      choose.type = "checkbox";
      choose.checked = selection.has(row.rowId);
      label.append(choose,document.createTextNode(choose.checked ? ` ${[...selection.keys()].indexOf(row.rowId)+1}` : " Select"));
      choose.onchange = () => {
        if (choose.checked && selection.size >= 20) {
          choose.checked = false;
          status.textContent = "Select up to 20 rows per run.";
          return;
        }
        if (choose.checked) selection.set(row.rowId,undefined);
        else selection.delete(row.rowId);
        renderRows();
        [...body.querySelectorAll('input[type=checkbox]')][rows.indexOf(row)-index]?.focus();
      };
      tr.insertCell().append(label);
      tr.insertCell().append(make("code",JSON.stringify(row.value)));
      tr.insertCell().textContent = [`${row.value.length} UTF-16 units`,describeRowLineage(row)].filter(Boolean).join(" · ");
      if (assertion.value) {
        const cell = tr.insertCell();
        if (choose.checked) {
          const expected = make("textarea");
          expected.autocomplete = "off";
          expected.setAttribute("aria-label","Expected text for selection " + ([...selection.keys()].indexOf(row.rowId) + 1));
          expected.value = selection.get(row.rowId) ?? "";
          expected.oninput = () => selection.set(row.rowId,expected.value);
          cell.append(expected);
        }
      }
    }
    const paging = make("div",null,"actions");
    const back = generatorButton("Previous rows",() => { index -= generatorPageSize; renderRows(); });
    const forward = generatorButton("Next rows",() => { index += generatorPageSize; renderRows(); });
    back.disabled = !index;
    forward.disabled = index + generatorPageSize >= rows.length;
    paging.append(back,make("span",`${selection.size} selected · Rows ${index+1}–${Math.min(rows.length,index+generatorPageSize)} of ${rows.length}`),forward);
    tableHost.append(table,paging);
  }
  assertion.onchange = () => {
    for (const key of selection.keys()) selection.set(key,undefined);
    renderRows();
  };

  let config, editEpoch = 0;
  const quickForm = make("fieldset");
  const quickNotice = make("p",null,"muted");
  const overrides = {};
  const settingNames = ["preset","required","min","max","pattern"];
  const identity = {
    suiteId:initial.suiteId,field:{
      pageUrl:target.page,elementId:target.id,fingerprint:target.targetIdentity,revision:String(target.revision),kind:field.kind,
    },
  };
  const quickContext = () => ({...identity,overrides:{...overrides}});
  const sourceNotes = new Map();
  function showResolution(settings,resolution,apply) {
    for (const key of settingNames) {
      const raw = key === "pattern" ? settings.pattern?.source : settings[key];
      if (apply) config.fields[key].value = raw === undefined ? "" : String(raw);
      const display = raw === undefined ? "Unknown" : key === "pattern" ? JSON.stringify(raw) : String(raw);
      const source = resolution.selected[key];
      sourceNotes.get(key).textContent = display + (source === "unknown" ? "" : " · " + generatorSourceLabels[source]);
    }
    config.fields.patternSupport.value = settings.pattern?.support ?? "review";
    config.update();
    const reasons = {
      stale:"catalogue revision is stale",identity:"field identity does not match",unconfirmed:"source is unconfirmed",
    };
    quickNotice.textContent = [
      resolution.conflicts.length ? "Sources differ for " + resolution.conflicts.join(", ") + ". Review the effective settings above." : "",
      ...resolution.excluded.map(({source,reason}) => `${generatorSourceLabels[source]} excluded because ${reasons[reason]}.`),
      settings.pattern?.support === "review" ? "The pattern requires review. It will not be used to generate matching values." : "",
    ].filter(Boolean).join(" ");
    quickNotice.className = quickNotice.textContent ? "note" : "muted";
  }
  const datasetName = make("input");
  datasetName.type = "text";
  datasetName.autocomplete = "off";
  datasetName.placeholder = "Dataset name";
  datasetName.setAttribute("aria-label","Dataset name");
  async function savePreview(name) {
    if (!preview) throw Error("Preview the generated values first.");
    const existing = !name && dataset ? {id:dataset.datasetId,revision:dataset.revision,hash:dataset.contentHash} : undefined;
    quickForm.disabled = true;
    try {
      return await generatorRequest("quick-save",{quick:quickContext(),config:preview.config,
        selection:{name,digest:preview.digest,saved:existing}});
    } finally {
      quickForm.disabled = false;
    }
  }

  footer.append(generatorButton("Use values",() => operation(async () => {
    if (!selection.size) throw Error("Select at least one row.");
    if (draft !== initial || currentBlock(block.key)?.target?.targetIdentity !== target.targetIdentity ||
        currentBlock(block.key)?.target?.revision !== target.revision) throw Error("The working copy changed. Reopen this step.");
    const chosen = [...selection].map(([id,text]) => {
      if (!assertion.value) return { id };
      let expected;
      try { expected = JSON.parse(text); } catch { throw Error("Review each expectation as a quoted JSON string."); }
      if (typeof expected !== "string" || expected !== expected.replace(/\s+/g," ").trim())
        throw Error("Enter the exact rendered text after whitespace is collapsed and trimmed.");
      return { id, expected };
    });
    if (assertion.value && !confirm("Use these reviewed expected results for the selected rows?")) return;
    const pinned = quick ? await savePreview() : dataset;
    if (!pinned) throw Error("Open a dataset revision first.");
    if (!dialog.open || draft !== initial || currentBlock(block.key)?.target?.targetIdentity !== target.targetIdentity)
      throw Error("The working copy changed. Reopen this step.");
    remember();
    draft = {...draft,iterations:{
      kind:"ui-iterations/v1",dataset:{id:pinned.datasetId,revision:pinned.revision,hash:pinned.contentHash},
      fill:block.key,target:{id:target.id,page:target.page,revision:target.revision,identity:target.targetIdentity},
      assertion:assertion.value || undefined,rows:chosen,
    }};
    draw(true);
    anchor.replaceWith(textValueControls(currentBlock(block.key)));
    dialog.close();
  })));
  if (quick) {
    config = generatorFields({}, {quick:true,field});
    quickForm.append(config.node);
    config.fields.patternSupport.disabled = true;
    for (const key of settingNames) {
      const note = make("small",null,"muted");
      note.id = "quick-setting-" + key;
      config.fields[key].setAttribute("aria-describedby",note.id);
      config.fields[key].parentElement.append(note);
      sourceNotes.set(key,note);
    }
    function invalidatePreview() {
      editEpoch++;
      preview = undefined;
      setRows([]);
    }
    function editSettings(event) {
      const key = settingNames.find(name => config.fields[name] === event.target);
      if (key) {
        const value = event.target.value;
        const parsed = value === "" ? null : key === "min" || key === "max" ? Number(value) :
          key === "required" ? value === "true" : value;
        overrides[key] = parsed;
        sourceNotes.get(key).textContent = (parsed === null ? "Unknown" : String(parsed)) + " · Your override";
        if (key === "pattern") config.fields.patternSupport.value = /^[A-Za-z0-9]+$/.test(value) ? "literal-v1" : "review";
      }
      invalidatePreview();
    }
    config.node.oninput = editSettings;
    config.node.onchange = editSettings;
    async function loadSources(reset) {
      if (reset) {
        for (const key of settingNames) delete overrides[key];
        invalidatePreview();
      }
      const epoch = editEpoch;
      const result = await generatorRequest("quick-context",{quick:quickContext()});
      if (dialog.open && epoch === editEpoch) showResolution(result.settings,result.resolution,true);
    }
    content.append(quickForm,quickNotice,generatorButton("Reset inherited settings",() => operation(() => loadSources(true))),
      generatorButton("Preview",() => operation(async () => {
        const epoch = editEpoch;
        const result = await generatorRequest("preview",{quick:quickContext(),config:config.read()});
        if (!dialog.open || epoch !== editEpoch) return;
        preview = result;
        showResolution(result.config,result.resolution,true);
        setRows(generatorRows(preview.cases));
      })));
    void operation(() => loadSources(false));
    footer.append(datasetName,generatorButton("Save to Generators",() => operation(async () => {
      if (!datasetName.value.trim()) throw Error("Enter a dataset name.");
      dataset = await savePreview(datasetName.value);
      status.textContent = `Saved ${dataset.name} · v${dataset.revision}.`;
    })));
  } else {
    const search = make("input");
    search.type = "search";
    search.setAttribute("aria-label","Search datasets by name");
    let offset = 0;
    async function open(id,revision) {
      const data = await openGeneratorRevision(id,revision);
      setRows(data.rows,data);
      status.textContent = `${data.name ?? "Private selection"} · revision ${data.revision} · ${data.rows.length} rows`;
    }
    async function list() {
      const response = await generatorRequest("list",{query:search.value,offset});
      const select = make("select");
      select.setAttribute("aria-label","Saved dataset");
      select.append(new Option("Choose a dataset",""),...response.datasets.map(item => new Option(item.name,item.id)));
      const version = make("select");
      version.setAttribute("aria-label","Dataset revision");
      datasetChoices.replaceChildren(select,version);
      const fillRevisions = async (start = 0) => {
        version.replaceChildren();
        if (!select.value) return;
        const result = await generatorRequest("revisions",{id:select.value,offset:start});
        const next = result.nextOffset;
        version.append(...result.revisions.map(revision => new Option(`Revision ${revision}`,String(revision))));
        if (next !== null) version.append(new Option("More revisions…","more:"+next));
        if (start) version.append(new Option("Latest revisions…","more:0"));
        await open(select.value,Number(version.value));
      };
      select.onchange = () => operation(() => fillRevisions());
      version.onchange = () => operation(() => version.value.startsWith("more:") ?
        fillRevisions(Number(version.value.slice(5))) : open(select.value,Number(version.value)));
      if (offset) datasetChoices.append(generatorButton("Previous datasets",() => operation(async () => { offset -= 100; await list(); })));
      if (response.nextOffset !== null) datasetChoices.append(generatorButton("More datasets",() => operation(async () => { offset = response.nextOffset; await list(); })));
    }
    content.append(search,generatorButton("Search",() => operation(async () => { offset = 0; await list(); })));
    void operation(async () => {
      await list();
      if (previous) await open(previous.dataset.id,previous.dataset.revision);
    });
  }
}

document.addEventListener("open-generators", () => {
  const host = $("text-generators");
  if (host.childElementCount) return;
  const actions = make("div",null,"actions");
  const library = make("div");
  const editor = make("div");
  const feedback = make("p",null,"muted");
  feedback.setAttribute("role","status");
  host.append(actions,feedback,library,editor);
  let saved, generated, config, rows = [], page = 0, dirty = false, pending = false;
  const invalidEdits = new Map();
  const chosen = new Set();
  const allowDiscard = () => !dirty || confirm("Discard unsaved changes to this dataset?");
  const name = make("input");
  name.type = "text";
  name.maxLength = 120;
  name.autocomplete = "off";
  name.oninput = () => { dirty = true; };
  const label = make("label","Dataset name");
  label.append(name);
  const configHost = make("div");
  const configurationActions = make("div",null,"actions");
  configurationActions.setAttribute("role","group");
  configurationActions.setAttribute("aria-label","Generator configuration actions");
  const rowActions = make("div",null,"actions");
  rowActions.setAttribute("role","group");
  rowActions.setAttribute("aria-label","Dataset results actions");
  const results = make("div");
  editor.append(make("h3","Text"),label,configHost,configurationActions,rowActions,results);

  async function act(callback) {
    if (pending) return;
    pending = true;
    feedback.textContent = "";
    feedback.className = "muted";
    host.setAttribute("aria-busy","true");
    try { await callback(); }
    catch (error) { feedback.className = "error"; feedback.textContent = error.message; }
    finally { pending = false; host.removeAttribute("aria-busy"); }
  }

  function loadFields(value) {
    config = generatorFields(value);
    config.node.oninput = () => { dirty = true; };
    configHost.replaceChildren(config.node);
  }

  function fresh() {
    saved = generated = undefined;
    rows = [];
    page = 0;
    chosen.clear();
    invalidEdits.clear();
    name.value = "";
    loadFields();
    dirty = false;
    render();
  }

  function reopen(revision) {
    saved = revision;
    generated = undefined;
    name.value = revision.name ?? "";
    rows = revision.rows;
    page = 0;
    chosen.clear();
    invalidEdits.clear();
    loadFields(revision.generated.config);
    dirty = false;
    render();
    feedback.textContent = `Opened revision ${revision.revision}.`;
  }

  const search = make("input");
  search.type = "search";
  search.setAttribute("aria-label","Search saved datasets");
  search.placeholder = "Search saved datasets";
  const listing = make("div");
  library.append(search,generatorButton("Search", () => act(() => list())),listing);
  async function list(offset = 0) {
    const response = await generatorRequest("list",{query:search.value,offset});
    const items = response.datasets.map(item => {
      const revisionBox = make("div",null,"actions");
      const row = make("div",null,"actions");
      const open = revision => act(async () => {
        if (allowDiscard()) reopen(await openGeneratorRevision(item.id,revision,{includeOriginals:true}));
      });
      const revisions = async (start = 0) => {
        const data = await generatorRequest("revisions",{id:item.id,offset:start});
        revisionBox.replaceChildren(...data.revisions.map(revision => generatorButton(`Open v${revision}`,() => open(revision))));
        if (data.nextOffset !== null) revisionBox.append(generatorButton("More revisions",() => act(() => revisions(data.nextOffset))));
      };
      row.append(generatorButton(`${item.name} · v${item.revision} · ${item.rowCount} rows`,() => open(item.revision)),
        generatorButton("Revisions",() => act(() => revisions())), revisionBox);
      return row;
    });
    listing.replaceChildren(...items);
    if (!items.length) listing.append(make("p","No saved datasets found.","muted"));
    if (offset) listing.append(generatorButton("Previous datasets",() => act(() => list(Math.max(0,offset - 100)))));
    if (response.nextOffset !== null) listing.append(generatorButton("More datasets",() => act(() => list(response.nextOffset))));
  }

  async function generate() {
    if (rows.length && !confirm("Replace the current table with a new generated preview?")) return;
    const preview = await generatorRequest("preview",{config:config.read()});
    const previous = new Map(rows.map(row => [row.rowId,row.value]));
    rows = generatorRows(preview.cases);
    const retained = rows.filter(row => previous.has(row.rowId));
    const changed = retained.filter(row => previous.get(row.rowId) !== row.value).length;
    generated = preview;
    chosen.clear();
    invalidEdits.clear();
    page = 0;
    dirty = true;
    render();
    feedback.textContent = `${rows.length} generated · ${rows.length - retained.length} added · ${previous.size - retained.length} removed · ${changed} values changed.`;
  }

  function draftDataset(duplicate = false, requireName = true) {
    if (requireName && !name.value.trim()) throw Error("Enter a dataset name.");
    if (!rows.length) throw Error("Generate or add a dataset row first.");
    if (invalidEdits.size) throw Error("Correct the invalid JSON strings before continuing.");
    const draftConfig = config.read();
    const active = generated?.config ?? saved?.generated.config;
    const isConfigChanged = active && Object.entries(draftConfig).some(([key,value]) =>
      JSON.stringify(value) !== JSON.stringify(active[key]));
    if (isConfigChanged) throw Error("Generate a new preview to apply configuration changes before saving.");
    return {
      name:name.value.trim() || undefined, rows:generatorRowPayload(rows),
      ...(saved && (duplicate ? {copy:{id:saved.datasetId,revision:saved.revision}} :
        {datasetId:saved.datasetId,baseRevision:saved.revision})),
      ...(generated || !saved ? {config:generated?.config ?? draftConfig,regenerate:!!saved} : {}),
    };
  }

  async function save(duplicate = false) {
    const data = await generatorRequest("save",{dataset:draftDataset(duplicate)});
    reopen(data);
    feedback.textContent = `Saved ${data.name} · revision ${data.revision}.`;
    await list();
  }

  function escapedValue(input) {
    try {
      const value = JSON.parse(input);
      if (typeof value === "string") return value;
    } catch {}
    throw Error('Enter a JSON string, including its quotes.');
  }

  async function exportValues(format) {
    if (invalidEdits.size) throw Error("Correct the invalid JSON strings before exporting.");
    const affected = chosen.size ? rows.filter(row => chosen.has(row.rowId)) : rows;
    const result = await generatorRequest("export",{format,values:affected.map(row => row.value)});
    if (result.formulaWarning && !confirm("Some CSV values may be interpreted as formulas by spreadsheets. Download the exact values?")) return;
    generatorDownload(result.contents,result.type,"text-values."+format);
  }

  function render() {
    removeSelected.disabled = !chosen.size;
    results.replaceChildren();
    const active = generated ?? saved?.generated;
    if (saved && !generated) {
      const provenance = saved.provenance;
      if (provenance?.resolution) {
        const details = make("details",null,"workspace-help");
        const list = make("ul");
        for (const [key,source] of Object.entries(provenance.resolution.selected)) {
          const value = key === "pattern" ? active.config.pattern?.source : active.config[key];
          list.append(make("li",`${key} · ${value === undefined ? "Unknown" : JSON.stringify(value)} · ${generatorSourceLabels[source]}`));
        }
        details.append(make("summary",`Saved generation sources · v${saved.revision}`),list);
        if (provenance.resolution.conflicts.length) details.append(make("p","Sources differed for " + provenance.resolution.conflicts.join(", ") + "."));
        for (const entry of provenance.resolution.excluded) details.append(make("p",`${generatorSourceLabels[entry.source]} excluded · ${entry.reason}`));
        results.append(details);
      } else if (provenance) {
        results.append(make("p","Per-setting sources are unavailable for this saved revision.","muted"));
      }
    }
    if (active?.omitted.length) results.append(generatorOmissions(active));
    if (!rows.length) return;
    const table = make("table",null,"generator-table");
    const head = table.createTHead().insertRow();
    for (const caption of ["Select","Value (JSON string)","Details","Order"]) head.append(make("th",caption));
    const body = table.createTBody();
    const counts = new Map();
    for (const row of rows) counts.set(row.value,(counts.get(row.value) ?? 0) + 1);
    for (const [offset,row] of rows.slice(page * generatorPageSize,(page + 1) * generatorPageSize).entries()) {
      const index = page * generatorPageSize + offset;
      const tr = body.insertRow();
      const selected = make("input");
      selected.type = "checkbox";
      selected.checked = chosen.has(row.rowId);
      selected.setAttribute("aria-label",`Select row ${index + 1}`);
      selected.onchange = () => {
        if (selected.checked) chosen.add(row.rowId); else chosen.delete(row.rowId);
        removeSelected.disabled = !chosen.size;
      };
      tr.insertCell().append(selected);
      const input = make("textarea");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.value = invalidEdits.get(row.rowId) ?? JSON.stringify(row.value);
      input.setAttribute("aria-label",`Value for row ${index + 1}`);
      input.onchange = () => {
        try {
          const value = escapedValue(input.value);
          invalidEdits.delete(row.rowId);
          input.setCustomValidity("");
          if (value === row.value) return;
          const original = row.original ?? (row.origin === "generated" ? {value:row.value,tags:row.tags} :
            active?.cases?.find(item => item.caseId === row.caseId));
          if (original) row.original = {value:original.value,tags:original.tags};
          row.value = value;
          row.origin = !row.caseId ? "manual" : original?.value === value ? "generated" : "edited";
          row.tags = row.origin === "generated" ? original.tags : [];
          if (row.origin === "edited") {
            if (original) row.lineageTags = original.tags;
          } else delete row.lineageTags;
          dirty = true;
          render();
        } catch (error) {
          invalidEdits.set(row.rowId,input.value);
          dirty = true;
          input.setCustomValidity(error.message);
          input.reportValidity();
        }
      };
      tr.insertCell().append(input);
      const tags = describeRowLineage(row);
      tr.insertCell().textContent = [
        `${row.value.length} UTF-16 · ${[...row.value].length} points · ${new TextEncoder().encode(row.value).length} bytes`,
        row.origin,tags,row.origin === "edited" && describeCurrentConstraints(row.value,active?.config),
        counts.get(row.value) > 1 ? "Duplicate value" : "",
      ].filter(Boolean).join(" · ");
      const order = make("div",null,"generator-row-actions");
      for (const [offset,caption] of [[-1,"Up"],[1,"Down"]]) {
        const move = generatorButton(caption,() => {
          [rows[index],rows[index+offset]] = [rows[index+offset],rows[index]];
          dirty = true;
          page = Math.floor((index + offset) / generatorPageSize);
          render();
        });
        move.disabled = !rows[index+offset];
        move.setAttribute("aria-label",`Move row ${index + 1} ${caption.toLowerCase()}`);
        order.append(move);
      }
      tr.insertCell().append(order);
    }
    const paging = make("div",null,"actions");
    const back = generatorButton("Previous rows",() => { page--; render(); });
    const forward = generatorButton("Next rows",() => { page++; render(); });
    back.disabled = page === 0;
    forward.disabled = (page + 1) * generatorPageSize >= rows.length;
    paging.append(back,make("span",`Rows ${page * generatorPageSize + 1}–${Math.min(rows.length,(page + 1) * generatorPageSize)} of ${rows.length}`),forward);
    results.append(table,paging);
  }

  actions.append(generatorButton("New dataset",() => { if (!pending && allowDiscard()) fresh(); }));
  configurationActions.append(
    generatorButton("Generate",() => act(generate),""),
    generatorButton("Reset configuration",() => { if (!pending && confirm("Reset generator settings?")) { loadFields(); dirty = true; } }),
  );
  const exportPanel = make("div",null,"generator-export");
  exportPanel.id = "generator-export-options";
  exportPanel.setAttribute("popover","auto");
  exportPanel.setAttribute("role","group");
  exportPanel.setAttribute("aria-label","Export formats");
  const exportTrigger = make("button","Export ▾","secondary");
  exportTrigger.type = "button";
  exportTrigger.setAttribute("aria-label","Export");
  exportTrigger.setAttribute("popovertarget",exportPanel.id);
  exportPanel.addEventListener("toggle",() => {
    if (!exportPanel.matches(":popover-open")) return;
    placeMenu(exportTrigger,exportPanel,true);
    exportPanel.querySelector("button")?.focus({preventScroll:true});
  });
  function exportChoice(label, callback) {
    return generatorButton(label,() => {
      exportPanel.hidePopover();
      exportTrigger.focus({preventScroll:true});
      return act(callback);
    });
  }
  const removeSelected = generatorButton("Remove selected",() => {
    if (pending || !chosen.size) return;
    rows = rows.filter(row => !chosen.has(row.rowId));
    for (const id of chosen) invalidEdits.delete(id);
    chosen.clear();
    dirty = true;
    page = Math.max(0,Math.min(page,Math.ceil(rows.length / generatorPageSize)-1));
    render();
  });
  rowActions.append(
    generatorButton("Save dataset",() => act(() => save()),""),
    generatorButton("Save as new",() => act(() => save(true))),
    generatorButton("Add row",() => act(() => {
      if (rows.length >= 5000) throw Error("Datasets support up to 5,000 rows.");
      rows.push({rowId:crypto.randomUUID(),value:"",origin:"manual"});
      dirty = true;
      page = Math.floor((rows.length - 1) / generatorPageSize);
      render();
    })),
    removeSelected,
    generatorButton("Validate rows",() => act(async () => {
      const result = await generatorRequest("validate",{dataset:draftDataset(false,false)});
      feedback.textContent = `${result.count} rows valid for storage · ${result.duplicates} rows with duplicate values.`;
    })),
    exportTrigger,exportPanel,
  );
  exportPanel.append(
    ...["json","csv","txt"].map(format => exportChoice("Export " + format.toUpperCase(),() => exportValues(format))),
    exportChoice("Export manifest",() => {
      if (!saved || dirty) throw Error("Save the revision before exporting its manifest.");
      const {kind,revision,generated:{config,hash,omitted},edits,contentHash} = saved;
      generatorDownload(JSON.stringify({kind,revision,config,generatedHash:hash,omitted,edits,contentHash},null,2),
        "application/json","text-generator-manifest.json");
    }),
  );
  fresh();
  void act(() => list());
});
