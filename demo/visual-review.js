// Local feedback never issues a ticket. Only an explicit server response
// for the current draft and catalogue generation can enable approval.
let checkEpoch = 0, reviewTimer, expiryTimer, level = "all", liveIssues = [], checkedIssues, validating = false;
let knownSteps;
const ignoredIdeas = new Set();

function invalidateCheck() {
  ++checkEpoch;
  clearTimeout(expiryTimer);
  validation = checkedIssues = knownSteps = undefined;
  vb("iteration-preview").replaceChildren();
  validating = false;
  vb("ack").checked = false;
  vb("consent").hidden = true;
  vb("approve").disabled = true;
  vb("validate").disabled = false;
}

function renderIssues() {
  const issues = checkedIssues || liveIssues;
  const total = severity => issues.filter(i => i.severity === severity).length;
  const errors = total("error"), warnings = total("warning");
  // The ticket is consumed on approval. A signed revision can run, but this
  // says nothing about the current state of external dependencies.
  const approved = hasSavedApproval();
  const state = validating ? "checking" : errors ? "error" : approved && !validation ? "approved" : !validation ? "unchecked" :
    warnings ? "warning" : "validated";
  vb("validation").dataset.state = state;
  vb("check-state").textContent = {checking:"Validating",error:checkedIssues ? "Validation failed" : "Not validated",
    approved:"Approval saved",unchecked:"Not validated",warning:"Validated with warnings",validated:"Validated"}[state];
  vb("counts").textContent = errors + (errors === 1 ? " error · " : " errors · ") +
    warnings + (warnings === 1 ? " warning · " : " warnings · ") + total("info") + " info";
  const needsReview = !!validation?.review && !vb("ack").checked;
  vb("reason").textContent = validating ? "Checking current sources…" : errors ? "Resolve errors before approval." :
    approved ? (validation ? "Current sources checked." : "Validate to recheck current sources.") :
    !validation ? "Validate before approval." : needsReview ? "Review warnings before approval." : "Ready for review · no execution";
  vb("approve").disabled = !validation || !!errors || needsReview || validating;
  vb("consent").hidden = !validation?.review;
  for (const control of vb("filters").querySelectorAll("[data-level]"))
    control.setAttribute("aria-pressed", String(control.dataset.level === level));
  if (!vb("validation").open) return;
  const shown = issues.filter(i => level === "all" || level === i.severity);
  const rows = shown.map(issue => {
    const block = currentBlock(issue.node);
    const label = issue.severity.toUpperCase() + " · " + (block ? draftTitle(block) + " (" + block.key + ") · " : "") + issue.message;
    const row = issue.node ? button(label, () => revealNode(issue.node,issue.edge)) : make("p",label);
    row.dataset.level = issue.severity;
    row.dataset.code = issue.code;
    return row;
  });
  vb("results").replaceChildren(...(rows.length ? rows : [make("p","No issues at this severity.")]));
}

function refreshReview() {
  clearTimeout(reviewTimer);
  vb("tools").hidden = vb("validation").hidden = !draft;
  if (!draft) { vb("ideas").replaceChildren(); return; }
  const available = draftPages();
  const visited = new Set(draft.page ? [draft.page] : []);
  let visits = draft.page ? 1 : 0, verified = 0, estimate = 1, unknown = false;
  const rows = blocks.map(b => {
    const {entry,exit} = pagesOf(b);
    const stale = !!b.reference && (!b.view || !library.some(item => item.flow && samePin(b.reference,item.flow)));
    const problem = stale ? "" : localProblem(b);
    const flow = b.kind === "Reusable flow", children = b.view?.flowSource?.steps;
    const steps = ["IF","Join"].includes(b.kind) ? 0 : flow ? children?.length : b.mode === "interaction" ? 0 : 1;
    const assertions = flow ? b.view?.definition.steps.filter(s => s.action.kind.startsWith("assert-")).length :
      Number(b.kind === "Verification" && !!b.assertion);
    const pages = children?.flatMap(s => [s.pageUrl,s.destinationUrl].filter(Boolean)) || [];
    for (const url of [entry,exit,...pages]) if (url) visited.add(url);
    if (flow) visits += children?.filter(s => s.destinationUrl).length || 0;
    if (b.kind === "Page transition" && exit) visits++;
    estimate += steps || 0;
    verified += assertions || 0;
    unknown ||= steps == null || stale;
    return {key:b.key, entry, exit, steps, assertions, pages, stale, problem, code:problemCode(b,problem), xpath:b.by === "xpath"};
  });
  liveIssues = hasBranches() ? branchIssues(rows) : diagnoseVisual(rows,graph,startingPages(draft.suiteId).includes(draft.page) ? draft.page : undefined,available);
  const unresolved = !graph.complete || unknown || rows.some(r => r.problem || !r.entry || !r.exit);
  const count = (n,label) => n + " " + label + (n === 1 ? "" : "s");
  vb("stats").textContent = count(blocks.length,"node") + " · " + (knownSteps ? count(knownSteps,"canonical step") :
    unknown ? "steps unknown" : "≈" + count(estimate,"step")) + " · " + count(verified,"verification") + " · " +
    count(visited.size,"page") + " · " + (unresolved ? "visits unresolved" : count(visits,"visit"));
  renderIssues();
  updateMatches();
  showIdeas(verified,unknown);
}

function queueReview() {
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(refreshReview,130);
}

