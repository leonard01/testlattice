// Loaded alongside visual-model in the review page's inline module.
const vb = name => document.getElementById("vb-" + name);
const canvas = vb("canvas"), world = vb("world"), cards = vb("cards");
const expanded = new Set(), breaks = new Set();
let blocks = [], nodes = [], edges = [], positions = new Map(), selected;
const moved = new Map();
let scale = 1, pan = { x: 0, y: 0 }, drag;
let library = [], suite, generation = 0, serial = 0, busy = false;
let draft, history = editHistory(), clipboard, editingDetails = false;
const settings = vb("settings");
const newKey = () => "item-" + ++serial;
const canDiscard = () => !dirty || confirm("Discard the unsaved graphical test? This cannot be undone.");

function snapshot() {
  return { draft, blocks, links, selected, grouping, closedVisits: new Set(closedVisits), reconnect: new Map(reconnect), expanded: new Set(expanded), breaks: new Set(breaks), moved: new Map(moved) };
}

function updateTools() {
  vb("undo").disabled = !history.canUndo;
  vb("redo").disabled = !history.canRedo;
  vb("paste").disabled = !clipboard || hasBranches();
  vb("add").title = placement() ? "Add at end" : "Add unconnected";
  vb("row-verification").hidden = !rowVerificationEdge();
}

function remember(before = snapshot()) {
  if (!draft) return;
  history.remember(before);
  updateTools();
}

function restore(direction) {
  if (!draft || !(direction === "undo" ? history.canUndo : history.canRedo)) return;
  const state = history[direction](snapshot());
  ({ draft, blocks, selected, links, grouping, closedVisits, reconnect } = state);
  vb("group").checked = grouping;
  expanded.clear();
  breaks.clear();
  moved.clear();
  for (const item of state.expanded) expanded.add(item);
  for (const item of state.breaks) breaks.add(item);
  for (const [id, point] of state.moved) moved.set(id, point);
  if (busy) void refresh();
  status("");
  draw(true);
}

function pageOptions(control, suiteId, current) {
  const urls = draft && draft.suiteId === suiteId ? [...draftPages()] : suiteId ? projectedPages(suiteId).map(p => p.url) : [];
  control.replaceChildren(new Option("Choose a page", ""), ...urls.map(url => new Option(url, url)));
  if (current && !urls.includes(current)) control.append(new Option("Unavailable · " + current, current));
  control.value = current ?? "";
}

function startingPages(suiteId) {
  return projectedPages(suiteId).filter(p=>p.sources.some(source=>source.startingPage)).map(p=>p.url);
}

function initialPage(suiteId, configured) {
  const pages=startingPages(suiteId);
  return configured || (pages.length===1 ? pages[0] : undefined);
}

function beginProperties(panel) {
  const pages=startingPages(draft.suiteId);
  const label=make("label","Starting page"), picker=make("select");
  picker.setAttribute("aria-label","Starting page");
  picker.add(new Option("Choose a starting page",""));
  for (const url of pages) picker.add(new Option(url,url));
  if (draft.page && !pages.includes(draft.page)) picker.add(new Option("Unavailable · "+draft.page,draft.page));
  picker.value=draft.page ?? "";
  picker.onchange=()=>{
    remember();
    draft={...draft,page:picker.value || undefined};
    // Keep every downstream binding intact. Recheck the path on redraw.
    draw(true);
    if (blocks.length) status("Starting page changed. Check dependent steps and validate again.");
  };
  label.append(picker);
  panel.append(label);
  if (!pages.includes(draft.page)) panel.append(make("p",pages.length ?
    "Choose the starting page here before verifying or approving." :
    "Mark a starting page in Elements, then refresh this suite. You can save this draft.","vb-warning"));
}

function showSettings(edit) {
  editingDetails = edit;
  const source = edit ? draft : undefined;
  const suites = suiteCatalogue.suites.filter(item => item.kind === "named");
  vb("suite").replaceChildren(new Option("Choose a suite", ""), ...suites.map(s => new Option(suiteLabel(s), s.id)));
  vb("suite").value = source?.suiteId ?? activeSuiteId;
  const locked = binding?.fileId || binding?.base;
  vb("suite").disabled = edit && (!!locked || dirty || !binding?.stamp);
  vb("move-help").textContent = !edit ? "Choose a named suite for this graphical test." :
    locked ? "Approved revisions and their working copies stay in their original suite. Use Save as new for an independent draft." :
    vb("suite").disabled ? "Save draft before moving it to another suite." :
    "Choose another suite to move this saved draft. All pages, controls and flow versions must be available there. Suite-specific components and reviewed destinations cannot move.";
  vb("name").disabled = vb("description").disabled = false;
  vb("settings-title").textContent = edit ? "Test details" : "New graphical test";
  vb("create").textContent = edit ? "Apply changes" : "Create test";
  vb("name").value = source?.name ?? "";
  vb("description").value = source?.description ?? "";
  vb("settings-error").textContent = suites.length ? "" : "Create a named suite under Elements first.";
  settings.showModal();
  vb("name").focus();
}

