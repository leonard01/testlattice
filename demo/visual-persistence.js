// Only authored fields cross this boundary. Never serialize inspection views,
// live locators, option lists, images, undo history or connection proposals.
let records = [], binding, baseline, lastGraph, dirty = false, validation, recoveryKey, pendingVisual = false;
const recoveryRoot = "testlattice:visual:v1:" + visualWorkspace + ":";
const fingerprint = data => JSON.stringify(data, (_, value) => value && typeof value === "object" && !Array.isArray(value) ?
  Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b))) : value);

function authoredGraph() {
  const {name, description, suiteId, page} = draft;
  return {schemaVersion:hasBranches()?2:1,name,description,suiteId,page,iterations:draft.iterations,links,grouping,expanded:[...expanded],
    closedVisits:[...closedVisits],moved:[...moved],blocks:blocks.map(({view, approved, target, ...item}) => {
      if (!target) return item;
      const {id,page,name,type,revision,targetIdentity} = target;
      return {...item,target:{id,page,name,type,revision,targetIdentity}};
    })};
}

function recoveryError(message = "") {
  vb("recovery-error").textContent = message;
}

function removeRecovery(key) {
  try { if (key) localStorage.removeItem(key); }
  catch { recoveryError("Browser recovery unavailable. Saved work is separate."); }
}

function resetWorking() {
  invalidateCheck();
  resetTools();
  ignoredIdeas.clear();
  removeRecovery(recoveryKey);
  recoveryKey = binding = baseline = lastGraph = validation = undefined;
  dirty = false;
  vb("result").textContent = "";
}

function resultText(message, error = false) {
  vb("result").textContent = message;
  vb("result").classList.toggle("vb-warning",error);
}

function syncWorking() {
  vb("lifecycle").hidden = !draft;
  if (!draft) return;
  const data = authoredGraph(), text = fingerprint(data);
  if (lastGraph === text) return;
  lastGraph = text;
  invalidateCheck();
  queueReview();
  resultText("");
  dirty = baseline !== text;
  vb("dirty").textContent = (dirty ? "Unsaved draft" : binding?.fileId ? "Approved v" + binding.version + " · working copy" :
    binding?.status || "Saved draft") + (binding?.base ? " · based on " + binding.base : "");
  const detach = vb("detach-iterations");
  detach.hidden = !data.iterations || data.blocks.some(block => block.key === data.iterations.fill && block.action === "fill");
  detach.onclick = () => {
    if (!confirm("Detach the dataset from this working copy?")) return;
    remember();
    draft = {...draft,iterations:undefined};
    draw(true);
  };
  vb("discard").disabled = !dirty;
  updateIdentity();
  recoveryError();
  if (!dirty) return removeRecovery(recoveryKey);
  if (data.iterations) {
    removeRecovery(recoveryKey);
    recoveryError("Save the draft to retain the dataset selection and reviewed expectations.");
    return;
  }
  try {
    if (sensitiveDraft(data)) {
      removeRecovery(recoveryKey);
      recoveryError("Possible credential data. Recovery disabled. Remove sensitive input.");
      return;
    }
    recoveryKey ??= recoveryRoot + draft.suiteId + ":" + crypto.randomUUID();
    const copy = JSON.stringify({version:1,record:binding,graph:data,updated:Date.now()});
    if (copy.length > 512000 || !localStorage.getItem(recoveryKey) &&
        Object.keys(localStorage).filter(k => k.startsWith(recoveryRoot)).length >= 12) throw Error();
    localStorage.setItem(recoveryKey,copy);
  } catch {
    recoveryError("Latest edits could not be recovered automatically. Save draft now or free browser storage.");
  }
}

const visualPost = (operation, data) => requestJSON("/api/visual-drafts/" + operation, {
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),
});
function addressOf({suiteId,testId,stamp,fileId}) { return {suiteId,testId,stamp,fileId}; }

