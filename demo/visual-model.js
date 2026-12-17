// Pure view projection. Blocks hold the server's existing definition and
// flowSource by reference. Only presentation state uses instance keys.
export const cardWidth = 222, cardHeight = 88;

export function projectPath(blocks, expanded) {
  const nodes = [{ id: "start", kind: "Start", title: "Begin test" }];
  let previous, number = 0;
  for (const block of blocks) {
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
      nodes.push({ id: block.key, kind: "Reusable flow", title: flow.name, block, page: first, destination: page,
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
      nodes.slice(1, -1).some(n => !["Action", "Verification", "Reusable flow", "Page transition"].includes(n.kind)) ||
      new Set(nodes.map(n => n.id)).size !== nodes.length) return "Invalid start, end or repeated identity.";
  const issue = nodes.find(n => n.issue);
  if (issue) return issue.issue;
  const next = new Map(edges.map(edge => [edge.from, edge.to]));
  if (edges.length !== nodes.length - 1 || nodes.slice(1).some((n, i) => next.get(nodes[i].id) !== n.id))
    return "Disconnected path. Restore connections to follow the original order.";
  return "";
}

export function autoLayout(nodes) {
  const rows = nodes.length <= 4 ? nodes.length : Math.ceil(Math.sqrt(nodes.length * 1.5));
  return new Map(nodes.map(({ id }, i) => {
    const column = Math.floor(i / rows), row = i % rows;
    return [id, { x: column * (cardWidth + 58), y: (column % 2 ? rows - 1 - row : row) * (cardHeight + 40) }];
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