vb("new").onclick = () => showSettings(false);
vb("details").onclick = () => showSettings(true);
vb("cancel").onclick = () => settings.close();
vb("suite").onchange = () => {
  if (!editingDetails) return;
  const moving = vb("suite").value !== draft.suiteId;
  vb("create").textContent = moving ? "Move draft" : "Apply changes";
  vb("name").disabled = vb("description").disabled = moving;
  vb("settings-error").textContent = "";
};
vb("form").onsubmit = event => {
  event.preventDefault();
  const suiteId = vb("suite").value, name = vb("name").value.trim();
  const chosen = suiteCatalogue.suites.find(s => s.kind === "named" && s.id === suiteId);
  if (!name || !chosen) {
    vb("settings-error").textContent = "Enter a test name and choose an existing named suite.";
    return;
  }
  if (editingDetails && draft.suiteId !== suiteId) {
    if (name !== draft.name || vb("description").value !== draft.description) {
      vb("settings-error").textContent = "Return to the original suite and save the name or description before moving.";
      return;
    }
    return moveSavedDraft(chosen);
  }
  const next = { name, description: vb("description").value, suiteId, suiteName: chosen.name,
    page: initialPage(suiteId,editingDetails ? draft.page : undefined) };
  if (editingDetails) {
    remember();
  } else {
    if (!canDiscard()) return;
    clear();
    if (activeSuiteId !== suiteId) applyWorkspaceSuite(suiteId);
    selected = "start";
    links = [{ from: "start", to: "end" }];
  }
  draft = next;
  settings.close();
  status("");
  draw(true);
};

function insertBlock(block, before = placement(), edge) {
  if (!draft) return;
  if (blocks.length >= 500) return status("Draft limit reached. Split the test before adding more nodes.",true);
  if (hasBranches() || block.kind==="IF") return insertConditional(block,before,edge);
  if (before && !graph.prior.has(before)) return status("Choose an existing arrow or add unconnected.", true);
  remember();
  status("");
  links = splitEdge(links, before, block.key);
  blocks = [...blocks, block];
  selected = block.key;
  draw(true);
}

function addNode(kind,edge,rowTextFrom) {
  const before = edge?.to ?? placement();
  const page = pagesOf(items.get(edge?.from ?? graph.prior.get(before))).exit;
  const block = kind === "IF" ? {key:newKey(),kind,join:newKey(),
    condition:{op:"AND",children:[{type:"exists"}]},timeoutMs:0} :
    draftSlot(kind,newKey(),kind === "Reusable flow" ? undefined : page);
  if (kind === "Verification") Object.assign(block,{assertion:"find-text",scope:"page",...(rowTextFrom && {rowTextFrom})});
  insertBlock(block,before,edge);
}

const nodeTypes = [...palette,"IF"];
const addLabel = kind => "Add " + (kind === "IF" ? kind : kind.toLowerCase());
vb("add").onclick = () => showInsertion(vb("add"));

function rowVerificationEdge() {
  if (!draft?.iterations || !graph.complete || grouping || hasBranches()) return;
  const edge = links.find(link => currentBlock(selected)?.kind === "Action" && link.from === selected) ??
    links.find(link => link.to === placement());
  return rowVerificationSource(edge) ? edge : undefined;
}

function rowVerificationSource(edge) {
  const fill = currentBlock(draft?.iterations?.fill);
  if (!edge || fill?.action !== "fill" || fill.kind !== "Action" || !graph.complete || hasBranches()) return;
  for (let key = edge.from; key; key = graph.prior.get(key)) {
    if (key === fill.key) return fill;
  }
}

vb("row-verification").onclick = () => {
  const edge = rowVerificationEdge();
  if (edge) showInsertion(vb("row-verification"),edge,true);
};

// Native popovers provide light dismissal, focus return and Escape.
for (const trigger of [vb("more"),vb("view")]) {
  const panel = trigger.popoverTargetElement;
  panel.addEventListener("toggle", () => {
    if (!panel.matches(":popover-open")) return;
    placeMenu(trigger,panel,true);
    panel.querySelector("button:not([hidden]):enabled, input:enabled")?.focus({preventScroll:true});
  });
  panel.addEventListener("click", event => {
    if (event.target.closest("button")) panel.hidePopover();
  },true);
  panel.addEventListener("change", () => panel.hidePopover());
}
function placeMenu(trigger,panel,right=false) {
  const rect = trigger.getBoundingClientRect();
  const x = Math.min(right ? rect.right-panel.offsetWidth : rect.left,innerWidth-panel.offsetWidth-8);
  const y = rect.bottom+6+panel.offsetHeight<=innerHeight-8 ? rect.bottom+6 : rect.top-panel.offsetHeight-6;
  panel.style.left = Math.max(8,x)+"px";
  panel.style.top = Math.max(8,y)+"px";
}

// Keep the exact edge local to the open dialog. Two empty arms share a
// destination, so the successor alone cannot identify the intended branch.
function insertionButton(label,edge) {
  const trigger = button(label,()=>showInsertion(trigger,edge));
  trigger.setAttribute("aria-haspopup","dialog");
  trigger.setAttribute("aria-expanded","false");
  return trigger;
}

const insertionMenu = vb("insert-menu");
vb("insert-dismiss").onclick = () => insertionMenu.close();
insertionMenu.onclick = event => {
  if (event.target !== insertionMenu) return;
  const r = insertionMenu.getBoundingClientRect();
  if (event.clientX<r.left || event.clientX>r.right || event.clientY<r.top || event.clientY>r.bottom)
    insertionMenu.close();
};
insertionMenu.onkeydown = event => {
  const choices = [...insertionMenu.querySelectorAll("button:enabled")];
  const index = choices.indexOf(document.activeElement);
  const next = {ArrowUp:index-1,ArrowDown:index+1,Home:0,End:choices.length-1}[event.key];
  if (next === undefined) return;
  event.preventDefault();
  choices[(next+choices.length)%choices.length].focus();
};

