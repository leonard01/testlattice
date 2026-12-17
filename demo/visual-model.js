// Pure view projection. Blocks hold the server's existing definition and
// flowSource by reference. Only presentation state uses instance keys.
export const cardWidth = 222, cardHeight = 88;

export const palette = ["Action", "Verification", "Reusable flow", "Page transition"];

// A slot can exist before the user has chosen its canonical step or flow.
// These placeholders never enter a test definition or the runner.
export function draftSlot(kind, key, page) {
  if (!palette.includes(kind)) throw Error("Only steps and flows can be inserted.");
  return { key, kind, page, description: "" };
}

export function reorder(blocks, key, offset) {
  const index = blocks.findIndex(block => block.key === key);
  const to = index + offset;
  if (index < 0 || !Number.isInteger(to) || to < 0 || to >= blocks.length) return blocks;
  const next = blocks.slice();
  next.splice(to, 0, ...next.splice(index, 1));
  return next;
}

// Entries are immutable draft revisions. The editor replaces edited blocks
// and shares pinned read-only server views between entries.
export function editHistory(limit = 100) {
  const past = [], future = [];
  function exchange(from, to, present) {
    if (!from.length) return present;
    to.push(present);
    return from.pop();
  }
  return {
    get canUndo() { return !!past.length; },
    get canRedo() { return !!future.length; },
    remember(before) {
      past.push(before);
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    undo: present => exchange(past, future, present),
    redo: present => exchange(future, past, present),
  };
}

export function projectPath(blocks, expanded, startPage) {
  const nodes = [{ id: "start", kind: "Start", title: "Begin test", page: startPage }];
  let previous = startPage, number = 0;
  for (const block of blocks) {
    if (!block.view) {
      if (!palette.includes(block.kind)) throw Error("Unsupported draft node.");
      const { key: id, kind, page } = block;
      nodes.push({ id, kind, block, page, title: block.description || "New " + kind.toLowerCase(),
        detail: kind === "Reusable flow" ? "Choose a saved flow" : page ?? "Choose a page",
        number: ++number, incomplete: true });
      previous = kind === "Page transition" || kind === "Reusable flow" ? undefined : page;
      continue;
    }
    const { definition, flowSource: flow } = block.view;
    const entry = definition.steps[0]?.action;
    let page = entry?.kind === "navigate" ? entry.url : definition.sourceUrl;
    const first = page;
    const children = [];
    const pages = new Set([page]);
    let visit = 0;
    const transition = (id, destination, step) => {
      const windowMs = block.view.observationWindows?.[visit++];
      children.push({ id: id + "/page", kind: "Page transition", title: destination, page, destination, block, step, windowMs });
      page = destination;
      pages.add(page);
    };
    for (const [index, step] of definition.steps.entries()) {
      const id = block.key + "/" + encodeURIComponent(step.id);
      const action = step.action;
      if (action.kind === "navigate") {
        if (flow && index) throw Error("Unexpected navigation inside a saved flow.");
        if (index || !flow) transition(id, action.url, step);
        continue;
      }
      const source = flow?.steps[index - 1];
      if (flow && (source?.id !== step.id || (source.pageUrl && source.pageUrl !== page)))
        throw Error("The flow and step identities disagree. Refresh the library and review the saved flow.");
      const check = action.kind.startsWith("assert-");
      children.push({ id, kind: check ? "Verification" : "Action", title: step.description,
        detail: check ? action.expected ?? source?.element : source?.element ?? action.kind,
        page, step, source, block, number: ++number });
      if (source?.destinationUrl) transition(id, source.destinationUrl);
    }
    if (flow && (flow.steps.length !== definition.steps.length - 1 || !children.length))
      throw Error("Incomplete flow. Review its steps in Flows.");
    const conflict = previous && first !== previous ?
      "Disconnected pages. The preceding flow ends on " + previous + " and the next starts on " + first + ". Add a reviewed transition in Flows." : "";
    if (flow) {
      nodes.push({ id: block.key, kind: "Reusable flow", title: block.description || flow.name, block, page: first, destination: page,
        issue: conflict, detail: flow.steps.length + (flow.steps.length === 1 ? " step" : " steps") +
          " · " + pages.size + (pages.size === 1 ? " page" : " pages") + " · rev " + flow.revision });
    }
    if (!flow || expanded.has(block.key)) nodes.push(...children);
    previous = page;
  }
  nodes.push({ id: "end", kind: "End", title: "Complete test", page: previous });
  return nodes;
}

// The only supported topology is the exact directed sequence of visible
// nodes. A shortcut, duplicate, branch or cycle cannot replace an edge.
export function connections(nodes, breaks) {
  return nodes.slice(1).flatMap((to, i) => to.issue || breaks.has(to.id) ? [] : [{ from: nodes[i].id, to: to.id }]);
}

export function pathProblem(nodes, edges) {
  if (nodes[0]?.kind !== "Start" || nodes.at(-1)?.kind !== "End" ||
      nodes.slice(1, -1).some(n => !palette.includes(n.kind)) ||
      new Set(nodes.map(n => n.id)).size !== nodes.length) return "Invalid start, end or repeated identity.";
  const issue = nodes.find(n => n.issue);
  if (issue) return issue.issue;
  const next = new Map(edges.map(edge => [edge.from, edge.to]));
  if (edges.length !== nodes.length - 1 || nodes.slice(1).some((n, i) => next.get(nodes[i].id) !== n.id))
    return "Disconnected path. Restore connections to follow the original order.";
  return "";
}

export function autoLayout(nodes, insertionControls = false) {
  const rows = nodes.length <= 4 ? nodes.length : Math.ceil(Math.sqrt(nodes.length * 1.5));
  return new Map(nodes.map(({ id }, i) => {
    const column = Math.floor(i / rows), row = i % rows;
    return [id, { x: column * (cardWidth + 58), y: (column % 2 ? rows - 1 - row : row) * (cardHeight + (insertionControls ? 62 : 40)) }];
  }));
}

export function connector(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const horizontal = Math.abs(dx) / cardWidth > Math.abs(dy) / cardHeight;
  const x = horizontal ? Math.sign(dx) * cardWidth / 2 : 0;
  const y = horizontal ? 0 : Math.sign(dy) * cardHeight / 2;
  const sx = a.x + cardWidth / 2 + x, sy = a.y + cardHeight / 2 + y;
  const ex = b.x + cardWidth / 2 - x, ey = b.y + cardHeight / 2 - y;
  const u = horizontal ? (ex - sx) / 2 : 0, v = horizontal ? 0 : (ey - sy) / 2;
  return `M${sx},${sy} C${sx + u},${sy + v} ${ex - u},${ey - v} ${ex},${ey}`;
}
