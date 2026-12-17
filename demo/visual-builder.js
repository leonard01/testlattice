// Loaded alongside visual-model in the review page's inline module.
const vb = name => document.getElementById("vb-" + name);
const canvas = vb("canvas"), world = vb("world"), cards = vb("cards");
const expanded = new Set(), breaks = new Set();
let blocks = [], nodes = [], edges = [], positions = new Map(), selected;
const moved = new Map();
let scale = 1, pan = { x: 0, y: 0 }, drag;
let library = [], suite, generation = 0, serial = 0, busy = false;
let draft, history = editHistory(), clipboard, insertBefore, editingDetails = false;
const settings = vb("settings");
const newKey = () => "item-" + ++serial;
const canDiscard = () => !draft || confirm("Discard the unsaved graphical test? This cannot be undone.");

function snapshot() {
  return { draft, blocks, selected, expanded: new Set(expanded), breaks: new Set(breaks), moved: new Map(moved) };
}

function updateTools() {
  vb("undo").disabled = !history.canUndo;
  vb("redo").disabled = !history.canRedo;
  vb("paste").disabled = !clipboard;
  vb("cancel-insert").hidden = !insertBefore;
  vb("insertion").textContent = insertBefore ? insertBefore === "end" ? "Insert before End" :
    "Insert before node " + (blocks.findIndex(b => b.key === insertBefore) + 1) : "Add at end";
}

function remember(before = snapshot()) {
  if (!draft) return;
  history.remember(before);
  updateTools();
}

function restore(direction) {
  if (!draft || !(direction === "undo" ? history.canUndo : history.canRedo)) return;
  const state = history[direction](snapshot());
  ({ draft, blocks, selected } = state);
  expanded.clear();
  breaks.clear();
  moved.clear();
  for (const item of state.expanded) expanded.add(item);
  for (const item of state.breaks) breaks.add(item);
  for (const [id, point] of state.moved) moved.set(id, point);
  insertBefore = undefined;
  if (busy) void refresh();
  status("");
  draw(true);
}

function pageOptions(control, suiteId, current) {
  const urls = suiteId ? projectedPages(suiteId).map(p => p.url) : [];
  control.replaceChildren(new Option("Choose a page", ""), ...urls.map(url => new Option(url, url)));
  if (current && !urls.includes(current)) control.append(new Option("Unavailable · " + current, current));
  control.value = current ?? "";
}

