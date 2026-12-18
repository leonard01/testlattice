// Only stable top-level keys and explicit links belong to a draft graph.
// Positions, suggestions and inspection cards never participate in a walk.
export function inspectGraph(keys, links) {
  const ids = ["start", ...keys, "end"];
  const known = new Set(ids), next = new Map(), prior = new Map();
  const invalid = error => ({ error, complete: false, order: [], fragments: [], next, prior });
  if (known.size !== ids.length || keys.some(k => typeof k !== "string" || !k))
    return invalid("Duplicate or missing node identity.");
  for (const link of links) {
    const { from, to } = link ?? {};
    if (!known.has(from) || !known.has(to)) return invalid("Unknown connection endpoint.");
    if (from === to) return invalid("A node cannot connect to itself.");
    if (to === "start" || from === "end") return invalid("Start only sends and End only receives.");
    if (next.get(from) === to) return invalid("This connection already exists.");
    if (next.has(from)) return invalid("Branching is unavailable. Remove the outgoing connection first.");
    if (prior.has(to)) return invalid("Merging is unavailable. Remove the incoming connection first.");
    next.set(from, to);
    prior.set(to, from);
  }
  const fragments = [], visited = new Set();
  for (const head of ids) {
    if (prior.has(head)) continue;
    const chain = [];
    for (let id = head; id; id = next.get(id)) {
      if (visited.has(id)) return invalid("This connection creates a cycle.");
      chain.push(id);
      visited.add(id);
    }
    fragments.push(chain);
  }
  if (visited.size !== ids.length) return invalid("This connection creates a cycle.");
  const complete = fragments.length === 1;
  return { complete, fragments, next, prior, order: complete ? fragments[0] : [] };
}

export function splitEdge(links, to, key) {
  if (!to) return links; // Explicitly detached placement.
  if (!links.some(edge => edge.to === to)) throw Error("Choose an existing connection to insert into.");
  return links.flatMap(edge => edge.to === to ? [{ from: edge.from, to: key }, { from: key, to }] : [edge]);
}

export function removeVertex(links, key) {
  const incoming = links.find(edge => edge.to === key), outgoing = links.find(edge => edge.from === key);
  const kept = links.filter(edge => edge.from !== key && edge.to !== key);
  if (incoming && outgoing) kept.push({ from: incoming.from, to: outgoing.to });
  return kept;
}

export function swapNeighbour(graph, links, key, earlier) {
  const other = (earlier ? graph.prior : graph.next).get(key);
  if (!other || [key, other].some(id => id === "start" || id === "end")) return links;
  const swap = id => id === key ? other : id === other ? key : id;
  return links.map(({ from, to }) => ({ from: swap(from), to: swap(to) }));
}

export function pagesOf(block) {
  if (!block) return {};
  if (block.view) {
    const { definition, flowSource } = block.view;
    const first = definition.steps[0]?.action;
    const entry = first?.kind === "navigate" ? first.url : definition.sourceUrl;
    const exit = flowSource.steps.reduce((url, step) => step.destinationUrl ?? url, entry);
    return { entry, exit };
  }
  if (block.kind === "Reusable flow") return {};
  return { entry: block.page, exit: block.kind === "Page transition" ? block.destination : block.page };
}

export function triggerPin(block) {
  if (block?.kind !== "Action" || block.action !== "click" || !block.target?.canTriggerTransition) return;
  const { id, targetIdentity, revision } = block.target;
  return JSON.stringify([block.key, block.page, id, targetIdentity, revision, block.action]);
}

// A reviewed click crosses a boundary without adding a second runner step.
// A wait can only refer to the next actual target or check.
export function hasWaitTarget(graph, items, id) {
  const supportsWait = block => block?.kind === "Action" || block?.kind === "Verification" ||
    (block?.kind === "Reusable flow" && !!block.view);
  const next = items.get(graph.next.get(id));
  if (next?.kind !== "Page transition") return supportsWait(next);
  if (next.mode !== "interaction" || !next.trigger || next.trigger !== triggerPin(items.get(id))) return false;
  const following = items.get(graph.next.get(next.key));
  return supportsWait(following) &&
    !!next.destination && pagesOf(following).entry === next.destination;
}

