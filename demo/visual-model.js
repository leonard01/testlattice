// Pure view projection. Blocks hold the server's existing definition and
// flowSource by reference. Only presentation state uses instance keys.
export const cardWidth = 222, cardHeight = 88;

export const palette = ["Action", "Verification", "Reusable flow", "Page transition"];

// A slot can exist before the user has chosen its canonical step or flow.
// Shared by recovery and the server. Only synthetic, non-sensitive input belongs
// in a graph. Pattern checks cannot classify arbitrary free text.
export function sensitiveDraft(graph) {
  const unsafe = /(?:https?:\/\/[^/\s"]*@|(?:password|passcode|pwd|api[_-]?key|secret|authorization|cookie|token|session[_-]?id|otp)["']?\s*(?:=|:|%3d)|\bbearer\s+\S+|\bbasic\s+[a-z0-9+/]{12,}={0,2}|REPLACE_WITH_YOUR_(?:USERNAME|PASSWORD)|-----BEGIN [^"]*PRIVATE KEY)/i;
  const sensitiveCondition = node => node?.children ? node.children.some(sensitiveCondition) :
    !!node?.target && /password|passcode|one.time.code|user.?name|login|token|credential|secret/i.test(node.target.name);
  if (graph.blocks.some(b=>b.condition && sensitiveCondition(b.condition))) return true;
  return unsafe.test(JSON.stringify(graph).replaceAll('\\"','"')) || graph.blocks.some(b =>
    b.value !== undefined && /\b(user[\s_-]?name|login|pass[\s_-]?(word|code)|pwd|otp|verification[\s_-]?code|auth[\s_-]?token|secret)\b/i.test(
      [b.description, b.target?.name, b.target?.type, b.action].join(" ")));
}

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

// Local form state only. Never compile a partial card into a runnable step.
export const checks = {
  "assert-visible": "Visible",
  "assert-text": "Text",
  "assert-url": "URL",
  "assert-count": "Count (including zero)",
  "find-text": "Find text",
  "assert-new-text": "New visible text after action",
};

export function interaction(block) {
  return block.target?.actions?.find(item => item.id === block.action);
}

export const rowTextLabel = "Current row text appears on page";

export function draftTitle(block) {
  if (block.kind === "IF") return conditionSummary(block.condition);
  if (block.kind === "Join") return "Common continuation";
  if (block.description) return block.description;
  if (block.view) return block.view.flowSource.name;
  if (block.kind === "Action" && block.target)
    return [interaction(block)?.label, block.target.name].filter(Boolean).join(" ");
  if (block.rowTextFrom) return rowTextLabel;
  if (block.assertion==="find-text" && block.expected) return "Find “"+block.expected.slice(0,55)+"”";
  return checks[block.assertion] ?? "New " + block.kind.toLowerCase();
}

export function replaceFields(items, key, changes) {
  return items.map(item => item.key === key ? { ...item, ...changes } : item);
}

export function draftDetail(block) {
  if (block.assertion === "assert-count")
    return (block.target?.name || block.locator || block.role) + " · " + block.expected + " matches";
  return block.target?.name || block.page;
}

export function samePin(a, b) {
  return !b.journeyUnavailable && a.id === b.id && a.url === b.url && a.revision === b.revision &&
    a.elementRevision === b.elementRevision && a.journeyRevision === b.journeyRevision &&
    a.component?.groupId === b.component?.groupId && a.component?.suiteId === b.component?.suiteId &&
    a.component?.expectedRevision === b.component?.expectedRevision;
}

export function targetProblem(block, catalogue) {
  if (!block.target) return "Choose a saved element on this page.";
  const current = catalogue?.elements.find(item => item.id === block.target.id);
  if (!current || catalogue.url !== block.page || block.target.page !== block.page ||
      catalogue.elementRevision !== block.target.revision || current.targetIdentity !== block.target.targetIdentity ||
      (block.action && !current.actions.some(option => option.id === block.action)))
    return "Saved target unavailable or changed. Review the page and choose the target again.";
  return "";
}

// Mirror the input constraints of authoredStepSchema. Parity tests exercise
// these client hints against the canonical schemas, including invalid values.
function actionProblem(block, hasNext, datasetFill) {
  const option = interaction(block);
  if (!option) return "Choose an available interaction.";
  for (const time of [block.timeoutMs, block.waitForNextMs])
    if (time !== undefined && ![1000, 3000, 5000, 10000, 15000].includes(time))
      return "Choose a supported time or Default.";
  if (!hasNext && block.waitForNextMs !== undefined) return "Add a following step or clear the maximum wait.";
  if (datasetFill && option.id === "fill") return "";
  if (!option.needsValue) return block.value === undefined ? "" : "Clear the unused input.";
  const value = block.value;
  if (typeof value !== "string" || !value.trim() || value.length > 500) return "Enter a nonblank value up to 500 characters.";
  switch (option.id) {
    case "enter-number": case "set-slider":
      return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value)) ? "" : "Enter a finite number.";
    case "set-time": return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? "" : "Use HH:mm in 24-hour time.";
    case "set-color": return /^#[0-9a-f]{6}$/i.test(value) ? "" : "Use a colour such as #336699.";
    case "set-date":
      return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().startsWith(value) ? "" : "Enter a valid date as YYYY-MM-DD.";
    default: return "";
  }
}

