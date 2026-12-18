// State specific to graphical drafts. The saved-test inspector still uses
// its original immutable projection and has no authoring ports.
let links = [], graph, items, pageSet, chosenEdge, connecting, linkDrag, suggestions = [];
let dismissed = new Set(), closedVisits = new Set(), reconnect = new Map();
let grouping = false;
const graphKeys = () => blocks.map(block => block.key);
const predecessor = id => currentBlock(graph.prior.get(id));
const hasFollowingStep = id => hasWaitTarget(graph, items, id);
const draftPages = () => pageSet ?? new Set(projectedPages(draft.suiteId).map(page => page.url));
const nameFor = id => id === "start" ? "Start" : id === "end" ? "End" : draftTitle(currentBlock(id));
const edgeName = edge => nameFor(edge.from) + " → " + nameFor(edge.to);
const slotNumber = id => graph.order.indexOf(id);
const linkError = edge => inspectGraph(graphKeys(), [...links, edge]).error;
const placement = () => insertBefore ?? (vb("detached").checked || !graph.complete ? null : "end");

function clearGraph() {
  visualVerifySession = undefined;
  branchInsertion = undefined;
  links = [];
  pageSet = graph = chosenEdge = connecting = linkDrag = undefined;
  closedVisits.clear();
  dismissed.clear();
  reconnect.clear();
  grouping = vb("group").checked = vb("detached").checked = false;
}

function localProblem(block) {
  if (block.kind==="IF") return conditionProblem(block,catalogues.get(block.page));
  if (block.kind==="Join") return "";
  return block.kind === "Page transition" ? transitionProblem(block, predecessor(block.key)) :
    draftProblem(block, catalogues.get(block.page), predecessor(block.key), hasFollowingStep(block.key));
}

function visibleDraft() {
  graph = hasBranches() ? branchPlan(blocks,links) : inspectGraph(graphKeys(), links);
  items = new Map([["start", { kind: "Start", page: draft.page }], ...blocks.map(b => [b.key, b]), ["end", { kind: "End" }]]);
  if (hasBranches()) return branchProjection();
  const available = draftPages();
  const issues = pageIssues(graph, items, available);
  const shown = [], arrows = [];
  let number = 0;
  for (const fragment of graph.fragments) {
    const rows = [];
    for (const id of fragment) {
      const block = items.get(id);
      const { entry: page, exit } = pagesOf(block);
      const issue = issues.get(id);
      if (id === "start" || id === "end") {
        const end = id === "end";
        rows.push({ id, owner: id, kind: block.kind, title: end ? "Complete test" : "Begin test",
          page: end ? pagesOf(items.get(graph.prior.get(id))).exit : page, issue });
      } else if (block.view) {
        const [summary, ...children] = projectPath([block], new Set([id])).slice(1, -1);
        const stale = !busy && !library.some(item => item.flow && samePin(block.reference, item.flow));
        if (stale) {
          issues.set(id, "Pinned flow unavailable or changed. Review the source.");
        }
        rows.push({ ...summary, owner: id, count: 0, issue: issues.get(id) });
        let part = rows.at(-1);
        for (const child of children) {
          const transition = child.kind === "Page transition";
          if (!transition) number++;
          if (expanded.has(id)) rows.push({ ...child, owner: id, count: transition ? 0 : 1,
            number: !transition && graph.complete ? number : undefined });
          else if (!transition) part.count++;
          else if (grouping) {
            part.leavesFor = child.destination;
            part = { id: child.id + "/continuation", owner: id, kind: "Flow continuation",
              title: summary.title, page: child.destination, detail: "Pinned · " + child.destination, count: 0 };
            rows.push(part);
          }
        }
      } else {
        const problem = localProblem(block);
        number++;
        rows.push({ id, owner: id, kind: block.kind, title: draftTitle(block), page, block, issue,
          destination: block.kind === "Page transition" ? exit : undefined,
          detail: problem || draftDetail(block), incomplete: !!problem, number: graph.complete ? number : undefined });
      }
    }
    const visible = grouping ? visitCards(rows, graph.complete) : rows;
    for (const [i, node] of visible.entries()) {
      const before = visible[i - 1];
      if (before) {
        const from = before.lastOwner ?? before.owner, to = node.owner;
        const edge = from !== to && graph.next.get(from) === to ? { from, to } : undefined;
        arrows.push({ from: before.id, to: node.id, edge });
      }
      shown.push(node);
    }
  }
  refreshCandidates();
  const structural = graph.error || (!graph.complete ? "Disconnected path. Connect each fragment from Start to End." : "");
  return { shown, arrows, problem: [structural, ...new Set(issues.values())].filter(Boolean).join(" ") };
}