export function transitionProblem(block, previous) {
  if (!block.page || !block.destination) return "Choose both the source and the expected destination.";
  if (!["navigate", "interaction"].includes(block.mode)) return "Choose a transition type.";
  if (block.page === block.destination) return "Choose a different destination page.";
  try {
    const source = new URL(block.page), target = new URL(block.destination);
    if (![source, target].every(url => ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.hash) ||
        source.origin !== target.origin) return "Unsupported navigation. Review external destinations separately in Flows.";
  } catch { return "Choose valid suite addresses."; }
  if (block.mode === "interaction") {
    if (!block.trigger || block.trigger !== triggerPin(previous) || previous.page !== block.page)
      return "Link the preceding reviewed button or link click on this page again.";
    if (block.windowMs !== undefined && (!Number.isInteger(block.windowMs / 1000) || block.windowMs < 1000 || block.windowMs > 15000))
      return "Choose an observation window of 1 to 15 seconds.";
    return block.reviewProof ? "" : "Destination review required in Flows or with Review destination here.";
  }
  return "";
}

// Page compatibility is diagnostic. An incompatible connection remains
// visible and editable. Never repair it with an implicit navigation.
export function pageIssues(graph, items, available) {
  const issues = new Map();
  for (const [id, block] of items) {
    if (id === "end") continue;
    const { entry, exit } = pagesOf(block);
    const from = graph.prior.get(id);
    const previous = items.get(from);
    const source = pagesOf(previous).exit;
    const pages = [entry, exit, ...(block.view?.flowSource.steps.map(s => s.pageUrl) ?? [])];
    if (pages.some(page => page && !available.has(page))) issues.set(id, "Page unavailable. Review the suite and page selection.");
    else if (block.kind === "Page transition") {
      const issue = transitionProblem(block, previous);
      if (issue) issues.set(id, issue);
    } else if (!entry) issues.set(id, "Page unknown. Choose a page or saved flow.");
    if (from && !source && !issues.has(id)) issues.set(id, "Preceding destination unknown. Review the previous node.");
    if (source && entry && source !== entry && available.has(entry))
      issues.set(id, "Page mismatch. Insert a page transition or correct the source page.");
  }
  return issues;
}

export function candidates(graph, items, available, dismissed, unavailable = new Set()) {
  if (graph.error || graph.complete) return [];
  const result = [];
  for (const chain of graph.fragments) {
    const from = chain.at(-1);
    if (from === "end" || unavailable.has(from)) continue;
    const a = items.get(from), { exit } = pagesOf(a);
    if (!exit || !available.has(exit)) continue;
    for (const other of graph.fragments) {
      const to = other[0], b = items.get(to);
      if (other === chain || to === "start" || unavailable.has(to)) continue;
      if (to === "end" && graph.fragments.length > 2) continue;
      if (to !== "end" && exit !== pagesOf(b).entry) continue;
      if (b.mode === "interaction" && (!b.trigger || b.trigger !== triggerPin(a))) continue;
      if (b.assertion === "assert-new-text" && b.afterKey !== from) continue;
      const token = JSON.stringify([chain, other, exit, a.reference, b.reference, a.mode, b.mode, triggerPin(a), b.afterKey]);
      if (dismissed.has(token)) continue;
      result.push({ from, to, token, reason: to === "end" ? "Finish the remaining path." :
        "The outgoing page matches the next entry exactly." });
      break; // One proposed destination per open output.
    }
  }
  return result;
}

// Group only adjacent visits within a fragment. A flow's internal cards
// are inspection details and never become editable graph endpoints.
export function groupVisits(rows, ordered) {
  const visits = [];
  let resolved = ordered;
  for (const row of rows) {
    let visit = visits.at(-1);
    if (!row.page || (visit && (visit.boundary ? visit.destination !== row.page : visit.page !== row.page)))
      resolved = false;
    if (!visit || visit.boundary || !row.page || visit.page !== row.page) {
      visit = { id: "visit:" + row.id, page: row.page, rows: [], count: 0,
        number: resolved ? visits.length + 1 : undefined };
      visits.push(visit);
    }
    visit.rows.push(row);
    visit.count += row.count ?? 1;
    visit.boundary = row.kind === "Page transition" || !!row.leavesFor;
    visit.destination = row.leavesFor ?? row.destination;
  }
  const last = visits.at(-1);
  if (last?.boundary && last.destination)
    visits.push({ id: last.id + "/arrival", page: last.destination, rows: [], count: 0,
      arrival: last.rows.at(-1).owner, number: resolved ? visits.length + 1 : undefined });
  return visits;
}
