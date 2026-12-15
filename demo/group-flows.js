(() => {
  const el = (key) => document.getElementById("gf-" + key);
  const editor = el("editor");
  const call = (operation, body) =>
    requestJSON("/api/" + operation, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const group = el("group"),
    suite = el("suite"),
    choice = el("flow"),
    page = el("page");
  const element = el("element"),
    action = el("action"),
    source = el("source"),
    name = el("name");
  const status = el("status"),
    dialog = el("impact");
  const expanded = new Set();
  const pageChoices = new Map();
  let stepTiming = createFlowStepTiming("gf");
  let groups = [],
    suites = [], groupAssignments = [],
    groupRevision, data,
    saved,
    nodes = [],
    dirty = false,
    active = {},
    busy = false;
  let pageScope;
  const scope = () => pageScope ? { groupId: null, suiteId: null, ...pageScope }
    : { groupId: group.value, suiteId: suite.value || null };
  const head = (f) => f.versions[f.head - 1];
  const catalog = () => data?.catalogues.find((c) => c.url === page.value);
  const target = () => catalog()?.elements.find((e) => e.id === element.value);
  const fresh = () => !dirty || window.confirm("Discard unsaved group flow edits?");
  const selectOptions = (select, rows) =>
    select.replaceChildren(...rows.map(([label, id]) => new Option(label, id)));
  async function work(fn) {
    if (busy) return;
    busy = true;
    el("controls").disabled = true;
    el("close").disabled = true;
    el("confirm").disabled = true;
    try {
      await fn();
    } catch (e) {
      status.textContent = e.message;
      if (dialog.open) el("impact-status").textContent = e.message;
    } finally {
      busy = false;
      el("controls").disabled = false;
      el("close").disabled = false;
      updateConfirmation();
    }
  }
  function saveChoices() {
    const original = saved ? head(saved).name : pageDraft?.name;
    el("copy").hidden = !original;
    el("save").textContent = original && original !== name.value ? "Replace original" : "Save flow";
  }
  function mark() {
    saveChoices();
    dirty = true;
    el("results").replaceChildren();
    status.textContent = "Unsaved changes";
    el("verify").disabled = el("review").disabled = true;
  }
  function setFlow(id) {
    expanded.clear();
    pageDraft = undefined;
    stepTiming = createFlowStepTiming("gf");
    showPicker(false);
    el("step-editor").open = false;
    el("replace").checked = false;
    saved = data?.flows.find((f) => f.id === id);
    name.value = saved ? head(saved).name : "";
    nodes = saved ? structuredClone(head(saved).nodes) : [];
    if (saved && !page.value) page.value = boundary(saved, saved.head, true);
    selectOptions(el("arrival"), [
      ["Use final step page", ""],
      ...(data?.catalogues ?? []).map((c) => [c.url, c.url]),
    ]);
    el("arrival").value = saved ? (head(saved).arrivalUrl ?? "") : "";
    elements();
    choice.value = saved?.id || "";
    dirty = false;
    status.textContent = "";
    el("verify").disabled = el("review").disabled = !saved;
    el("results").replaceChildren();
    saveChoices();
    sources();
    render();
  }
  function referencesCurrent(flow, revision, seen = new Set()) {
    if (!saved) return false;
    if (flow.id === saved.id) return true;
    const key = flow.id + "/" + revision;
    if (seen.has(key)) return false;
    seen.add(key);
    return flow.versions[revision - 1].nodes.some(node => node.kind === "flow" &&
      referencesCurrent(data.flows.find(child => child.id === node.flowId), node.revision, seen));
  }
  function listSavedFlows() {
    const flows = (data?.flows || []).filter(f => !pageScope || !f.reusedFrom || f.id === saved?.id);
    const query = el("filter").value.trim().toLowerCase();
    const matches = flows.filter(f => head(f).name.toLowerCase().includes(query) || f.id === saved?.id);
    const pages = (data?.catalogues ?? []).flatMap(c => c.flows.filter(f => !("account" in f))
      .map(f => [f.name + " · " + c.url, c.url + "|" + f.id]));
    selectOptions(choice, [["New flow", ""], ...matches.map(f => [head(f).name, f.id]),
      ...pages.filter(([label]) => label.toLowerCase().includes(query))]);
    el("count").textContent = "(" + (flows.length + pages.length) + ")";
    choice.value = saved?.id || "";
  }
  el("filter").oninput = listSavedFlows;
  el("new").onclick = () => { if (fresh()) { setFlow(""); name.focus(); } };
  function sources() {
    const text = el("search").value.toLowerCase();
    pageChoices.clear();
    const rows = (data?.flows ?? [])
      .filter((f) => (f.eligible || f.requiredPages?.length) &&
        !(f.reusedFrom && f.head === 1) &&
        !(pageDraft?.id && f.source?.id === pageDraft.id && f.source?.url === pageDraft.url) &&
        !referencesCurrent(f, f.head))
      .map((f) => [head(f).name + " · rev " + f.head + " · " + pageRange(f), f.id]);
    for (const c of data?.catalogues ?? []) {
      for (const f of c.flows) {
        if (c.url === pageDraft?.url && f.id === pageDraft.id) continue;
        const key = c.url + "|" + f.id;
        pageChoices.set(key, { requiredPages: f.requiredPages, source: {
          url: c.url, id: f.id, pageRevision: c.revision,
          elementRevision: c.elementRevision, journeyRevision: f.journeyRevision,
        } });
        rows.push([f.name + " · " + c.url + " (page flow)", key]);
      }
    }
    // Starting a blank parent in the owning suite keeps the saved reference
    // in its original scope. Existing parents cannot switch ownership here.
    if (pageScope && pageDraft && !pageDraft.id && !nodes.length && !el("arrival").value) {
      for (const flow of pageDraft.suiteFlows ?? [])
        rows.push([flow.name + " · start parent in owning suite", flow.id]);
    }
    const matches = rows.filter(([label]) => label.toLowerCase().includes(text));
    selectOptions(
      source,
      [[!rows.length ? "No compatible saved flows in this scope" :
        !matches.length ? "No flows match your search" : "Choose a saved flow", ""], ...matches],
    );
    el("source-count").textContent = matches.length + " of " + rows.length + " available flows" +
      (pageDraft?.id || saved ? ". " + (saved ? head(saved).name : pageDraft.name) + " is being edited and cannot contain itself." : "") +
      (pageScope ? " Suite-owned flows are available within their suite." : "");
    el("add-flow").disabled = !data;
  }
  function showPicker(open) {
    el("picker").hidden = !open;
    el("add-flow").setAttribute("aria-expanded", String(open));
    el("search").value = "";
    if (open) {
      el("use-page-urls").hidden = !!pageScope || !pageDraft || nodes.some(node => node.kind === "flow");
      sources();
      (pageScope ? el("source-url") : el("search")).focus();
    }
  }
  function boundary(f, rev, end) {
    const version = f.versions[rev - 1];
    if (end && version.arrivalUrl) return version.arrivalUrl;
    const node = end ? version.nodes.at(-1) : version.nodes[0];
    return node.kind === "step"
      ? node.url
      : boundary(
          data.flows.find((child) => child.id === node.flowId),
          node.revision,
          end,
        );
  }
  function pageRange(f, rev = f.head) {
    const start = boundary(f, rev, false),
      end = boundary(f, rev, true);
    return start === end ? start : start + " → " + end;
  }
  function appendNode(node) {
    nodes.push(node);
    mark();
    render();
  }
  function button(label, fn, disabled = false) {
    const b = make("button", label, "secondary");
    b.type = "button";
    b.disabled = disabled;
    b.onclick = fn;
    return b;
  }
  function render() {
    function row(n, index, editable, instance, path = [], overrides = new Map()) {
      const li = make("li");
      if (editable) {
        const select = make("input");
        select.type = "checkbox";
        select.dataset.stepIndex = String(index);
        select.setAttribute("aria-label", "Select step " + (index + 1));
        li.append(select);
      }
      if (n.kind === "flow") {
        const f = data.flows.find((f) => f.id === n.flowId),
          v = f.versions[n.revision - 1];
        const detail = make("details"),
          children = make("ol");
        detail.append(
          make("summary", v.name + " · rev " + n.revision + " · " + pageRange(f, n.revision)),
          children,
        );
        const childPath = instance ? [...path, n.id] : [];
        const childOverrides = new Map(overrides);
        for (const override of n.overrides ?? []) {
          const key = [...childPath, override.key].join("/");
          if (!childOverrides.has(key)) childOverrides.set(key, override.value);
        }
        children.append(...v.nodes.map((x, i) => row(x, i, false, instance ?? n, childPath, childOverrides)));
        if (v.arrivalUrl) children.append(make("li", "Arrive on " + v.arrivalUrl));
        const count = children.querySelectorAll("[data-component-leaf]").length;
        detail.querySelector("summary").prepend("Flow subset (reusable) · " + count + (count === 1 ? " step · " : " steps · "));
        li.append(detail);
      } else {
        li.dataset.componentLeaf = "";
        const t = data.catalogues.find((c) => c.url === n.url)?.elements.find((e) => e.id === n.step.elementId);
        const label = t?.actions.find((a) => a.id === n.step.action)?.label ?? n.step.action;
        const detail = make("details"), summary = make("summary");
        const key = [...path, n.step.id].join("/");
        const effectiveValue = overrides.get(key) ?? n.step.value;
        const describe = (value) => summary.textContent = label + " · " + (t?.name || value || "Missing value") +
          ("value" in n.step && !value?.trim() ? " · Value required" : "");
        describe(effectiveValue);
        detail.append(summary, make("small", n.url));
        li.append(detail);
        if (t?.linkDestination && n.step.action === "click")
          detail.append(make("small", " Link to " + t.linkDestination));
        if ("value" in n.step) {
          const value = make("input");
          value.value = effectiveValue;
          value.type = "text";
          value.maxLength = 500;
          value.setAttribute("aria-label", "Step " + (index + 1) + " value");
          value.oninput = () => {
            if (instance)
              instance.overrides = [
                ...(instance.overrides ?? []).filter((o) => o.key !== key),
                { key, value: value.value },
              ];
            else n.step.value = value.value;
            describe(value.value);
            mark();
          };
          detail.append(value);
        }
        if (editable && n.step.elementId) {
          const timing = stepTiming(n.step, index + 1, {
            hasNext: index < nodes.length - 1,
            canWait: true,
            changed: mark,
            mount(panel, open) {
              if (open) detail.append(panel);
              else panel.remove();
            },
          });
          summary.after(timing.wrapper);
        } else if (instance) {
          if (n.step.timeoutMs !== undefined)
            detail.append(make("small", flowTimeoutLabel(n.step.timeoutMs)));
          if (n.step.waitForNextMs !== undefined)
            detail.append(make("small", nextStepWaitLabel(n.step.waitForNextMs)));
        }
      }
      const disclosure = li.querySelector(":scope > details");
      const disclosureKey = [instance?.id, ...path, n.kind === "flow" ? n.id : n.step.id].filter(Boolean).join("/");
      disclosure.open = expanded.has(disclosureKey);
      disclosure.ontoggle = () => {
        if (!disclosure.isConnected) return;
        if (disclosure.open) expanded.add(disclosureKey);
        else expanded.delete(disclosureKey);
      };
      if (editable) {
        const move = (d) => {
          [nodes[index + d], nodes[index]] = [nodes[index], nodes[index + d]];
          mark();
          render();
        };
        li.append(
          button("Move up", () => move(-1), index === 0),
          button("Move down", () => move(1), index === nodes.length - 1),
          button("Remove", () => {
            nodes.splice(index, 1);
            mark();
            render();
          }),
        );
      }
      return li;
    }
    el("steps").replaceChildren(...nodes.map((n, i) => row(n, i, true)));
    const last = nodes.at(-1);
    if (!pageScope && last?.kind === "step" && last.step.action === "click") {
      const item = data.catalogues.find(c => c.url === last.url)?.elements.find(e => e.id === last.step.elementId);
      if (item && ["button","link"].includes(item.type)) {
        const shortcuts = destinationShortcuts({catalogue:{groups,revision:groupRevision},groupId:group.value,source:last.url,
          fingerprint:item.linkDestinationFingerprint ?? item.nativeGetActionFingerprint,hasControls:url => !!data.catalogues.find(c => c.url === url)?.elements.length,
          onUpdate:next => {groups = next.groups; groupRevision = next.revision;},
          onContinue:async address => {
            const next = await call("components/list",scope());
            if (!shortcuts.isConnected) return;
            // Keep the original revision for save conflict detection.
            data.catalogues = next.catalogues;
            selectOptions(page,next.catalogues.map(c=>[c.url,c.url]));
            if (![...el("arrival").options].some(option=>option.value===address)) el("arrival").add(new Option(address,address));
            page.value = address;
            el("step-editor").open = true;
            elements();
            page.focus();
          }});
        shortcuts.dataset.destinationShortcuts = "";
        el("steps").lastElementChild.append(shortcuts);
        if (el("step-editor").open) suggestClick();
      }
    }
  }
  function actions() {
    el("value").value = "";
    selectOptions(
      action,
      element.value === "find-text"
        ? [["Find text", "find-text"]]
        : (target()?.actions ?? []).map((a) => [a.label, a.id]),
    );
    action.onchange();
  }
  action.onchange = () => {
    action.disabled = !element.value;
    el("add-step").disabled = !page.value || !action.value;
    const needs =
      action.value === "find-text" || target()?.actions.find((a) => a.id === action.value)?.needsValue;
    el("value-label").textContent = action.value === "find-text" ? "Expected text" : "Value";
    el("value-label").hidden = el("value").hidden = !needs;
  };
  function suggestClick() {
    const eligible = (catalog()?.elements ?? []).filter(item => ["link", "button"].includes(item.type) &&
      item.actions.some(a => a.id === "click"));
    selectOptions(el("suggested-target"), eligible.map(item => [
      item.name + " · " + item.type + (item.linkDestination ? " · " + item.linkDestination : ""), item.id
    ]));
    el("suggestion").hidden = !eligible.length;
    el("steps").lastElementChild?.querySelector("[data-destination-shortcuts]")?.bindSuggestion?.(page.value, el("suggestion"), eligible.length > 0);
  }
  el("dismiss").onclick = () => { el("suggestion").hidden = true; element.focus(); };
  const closeComposer = () => {
    el("step-editor").open = false;
    el("step-editor").querySelector("summary").focus();
  };
  el("cancel-step").onclick = closeComposer;
  el("step-editor").ontoggle = () => {
    if (!el("step-editor").open) return;

    elements();
    page.focus();
  };
  el("accept").onclick = () => {
    if (!el("step-editor").open || el("suggestion").hidden) return;
    const id = el("suggested-target").value;
    const item = catalog()?.elements.find(e => e.id === id && ["link","button"].includes(e.type) && e.actions.some(a=>a.id === "click"));
    if (!item) { suggestClick(); return; }
    appendNode({kind:"step", url:page.value, step:{id:crypto.randomUUID(), elementId:id, action:"click"}});
    closeComposer();
  };
  async function refreshReviewedButton(message) {
    const current = data;
    const next = await call("components/list",scope());
    if (data !== current) return;
    data.catalogues = next.catalogues;
    elements();
    render();
    el("results").replaceChildren();
    status.textContent = message;
  }
  function elements() {
    el("reviews").replaceChildren(...(catalog()?.elements || []).filter(item=>item.navigationReview)
      .map(item=>submitReviewControl(item.name,item.navigationReview,refreshReviewedButton)));
    suggestClick();
    selectOptions(element, [
      ["Choose an element", ""],
      ["Visible page text", "find-text"],
      ...(catalog()?.elements ?? []).filter((e) => e.actions.length).map((e) => [e.name, e.id]),
    ]);
    for (const item of catalog()?.elements ?? []) {
      if (item.actions.length) continue;
      const option = new Option(item.name + " (" + item.availabilityNote + ")", item.id);
      option.disabled = true;
      element.append(option);
    }
    actions();
  }
  function setCatalogPages(requestedPage) {
    const previousArrival = el("arrival").value;
    selectOptions(page, data.catalogues.map(c => [c.url, c.url]));
    if (requestedPage) page.value = requestedPage;
    selectOptions(el("arrival"), [["Use final step page", ""], ...data.catalogues.map(c => [c.url, c.url])]);
    el("arrival").value = previousArrival;
  }
  async function load(id, requestedPage) {
    if (!pageScope && !group.value) {
      data = undefined;
      active = {};
      for (const field of [choice, page, element, action]) selectOptions(field, []);
      setFlow("");
      status.textContent = groups.length ? "Choose a URL Group to build a flow." : "Create a URL Group in Elements to build a group flow.";
      return;
    }
    const result = await call("components/list", scope());
    data = result;
    active = scope();
    const entry = groups.find(g => g.id === group.value)?.pages.find(p => p.startingPage !== false);
    setCatalogPages(requestedPage || pageScope?.anchorUrl || entry?.url);
    el("filter").value = "";
    setFlow(id);
    listSavedFlows();
    if (requestedPage && !page.value) status.textContent = "This page is no longer in the group. Choose another member page.";
  }
  function presentScope() {
    for (const field of [group, suite]) {
      field.hidden = !!pageScope;
      field.labels[0].hidden = !!pageScope;
    }
    el("page-lookup").hidden = !pageScope;
    el("title").textContent = pageScope ? "Compose from page flows" : "Suite flows";
    el("library").querySelector("summary").firstChild.textContent = pageScope ? "Saved page compositions " : "Saved suite flows ";
    choice.labels[0].textContent = pageScope ? "Saved page composition" : "Saved group flow";
  }
  async function enterPageScope(anchorUrl, urls, id) {
    pageScope = { anchorUrl, catalogUrls: [...new Set([anchorUrl, ...urls])] };
    group.value = suite.value = "";
    presentScope();
    el("source-url").value = anchorUrl;
    const history = await call("discovery-elements/history", {}).catch(() => ({ urls: [] }));
    const origin = new URL(anchorUrl).origin;
    const known = [...new Set([...pageScope.catalogUrls, ...history.urls.filter(url => new URL(url).origin === origin)])];
    selectOptions(el("scanned-source"), [["Choose a scanned page", ""], ...known.map(url => [url, url])]);
    el("scanned-source").value = anchorUrl;
    await load(id, anchorUrl);
  }
  function suiteOptions() {
    const address = groups.find((g) => g.id === group.value)?.pages[0]?.url;
    const linked = groupAssignments.find(link => link.groupId === group.value);
    const defaultSuite = suites.find(s => s.id === linked?.suiteId);
    selectOptions(suite, [
      [defaultSuite ? defaultSuite.name + " (group default)" : "Default website suite", ""],
      ...suites
        .filter((s) => s.kind === "named" && address && s.origin === new URL(address).origin)
        .map((s) => [s.name, s.id]),
    ]);
  }
  let discoveryContext, pageDraft;
  async function openContext(wanted) {
    pageScope = undefined;
    presentScope();
    const [catalogue, listed] = await Promise.all([call("discovery-url-groups/list", {}), requestJSON("/api/test-suites")]);
    groups = catalogue.groups;
    groupRevision = catalogue.revision;
    suites = listed.suites;
    groupAssignments = listed.groupAssignments ?? [];
    const eligible = groups.filter(g => !activeSuiteId || groupAssignments.some(a => a.groupId === g.id && a.suiteId === activeSuiteId));
    const wantedGroup = eligible.find(g => g.id === wanted?.groupId);
    const id = wantedGroup?.id ?? (eligible.some(g => g.id === active.groupId) ? active.groupId : eligible.length === 1 ? eligible[0].id : "");
    const sameGroup = active.groupId === id;
    selectOptions(group, [["Choose a group", ""], ...eligible.map(g => [pageGroupLabel(g,eligible), g.id])]);
    group.value = id;
    suiteOptions();
    if (sameGroup && active.suiteId) suite.value = active.suiteId;
    await load(sameGroup ? saved?.id : undefined, (wantedGroup && wanted?.page) ?? (sameGroup ? page.value : undefined));
    if (id && !group.value) status.textContent = "The selected URL Group is no longer available. Choose a group.";
  }
  document.addEventListener("open-flow-context", ({detail}) => { discoveryContext = detail; });
  document.addEventListener("compose-page-flow", ({detail}) => void work(async () => {
    try {
      const addresses = detail.pages.map(p => p.address);
      const draftNodes = detail.pages.flatMap(p => p.steps.map(step => ({ kind: "step", url: p.address, step })));
      const urls = [...addresses, ...draftNodes.flatMap(({step}) => step.targetSourceUrl ? [step.targetSourceUrl] : [])];
      const newPageParent = detail.action === "insert" && !detail.id && !draftNodes.length;
      const groupContext = !newPageParent && !pageScope &&
        (active.groupId || detail.action === "extract" && discoveryContext?.groupId);
      if (groupContext) {
        await openContext({groupId:groupContext,page:addresses[0]});
        const selected = groups.find(g => g.id === group.value);
        if (!selected || !urls.every(url => selected.pages.some(p => p.url === url)))
          await enterPageScope(addresses[0], urls);
        else setFlow("");
        if (!pageScope) page.value = addresses[0];
      } else await enterPageScope(addresses[0], urls);
      if (detail.id) {
        const catalogue = data.catalogues.find(c => c.url === addresses[0]);
        if (catalogue?.revision !== detail.revision) throw Error("The saved page flow changed. Reload it before adding a subset.");
      }
      pageDraft = {suiteFlows:detail.suiteFlows, name:detail.id ? detail.title : undefined, url:addresses[0], id:detail.id, expectedPageRevision:detail.revision, expectedJourneyRevision:detail.journeyRevision};
      nodes = draftNodes;
      if (detail.pages.length > 1 && !detail.pages.at(-1).steps.length) el("arrival").value = addresses.at(-1);
      name.value = detail.title;
      mark();
      sources();
      render();
      showCanvas();
      if (detail.action === "insert") showPicker(true);
      else {
        status.textContent = "Select consecutive rows, then choose Save as Flow.";
        el("steps").querySelector("input[data-step-index]")?.focus();
      }
    } catch (error) {
      detail.status.textContent = error.message;
      detail.status.focus();
    }
  }));
  el("open").onclick = () => {
    showCanvas();
    void work(() => openContext(discoveryContext));
  };
  function showCanvas() {
    editor.hidden = false;
    document.getElementById("flow-page-canvas").hidden = true;
  }
  function hideCanvas() {
    editor.hidden = true;
    document.getElementById("flow-page-canvas").hidden = false;
  }
  function closeEditor() {
    if (busy || !fresh()) return;
    dirty = false;
    hideCanvas();
    document.dispatchEvent(new Event("refresh-page-flow-library"));
    el("open").focus();
  }
  el("close").onclick = closeEditor;
  function returnToPage(event) {
    if (editor.hidden) return;
    if (busy || !fresh()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    dirty = false;
    hideCanvas();
  }
  document.getElementById("manual-flow-page-form").addEventListener("submit",returnToPage,true);
  document.getElementById("manual-flow-history").addEventListener("change",returnToPage,true);
  document.getElementById("workspace-suite").addEventListener("change", event => {
    if (editor.hidden || currentWorkspace !== "discovery") return;
    if (busy || !fresh()) {
      event.stopImmediatePropagation();
      event.target.value = activeSuiteId;
      return;
    }
    dirty = false;
    hideCanvas();
  }, true);
  document.addEventListener("edit-group-flow", (event) => {
    if (!fresh()) return;
    showCanvas();
    void work(async () => {
      const wanted = event.detail;
      if (wanted.anchorUrl) {
        await enterPageScope(wanted.anchorUrl, wanted.catalogUrls ?? [], wanted.id);
        name.focus();
        return;
      }
      pageScope = undefined;
      presentScope();
      const [catalogue, listed] = await Promise.all([
        call("discovery-url-groups/list", {}),
        requestJSON("/api/test-suites"),
      ]);
      groups = catalogue.groups;
    groupRevision = catalogue.revision;
      suites = listed.suites;
    groupAssignments = listed.groupAssignments ?? [];
      selectOptions(
        group,
        groups.map((g) => [pageGroupLabel(g,groups), g.id]),
      );
      group.value = wanted.groupId;
      suiteOptions();
      suite.value = wanted.suiteId ?? "";
      await load(wanted.id);
      name.focus();
    });
  });
  window.addEventListener("beforeunload", (event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  group.onchange = () => {
    if (!fresh()) {
      group.value = active.groupId;
      return;
    }
    const assigned = groupAssignments.find(a => a.groupId === group.value);
    if (assigned) setActiveSuite(assigned.suiteId);
    suiteOptions();
    void work(() => load());
  };
  suite.onchange = () => {
    if (!fresh()) {
      suite.value = active.suiteId || "";
      return;
    }
    void work(() => load());
  };
  choice.onchange = () => {
    if (!fresh()) {
      choice.value = saved?.id || "";
      return;
    }
    const split = choice.value.lastIndexOf("|");
    if (split >= 0) {
      const detail = {url:choice.value.slice(0,split), id:choice.value.slice(split+1)};
      dirty = false;
      hideCanvas();
      document.dispatchEvent(new CustomEvent("open-library-page-flow", {detail}));
      return;
    }
    const id = choice.value;
    if (pageScope) {
      const chosen = data.flows.find(f => f.id === id);
      void work(() => enterPageScope(pageScope.anchorUrl, chosen ? head(chosen).catalogUrls : pageScope.catalogUrls, id));
    } else setFlow(id);
  };
  name.oninput = mark;
  el("arrival").onchange = mark;
  page.onchange = elements;
  element.onchange = actions;
  el("search").oninput = sources;
  el("scanned-source").onchange = () => { el("source-url").value = el("scanned-source").value; };
  el("load-page").onclick = () => void work(async () => {
    const url = el("source-url").value.trim();
    let requested;
    try { requested = new URL(url); }
    catch { throw Error("Enter a valid page URL."); }
    if (requested.origin !== new URL(pageScope.anchorUrl).origin)
      throw Error("Choose a page on the same website.");
    const { url: address } = await call("manual-discovery-flows/recall", { url });
    const catalogUrls = [...new Set([...pageScope.catalogUrls, address])];
    const next = await call("components/list", { ...scope(), catalogUrls });
    if (next.revision !== data.revision) throw Error("Saved flows changed. Reopen the composition before adding a page.");
    pageScope.catalogUrls = catalogUrls;
    data = next;
    if (![...el("scanned-source").options].some(option => option.value === address))
      el("scanned-source").add(new Option(address, address));
    el("scanned-source").value = el("source-url").value = address;
    setCatalogPages(address);
    elements();
    sources();
    status.textContent = "Loaded saved flows for " + address;
  });
  el("use-page-urls").onclick = () => void work(async () => {
    const draft = pageDraft, previousNodes = nodes, title = name.value, arrival = el("arrival").value;
    const urls = previousNodes.flatMap(({ url, step }) => [url, ...(step.targetSourceUrl ? [step.targetSourceUrl] : [])]);
    if (arrival) urls.push(arrival);
    await enterPageScope(draft.url, urls);
    pageDraft = draft;
    nodes = previousNodes;
    name.value = title;
    el("arrival").value = arrival;
    mark();
    render();
    showPicker(true);
  });
  el("add-step").onclick = () => {
    if (!page.value || !action.value) return;
    const step = { id: crypto.randomUUID(), action: action.value };
    if (action.value !== "find-text") step.elementId = element.value;
    if (!el("value").hidden) step.value = el("value").value;
    appendNode({ kind: "step", url: page.value, step });
    elements();
    el("step-editor").open = false;
    el("step-editor").querySelector("summary").focus();
  };
  el("extract").onclick = () =>
    void work(async () => {
      const indices = Array.from(el("steps").querySelectorAll("input[data-step-index]:checked"), (input) =>
        Number(input.dataset.stepIndex),
      );
      if (!indices.length || indices.at(-1) - indices[0] + 1 !== indices.length)
        throw Error("Select consecutive steps to save as a flow.");
      const subset = nodes.slice(indices[0], indices.at(-1) + 1);
      const selectedSteps = new Set(subset.filter(n => n.kind === "step").map(n => n.step.id));
      for (const n of nodes) {
        if (n.kind === "step" && n.step.action === "assert-new-text" &&
            selectedSteps.has(n.step.id) !== selectedSteps.has(n.step.afterStepId))
          throw Error("Select the action and its linked text assertion together.");
      }
      const title = window.prompt("Name the new reusable flow");
      if (title === null) return;
      const result = await call("components/change", {
        ...scope(),
        expectedRevision: data.revision,
        name: title,
        nodes: subset,
        mode: "save",
      });
      data = await call("components/list", scope());
      if (el("replace").checked) {
        nodes.splice(indices[0], indices.length, {
          kind: "flow",
          id: crypto.randomUUID(),
          flowId: result.id,
          revision: 1,
        });
        mark();
      }
      el("replace").checked = false;
      listSavedFlows();
      choice.value = saved?.id ?? "";
      status.textContent = "Saved subset: " + title;
      sources();
      render();
    });
  el("add-flow").onclick = async () => {
    if (!el("picker").hidden) return showPicker(false);
    await work(async () => {
      const next = await call("components/list", scope());
      if (next.revision !== data.revision) throw Error("Suite flows changed. Reopen the suite before adding a flow.");
      data = next;
      showPicker(true);
    });
    if (!el("picker").hidden) (pageScope ? el("source-url") : el("search")).focus();
  };
  el("cancel-picker").onclick = () => { showPicker(false); el("add-flow").focus(); };
  source.onchange = () => source.value &&
    void work(async () => {
      const selected = source.value;
      const pageChoice = pageChoices.get(selected);
      let flowId = selected, revision;
      const suiteFlow = pageScope && !pageDraft?.id && !nodes.length && !el("arrival").value &&
        pageDraft?.suiteFlows?.find(flow => flow.id === selected);
      if (suiteFlow) {
        const title = name.value;
        const anchor = pageScope.anchorUrl;
        const previousScope = pageScope, previousDraft = pageDraft;
        try {
          await openContext({groupId:suiteFlow.groupId, page:anchor});
          if (group.value !== suiteFlow.groupId) throw Error("Reopen the flow in its owning suite.");
          suite.value = suiteFlow.suiteId ?? "";
          await load(undefined, anchor);
          if (!data.flows.some(f => f.id === selected && f.eligible))
            throw Error("The suite flow changed. Reopen Add Flow.");
        } catch (error) {
          await enterPageScope(anchor, previousScope.catalogUrls);
          pageDraft = previousDraft;
          name.value = title;
          mark();
          showPicker(true);
          throw error;
        }
        name.value = title;
      }
      const requiredPages = pageChoice?.requiredPages ?? data.flows.find(f => f.id === selected)?.requiredPages;
      if (pageScope && requiredPages?.length) {
        const catalogUrls = [...new Set([...pageScope.catalogUrls, ...requiredPages])];
        const next = await call("components/list", { ...scope(), catalogUrls });
        if (next.revision !== data.revision) throw Error("Saved flows changed. Reopen Add Flow.");
        pageScope.catalogUrls = catalogUrls;
        data = next;
        setCatalogPages(page.value);
        elements();
      }
      if (pageChoice) {
        const result = await call("components/reuse", { ...scope(), expectedRevision: data.revision, ...pageChoice.source });
        data = await call("components/list", scope());
        flowId = result.id;
        revision = result.componentRevision;
        listSavedFlows();
      }
      const flow = data.flows.find(f => f.id === flowId);
      if (!flow?.eligible) throw Error("This flow is no longer available in the selected suite.");
      appendNode({ kind: "flow", id: crypto.randomUUID(), flowId, revision: revision ?? flow.head });
      showPicker(false);
    });
  async function save(mode, selected = [], title = name.value) {
    const draftSource = mode === "variant" ? undefined : pageDraft;
    const result = draftSource?.id ? await call("components/bind", {
      ...scope(), url: draftSource.url, id: draftSource.id, expectedRevision: data.revision,
      expectedPageRevision: draftSource.expectedPageRevision, expectedJourneyRevision: draftSource.expectedJourneyRevision,
      draft:{name:title, nodes, arrivalUrl:el("arrival").value || undefined}
    }) : await call("components/change", {
      ...scope(),
      id: saved?.id,
      expectedRevision: data.revision,
      name: title,
      arrivalUrl: el("arrival").value || undefined,
      nodes,
      mode,
      selected,
    });
    if (dialog.open) dialog.close();
    if (draftSource) document.dispatchEvent(new CustomEvent("page-flow-bound",{detail:{sourceId:draftSource.id,url:draftSource.url,id:result.id,...scope()}}));
    await load(result.id);
    if (pageScope && !saved.source) {
      document.dispatchEvent(new CustomEvent("page-composition-saved", { detail: {
        id: saved.id, name: head(saved).name, anchorUrl: pageScope.anchorUrl, catalogUrls: head(saved).catalogUrls,
        replacesDraft: !!draftSource,
      }}));
    }
    status.textContent = "Flow saved. Verify this revision before use.";
  }
  el("copy").onclick = () => {
    const originalName = saved ? head(saved).name : pageDraft?.name;
    if (!name.value.trim() || name.value.trim().toLowerCase() === originalName?.trim().toLowerCase()) {
      status.textContent = "Enter a different flow name for the new copy.";
      name.focus();
      return;
    }
    void work(() => save("variant"));
  };
  el("save").onclick = () => {
    if (!data || !name.value.trim() || !nodes.length) {
      status.textContent = !data ? "Choose a page group before saving." : !name.value.trim() ? "Enter a flow name before saving." : "Add a step or flow before saving.";
      (!data ? group : !name.value.trim() ? name : el("add-flow")).focus();
      return;
    }
    if (!saved?.affected.length) {
      void work(() => save("save"));
      return;
    }
    el("impact-status").textContent = "";
    el("variant").value = "";
    dialog.querySelectorAll("input[type=radio]").forEach((r) => (r.checked = false));
    el("dependents").replaceChildren(
      ...saved.affected.map((a) => {
        const label = make("label"),
          check = make("input");
        check.type = "checkbox";
        check.value = a.id;
        label.append(
          check,
          document.createTextNode(
            a.name +
              " · rev " +
              a.revision +
              " · " +
              (a.direct ? "direct" : "indirect") +
              " · " +
              a.count +
              " insertion(s)",
          ),
        );
        return label;
      }),
    );
    const prior = head(saved);
    const key = (n) => (n.kind === "flow" ? n.id : n.step.id);
    const changes = [];
    if (prior.name !== name.value.trim()) changes.push("Renamed to " + name.value.trim());
    if ((prior.arrivalUrl ?? "") !== el("arrival").value) changes.push("Final page changed");
    for (const [index, node] of nodes.entries()) {
      const oldIndex = prior.nodes.findIndex((n) => key(n) === key(node));
      if (oldIndex < 0) changes.push("Added step " + (index + 1));
      else if (JSON.stringify(prior.nodes[oldIndex]) !== JSON.stringify(node))
        changes.push("Edited step " + (index + 1));
      else if (oldIndex !== index) changes.push("Moved step " + (oldIndex + 1) + " to " + (index + 1));
    }
    prior.nodes.forEach((n, i) => {
      if (!nodes.some((x) => key(x) === key(n))) changes.push("Removed step " + (i + 1));
    });
    el("changes").textContent =
      prior.name + " · revision " + saved.head + " · " + (changes.join(". ") || "No definition changes");
    updateConfirmation();
    dialog.showModal();
  };
  function updateConfirmation() {
    const mode = dialog.querySelector("input[name=gf-mode]:checked")?.value;
    const title = el("variant").value.trim().toLowerCase();
    el("confirm").disabled =
      busy ||
      !(
        mode === "all" ||
        (mode === "selected" && el("dependents").querySelector(":checked")) ||
        (mode === "variant" && title && !data?.flows.some((f) => head(f).name.toLowerCase() === title))
      );
  }
  dialog.oninput = updateConfirmation;
  el("cancel").onclick = () => dialog.close();
  el("confirm").onclick = () =>
    void work(async () => {
      const mode = dialog.querySelector("input[name=gf-mode]:checked")?.value;
      if (!mode) throw Error("Choose how to save this change.");
      await save(
        mode,
        mode === "selected" ? Array.from(el("dependents").querySelectorAll(":checked"), (e) => e.value) : [],
        mode === "variant" ? el("variant").value : name.value,
      );
    });
  const selection = () => ({ ...scope(), id: saved.id, expectedRevision: data.revision });
  el("verify").onclick = () =>
    void work(async () => {
      status.textContent = "Verifying flow…";
      const result = await call("components/verify", selection());
      status.textContent = result.setupError || "Verification " + result.status;
      if (result.windowEvents?.length) status.append(" " + describeFlowWindows(result));
      const last = result.steps.at(-1);
      const shortcut = el("steps").lastElementChild?.querySelector(".actions");
      if (nodes.at(-1)?.kind === "step" && nodes.at(-1).step.action === "click" && last?.transition?.actualUrl &&
          last.pageUrl === nodes.at(-1).url) shortcut?.showObserved?.(last.transition.actualUrl);
      el("results").replaceChildren(
        ...result.steps.map((s) => {
          const where = s.transition?.actualUrl;
          const transition = where
            ? (where === s.pageUrl ? "Stayed on " : "Opened ") + where
            : s.transition?.attemptedUrl
              ? "Attempted " + s.transition.attemptedUrl
              : "";
          const row = make(
            "li",
            [
              result.paths[s.id]?.join(" › "),
              s.action + " " + s.element,
              s.status,
              transition,
              s.status === "not-executed" && s.pageUrl ? "Expected " + s.pageUrl : "",
              s.reason,
            ]
              .filter(Boolean)
              .join(" · "),
          );
          if (s.navigationReview) row.append(submitReviewControl(s.element,s.navigationReview,refreshReviewedButton));
          return row;
        }),
      );
    });
  el("review").onclick = () =>
    void work(async () => {
      if (!confirmReplaceWorkspace()) return;
      const draft = await call("components/draft", selection());
      await refreshApprovedTests();
      openFlowTestReview(draft);
      testSuiteChoice = draft.suiteChoice ?? null;
      renderAuthoringSuites();
      hideCanvas();
      showWorkspace("draft");
    });
})();
(() => {
  const panel = document.getElementById("transfer-panel"),
    el = (s) => document.getElementById("transfer-" + s);
  const api = (op, body = {}) =>
    requestJSON("/api/transfer/" + op, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  let bundle,
    original,
    active = false;
  async function work(fn) {
    if (active) return;
    active = true;
    el("controls").disabled = true;
    try {
      await fn();
    } catch (e) {
      el("status").textContent = e.message;
    } finally {
      active = false;
      el("controls").disabled = false;
    }
  }
  async function load() {
    const [items, imported] = await Promise.all([api("list"), api("imported")]);
    el("selection").replaceChildren(
      new Option("Entire workspace", ""),
      ...items.map((a) => new Option(a.kind + " · " + a.label, a.id)),
    );
    el("imported").replaceChildren(...imported.map((f) => new Option(f.title, f.id)));
    el("review").disabled = !imported.length;
  }
  panel.ontoggle = () => {
    if (panel.open) void work(load);
  };
  el("export").onclick = () =>
    void work(async () => {
      const selected = Array.from(el("selection").selectedOptions, (o) => o.value).filter(Boolean);
      const result = await api("export", selected.length ? { selected } : {});
      const url = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "TestLattice-assets.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      el("status").textContent = "Exported " + result.entries.length + " asset records.";
    });
  async function previewSelection() {
    bundle = null;
    el("import").disabled = true;
    const selected = Array.from(el("incoming").selectedOptions, (option) => option.value);
    const candidate = selected.includes("") ? original : await api("select", { bundle: original, selected });
    const rows = await api("preview", candidate);
    el("preview").replaceChildren(
      ...rows.map((r) =>
        make(
          "li",
          [
            r.kind,
            r.key,
            r.state,
            ...(r.unresolved ?? []).map((target) => "Saved element missing from bundle: " + target),
          ].join(" · "),
        ),
      ),
    );
    const blocked = rows.some((r) => r.state === "conflict");
    el("import").disabled = blocked || !rows.length;
    el("status").textContent = blocked
      ? "Choose independent assets to skip conflicting records, or import the full bundle in a fresh workspace."
      : "Review the manifest and confirm import.";
    bundle = candidate;
  }
  el("incoming").onchange = () => void work(previewSelection);
  el("file").onchange = () =>
    void work(async () => {
      original = bundle = null;
      el("import").disabled = el("incoming").disabled = true;
      el("preview").replaceChildren();
      el("incoming").replaceChildren();
      const file = el("file").files[0];
      if (!file) return;
      if (file.size > 16 * 1024 * 1024) throw Error("Bundle exceeds 16 MiB.");
      original = JSON.parse(await file.text());
      const options = await api("select", { bundle: original });
      el("incoming").replaceChildren(
        new Option("Entire bundle", "", true, true),
        ...options.map((o) => new Option(o.kind + " · " + o.label, o.id)),
      );
      el("incoming").disabled = false;
      await previewSelection();
    });
  el("import").onclick = () =>
    void work(async () => {
      if (!bundle) return;
      const result = await api("import", bundle);
      const completed = "Imported " + result.added + " records. Imported tests require local review.";
      bundle = null;
      original = null;
      el("incoming").disabled = true;
      el("file").value = "";
      el("import").disabled = true;
      const refreshed = await Promise.allSettled([load(), refreshApprovedTests(), refreshDraftCatalog(), refreshSuiteCatalogue()]);
      el("status").textContent = refreshed.some(item => item.status === "rejected")
        ? completed + " Refresh Test Management to see all records."
        : completed;
    });
  el("review").onclick = () =>
    void work(async () => {
      if (!el("imported").value || !confirmReplaceWorkspace()) return;
      const data = await api("review", { id: el("imported").value });
      openFlowTestReview(data);
      if (data.suiteChoice) testSuiteChoice = data.suiteChoice;
      renderAuthoringSuites();
      showWorkspace("draft");
    });
})();