function showInsertion(trigger,connection,verificationOnly=false) {
  const edge = connection && links.find(e=>e.from===connection.from && e.to===connection.to && e.arm===connection.arm);
  if (!draft || (connection && (!edge || grouping))) return status("Choose a current connection in the ungrouped graph.",true);
  const scope = [...(graph.ancestors?.get(edge?.from) ?? [])];
  if (edge?.arm) scope.push({id:edge.from,arm:edge.arm});
  const branch = scope.map(s=>s.id+" "+s.arm).join(" / ");
  vb("insert-label").textContent = verificationOnly ? "Add verification" : branch ? "Insert on "+branch : edge ? "Insert node" : "Add Step";
  vb("insert-position").textContent = edge ? edgeName(edge) : placement() ? "At the end of this test" : "Add unconnected";
  const options = vb("insert-options");
  options.replaceChildren();
  const graphAtOpen = links;
  function choose(add) {
    insertionMenu.close();
    if (links !== graphAtOpen || (edge && !links.includes(edge))) return status("Connection changed. Choose it again.",true);
    add();
    if (links !== graphAtOpen) {
      vb("properties").scrollTop = 0;
      cards.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }
  }
  const rowSource = rowVerificationSource(edge ?? links.find(link => link.to === placement()));
  if (rowSource && !grouping && blocks.length < 500)
    options.append(button(rowTextLabel,()=>choose(()=>addNode("Verification",edge,rowSource.key))));
  for (const kind of verificationOnly ? ["Verification"] : nodeTypes) {
    if (kind === "IF" && (grouping || !graph.complete || (!edge && !placement()) || scope.length>=3 || blocks.length>=499)) continue;
    const option = button(kind==="IF" ? "IF condition" : kind,()=>choose(()=>addNode(kind,edge)));
    option.setAttribute("aria-label",addLabel(kind));
    option.disabled = blocks.length>=500;
    options.append(option);
  }
  if (!verificationOnly && edge && clipboard && !hasBranches() && blocks.length<500)
    options.append(button("Paste node",()=>choose(()=>insertBlock({...clipboard,key:newKey()},edge.to))));
  trigger.setAttribute("aria-expanded","true");
  insertionMenu.onclose = () => trigger.setAttribute("aria-expanded","false");
  insertionMenu.showModal();
  placeMenu(trigger,insertionMenu);
}

function editBlock(key, changes) {
  remember();
  if (!changes.reviewProof) {
    const boundary=blocks.find(b=>b.mode==="interaction" && (b.key===key || graph.prior.get(b.key)===key));
    if(boundary) blocks=replaceFields(blocks,boundary.key,{reviewProof:undefined});
  }
  blocks = replaceFields(blocks, key, changes);
  draw(true);
}

function manage(operation) {
  if (!draft) return;
  const block = currentBlock(selected);
  if (hasBranches()) return operation==="delete" && deleteConditional(block);
  if (operation === "paste" && clipboard) {
    const before = vb("detached").checked ? null : graph.next.get(selected) ?? placement();
    insertBlock({ ...clipboard, key: newKey() }, before);
  } else if (block) {
    if (operation === "copy") {
      clipboard = block;
      updateTools();
      status("Node copied within this draft.");
    } else if (operation === "duplicate") {
      insertBlock({ ...block, key: newKey() }, graph.next.get(selected) ?? null);
    } else if (operation === "delete") {
      if (!confirm("Delete this node from the draft? Saved sources stay unchanged.")) return;
      remember();
      blocks = blocks.filter(item => item !== block);
      links = removeVertex(links, selected);
      expanded.delete(selected);
      reconnect.delete(selected);
      selected = graph.next.get(selected) ?? graph.prior.get(selected) ?? "start";
      draw(true);
    } else {
      const next = swapNeighbour(graph, links, selected, operation === "earlier");
      if (next === links) return;
      remember();
      links = next;
      draw(true);
    }
  }
}

vb("detached").onchange = updateTools;
vb("suggest").onchange = () => draw();
vb("group").onchange = () => { remember(); grouping = vb("group").checked; draw(true); };
vb("cancel-link").onclick = cancelConnection;

vb("undo").onclick = () => restore("undo");
vb("redo").onclick = () => restore("redo");
vb("paste").onclick = () => manage("paste");
document.addEventListener("keydown", event => {
  if (pendingVisual || !draft || !vb("author").getClientRects().length || event.defaultPrevented || event.altKey ||
      event.isComposing || event.target.isContentEditable || event.target.closest("input,textarea,select,dialog") ||
      window.getSelection()?.toString()) return;
  const ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
  if (key === "escape" && connecting) cancelConnection();
  else if (key === "delete" && chosenEdge) cutLink(chosenEdge);
  else if (ctrl && key === "z") restore(event.shiftKey ? "redo" : "undo");
  else if (ctrl && !event.shiftKey && key === "c") manage("copy");
  else if (ctrl && !event.shiftKey && key === "v") manage("paste");
  else if (!ctrl && key === "delete") manage("delete");
  else return;
  event.preventDefault();
});