async function duringOperation(task) {
  if (pendingVisual || busy || !suite || suite !== activeSuiteId) return;
  pendingVisual = true;
  const builder = document.getElementById("visual-builder");
  builder.inert = true;
  const selector = document.getElementById("workspace-suite");
  const disabled = selector.disabled;
  selector.disabled = true;
  try { await task(); }
  catch (error) {
    if (draft) resultText(error.message,true);
    else status(error.message,true);
  } finally {
    pendingVisual = false;
    builder.inert = false;
    selector.disabled = disabled;
  }
}

function hasSavedApproval() {
  return !!(draft && !dirty && binding?.fileId && binding.runnable);
}

function updateIdentity() {
  const id = draft?.suiteId ?? suite;
  const group = suiteCatalogue.suites.find(s=>s.id===id);
  const suiteName = group ? suiteLabel(group) : id ? "Suite unavailable" : "Select a suite";
  const approved = hasSavedApproval();
  const status = !draft ? (blocks.length ? "Read-only preview" : "Suite library") :
    approved ? "Saved" : !dirty && binding?.status==="Incomplete" ? "Saved draft" : "";
  vb("context").textContent = [draft ? "Graphical test" : "",status,suiteName].filter(Boolean).join(" · ");
  vb("dirty").dataset.state = dirty ? "unsaved" : approved ? "approved" : "saved";
  if (draft && vb("path").dataset.error!=="true")
    vb("path").textContent = approved ? "Saved revision · v"+binding.version : "Draft preview";
  vb("run-saved").hidden = !approved;
  vb("approve").hidden = !draft || approved;
  vb("save").classList.toggle("secondary",!dirty);
  vb("guidance").textContent = approved ? "Run the approved revision here or in Run Tests." :
    !draft?.page ? "Select a starting page on Begin test. You can save an incomplete draft." :
    "Verify previews this draft. Validate, review any warnings and approve to enable execution.";
}

let switchingRecord = false;
async function openInSuite(item,moved) {
  // Resolve the precise record again after switching, including stale drafts.
  // A name match or an older approved revision must never substitute for it.
  switchingRecord = true;
  try {
    clear();
    if (currentWorkspace !== "discovery") document.getElementById("nav-discovery").click();
    applyWorkspaceSuite(item.suiteId);
    document.getElementById("show-visual-builder").click();
    vb("filter").value = vb("search").value = "";
    if (vb("library").hidden) vb("toggle").click();
  } finally { switchingRecord = false; }
  if (!await refresh() || suite!==item.suiteId) return;
  const target = records.find(r=>item.stamp ? r.stamp===item.stamp && r.testId===item.testId : r.fileId===item.fileId);
  if (!target) return status("This record changed. Refresh Test Management and reopen the current version.",true);
  if (moved) {
    await restoreGraph(moved,target,moved);
    resultText("Draft moved. Validate again before approval.");
  } else await openRecord(target);
}

document.addEventListener("open-graphical-test",event=>{
  if (pendingVisual || !canDiscard()) return;
  const item=event.detail;
  void openInSuite(item.record ?? {suiteId:item.suiteId,fileId:item.id}).catch(error=>status(error.message,true));
});

function moveSavedDraft(destination) {
  if (dirty || !binding?.stamp || binding.base || binding.fileId || pendingVisual) return;
  if (!confirm("Move the saved draft to "+destination.name+"? Its dependencies will be checked first.")) return;
  return duringOperation(async()=>{
    vb("create").disabled = vb("cancel").disabled = vb("suite").disabled = true;
    settings.oncancel = e=>e.preventDefault();
    try {
      const response = await visualPost("move",{suiteId:binding.suiteId,testId:binding.testId,
        stamp:binding.stamp,destination:destination.id});
      settings.close();
      await openInSuite(response.record,response.graph);
    } catch(error) {
      if (settings.open) vb("settings-error").textContent = error.message;
      else status("Draft moved. Reopen in Test Management. "+error.message,true);
    } finally {
      settings.oncancel = null;
      vb("create").disabled = vb("cancel").disabled = vb("suite").disabled = false;
    }
  });
}