function visitCards(rows, complete) {
  const inner = rows.filter(row => !["start", "end"].includes(row.id));
  const result = rows.filter(row => row.id === "start");
  for (const visit of groupVisits(inner, complete)) {
    if (visit.rows.some(row => row.id === selected)) closedVisits.delete(visit.id);
    const closed = closedVisits.has(visit.id);
    const label = visit.number ? "Visit " + visit.number : complete ? "Unresolved" : "Fragment";
    const issue = visit.rows.find(row => row.issue)?.issue;
    result.push({ id: visit.id, kind: "Page visit", page: visit.page, owner: visit.rows[0]?.owner ?? visit.arrival,
      lastOwner: closed ? visit.rows.at(-1)?.owner : undefined, visit, closed, issue,
      title: visit.page ?? "Page unknown", label: (closed ? "+ " : "− ") + label,
      detail: visit.count + (visit.count === 1 ? " step" : " steps") + (closed ? " · collapsed" : " · expanded") });
    if (!closed) for (const row of visit.rows) result.push({ ...row, visitLabel: label });
  }
  return result.concat(rows.filter(row => row.id === "end"));
}

function commitLink(edge) {
  const reason = linkError(edge);
  if (reason) { status(reason, true); return; }
  remember();
  links = [...links, edge];
  reconnect.delete(edge.to);
  selected = edge.to;
  insertBefore = undefined;
  status("");
  draw(true);
}

function cutLink(edge) {
  const actual = links.find(item => item.from === edge.from && item.to === edge.to);
  if (!actual) return;
  remember();
  links = links.filter(item => item !== actual);
  reconnect.set(edge.to, edge);
  selected = edge.to;
  insertBefore = undefined;
  draw(true);
}

function inspectEdge(edge) {
  cancelConnection();
  chosenEdge = edge;
  selected = undefined;
  for (const card of cards.children) card.setAttribute("aria-pressed", "false");
  for (const path of vb("edges").children) path.setAttribute("aria-pressed", String(path.dataset.to === edge.to));
  vb("properties").replaceChildren(make("h3", "Connection"), make("p", edgeName(edge)),
    make("p", "Removing this arrow keeps both nodes.", "muted"),
    button("Remove connection", () => cutLink(edge)),
    button("Insert here", () => pickInsertion(edge.to)));
}

function refreshCandidates() {
  const unavailable = new Set();
  for (const block of blocks) {
    if ((block.target && targetProblem(block, catalogues.get(block.page))) ||
        (block.reference && !library.some(item => item.flow && samePin(block.reference, item.flow))))
      unavailable.add(block.key);
  }
  suggestions = vb("suggest").checked ? candidates(graph, items, draftPages(), dismissed, unavailable) : [];
}

function showCandidates() {
  const panel = vb("candidates");
  panel.replaceChildren();
  if (!draft || !suggestions.length) return;
  panel.append(make("h3", "Suggested connections"));
  for (const edge of suggestions) {
    const box = make("section");
    box.append(make("strong", edgeName(edge)), make("p", edge.reason, "muted"),
      button("Accept", () => commitLink(edge)), button("Dismiss", () => {
        dismissed.add(edge.token);
        suggestions = suggestions.filter(other => other !== edge);
        showCandidates();
        paintEdges();
      }));
    panel.append(box);
  }
}

function markPorts() {
  vb("cancel-link").hidden = !connecting;
  vb("instruction").textContent = connecting ? "Choose an input for " + nameFor(connecting) + ". Amber means a page mismatch." :
    grouping ? "Visit boundaries are read-only. Turn off grouping to edit ports." :
    "Drag or select an output, then an input. Select an arrow to remove it.";
  for (const port of vb("ports").children) {
    const output = port.dataset.side === "out", id = port.dataset.key;
    const active = !!connecting && (output ? id === connecting : !linkError({ from: connecting, to: id }));
    port.dataset.active = String(active);
    port.dataset.incompatible = String(active && !output && id !== "end" &&
      pagesOf(items.get(connecting)).exit !== pagesOf(items.get(id)).entry);
  }
}

function startLink(id) {
  if (graph.next.has(id)) {
    inspectEdge({ from: id, to: graph.next.get(id) });
    status("Output already connected. Remove its arrow first.", true);
    return;
  }
  connecting = id;
  status("");
  markPorts();
}

function finishLink(to) {
  if (connecting) commitLink({ from: connecting, to });
  else if (graph.prior.has(to)) inspectEdge({ from: graph.prior.get(to), to });
  else status("Select an output first.");
}