export const locatorLabels = {
  saved: "Saved element", role: "Role", text: "Text", label: "Label", placeholder: "Placeholder",
  testid: "Test ID", id: "ID", css: "CSS", xpath: "XPath",
};
export const roles = ["button", "textbox", "checkbox", "radio", "combobox", "heading", "status", "listitem"];

export function draftProblem(block, catalogue, previous, hasNext = false, datasetFill = false) {
  if (block.kind === "Reusable flow") return block.view ? "" : "Choose a saved flow.";
  if (!block.page) return "Choose a suite page.";
  if (block.kind === "Page transition") return "Destination configuration is unavailable in this preview.";
  if (block.kind === "Action") return targetProblem(block, catalogue) || actionProblem(block, hasNext, datasetFill);
  const { assertion, expected, by, locator } = block;
  if (!Object.hasOwn(checks, assertion)) return "Choose an assertion.";
  if (assertion === "assert-url") {
    try {
      const base = new URL(block.page), url = new URL(expected, base);
      if (expected && expected === expected.trim() && expected.length <= 2000 &&
          ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.origin === base.origin) return "";
    } catch { /* Invalid or incomplete URL. */ }
    return "Enter a path or URL on this origin without credentials or surrounding whitespace.";
  }
  if (assertion === "find-text" || assertion === "assert-new-text") {
    if (assertion === "assert-new-text" && (previous?.kind !== "Action" || previous.page !== block.page ||
        previous.key !== block.afterKey)) return "Link the immediately preceding action on this page.";
    if (assertion === "find-text" && (!["page", "heading","region"].includes(block.scope) ||
        (block.scope==="region")!==!!block.region)) return "Choose the text scope or find a location again.";
    if (block.rowTextFrom) return block.scope === "page" && !block.region && expected === undefined ? "" :
      "Use whole-page text from the bound dataset row.";
    if (!expected?.trim() || expected.length > 500) return "Enter visible text up to 500 characters.";
    return assertion === "find-text" && expected !== expected.trim() ? "Remove surrounding whitespace for Find text." : "";
  }
  if (!Object.hasOwn(locatorLabels, by)) return "Choose a target.";
  if (block.scope === "search-results" && ["text", "label", "placeholder"].includes(by))
    return "Choose an explicit results record locator for this scope.";
  if (by === "saved") {
    const issue = targetProblem(block, catalogue);
    if (issue) return issue;
    if (assertion === "assert-count" && block.target.selector.length > 1000) return "Count needs a shorter locator.";
  } else if (by === "role") {
    if (!roles.includes(block.role)) return "Choose a role.";
    if (locator && (locator.trim() !== locator || locator.length > 2000)) return "Review the accessible name.";
  } else {
    const limit = ["id", "testid", "xpath"].includes(by) ? 1000 : by === "css" ? (assertion === "assert-count" ? 1000 : 4000) : 2000;
    if (!locator || locator.trim() !== locator || locator.length > limit) return "Enter a target without surrounding whitespace (up to " + limit + " characters).";
  }
  if (assertion === "assert-count")
    return /^\d+$/.test(expected) && Number(expected) <= 100000 ? "" : "Enter a whole number from 0 to 100000.";
  if (assertion === "assert-text") {
    if (!["exact", "contains"].includes(block.match) || !["target", "search-results"].includes(block.scope)) return "Choose matching and scope.";
    if (typeof expected !== "string" || expected.length > 10000 || (!expected && !block.empty))
      return "Enter expected text or explicitly choose an empty string.";
  }
  return "";
}

export function projectPath(blocks, expanded, startPage, catalogues = new Map()) {
  const nodes = [{ id: "start", kind: "Start", title: "Begin test", page: startPage }];
  let previous = startPage, number = 0;
  for (const block of blocks) {
    if (!block.view) {
      if (!palette.includes(block.kind)) throw Error("Unsupported draft node.");
      const { key: id, kind, page } = block;
      // An isolated preview has no draft adjacency. Live drafts use the graph.
      const problem = draftProblem(block, catalogues.get(page));
      nodes.push({ id, kind, block, page, title: draftTitle(block),
        detail: problem || draftDetail(block), number: ++number, incomplete: !!problem });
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

export function connector(a, b, padding = 0) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const horizontal = Math.abs(dx) / cardWidth > Math.abs(dy) / cardHeight;
  const x = horizontal ? Math.sign(dx) * (cardWidth / 2 + padding) : 0;
  const y = horizontal ? 0 : Math.sign(dy) * (cardHeight / 2 + padding);
  const sx = a.x + cardWidth / 2 + x, sy = a.y + cardHeight / 2 + y;
  const ex = b.x + cardWidth / 2 - x, ey = b.y + cardHeight / 2 - y;
  const u = horizontal ? (ex - sx) / 2 : 0, v = horizontal ? 0 : (ey - sy) / 2;
  return `M${sx},${sy} C${sx + u},${sy + v} ${ex - u},${ey - v} ${ex},${ey}`;
}