function setSaved(record) {
  binding = record;
  lastGraph = undefined;
  baseline = fingerprint(authoredGraph());
  records = [record,...records.filter(r => r.testId !== record.testId || r.fileId)];
  syncWorking();
  showRecords();
}

function persist(operation) {
  return duringOperation(async () => {
    const graph = authoredGraph();
    if (sensitiveDraft(graph)) throw Error("Remove sensitive data before continuing.");
    if (operation === "copy") {
      const name = prompt("Name for the new independent draft", graph.name + " copy")?.trim();
      if (!name) return;
      graph.name = name;
    }
    const data = {graph,suiteId:suite};
    if (binding && operation !== "copy") Object.assign(data,{testId:binding.testId,
      base:binding.fileId || binding.base,stamp:binding.stamp});
    if (operation === "approve") {
      if (!validation || (validation.review && !vb("ack").checked) ||
          !confirm("Approve this exact revision? Previous revisions will be retained. This will not run the test.")) return;
      data.ticket = validation.ticket;
      if (validation.review) data.review = validation.review;
      invalidateCheck();
      refreshReview();
    }
    const response = await visualPost(operation === "copy" ? "save" : operation,data);
    if (operation === "copy") {
      draft = {...draft,name:graph.name};
      history = editHistory();
    }
    vb("filter").value = vb("search").value = "";
    setSaved(response.record);
    if(operation==="approve") void refreshApprovedTests(response.record.fileId).catch(()=>{
      resultText("Approved. Refresh Run Tests to reload the catalogue.",true);
    });
    draw();
    resultText(operation === "approve" ? "Approved v" + response.record.version + " · choose Run saved revision" :
      response.record.status === "Incomplete" ? "Saved · incomplete. Validate to review." : "Draft saved");
  });
}

// Reconstruct only exact pins. The original reference remains editable when a
// source has disappeared. Never fill a stale pin from today's catalogue.
async function restoreGraph(data, record, saved) {
  const targets = new Map();
  const restored = [];
  for (const b of data.blocks) {
    const block = {...b};
    if (b.target || b.kind==="IF" && b.page) {
      if (!targets.has(b.page)) {
        const params = new URLSearchParams({suiteId:suite,url:b.page});
        targets.set(b.page,await requestJSON("/api/test-suites/targets?"+params).catch(() => null));
      }
      if (!b.target) { restored.push(block); continue; }
      const catalogue = targets.get(b.page);
      const current = catalogue?.elements.find(t => t.id === b.target.id);
      block.target = {actions:[],selector:"",...b.target};
      if (!targetProblem(block,catalogue)) block.target = {...current,...b.target};
    }
    if (b.reference && library.some(item => item.flow && samePin(b.reference,item.flow)))
      block.view = await inspect(b.reference).catch(() => undefined);
    restored.push(block);
  }
  if (data.suiteId !== suite || suite !== activeSuiteId) throw Error("Return to the original suite.");
  clear();
  binding = record;
  baseline = saved && fingerprint(saved);
  const {name,description,suiteId,page} = data;
  draft = {name,description,suiteId,iterations:data.iterations,page:initialPage(suiteId,page),suiteName:suiteCatalogue.suites.find(s => s.id === suite)?.name};
  blocks = restored;
  serial = Math.max(serial,...blocks.map(b => Number(b.key.slice(5))));
  links = data.links;
  grouping = vb("group").checked = data.grouping;
  closedVisits = new Set(data.closedVisits);
  for (const key of data.expanded) expanded.add(key);
  for (const [id,point] of data.moved) moved.set(id,point);
  for (const [url,value] of targets) if (value) catalogues.set(url,value);
  draw(true);
  status("");
}