window.addEventListener("beforeunload", event => {
  if (dirty) { event.preventDefault(); event.returnValue = ""; }
});

// Keep drafts bound to their original suite. A workspace change elsewhere
// must never silently reassign nodes or erase the undo stack.
document.getElementById("workspace-suite").addEventListener("change", event => {
  if (!draft || !vb("author").getClientRects().length || event.target.value === draft.suiteId) return;
  if (!canDiscard()) {
    event.stopImmediatePropagation();
    event.target.value = draft.suiteId;
  } else clear();
}, true);

function button(label, click) {
  const control = make("button", label, "secondary");
  control.type = "button";
  control.onclick = click;
  return control;
}

function status(message, error = false) {
  vb("status").textContent = message;
  vb("status").dataset.error = String(error);
}

function populateFlowPicker(picker) {
  const choices = library.filter(item => item.flow);
  const pin = currentBlock(picker.dataset.key)?.reference;
  const warning = vb("pin");
  if (warning) {
    const matches = pin && choices.some(({flow}) => samePin(pin, flow));
    warning.textContent = !busy && pin && !matches ? "Pinned source changed or unavailable. The draft keeps the inspected version." : "";
  }
  picker.replaceChildren(new Option(busy ? "Loading flows…" : choices.length ? "Choose a flow" : "No saved flows", ""),
    ...choices.map((item, i) => new Option(item.label + " · " + item.url +
      (item.flow.journeyUnavailable ? " · unavailable" : ""), String(i))));
  picker.disabled = busy || !choices.length;
  picker.onchange = () => {
    if (!picker.value) return;
    const choice = choices[Number(picker.value)];
    picker.value = "";
    if (!pin || confirm("Replace this instance with " + choice.label + "? You can undo this change."))
      void openItem(choice, picker.dataset.key);
  };
}

function renderLibrary() {
  showRecords();
  if (vb("source")) populateFlowPicker(vb("source"));
  const options = vb("options");
  options.replaceChildren();
  const search = vb("search").value.trim().toLowerCase();
  for (const type of ["Saved flows", "Approved tests"]) {
    if (vb("filter").value && (type !== "Approved tests" || vb("filter").value !== "Approved")) continue;
    const entries = library.filter(item => item.type === type &&
      (item.label + " " + item.url).toLowerCase().includes(search));
    if (!entries.length) continue;
    options.append(make("h4", type));
    for (const item of entries) {
      const control = button((item.flow ? "+ " : "Open · ") + item.label, () => openItem(item));
      control.title = item.url;
      if (item.test) control.append(make("small", "Read-only · edit in the standard editor"));
      control.disabled = busy;
      control.append(make("small", item.url));
      options.append(control);
    }
  }
  if (library.length && !options.childElementCount) options.append(make("p", "No matching items."));
}

async function refresh() {
  invalidateCheck();
  if (draft) resultText("");
  if (draft && draft.suiteId !== activeSuiteId) {
    if (!vb("author").getClientRects().length) return;
    if (!suiteCatalogue.suites.some(s => s.id === draft.suiteId)) {
      ++generation;
      library = [];
      busy = false;
      renderLibrary();
      status("Draft suite unavailable. The draft is still in this tab.", true);
      return;
    }
    applyWorkspaceSuite(draft.suiteId);
    return;
  }
  if (suite !== activeSuiteId) {
    suite = activeSuiteId;
    vb("search").value = vb("filter").value = "";
    records = [];
    clear();
  }
  const token = ++generation;
  catalogues.clear();
  targetLoads.clear();
  for (const block of blocks) if (block.target || block.kind==="IF") loadTargets(block.page);
  if (vb("target")) {
    loadTargets(currentBlock(selected)?.page);
    vb("target").populate();
  }
  library = [];
  busy = true;
  renderLibrary();
  vb("prompt").textContent = suite ? "Loading suite…" : "Choose an active test suite above to see its saved flows and tests.";
  status(suite ? "Loading suite…" : "");
  if (!suite) { busy = false; return; }
  try {
    const result = await postSavedFlowTest("suite-choices", { suiteId: suite });
    if (token !== generation) return;
    pageSet = new Set(result.pages);
    records = result.visual ?? [];
    const tests = suiteCatalogue.suites.find(s => s.id === suite)?.tests ?? [];
    library = [
      ...result.flows.map(flow => ({ type: "Saved flows", flow, label: flow.name, url: flow.url })),
      ...tests.filter(test=>test.kind!=="graphical").map(test => ({ type: "Approved tests", test, label: test.title, url: test.sourceUrl ?? "" })),
    ];
    vb("prompt").textContent = records.length ? "Open a graphical draft or approved revision from the suite library." : library.length ? "Choose New Test, add a saved flow or inspect an approved test." :
      "Choose New Test to start from scratch. This suite has no compatible saved items yet.";
    status(result.credentialFlowsExcluded ? "Credential-backed flows are excluded." : "");
    return true;
  } catch (error) {
    if (token !== generation) return;
    vb("prompt").textContent = "Suite library unavailable. Refresh the library to retry.";
    status(error.message, true);
  } finally {
    if (token === generation) { busy = false; renderLibrary(); if (draft) draw(); }
  }
}