function makePort(key, side, point, neighbour) {
  const output = side === "out";
  const port = button("", () => output ? startLink(key) : finishLink(key));
  port.className = "vb-port";
  port.dataset.key = key;
  port.dataset.side = side;
  port.title = (output ? "Output from " : "Input to ") + nameFor(key);
  port.setAttribute("aria-label", port.title);
  placePort(port,point,neighbour,vb("ports").lastElementChild);
  if (output) port.onpointerdown = event => {
    if (event.button || !event.isPrimary || graph.next.has(key)) return;
    port.setPointerCapture(event.pointerId);
    linkDrag = { key, x: event.clientX, y: event.clientY };
    startLink(key);
  };
  attachWire(port,key,output);
  vb("ports").append(port);
}

function placePort(port,point,neighbour,other) {
  const output = port.dataset.side === "out";
  const free = !neighbour;
  const horizontal = free || Math.abs(neighbour.x - point.x) / cardWidth > Math.abs(neighbour.y - point.y) / cardHeight;
  const direction = free ? (output ? 1 : -1) : Math.sign(horizontal ? neighbour.x - point.x : neighbour.y - point.y);
  const icon = !output ? "○" : horizontal ? (direction > 0 ? "→" : "←") : direction > 0 ? "↓" : "↑";
  if (port.textContent !== icon) port.textContent = icon;
  port.style.left = point.x + cardWidth / 2 * (horizontal ? 1 + direction : 1) - 11 + "px";
  port.style.top = point.y + cardHeight / 2 * (horizontal ? 1 : 1 + direction) - 11 + "px";
  if (other?.dataset.key === port.dataset.key && other.style.top === port.style.top && other.style.left === port.style.left) {
    // A free port and the neighbour can be on the same side of a turn.
    const offset = horizontal ? "top" : "left";
    port.style[offset] = parseFloat(port.style[offset]) + 24 + "px";
  }
}

function attachWire(port,key,output) {
  port.onpointermove = event => {
    if (!linkDrag || linkDrag.key !== key || !output) return;
    const rect = world.getBoundingClientRect();
    const x = (event.clientX - rect.left) / scale, y = (event.clientY - rect.top) / scale;
    vb("wire").setAttribute("d", "M" + (port.offsetLeft + 11) + "," + (port.offsetTop + 11) + " L" + x + "," + y);
  };
  port.onpointerup = event => {
    if (!linkDrag) return;
    const input = document.elementFromPoint(event.clientX, event.clientY)?.closest(".vb-port[data-side=in]");
    linkDrag = undefined;
    vb("wire").removeAttribute("d");
    if (input) finishLink(input.dataset.key);
  };
  port.onpointercancel = cancelConnection;
}

function cancelConnection() {
  connecting = linkDrag = undefined;
  vb("wire").removeAttribute("d");
  markPorts();
  status("");
}

function drawPorts(reposition = false) {
  if (!reposition) vb("ports").replaceChildren();
  vb("proposals").replaceChildren();
  if (!draft || hasBranches()) return;
  const first = new Map(), last = new Map();
  for (const node of nodes) {
    if (!first.has(node.owner)) first.set(node.owner, node.id);
    last.set(node.lastOwner ?? node.owner, node.id);
  }
  for (const edge of suggestions) {
    const a = positions.get(last.get(edge.from)), b = positions.get(first.get(edge.to));
    if (!a || !b) continue;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    // Use the gutters between rows and columns instead of crossing cards.
    const x = a.x + cardWidth, y = a.y + cardHeight / 2;
    const endY = b.y + cardHeight / 2;
    const lane = a.y + (b.y < a.y ? -27 : cardHeight + 27);
    path.setAttribute("d", "M" + (x + 11) + "," + y + " H" + (x + 27) +
      " V" + lane + " H" + (b.x - 27) + " V" + endY + " H" + (b.x - 11));
    vb("proposals").append(path);
  }
  if (reposition) {
    for (const port of vb("ports").children) {
      const id = port.dataset.key, output = port.dataset.side === "out";
      const point = positions.get(output ? last.get(id) : first.get(id));
      const neighbour = positions.get(output ? first.get(graph.next.get(id)) : last.get(graph.prior.get(id)));
      placePort(port,point,neighbour,port.previousElementSibling);
    }
    return;
  }
  if (!grouping) for (const id of items.keys()) {
    const a = positions.get(first.get(id)), b = positions.get(last.get(id));
    if (id !== "start") makePort(id, "in", a, positions.get(last.get(graph.prior.get(id))));
    if (id !== "end") makePort(id, "out", b, positions.get(first.get(graph.next.get(id))));
  }
  markPorts();
}
