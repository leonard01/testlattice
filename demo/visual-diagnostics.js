// Shared by the editor and review server. Callers resolve dependencies in
// their own trust domain. Never accept client diagnostics as approval evidence.
export function diagnoseVisual(rows, path, start, pages) {
  const issues = [];
  const add = (severity, code, message, node, edge) =>
    issues.push({severity, code, message, node, edge});
  const error = (...args) => add("error", ...args);
  if (path.error) error("path.invalid", path.error);
  else if (!path.complete || !rows.length) {
    error("path.incomplete", "Connect Start through every node to End.");
    for (const row of rows) {
      if (!path.prior.has(row.key)) error("path.incoming", "Connect an incoming arrow.", row.key);
      if (!path.next.has(row.key)) error("path.outgoing", "Connect an outgoing arrow.", row.key);
    }
  }
  if (!start || !pages.has(start)) error("page.start", "Choose a current starting page in Test details.", "start");
  const ends = new Map([["start",start], ...rows.map(r => [r.key,r.exit])]);
  let count = 1, checks = 0, known = true;
  for (const row of rows) {
    const {key,entry,exit,problem,steps,assertions} = row;
    const from = path.prior.get(key), before = ends.get(from);
    if (row.stale) error("source.unavailable", "Check the entry page and review the latest flow, element and journey revisions.", key);
    if ([entry,exit,...(row.pages || [])].some(url => url && !pages.has(url)))
      error("page.unavailable", "Reselect a current suite page or review the source in Flows.", key);
    else if (entry && before && before !== entry && pages.has(before))
      error("page.continuity", "Page mismatch. Review this connection or add a transition.", key, {from,to:key});
    if (problem) error(row.code || "configuration.invalid", problem, key);
    if (row.xpath) add("warning","target.xpath","Review the XPath against the intended element. Page structure can change.",key);
    if (steps == null || assertions == null) known = false;
    else { count += steps; checks += assertions; }
  }
  if (count > 100) error("definition.capacity", "Approval allows 100 steps including Start. Split the test or save a draft.");
  if (known && !checks) error("definition.assertion", "Add a verification with a reviewed expectation.");
  add("info", "review.only", "Validation checks the definition only. No test or site interaction runs.");
  return issues;
}

export function problemCode(block, issue) {
  if (block.kind === "Page transition") return block.mode === "interaction" ? "transition.review" : "transition.navigation";
  if (issue.includes("time") || issue.includes("wait")) return "timing.invalid";
  if (block.assertion === "assert-new-text") return "assertion.predecessor";
  if (issue.includes("element") || issue.includes("target")) return "target.invalid";
  return block.kind === "Action" ? "interaction.invalid" : "verification.invalid";
}
