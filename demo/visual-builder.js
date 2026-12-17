// Loaded alongside visual-model in the review page's inline module.
const vb = name => document.getElementById("vb-" + name);
const canvas = vb("canvas"), world = vb("world"), cards = vb("cards");
const expanded = new Set(), breaks = new Set();
let blocks = [], nodes = [], edges = [], positions = new Map(), selected;
const moved = new Map();
let scale = 1, pan = { x: 0, y: 0 }, drag;
let library = [], suite, generation = 0, serial = 0, busy = false;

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

function renderLibrary() {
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
  const token = ++generation;
  if (suite !== activeSuiteId) {
    suite = activeSuiteId;
    vb("search").value = "";
    clear();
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
    vb("prompt").textContent = library.length ? "Add a saved flow or open an approved test. Changes stay on this canvas." :
      "No compatible items yet. Save a flow in Discovery → Flows, then refresh the library.";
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

async function openItem({ test, flow }) {
  if (busy || suite !== activeSuiteId) return;
  const replace = test || blocks[0]?.approved;
  if (replace && blocks.length && !confirm("Replace this canvas? Saved tests and flows stay unchanged.")) return;
  const token = ++generation;
  busy = true;
  status("Loading definition…");
  renderLibrary();
  try {
    const view = flow ? await inspect(flow) : await requestJSON("/api/tests/" + encodeURIComponent(test.id));
    if (token !== generation) return;
    const block = { key: "item-" + ++serial, view, approved: !!test };
    const next = [...(replace ? [] : blocks), block];
    projectPath(next, expanded); // Reject unsupported data before replacing the current view.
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
  blocks = [];
  selected = undefined;
  expanded.clear();
  breaks.clear();
  positions.clear();
  moved.clear();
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

function properties(node) {
  const panel = vb("properties");
  panel.replaceChildren(make("h3", "Properties"));
  if (!node) {
    panel.append(make("p", "Select a node to inspect its configuration. Arrows show the saved order.", "muted"));
    return;
  }
  const { step, source, block } = node;
  const action = step?.action, flow = block?.view.flowSource;
  const list = make("dl");
  function field(label, value) {
    if (value !== undefined && value !== null) list.append(make("dt", label), make("dd", value));
  }
  field(node.kind + (node.number ? " · Step " + node.number : ""), node.title);
  field("Page", node.page);
  if (node.destination) field("Destination", node.destination);
  if (node.windowMs) field("Discovery observation window", node.windowMs / 1000 + " s during destination review only");
  if (flow) {
    field("Flow", flow.name + " · rev " + flow.revision);
    field("Flow ID", flow.id);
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
  panel.append(list, make("p", help[node.kind], "muted"));
  if (node.kind === "Reusable flow") {
    panel.append(button(expanded.has(node.id) ? "Collapse flow" : "Expand flow", () => {
      if (expanded.has(node.id)) expanded.delete(node.id);
      else expanded.add(node.id);
      draw(true);
      vb("properties").querySelector("button").focus({ preventScroll: true });
    }));
    if (!block.approved) panel.append(button("Remove flow", () => {
      blocks = blocks.filter(item => item !== block);
      expanded.delete(node.id);
      breaks.delete(node.id);
      selected = undefined;
      draw(true);
    }));
  }
  if (node.kind === "End" || (node.kind === "Reusable flow" && !node.issue)) {
    panel.append(button(breaks.has(node.id) ? "Reconnect" : "Disconnect incoming arrow", () => {
      if (breaks.has(node.id)) breaks.delete(node.id);
      else breaks.add(node.id);
      draw();
    }));
  }
}

function select(id) {
  selected = id;
  for (const card of cards.children) card.setAttribute("aria-pressed", String(card.dataset.id === id));
  properties(nodes.find(node => node.id === id));
}

function paintEdges() {
  vb("edges").replaceChildren(...edges.map(({ from, to }) => {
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
  nodes = blocks.length ? projectPath(blocks, expanded) : [];
  edges = connections(nodes, breaks);
  const problem = nodes.length && pathProblem(nodes, edges);
  vb("empty").hidden = !!nodes.length;
  vb("path").dataset.error = String(!!problem);
  vb("path").textContent = !nodes.length ? "" : problem || "Connected preview · No save or execution";
  vb("title").textContent = blocks.length === 1 ? blocks[0].view.definition.title : "Test canvas";
  for (const key of ["layout", "fit", "clear", "in", "out"]) vb(key).disabled = !nodes.length;
  if (layout) {
    positions = autoLayout(nodes);
    for (const node of nodes) if (moved.has(node.id)) positions.set(node.id, moved.get(node.id));
  }
  cards.replaceChildren(...nodes.map(node => {
    const card = button("", () => select(node.id));
    card.className = "vb-node";
    card.dataset.id = node.id;
    card.dataset.kind = node.kind;
    card.style.width = cardWidth + "px";
    card.style.height = cardHeight + "px";
    const broken = node.issue || breaks.has(node.id);
    card.setAttribute("aria-invalid", String(!!broken));
    const label = node.kind + (node.number ? " · " + node.number : "");
    const hint = node.kind === "Reusable flow" ? (expanded.has(node.id) ? "− " : "+ ") : "";
    let caption = node.title, detail = node.detail ?? node.page ?? "Preview";
    if (node.kind === "Page transition") {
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
    if (hint) card.ondblclick = () => vb("properties").querySelector("button").click();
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
  if (event.button || !event.isPrimary || !nodes.length) return;
  const card = event.target.closest(".vb-node");
  (card ?? canvas).setPointerCapture(event.pointerId);
  if (card) select(card.dataset.id);
  drag = { card, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    origin: card ? positions.get(card.dataset.id) : pan };
};
canvas.onpointermove = event => {
  if (drag?.pointer === event.pointerId) move(drag.card, drag.origin, event.clientX - drag.x, event.clientY - drag.y);
};
canvas.onlostpointercapture = () => { drag = undefined; };
canvas.onkeydown = event => {
  const delta = { ArrowUp: [0,-1], ArrowRight: [1,0], ArrowDown: [0,1], ArrowLeft: [-1,0] }[event.key];
  if (!delta || !nodes.length) return;
  event.preventDefault();
  const card = event.target.closest(".vb-node");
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
vb("layout").onclick = () => { moved.clear(); draw(true); };
vb("in").onclick = () => zoom(1.2);
vb("out").onclick = () => zoom(1 / 1.2);
vb("clear").onclick = () => { clear(); status(""); if (busy) refresh(); };
vb("refresh").onclick = refresh;
vb("search").oninput = renderLibrary;
document.addEventListener("open-visual-builder", refresh);
document.addEventListener("flow-suite-context", () => {
  if (suite !== activeSuiteId && !document.getElementById("visual-builder").hidden) refresh();
});
clear();