function openRecord(item, duplicate = false) {
  return duringOperation(async () => {
    if (!canDiscard()) return;
    const {graph} = await visualPost("open",addressOf(item));
    if (duplicate) {
      const name = prompt("Duplicate as an independent saved draft",graph.name + " copy")?.trim();
      if (!name) return;
      graph.name = name;
      const response = await visualPost("save",{suiteId:suite,graph});
      records.unshift(response.record);
      item = response.record;
    }
    await restoreGraph(graph,item,graph);
  });
}

function removeRecord(item) {
  return duringOperation(async () => {
    const current = binding?.stamp === item.stamp;
    if (!confirm("Delete draft “" + item.name + "”" + (current && dirty ? " and discard unsaved edits" : "") +
      "? Approved revisions, history and flows stay unchanged.")) return;
    await visualPost("delete",addressOf(item));
    records = records.filter(r => r.stamp !== item.stamp);
    if (current) clear();
    showRecords();
  });
}

function showRecoveries() {
  const panel = vb("recoveries");
  panel.replaceChildren();
  if (!suite || busy) return;
  const prefix = recoveryRoot + suite + ":";
  try {
    for (const key of Object.keys(localStorage).filter(k => k.startsWith(prefix) && k !== recoveryKey)) {
      const row = make("div", "", "vb-record");
      panel.append(row);
      const raw = localStorage.getItem(key);
      try {
        const {version,record,graph,updated} = JSON.parse(raw);
        if (version !== 1 || ![1,2].includes(graph.schemaVersion) || graph.suiteId !== suite || !Number.isFinite(updated) ||
          !Array.isArray(graph.blocks) || sensitiveDraft(graph)) throw Error();
        const latest = record && records.find(r => r.testId === record.testId);
        const conflict = record && (!latest || (record.stamp || record.fileId) !== (latest.stamp || latest.fileId));
        row.append(make("strong", "Recovery · " + graph.name),
          make("small",new Date(updated).toLocaleString() + " · " +
            (record ? (record.fileId || record.base || record.name) + " · " +
              (latest && updated > latest.updated ? "newer edits" : "check saved version") : "never saved")));
        row.append(button(conflict ? "Recover as new" : "Recover", () => duringOperation(async () => {
          if (!canDiscard()) return;
          const response = await visualPost("restore",{suiteId:suite,graph});
          let saved;
          if (record && !conflict) saved = (await visualPost("open",addressOf(record))).graph;
          await restoreGraph(response.graph,conflict ? undefined : record,saved);
          if (!vb("recovery-error").textContent && localStorage.getItem(key) === raw) removeRecovery(key);
          showRecoveries();
          resultText(conflict ? "Recovered separately · save as new" : "Recovered · unsaved");
        })));
      } catch { row.append(make("p","Corrupt or unsupported recovery. Saved work is separate.","vb-warning")); }
      row.append(button("Discard recovery", () => {
        if (!confirm("Discard only this browser recovery?")) return;
        if (localStorage.getItem(key) === raw) removeRecovery(key);
        showRecoveries();
      }));
    }
  } catch { recoveryError("Browser recovery unavailable. Use Save draft."); }
}