async function inspect(flow) {
  if (flow.journeyUnavailable) throw Error("Review the saved journey in Flows first.");
  if (flow.component) return requestJSON("/api/components/inspect", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(flow.component),
  });
  return postSavedFlowTest("inspect", { url: flow.url, id: flow.id, testName: flow.name,
    expectedRevision: flow.revision, expectedElementRevision: flow.elementRevision,
    expectedJourneyRevision: flow.journeyRevision });
}

async function openItem({ test, flow }, targetKey) {
  if (busy || suite !== activeSuiteId) return;
  const currentDraft = draft, currentBlocks = blocks;
  const before = draft ? placement() : undefined, currentLinks = links;
  const replace = test || blocks[0]?.approved;
  if (replace && !draft && blocks.length && !confirm("Replace this canvas? Saved tests and flows stay unchanged.")) return;
  const token = ++generation;
  busy = true;
  status("Loading definition…");
  renderLibrary();
  try {
    const view = flow ? await inspect(flow) : await requestJSON("/api/tests/" + encodeURIComponent(test.id)+"?canvas=1");
    if (token !== generation || suite !== activeSuiteId) return;
    if (currentDraft !== draft || currentBlocks !== blocks || currentLinks !== links) {
      status("The canvas changed during loading. Choose the item again.", true);
      return;
    }
    safeStandardView(view,sensitiveDraft);
    const block = { key: newKey(), view, approved: !!test, ...(test && {fileId:test.id}) };
    if (draft && flow) {
      projectPath([block], new Set());
      const reference = { ...flow };
      if (targetKey) {
        const target = blocks.find(b => b.key === targetKey);
        if (target?.kind !== "Reusable flow") throw Error("The chosen draft node has changed.");
        remember();
        if (target.view) {
          expanded.delete(targetKey);
          for (const key of moved.keys()) if (key.startsWith(targetKey + "/")) moved.delete(key);
        }
        blocks = replaceFields(blocks, targetKey, { view, reference });
        draw(true);
      } else insertBlock({ ...block, kind: "Reusable flow", reference }, before);
      status("");
      return;
    }
    const next = [...(replace ? [] : blocks), block];
    projectPath(next, expanded); // Reject unsupported data before replacing the current view.
    if (replace && !canDiscard()) { status(""); return; }
    if (replace) clear();
    blocks = next;
    if (test && view.flowSource) expanded.add(block.key);
    selected = block.key;
    status(test ? "Read-only inspection. Open Standard editor to start a working copy." : "");
    draw(true);
  } catch (error) {
    if (token === generation) status(error.message + " Refresh the library or review the source.", true);
  } finally {
    if (token === generation) { busy = false; renderLibrary(); }
  }
}

function clear() {
  resetWorking();
  clearGraph();
  catalogues.clear();
  targetLoads.clear();
  if (busy) ++generation;
  busy = false;
  draft = clipboard = undefined;
  history = editHistory();
  blocks = [];
  selected = undefined;
  expanded.clear();
  breaks.clear();
  positions.clear();
  moved.clear();
  renderLibrary();
  draw();
}

const help = {
  Start: "The first arrow leads to the entry point.",
  End: "The path ends here. This preview does not execute the test.",
  Action: "The interaction uses the saved target. A timeout limits how long to look for it. A next-step wait is a maximum, not a fixed delay.",
  Verification: "The assertion checks the saved expectation. Inspect the target to see its scope.",
  "Page transition": "The destination includes the exact saved path and query.",
  "Reusable flow": "Expand to inspect this specific revision. Edit the source separately in Flows.",
};

function editingControls(node, panel) {
  const { block } = node;
  if (["IF","Join"].includes(block.kind)) return branchProperties(block,panel);
  configuration(node, panel);
  const tools = make("div", null, "vb-tools");
  for (const [id, text] of [["earlier", "Move earlier"], ["later", "Move later"], ["copy", "Copy"], ["duplicate", "Duplicate"], ["delete", "Delete node"]]) {
    if (hasBranches() && id!=="delete") continue;
    const control = button(text, () => manage(id));
    control.disabled = id === "earlier" && !predecessor(node.id) || id === "later" && !currentBlock(graph.next.get(node.id));
    if (id === "delete") control.classList.add("vb-delete");
    tools.append(control);
  }
  panel.append(tools);
}