function showSettings(edit) {
  editingDetails = edit;
  const source = edit ? draft : undefined;
  const suites = suiteCatalogue.suites.filter(item => item.kind === "named");
  vb("suite").replaceChildren(new Option("Choose a suite", ""), ...suites.map(s => new Option(suiteLabel(s), s.id)));
  vb("suite").value = source?.suiteId ?? activeSuiteId;
  vb("suite").disabled = edit;
  pageOptions(vb("start"), vb("suite").value, source?.page);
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
vb("suite").onchange = () => pageOptions(vb("start"), vb("suite").value);
vb("form").onsubmit = event => {
  event.preventDefault();
  const suiteId = vb("suite").value, name = vb("name").value.trim();
  const chosen = suiteCatalogue.suites.find(s => s.kind === "named" && s.id === suiteId);
  if (!name || !chosen) {
    vb("settings-error").textContent = "Enter a test name and choose an existing named suite.";
    return;
  }
  const next = { name, description: vb("description").value, suiteId, suiteName: chosen.name,
    page: vb("start").value || undefined };
  if (editingDetails) {
    remember();
  } else {
    if (!canDiscard()) return;
    clear();
    if (activeSuiteId !== suiteId) applyWorkspaceSuite(suiteId);
    selected = "start";
  }
  draft = next;
  settings.close();
  status("");
  draw(true);
};

function insertBlock(block, before = insertBefore) {
  const index = before && before !== "end" ? blocks.findIndex(item => item.key === before) : blocks.length;
  if (!draft || index < 0) return;
  remember();
  status("");
  blocks = [...blocks.slice(0, index), block, ...blocks.slice(index)];
  selected = block.key;
  insertBefore = undefined;
  draw(true);
}

for (const kind of palette) {
  const add = button("+ " + kind, () => {
    const index = insertBefore ? nodes.findIndex(n => n.id === insertBefore) : nodes.length - 1;
    const previous = nodes[index - 1];
    const page = previous?.destination ?? (previous?.kind === "Page transition" ? undefined : previous?.page);
    insertBlock(draftSlot(kind, newKey(), kind === "Reusable flow" ? undefined : page));
  });
  add.setAttribute("aria-label", "Add " + kind.toLowerCase());
  vb("palette").append(add);
}

function pickInsertion(key) {
  insertBefore = key;
  updateTools();
  for (const plus of vb("inserts").children) plus.setAttribute("aria-pressed", String(plus.dataset.before === key));
  if (key) vb("palette").firstChild.focus({ preventScroll: true });
}

function editBlock(key, changes) {
  remember();
  blocks = replaceFields(blocks, key, changes);
  draw(true);
}

function manage(operation) {
  if (!draft) return;
  const index = blocks.findIndex(b => b.key === selected);
  const block = blocks[index];
  if (operation === "paste" && clipboard) {
    const before = insertBefore ?? (index >= 0 ? blocks[index + 1]?.key : selected === "start" ? blocks[0]?.key : undefined);
    insertBlock({ ...clipboard, key: newKey() }, before);
  } else if (block) {
    if (operation === "copy") {
      clipboard = block;
      updateTools();
      status("Node copied within this draft.");
    } else if (operation === "duplicate") {
      insertBlock({ ...block, key: newKey() }, blocks[index + 1]?.key ?? "end");
    } else if (operation === "delete") {
      if (!confirm("Delete this node from the draft? Saved sources stay unchanged.")) return;
      remember();
      blocks = blocks.filter(item => item !== block);
      expanded.delete(block.key);
      breaks.delete(block.key);
      selected = blocks[index]?.key ?? blocks.at(-1)?.key ?? "start";
      insertBefore = undefined;
      draw(true);
    } else {
      const next = reorder(blocks, selected, operation === "earlier" ? -1 : 1);
      if (next === blocks) return;
      remember();
      blocks = next;
      insertBefore = undefined;
      draw(true);
    }
  }
}

vb("undo").onclick = () => restore("undo");
vb("redo").onclick = () => restore("redo");
vb("paste").onclick = () => manage("paste");
vb("cancel-insert").onclick = () => pickInsertion();
document.addEventListener("keydown", event => {
  if (!draft || !vb("author").getClientRects().length || event.defaultPrevented || event.altKey ||
      event.isComposing || event.target.isContentEditable || event.target.closest("input,textarea,select,dialog") ||
      window.getSelection()?.toString()) return;
  const ctrl = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
  if (ctrl && key === "z") restore(event.shiftKey ? "redo" : "undo");
  else if (ctrl && !event.shiftKey && key === "c") manage("copy");
  else if (ctrl && !event.shiftKey && key === "v") manage("paste");
  else if (!ctrl && key === "delete") manage("delete");
  else return;
  event.preventDefault();
});

window.addEventListener("beforeunload", event => {
  if (draft) { event.preventDefault(); event.returnValue = ""; }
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
  if (vb("source")) populateFlowPicker(vb("source"));
  const options = vb("options");
  options.replaceChildren();
  const search = vb("search").value.trim().toLowerCase();
  for (const type of ["Saved flows", "Approved tests"]) {
    const entries = library.filter(item => item.type === type &&
      (item.label + " " + item.url).toLowerCase().includes(search));
    if (!entries.length) continue;
    options.append(make("h4", type));
    for (const item of entries) {
      const control = button((item.flow ? "+ " : "Open · ") + item.label, () => openItem(item));
      control.title = item.url;
      control.disabled = busy;
      control.append(make("small", item.url));
      options.append(control);
    }
  }
  if (library.length && !options.childElementCount) options.append(make("p", "No matching items."));
}

async function refresh() {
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
    vb("search").value = "";
    clear();
  }
  const token = ++generation;
  catalogues.clear();
  targetLoads.clear();
  for (const block of blocks) if (block.target) loadTargets(block.page);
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
    const tests = suiteCatalogue.suites.find(s => s.id === suite)?.tests ?? [];
    library = [
      ...result.flows.map(flow => ({ type: "Saved flows", flow, label: flow.name, url: flow.url })),
      ...tests.map(test => ({ type: "Approved tests", test, label: test.title, url: test.sourceUrl ?? "" })),
    ];
    vb("prompt").textContent = library.length ? "Choose New Test, add a saved flow or inspect an approved test." :
      "Choose New Test to start from scratch. This suite has no compatible saved items yet.";
    status(result.credentialFlowsExcluded ? "Credential-backed flows are excluded." : "");
  } catch (error) {
    if (token !== generation) return;
    vb("prompt").textContent = "Suite library unavailable. Refresh the library to retry.";
    status(error.message, true);
  } finally {
    if (token === generation) { busy = false; renderLibrary(); }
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
  const before = insertBefore;
  const replace = test || blocks[0]?.approved;
  if (replace && !draft && blocks.length && !confirm("Replace this canvas? Saved tests and flows stay unchanged.")) return;
  const token = ++generation;
  busy = true;
  status("Loading definition…");
  renderLibrary();
  try {
    const view = flow ? await inspect(flow) : await requestJSON("/api/tests/" + encodeURIComponent(test.id));
    if (token !== generation || suite !== activeSuiteId) return;
    if (currentDraft !== draft || currentBlocks !== blocks) {
      status("The canvas changed during loading. Choose the item again.", true);
      return;
    }
    const block = { key: newKey(), view, approved: !!test };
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
    status("");
    draw(true);
  } catch (error) {
    if (token === generation) status(error.message + " Refresh the library or review the source.", true);
  } finally {
    if (token === generation) { busy = false; renderLibrary(); }
  }
}

function clear() {
  catalogues.clear();
  targetLoads.clear();
  if (busy) ++generation;
  busy = false;
  draft = clipboard = insertBefore = undefined;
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
  const index = blocks.indexOf(block);
  configuration(node, panel, index);
  const tools = make("div", null, "vb-tools");
  for (const [id, text] of [["earlier", "Move earlier"], ["later", "Move later"], ["copy", "Copy"], ["duplicate", "Duplicate"], ["delete", "Delete node"]]) {
    const control = button(text, () => manage(id));
    control.disabled = id === "earlier" && index === 0 || id === "later" && index === blocks.length - 1;
    if (id === "delete") control.classList.add("vb-delete");
    tools.append(control);
  }
  panel.append(tools);
}

function properties(node) {
  const panel = vb("properties");
  if (panel.dataset.selected !== node?.id) panel.scrollTop = 0;
  panel.dataset.selected = node?.id ?? "";
  panel.replaceChildren(make("h3", "Properties"));
  if (!node) {
    panel.append(make("p", "Select a node to inspect its configuration. Arrows show the saved order.", "muted"));
    return;
  }
  const { step, source, block } = node;
  const action = step?.action, flow = block?.view?.flowSource;
  const editable = draft && node.id === block?.key;
  if (editable) editingControls(node, panel);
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
  if (node.kind === "End" || ((editable || node.kind === "Reusable flow") && !node.issue)) {
    panel.append(button(breaks.has(node.id) ? "Reconnect" : "Disconnect incoming arrow", () => {
      remember();
      insertBefore = undefined;
      if (breaks.has(node.id)) breaks.delete(node.id);
      else breaks.add(node.id);
      draw();
    }));
  }
}

function select(id) {
  selected = id;
  for (const card of cards.children) card.setAttribute("aria-pressed", String(card.dataset.id === id));
  const node = nodes.find(node => node.id === id);
  if (draft && node?.block) node.block = blocks.find(b => b.key === node.block.key);
  properties(node);
}

function paintEdges() {
  vb("inserts").replaceChildren();
  vb("edges").replaceChildren(...edges.map(({ from, to }) => {
    if (draft && (to === "end" || blocks.some(b => b.key === to))) {
      const a = positions.get(from), b = positions.get(to);
      const plus = button("+", () => pickInsertion(insertBefore === to ? undefined : to));
      plus.className = "vb-insert";
      plus.dataset.before = to;
      plus.setAttribute("aria-label", to === "end" ? "Insert before End" :
        "Insert before node " + (blocks.findIndex(item => item.key === to) + 1));
      plus.setAttribute("aria-pressed", String(insertBefore === to));
      plus.style.left = (a.x + b.x + cardWidth) / 2 + "px";
      plus.style.top = (a.y + b.y + cardHeight) / 2 + "px";
      vb("inserts").append(plus);
    }
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", connector(positions.get(from), positions.get(to)));
    return path;
  }));
}

function place(card) {
  const { x, y } = positions.get(card.dataset.id);
  card.style.transform = `translate(${x}px,${y}px)`;
}

function draw(layout = false) {
  drag = undefined;
  nodes = draft || blocks.length ? projectPath(blocks, expanded, draft?.page, catalogues) : [];
  edges = connections(nodes, breaks);
  const problem = nodes.length && pathProblem(nodes, edges);
  vb("empty").hidden = !!nodes.length;
  vb("path").dataset.error = String(!!problem);
  vb("path").textContent = !nodes.length ? "" : problem || (draft ?
    "Draft only · " + blocks.length + " nodes · No save or execution" : "Connected preview · No save or execution");
  vb("title").textContent = draft?.name ?? (blocks.length === 1 ? blocks[0].view.definition.title : "Test canvas");
  vb("details").hidden = vb("author").hidden = vb("summary").hidden = !draft;
  if (draft) {
    vb("summary").replaceChildren(make("strong", draft.suiteName), make("p", draft.description, "muted"));
    updateTools();
  }
  for (const key of ["layout", "fit", "clear", "in", "out"]) vb(key).disabled = !nodes.length;
  if (layout) {
    positions = autoLayout(nodes, !!draft);
    for (const node of nodes) if (moved.has(node.id)) positions.set(node.id, moved.get(node.id));
  }
  cards.replaceChildren(...nodes.map(node => {
    const card = button("", () => select(node.id));
    card.className = "vb-node";
    card.dataset.id = node.id;
    card.dataset.kind = node.kind;
    card.dataset.incomplete = String(!!node.incomplete);
    card.style.width = cardWidth + "px";
    card.style.height = cardHeight + "px";
    const broken = node.issue || breaks.has(node.id);
    card.setAttribute("aria-invalid", String(!!broken));
    const label = node.kind + (node.number ? " · " + node.number : "");
    const hint = node.kind === "Reusable flow" && node.block.view ? (expanded.has(node.id) ? "− " : "+ ") : "";
    let caption = node.title, detail = node.detail ?? node.page ?? "Preview";
    if (node.kind === "Page transition" && node.destination) {
      try {
        const url = new URL(node.destination);
        caption = url.pathname + url.search + url.hash;
        detail = url.host;
      } catch { /* Relative navigation retains its authored address. */ }
    } else if (node.kind === "Verification" && node.source) {
      caption = node.source.action + " · " + node.source.element;
    }
    card.append(make("span", hint + label), make("strong", caption),
      make("small", broken ? "Disconnected" : detail));
    card.title = [label, node.title, node.detail].filter(Boolean).join(" · ");
    card.onfocus = () => select(node.id);
    if (hint) card.ondblclick = () => vb("properties").querySelector(".vb-expand").click();
    place(card);
    return card;
  }));
  select(nodes.find(node => node.id === selected)?.id ?? nodes[1]?.id);
  paintEdges();
  if (layout || !nodes.length) fit();
}

function transform() {
  world.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${scale})`;
  vb("scale").textContent = Math.round(scale * 100) + "%";
  canvas.style.backgroundPosition = pan.x + "px " + pan.y + "px";
}

function fit() {
  if (!nodes.length) { pan = { x: 0, y: 0 }; scale = 1; transform(); return; }
  const xs = nodes.map(n => positions.get(n.id).x), ys = nodes.map(n => positions.get(n.id).y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) + cardWidth - left, height = Math.max(...ys) + cardHeight - top;
  scale = Math.min(1, Math.max(1, canvas.clientWidth - 48) / width, Math.max(1, canvas.clientHeight - 48) / height);
  pan = { x: (canvas.clientWidth - width * scale) / 2 - left * scale,
    y: (canvas.clientHeight - height * scale) / 2 - top * scale };
  transform();
}

function zoom(factor, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) {
  const next = Math.min(2.5, Math.max(.05, scale * factor));
  pan = { x: x - (x - pan.x) * next / scale, y: y - (y - pan.y) * next / scale };
  scale = next;
  transform();
}

function move(card, origin, dx, dy) {
  if (card) {
    positions.set(card.dataset.id, { x: origin.x + dx / scale, y: origin.y + dy / scale });
    moved.set(card.dataset.id, positions.get(card.dataset.id));
    place(card);
    paintEdges();
  } else {
    pan = { x: origin.x + dx, y: origin.y + dy };
    transform();
  }
}

canvas.onpointerdown = event => {
  if (event.button || !event.isPrimary || !nodes.length || event.target.closest(".vb-insert")) return;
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
canvas.onlostpointercapture = () => { drag = undefined; };
canvas.onkeydown = event => {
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
vb("layout").onclick = () => { if (moved.size) remember(); moved.clear(); draw(true); };
vb("in").onclick = () => zoom(1.2);
vb("out").onclick = () => zoom(1 / 1.2);
vb("clear").onclick = () => {
  if (!canDiscard()) return;
  clear();
  status("");
};
vb("refresh").onclick = refresh;
vb("search").oninput = renderLibrary;
document.addEventListener("open-visual-builder", refresh);
document.addEventListener("flow-suite-context", () => {
  if (suite !== activeSuiteId && !document.getElementById("visual-builder").hidden) refresh();
});
clear();