function showRecords() {
  showRecoveries();
  const panel = vb("records");
  panel.replaceChildren();
  const filter = vb("filter").value, query = vb("search").value.trim().toLowerCase();
  if (busy) return;
  for (const item of records.filter(r => r.suiteId === suite && (!filter || r.status === filter) &&
      (r.name+" "+(r.page || "")).toLowerCase().includes(query))) {
    const row = make("div","","vb-record");
    row.dataset.kind = item.fileId ? "approved" : "draft";
    row.append(make("strong",item.name),make("small",item.status + (item.version ? " v" + item.version : "") +
      " · " + new Date(item.updated).toLocaleString()));
    if (item.fileId) {
      if(item.runnable) row.append(button("Run approved v"+item.version,()=>runRevision(item)));
      else row.append(make("small","Inspection only · validate and approve a new revision to run."));
      row.append(button("Inspect",() => duringOperation(async () => {
        const {definition,graph} = await visualPost("open",addressOf(item));
        vb("definition").textContent = JSON.stringify(definition,null,2);
        if (graph.schemaVersion===2) vb("definition").replaceChildren(conditionalOutline(graph));
        const flows = graph.schemaVersion===2 ? [] : graph.blocks.filter(b=>b.reference);
        vb("history-source").hidden = !flows.length;
        vb("history-source").open = false;
        vb("history").replaceChildren(...flows.map(b=>{
          const panel = make("section");
          panel.append(make("h4",b.key+" · "+pinLabel(b.reference)),
            make("p","Recorded canonical steps only. Original flow editor content may no longer be available."));
          for (const step of definition.steps.filter(s=>s.id.startsWith(b.key+"/")))
            panel.append(make("p",step.description+" · "+JSON.stringify(step.action)));
          return panel;
        }));
        vb("inspection").showModal();
      })));
      if (records.find(r => r.testId === item.testId) === item)
        row.append(button("Edit as draft",() => openRecord(item)));
    } else {
      row.append(button("Open draft",() => openRecord(item)),button("Delete draft",() => removeRecord(item)));
    }
    row.append(button("Duplicate",() => openRecord(item,true)));
    panel.append(row);
  }
}

function pinLabel(ref) {
  return ref.name + " · " + ref.stepCount + (ref.stepCount === 1 ? " step" : " steps") +
    " · " + ref.pageCount + (ref.pageCount === 1 ? " page · " : " pages · ") +
    (ref.component ? "component catalogue " + ref.component.expectedRevision :
      "flow " + ref.revision + " · elements " + ref.elementRevision + " · journey " + ref.journeyRevision);
}

function dependencyPanel(block,panel) {
  const pin = block.reference;
  const latest = library.find(({flow}) => flow && flow.id === pin.id && flow.url === pin.url &&
    flow.component?.groupId === pin.component?.groupId && flow.component?.suiteId === pin.component?.suiteId)?.flow;
  panel.append(make("p","Pinned · " + pinLabel(pin)),make("p","Latest · " +
    (latest && !latest.journeyUnavailable ? pinLabel(latest) : "unavailable. Review in Flows.")));
  if (!latest || latest.journeyUnavailable || samePin(pin,latest) && block.view) return;
  panel.append(button("Review update",() => duringOperation(async () => {
    const view = await inspect(latest);
    const summary = value => value ? value.definition.steps.slice(1).map((s,i) => {
      const source = value.flowSource.steps[i];
      return [(i+1) + ". " + s.description, source.element,
        "expected" in s.action && "Expected " + JSON.stringify(s.action.expected),
        "value" in s.action && "Input " + JSON.stringify(s.action.value),
        source.timeoutMs && "Timeout " + source.timeoutMs + " ms",
        source.waitForNextMs && "Wait up to " + source.waitForNextMs + " ms",
        source.destinationUrl,source.elementId && "Target " + source.elementId].filter(Boolean).join(" · ");
    }).join("\n") : "Exact source unavailable. Only the authored reference remains.";
    const content = vb("comparison");
    content.textContent = "Pinned · "+pinLabel(pin)+"\n"+summary(block.view)+"\n\nLatest · "+pinLabel(latest)+"\n"+summary(view);
    const review = vb("review-update");
    vb("accept-update").onclick = () => {
      review.close();
      if (currentBlock(block.key) !== block) return;
      remember();
      blocks = replaceFields(blocks,block.key,{reference:latest,view});
      draw(true);
      resultText("Instance updated. Review connections and validate again.");
    };
    review.showModal();
  })));
}

function initPersistence() {
  for (const id of ["save","copy","approve"]) vb(id).onclick = () => persist(id);
  vb("filter").onchange = renderLibrary;
  vb("run-saved").onclick = () => {
    if (!dirty && binding?.runnable && binding.fileId) runRevision(binding);
  };
  vb("discard").onclick = () => {
    if (binding) return openRecord(binding);
    if (canDiscard()) clear();
  };
  window.addEventListener("storage",event => { if (event.key?.startsWith(recoveryRoot)) showRecoveries(); });
}