function properties(node) {
  const panel = vb("properties");
  // Changing an assertion can redraw Properties before the browser dispatches toggle.
  const advanced = panel.querySelector(".vb-advanced");
  if (panel.dataset.selected !== node?.id) delete panel.dataset.advanced;
  else if (advanced) panel.dataset.advanced = advanced.open ? panel.dataset.selected : "";
  if (panel.dataset.selected !== node?.id) panel.scrollTop = 0;
  panel.dataset.selected = node?.id ?? "";
  panel.replaceChildren(make("h3", "Properties"));
  if (!node) {
    panel.append(make("p", "Select a node to inspect its configuration. Arrows show the saved order.", "muted"));
    return;
  }
  if (node.issue) panel.append(make("p", node.issue, "vb-warning"));
  if (node.visit) {
    panel.append(make("h4", node.label.slice(2)), make("p", node.title), make("p", node.detail),
      make("p", "Visit boundaries are display only. Turn off grouping to edit connections.", "muted"));
    if (node.visit.rows.length) panel.append(button(node.closed ? "Expand visit" : "Collapse visit", () => {
        remember();
        if (node.closed) closedVisits.delete(node.id);
        else closedVisits.add(node.id);
        draw(true);
      }));
    return;
  }
  const { step, source, block } = node;
  const action = step?.action, flow = block?.view?.flowSource;
  if (step && standardCanvas && !standardCanvas.readOnly)
    panel.append(button("Edit fields",()=>editCanonicalStep(step)));
  if (draft && node.id==="start") beginProperties(panel);
  const editable = draft && node.id === block?.key;
  if (editable) editingControls(node, panel);
  if (editable && block.reference) dependencyPanel(block, panel);
  const list = make("dl");
  function field(label, value) {
    if (value !== undefined && value !== null) list.append(make("dt", label), make("dd", value));
  }
  if (!editable) {
    field(node.kind + (node.number ? " · Step " + node.number : ""), node.title);
    field("Page", node.page);
  } else if (flow) field("Entry page", node.page);
  if (node.destination) field("Destination", node.destination);
  if (node.windowMs) field("Discovery observation window", node.windowMs / 1000 + " s during destination review only");
  if (flow) {
    field("Flow", flow.name + " · rev " + flow.revision);
    field("Flow ID", flow.id);
    if (node.kind === "Reusable flow") {
      field("Contents", node.detail);
      field("Instance", block.key);
      field("Component catalogue revision", block.reference?.component?.expectedRevision);
      const paths = flow.steps.flatMap(step => step.componentPath ? [step.componentPath.join(" → ")] : []);
      field("Dependencies", [...new Set(paths)].join("\n") || "No nested components listed");
      field("Exit element revision", flow.destinationElementRevision);
    }
    if (block.view.journeyRevision) field("Journey revision", block.view.journeyRevision);
    field("Entry element revision", flow.elementRevision);
    field("Component path", source?.componentPath?.join(" → "));
  }
  if (step) {
    field("Type", source?.action ?? action.kind);
    field("Target", source?.element ?? (action.target && JSON.stringify(action.target)));
    field("Element ID", source?.elementId);
    field("After step", source?.afterStepId);
    field("Input", action.value === "" ? "Empty string" : action.value);
    field("Key", action.key);
    field("Expected result", action.kind === "assert-visible" ? "Visible" : action.expected);
    field("Match", action.match);
    field("Requirement source", action.provenance);
    field("Scope", source?.region?.alias ?? action.scope);
    if (source?.elementId) {
      field("Target timeout", source.timeoutMs === undefined ? "Default" : flowTimeoutLabel(source.timeoutMs));
      field("Next step", source.waitForNextMs === undefined ? "Default" : nextStepWaitLabel(source.waitForNextMs));
    }
  }
  if (list.childElementCount) panel.append(list);
  if (!editable || flow) panel.append(make("p",
    draft && node.kind === "End" ? "The draft ends here. Editing this canvas does not run the test." : help[node.kind], "muted"));
  if (node.kind === "Reusable flow" && flow) {
    const toggle = button(expanded.has(node.id) ? "Collapse flow" : "Expand flow", () => {
      remember();
      if (expanded.has(node.id)) expanded.delete(node.id);
      else expanded.add(node.id);
      draw(true);
      vb("properties").querySelector(".vb-expand").focus({ preventScroll: true });
    });
    toggle.classList.add("vb-expand");
    panel.append(toggle);
    if (!draft && !block.approved) panel.append(button("Remove flow", () => {
      blocks = blocks.filter(item => item !== block);
      expanded.delete(node.id);
      breaks.delete(node.id);
      selected = undefined;
      draw(true);
    }));
  }
  if (draft && !hasBranches() && items.has(node.id)) {
    const from = graph.prior.get(node.id), to = graph.next.get(node.id);
    if (from) panel.append(button("Disconnect incoming arrow", () => cutLink({ from, to: node.id })));
    else if (reconnect.has(node.id) && !linkError(reconnect.get(node.id)))
      panel.append(button("Reconnect", () => commitLink(reconnect.get(node.id))));
    if (to) panel.append(button("Select outgoing arrow", () => inspectEdge({ from: node.id, to })));
  } else if (!standardCanvas && !draft && (node.kind === "End" || (node.kind === "Reusable flow" && !node.issue))) {
    panel.append(button(breaks.has(node.id) ? "Reconnect" : "Disconnect incoming arrow", () => {
      remember();
      if (breaks.has(node.id)) breaks.delete(node.id);
      else breaks.add(node.id);
      draw();
    }));
  }
}

function select(id) {
  chosenEdge = undefined;
  for (const path of vb("edges").children) path.removeAttribute("aria-pressed");
  selected = id;
  for (const card of cards.children) card.setAttribute("aria-pressed", String(card.dataset.id === id));
  const node = nodes.find(node => node.id === id);
  if (draft && node?.block) node.block = blocks.find(b => b.key === node.block.key);
  properties(node);
  if (draft) updateTools();
  paintMap();
}

function placeInsert(plus,a,b) {
  const horizontal = Math.abs(b.x-a.x)/cardWidth > Math.abs(b.y-a.y)/cardHeight;
  plus.style.left = (a.x+b.x+cardWidth)/2 + (horizontal ? 0 : 28) + "px";
  plus.style.top = (a.y+b.y+cardHeight)/2 + (horizontal ? 28 : 0) + "px";
}