async function validateTest() {
  if (pendingVisual || busy || !draft || suite !== activeSuiteId || validating) return;
  invalidateCheck();
  const epoch = checkEpoch, current = lastGraph, data = {suiteId:suite,graph:authoredGraph()};
  const obsolete = () => epoch !== checkEpoch || current !== lastGraph || activeSuiteId !== data.suiteId;
  if (binding) Object.assign(data,{testId:binding.testId,base:binding.fileId || binding.base,stamp:binding.stamp});
  validating = true;
  vb("validate").disabled = true;
  level = "all";
  resultText("Validating…");
  renderIssues();
  try {
    if (sensitiveDraft(data.graph)) throw Error("Remove sensitive data before continuing.");
    const response = await fetch("/api/visual-drafts/validate",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(data)});
    const payload = await response.json();
    if (obsolete()) return;
    checkedIssues = payload.issues;
    if (!response.ok || !payload.ticket || !payload.definition || !Array.isArray(checkedIssues) ||
        checkedIssues.some(i => i.severity === "error")) throw Error(payload.error || "Check the validation results.");
    validation = payload;
    const preview = vb("iteration-preview");
    preview.replaceChildren();
    if (payload.iterationPreview) {
      const details = make("details",null,"workspace-help");
      details.open = true;
      details.append(make("summary",`Resolved steps for ${payload.iterationPreview.length} selected rows`));
      for (const [index,row] of payload.iterationPreview.entries()) {
        const item = make("details");
        item.append(make("summary",`Row ${index + 1}`));
        const list = make("ol");
        for (const step of row.steps) {
          const value = step.value ?? step.expected;
          list.append(make("li",[step.description, step.expectedSource, value === undefined ? undefined : JSON.stringify(value)].filter(Boolean).join(" · ")));
        }
        item.append(list);
        details.append(item);
      }
      preview.append(details);
    }
    knownSteps = payload.definition.stepCount ?? payload.definition.steps.length;
    if (payload.review) vb("validation").open = true;
    expiryTimer = setTimeout(() => {
      if (epoch !== checkEpoch) return;
      invalidateCheck();
      resultText("Validation expired. Validate again.",true);
      refreshReview();
    },600000);
    resultText("Validated · " + knownSteps + " steps · not executed");
  } catch (error) {
    if (obsolete()) return;
    validation = undefined;
    const message = error instanceof SyntaxError ? "Validation unavailable. Try again." : error.message;
    checkedIssues ??= [{severity:"error",code:"review.unavailable",message}];
    vb("validation").open = true;
    resultText(message,true);
  } finally {
    if (!obsolete()) {
      validating = false;
      vb("validate").disabled = false;
      refreshReview();
    }
  }
}

// Offer actions only at a known, connected tail. The proposed URL comes
// directly from an explicit authored destination, never from page inference.
function showIdeas(verified,unknown) {
  const panel = vb("ideas");
  panel.replaceChildren();
  if (hasBranches() || !vb("advice").checked || !graph.complete || !blocks.length || unknown) return;
  const tail = currentBlock(graph.prior.get("end"));
  const page = pagesOf(tail).exit;
  if (!page || !draftPages().has(page)) return;
  const token = fingerprint([tail.key,tail.kind,tail.page,tail.destination,tail.mode,tail.action,tail.target?.targetIdentity,
    tail.reference,tail.assertion,verified]);
  function offer(id,reason,label,accept) {
    const key = id + token;
    if (ignoredIdeas.has(key)) return;
    if (!panel.childElementCount) panel.append(make("h3","Suggested next steps"));
    const row = make("section");
    row.append(make("p",reason));
    if (accept) row.append(button(label,() => {
      if (busy || graph.prior.get("end") !== tail.key || currentBlock(tail.key) !== tail) return;
      accept();
    }));
    row.append(button("Dismiss idea",() => { ignoredIdeas.add(key); showIdeas(verified,unknown); }));
    panel.append(row);
  }
  const appendCheck = fields => insertBlock({...draftSlot("Verification",newKey(),page),...fields},"end");
  if (tail.kind === "Page transition" && tail.mode === "navigate" && !localProblem(tail))
    offer("url","Confirm the destination you entered with an exact URL check for " + page,"Add URL check",
      () => appendCheck({assertion:"assert-url",expected:page}));
  else if (!verified)
    offer("check","This path has no verification. Choose what should be true.","Add blank check",() => appendCheck({assertion:"find-text",scope:"page"}));
  if (tail.kind === "Action" && tail.target && !targetProblem(tail,catalogues.get(page))) {
    if (tail.action === "click")
      offer("click","Expect a page change? Review the click destination in Flows before using a saved journey.");
    else if (["fill","check","uncheck","turn-on","turn-off"].includes(tail.action))
      offer("state","Direct field and checked-state assertions are unavailable. Review an observable outcome before choosing a check.");
    if (predecessor(tail.key)?.kind === "Action")
      offer("reuse","Repeating these actions? Review them together in Flows to create a reusable sequence.");
  }
  const compatible = library.find(i => i.flow && !i.flow.journeyUnavailable && i.flow.url === page &&
    i.flow.id !== tail.reference?.id);
  if (compatible) offer("flow"+fingerprint(compatible.flow),
    "“" + compatible.label + "” starts on this page. Check its steps against your intent.","Add suggested flow",() => {
      vb("detached").checked = false;
      void openItem(compatible);
    });
}

function initReview() {
  vb("validation").ontoggle = renderIssues;
  vb("ack").onchange = renderIssues;
  vb("advice").onchange = refreshReview;
  vb("validate").onclick = validateTest;
  for (const control of vb("filters").querySelectorAll("[data-level]"))
    control.onclick = () => { level = control.dataset.level; renderIssues(); };
}