// A move changes geometry only. Keep the existing buttons and listeners.
function repositionEdges() {
  if (hasBranches()) return paintBranches();
  let insertion = 0;
  const arrows = vb("edges").children, controls = vb("inserts").children;
  edges.forEach(({from,to,edge},i)=>{
    const a = positions.get(from), b = positions.get(to);
    if (edge && !grouping) placeInsert(controls[insertion++],a,b);
    arrows[i].setAttribute("d",connector(a,b,edge && !grouping ? 11 : 0));
  });
  drawPorts(true);
}

function paintEdges() {
  if (hasBranches()) return paintBranches();
  vb("inserts").replaceChildren();
  vb("edges").replaceChildren(...edges.map(({ from, to, edge }) => {
    if (edge && !grouping) {
      const a = positions.get(from), b = positions.get(to);
      const plus = insertionButton("+",edge);
      plus.className = "vb-insert";
      plus.dataset.before = edge.to;
      plus.setAttribute("aria-label", edge.to === "end" ? "Insert before End" :
        graph.complete ? "Insert before node " + slotNumber(edge.to) : "Insert before " + nameFor(edge.to));
      placeInsert(plus,a,b);
      vb("inserts").append(plus);
    }
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", connector(positions.get(from), positions.get(to), edge && !grouping ? 11 : 0));
    if (edge) {
      path.dataset.from = edge.from;
      path.dataset.to = edge.to;
      path.setAttribute("role", "button");
      path.setAttribute("tabindex", "0");
      path.setAttribute("aria-label", "Connection " + edgeName(edge));
      path.onclick = () => inspectEdge(edge);
      path.onkeydown = event => {
        if (["Enter", " ", "Delete"].includes(event.key)) {
          event.preventDefault();
          if (event.key === "Delete") cutLink(edge);
          else inspectEdge(edge);
        }
      };
    } else if (draft) path.dataset.preview = "true";
    return path;
  }));
  drawPorts();
}

function place(card) {
  const { x, y } = positions.get(card.dataset.id);
  card.style.transform = `translate(${x}px,${y}px)`;
}

function draw(layout = false) {
  drag = chosenEdge = connecting = linkDrag = undefined;
  vb("wire").removeAttribute("d");
  let problem;
  if (draft) {
    ({ shown: nodes, arrows: edges, problem } = visibleDraft());
    showCandidates();
  } else {
    nodes = blocks.length ? projectPath(blocks, expanded) : [];
    if (standardCanvas) {
      for (const node of nodes) if (node.step) node.number = standardCanvas.data.steps.indexOf(node.step)+1;
    }
    edges = connections(nodes, breaks);
    problem = nodes.length && pathProblem(nodes, edges);
    vb("candidates").replaceChildren();
  }
  vb("connect").hidden = !draft || hasBranches();
  vb("view").hidden = !draft;
  vb("more").hidden = !draft && !blocks.length;
  vb("draft-actions").hidden = vb("validate").hidden = vb("dirty").hidden = !draft;
  vb("verify").hidden = !draft && !(standardCanvas && standardCanvas.data===definition);
  vb("standard").hidden = !!standardCanvas || (!draft && !blocks[0]?.fileId);
  vb("empty").hidden = !!nodes.length;
  vb("path").dataset.error = String(!!problem);
  vb("path").textContent = !nodes.length ? "" : problem || "Connected preview · No execution";
  syncWorking();
  updateIdentity();
  vb("title").textContent = draft?.name ?? (blocks.length === 1 ? blocks[0].title ?? blocks[0].view.definition.title : "Test canvas");
  vb("details").hidden = vb("author").hidden = vb("summary").hidden = !draft;
  vb("row-verification").hidden = !draft;
  if (draft) {
    vb("summary").replaceChildren(make("strong", draft.suiteName), make("p", draft.description, "muted"));
    updateTools();
  }
  for (const key of ["layout", "fit", "clear", "in", "out"]) vb(key).disabled = !nodes.length;
  if (layout) {
    const initial = hasBranches() ? branchLayout() : autoLayout(nodes, !!draft);
    positions = standardCanvas ? reconcileLayout(initial,standardCanvas.layout ?? positions,cardWidth,cardHeight) : initial;
    if (standardCanvas) standardCanvas.layout = undefined;
    if (!grouping) for (const node of nodes) if (moved.has(node.id)) positions.set(node.id, moved.get(node.id));
  }
  cards.replaceChildren(...nodes.map(node => {
    const card = button("", () => activateCard(node.id));
    card.className = "vb-node";
    card.dataset.id = node.id;
    card.dataset.kind = node.kind;
    card.dataset.incomplete = String(!!node.incomplete);
    card.style.width = cardWidth + "px";
    card.style.height = cardHeight + "px";
    const broken = hasBranches() ? false : draft ? !grouping && items.has(node.id) &&
      ((node.id !== "start" && !graph.prior.has(node.id)) || (node.id !== "end" && !graph.next.has(node.id))) :
      node.issue || breaks.has(node.id);
    if (node.visitLabel) card.dataset.visit = node.visitLabel;
    if (node.issue) card.dataset.alert = "true";
    card.setAttribute("aria-invalid", String(!!broken));
    const label = node.label ?? ((node.visitLabel ? node.visitLabel + " · " : "") + node.kind + (node.number ? " · " + node.number : ""));
    const hint = node.kind === "Reusable flow" && node.block?.view ? (expanded.has(node.id) ? "− " : "+ ") : "";
    let caption = node.title, detail = node.detail ?? node.page ?? "Preview";
    if (node.kind === "Page transition" && node.destination && node.block?.view) {
      try {
        const url = new URL(node.destination);
        caption = url.pathname + url.search + url.hash;
        detail = url.host;
      } catch { /* Relative navigation retains its authored address. */ }
    } else if (node.kind === "Verification" && node.source) {
      caption = node.source.action + " · " + node.source.element;
    }
    card.append(make("span", hint + label), make("strong", caption),
      make("small", broken ? "Disconnected" : node.visit ? detail : node.issue || detail));
    card.title = [label, node.title, node.detail, node.issue].filter(Boolean).join(" · ");
    card.onfocus = () => select(node.id);
    if (hint) card.ondblclick = () => vb("properties").querySelector(".vb-expand").click();
    place(card);
    return card;
  }));
  select(nodes.find(node => node.id === selected)?.id ?? nodes[1]?.id);
  paintEdges();
  if (layout || !nodes.length) fit();
  refreshReview();
  refreshTools();
}

function transform() {
  world.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${scale})`;
  vb("scale").textContent = Math.round(scale * 100) + "%";
  canvas.style.backgroundPosition = pan.x + "px " + pan.y + "px";
  paintMap();
}

function fit() {
  fitOnResize = true;
  if (!nodes.length) { pan = { x: 0, y: 0 }; scale = 1; transform(); return; }
  const xs = nodes.map(n => positions.get(n.id).x), ys = nodes.map(n => positions.get(n.id).y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) + cardWidth - left, height = Math.max(...ys) + cardHeight - top;
  const gutter = draft && !hasBranches() ? 76 : 48;
  scale = Math.min(1, Math.max(1, canvas.clientWidth - gutter) / width, Math.max(1, canvas.clientHeight - gutter) / height);
  pan = { x: (canvas.clientWidth - width * scale) / 2 - left * scale,
    y: (canvas.clientHeight - height * scale) / 2 - top * scale };
  transform();
}

function zoom(factor, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
  fitOnResize = false;
  const next = Math.min(2.5, Math.max(.05, scale * factor));
  pan = { x: x - (x - pan.x) * next / scale, y: y - (y - pan.y) * next / scale };
  scale = next;
  transform();
}

function move(card, origin, dx, dy) {
  if (card) {
    shiftCards(card,origin,dx,dy);
    if (!drag) syncWorking();
    repositionEdges();
  } else {
    fitOnResize = false;
    pan = { x: origin.x + dx, y: origin.y + dy };
    transform();
  }
}

canvas.onpointerdown = event => {
  movedByPointer = false;
  if (event.button || !event.isPrimary || !nodes.length || event.target.closest(".vb-insert,.vb-port,path[role=button]")) return;
  const card = event.target.closest(".vb-node");
  (card ?? canvas).setPointerCapture(event.pointerId);
  if (card) select(card.dataset.id);
  drag = { card, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    origin: card ? positions.get(card.dataset.id) : pan };
};
canvas.onpointermove = event => {
  if (drag?.pointer !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!drag.started) {
    if (Math.hypot(dx, dy) < 3) return;
    drag.started = true;
    if (drag.card) remember();
  }
  move(drag.card, drag.origin, dx, dy);
};
canvas.onlostpointercapture = () => {
  if (drag?.started && drag.card) {
    movedByPointer = true;
    syncWorking();
  }
  drag = undefined;
};
canvas.onkeydown = event => {
  movedByPointer = false;
  const delta = { ArrowUp: [0,-1], ArrowRight: [1,0], ArrowDown: [0,1], ArrowLeft: [-1,0] }[event.key];
  if (!delta || !nodes.length) return;
  event.preventDefault();
  const card = event.target.closest(".vb-node");
  if (card) remember();
  move(card, card ? positions.get(card.dataset.id) : pan, delta[0] * 12, delta[1] * 12);
};
canvas.onwheel = event => {
  if (!nodes.length || event.ctrlKey) return;
  event.preventDefault();
  const rect = canvas.getBoundingClientRect();
  zoom(event.deltaY < 0 ? 1.1 : 1 / 1.1, event.clientX - rect.left, event.clientY - rect.top);
};
vb("toggle").onclick = () => {
  const panel = vb("library");
  panel.hidden = !panel.hidden;
  vb("toggle").setAttribute("aria-expanded", String(!panel.hidden));
  fit();
};
vb("fit").onclick = fit;
vb("layout").onclick = () => {
  if (!grouping && moved.size) { remember(); moved.clear(); }
  positions = hasBranches() ? branchLayout() : autoLayout(nodes,!!draft);
  for (const card of cards.children) place(card);
  repositionEdges();
  syncWorking();
  fit();
};
vb("in").onclick = () => zoom(1.2);
vb("out").onclick = () => zoom(1 / 1.2);
vb("clear").onclick = () => {
  if (!canDiscard()) return;
  clear();
  status("");
};
vb("refresh").onclick = refresh;
vb("search").oninput = renderLibrary;
initPersistence();
initReview();
initTools();
initSwitching();
initVerification();
document.addEventListener("open-visual-builder", () => { if (!switchingRecord) void refresh(); });
document.addEventListener("flow-suite-context", () => {
  if (!switchingRecord && suite !== activeSuiteId && !document.getElementById("visual-builder").hidden) refresh();
});
clear();
