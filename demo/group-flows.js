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
    suites = [], groupAssignments = [], library = [],
    groupRevision, data,
    saved,
    nodes = [],
    dirty = false,
    active = {},
    busy = false;
  let pageScope;
  const scope = () => ({...(pageScope ? {groupId:null,suiteId:null,...pageScope} :
      {groupId:group.value,suiteId:suite.value || null}), ...(activeSuiteId && {contextId:activeSuiteId})});
  const head = (f) => f.versions[f.head - 1];
  const catalog = () => data?.catalogues.find((c) => c.url === page.value);
  const target = () => catalog()?.elements.find((e) => e.id === element.value);
  const fresh = () => !dirty || window.confirm("Discard unsaved suite flow edits?");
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
    queueMicrotask(refreshGuidance);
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
    reviewedOrder.clear();
    nodes.forEach(rememberOrder);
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
    const flows = (data?.flows || []).filter(f => !f.foreign && !f.referenceOnly && (!pageScope || !f.reusedFrom || f.id === saved?.id));
    const query = el("filter").value.trim().toLowerCase();
    const matches = flows.filter(f => head(f).name.toLowerCase().includes(query) || f.id === saved?.id);
    const pages = (data?.catalogues ?? []).flatMap(c => c.flows.filter(f => !("account" in f))
      .map(f => [f.name + " · " + c.url, c.url + "|" + f.id]));
    const extra = pageScope ? [] : library.filter(f => !flows.some(local => local.id === f.id) &&
      (!activeSuiteId || (f.suiteId ?? groupAssignments.find(a => a.groupId === f.groupId)?.suiteId) === activeSuiteId) &&
      f.name.toLowerCase().includes(query));
    selectOptions(choice, [["New flow", ""], ...matches.map(f => [head(f).name, f.id]),
      ...extra.map(f => [f.name + " · " + (groups.find(g => g.id === f.groupId)?.name ?? f.groupId), f.id]),
      ...pages.filter(([label]) => label.toLowerCase().includes(query))]);
    el("count").textContent = "(" + (flows.length + pages.length + extra.length) + ")";
    choice.value = saved?.id || "";
  }
  el("filter").oninput = listSavedFlows;
  function startNew() {
    if (!pageScope && active.suiteId) {
      saved = undefined;
      active = {};
      void work(() => openContext(discoveryContext));
    } else setFlow("");
    name.focus();
  }
  el("new").onclick = () => { if (fresh()) startNew(); };
  function leavesOf(n) {
    if (n.kind === "step") return [{...n}];
    const f=data.flows.find(f=>f.id===n.flowId);
    const v=f.versions[n.revision-1];
    let leaves=v.nodes.flatMap(leavesOf);
    if (n.binding) leaves=leaves.map(l=>{
      const target=n.binding.targets.find(t=>t.source===l.step.elementId);
      return {...l,url:n.binding.url,step:{...l.step,elementId:target?.id},targetIdentity:target?.identity};
    });
    if (v.arrivalUrl) leaves.at(-1).transition = {url:v.arrivalUrl};
    if (n.transition) leaves.at(-1).transition = n.transition;
    return leaves;
  }
  const atPage = url=>data.catalogues.find(c=>c.url===url);
  const savedTarget = n => atPage(n.step.targetSourceUrl || n.url)?.elements.find(e=>e.id===n.step.elementId);
  const departure = n => n && leavesOf(n).at(-1);
  function position(previous) {
    const last=departure(previous);
    if (!last) return {url:pageScope?.anchorUrl || page.value};
    if (last.transition) return {url:last.transition.url};
    const element=savedTarget(last);
    if (last.step.action==="click" && element?.linkDestination && element.linkDestination!==last.url)
      return {url:element.linkDestination, predicted:true};
    return {url:last.url,uncertain:last.step.action==="click" && !element?.linkDestination};
  }
  function assessed(leaves, context, pending=false) {
    const first=leaves[0];
    if (!first || pending || !context.url) return ["Unverified"];
    for (const [i,leaf] of leaves.entries()) {
      const element=savedTarget(leaf);
      if (leaf.step.elementId && (!element || leaf.targetIdentity && element.targetIdentity!==leaf.targetIdentity ||
          !element.actions.some(a=>a.id===leaf.step.action))) return ["Incompatible"];
      if (i) {
        const prior=leaves[i-1];
        if (prior.transition ? prior.transition.url!==leaf.url : prior.url!==leaf.url &&
            (prior.step.action!=="click" || savedTarget(prior)?.linkDestination!==leaf.url)) return ["Unverified"];
      }
    }
    if (first.url===context.url) return ["Compatible"];
    const source=atPage(first.url),local=atPage(context.url);
    // Only the exact reviewed source and current page-specific destination IDs qualify.
    if (source && local && new URL(first.url).origin===new URL(context.url).origin) {
      const targets=[];
      for (const {url,step,transition} of leaves) {
        if (transition || url!==first.url || step.action!=="click" || step.targetSourceUrl) break;
        const matches=local.elements.filter(e=>e.sharedFrom?.sourceUrl===url && e.sharedFrom.elementId===step.elementId &&
          e.sharedFrom.sourceRevision===source.elementRevision && e.actions.some(a=>a.id==="click"));
        if (matches.length!==1) break;
        targets.push({source:step.elementId,id:matches[0].id,identity:matches[0].targetIdentity});
      }
      if (targets.length===leaves.length) return ["Reviewed shared",{url:context.url,targets}];
    }
    return [context.uncertain ? "Unverified":"Incompatible"];
  }
  const reviewOrder = ["Compatible","Reviewed shared","Unverified","Incompatible"];
  function pendingSource(n) {
    if (n.kind==="step") return false;
    const version=data.flows.find(f=>f.id===n.flowId).versions[n.revision-1];
    return version.pendingReview || version.nodes.some(pendingSource);
  }
  const reviewedOrder = new Map();
  const prefixAt = index => nodes.slice(0,index+1).map((node,i)=>i===index ? {...node,transition:undefined} : node);
  function rememberOrder(n,i) {
    if (n.transition) reviewedOrder.set(n.transition.stamp,JSON.stringify(prefixAt(i)));
  }
  function configureAt(index, initial) {
    const n = nodes[index], trigger=departure(n);
    const snapshot=()=>({...scope(),nodes:prefixAt(index),expectedRevision:data.revision});
    const element=savedTarget(trigger);
    configureTransition({
      snapshot,from:trigger.url,initial:n.transition?.url || initial, choices:data.catalogues.map(c=>c.url),
      fingerprint:element?.linkDestinationFingerprint ?? element?.nativeGetActionFingerprint,
      labels:prefixAt(index).flatMap(leavesOf).map(l=>l.step.action+" · "+(savedTarget(l)?.name || l.step.value || "")+" · "+l.url),
      apply:async (review,body)=>{
        if (pageScope) pageScope.catalogUrls=body.catalogUrls;
        const next=await call("components/list",scope());
        if (next.revision!==data.revision) throw Error("A flow changed. Reload and review the prefix.");
        data=next;
        n.transition=review;
        rememberOrder(n,index);
        setCatalogPages(review.url);
        if (index===nodes.length-1) el("arrival").value="";
        elements();
        mark();
        render();
      }
    });
  }
  function refreshGuidance() {
    const rows=Array.from(el("steps").children);
    if (!data || rows.length!==nodes.length) return;
    for (const row of rows) for (const e of row.querySelectorAll(":scope > [data-guidance]")) e.remove();
    const addHint=(i,element,first=false)=>{
      element.dataset.guidance="";
      if (first) rows[i].prepend(element); else rows[i].append(element);
    };
    for (const [i,n] of nodes.entries()) {
      const last=departure(n), prev=nodes[i-1], next=nodes[i+1];
      const start=leavesOf(n)[0].url, from=prev ? position(prev) : {url:pageScope?.anchorUrl || start};
      const [state,binding]=assessed(leavesOf(n),from,pendingSource(n));
      if (n.kind==="flow" && n.binding) addHint(i,make("p","Using reviewed shared controls on "+n.binding.url));
      if (pendingSource(n)) addHint(i,make("p","Pending journey review. Review the original, save it and insert the current revision.","error"));
      if (n.kind==="flow" && !n.binding && binding) {
        addHint(i,button("Use reviewed shared controls on "+binding.url,()=>{
          n.binding=binding;
          mark(); render();
        }));
      }
      if (n.binding) addHint(i,button("Use original page",()=>{delete n.binding;mark();render();}));
      if (prev && from.url!==start || !prev && pageScope && pageScope.anchorUrl!==start) {
        addHint(i,make("p",state+" · Expected "+start+" after "+from.url+". Review the preceding click or insert a bridging flow.", "error"));
        for (const f of data.flows.filter(f=>!f.referenceOnly && f.eligible && !f.reusedFrom &&
          !referencesCurrent(f,f.head) && !head(f).pendingReview)) {
          const candidate={kind:"flow",flowId:f.id,revision:f.head};
          const chain=leavesOf(candidate);
          if (chain[0].url!==from.url || position(candidate).url!==start || !chain.some(l=>l.transition || savedTarget(l)?.linkDestination===start) ||
              assessed(chain,from,pendingSource(candidate))[0]!=="Compatible") continue;
          addHint(i,button("Insert bridge · "+head(f).name,()=>{
            nodes.splice(i,0,{...candidate,id:crypto.randomUUID()}); mark(); render();
          }));
        }
        for (const c of data.catalogues.filter(c=>c.url===from.url)) for (const f of c.flows) {
          if (f.requiredPages.length || f.pendingReview || (c.url===pageDraft?.url && f.id===pageDraft.id) ||
              assessed(f.nodes,from)[0]!=="Compatible" ||
              (f.arrivalUrl || position(f.nodes.at(-1)).url)!==start) continue;
          addHint(i,button("Insert bridge · "+f.name,()=>void work(async()=>{
            const result=await call("components/reuse",{...scope(),expectedRevision:data.revision,
              url:c.url,id:f.id,pageRevision:c.revision,elementRevision:c.elementRevision,journeyRevision:f.journeyRevision});
            data=await call("components/list",scope());
            listSavedFlows();
            nodes.splice(i,0,{kind:"flow",id:crypto.randomUUID(),flowId:result.id,revision:result.componentRevision});
            mark();
            render();
          })));
        }
      }
      const expected=next ? leavesOf(next)[0].url : el("arrival").value;
      const destination=last.transition?.url || expected;
      const click=last.step.action==="click";
      if (click && (!last.transition || n.transition)) {
        addHint(i,button("Configure transition",()=>configureAt(i,expected && expected!==last.url ? expected : "")));
        if (n.transition) addHint(i,button("Remove transition",()=>{delete n.transition;mark();render();}));
      }
      if (destination && destination!==last.url) {
        const stale=n.transition && reviewedOrder.get(n.transition.stamp)!==JSON.stringify(prefixAt(i));
        const incompatible=!click || (expected && destination!==expected) ||
          (!last.transition && position(n).predicted && position(n).url!==destination);
        const status=incompatible?"Incompatible":last.transition && !stale && !pendingSource(n)?"Reviewed":"Unverified";
        addHint(i,transitionBand(last.url,destination,status));
        if (next) addHint(i+1,transitionBand(last.url,destination,status,true),true);
        if (stale) addHint(i,make("p","Earlier steps changed. Configure transition again.","error"));
      } else if (savedTarget(last)?.crossOriginLink && !last.transition) {
        addHint(i,make("p","Unverified · Configure transition to the linked website before execution."+
          (position(n).predicted ? " Known link destination · "+position(n).url : ""),"error"));
      } else if (position(n).predicted) {
        addHint(i,make("p","Known link destination · "+position(n).url+" · Verify actual arrival.", "muted"));
      }
    }
  }
  function sources() {
    const text = el("search").value.toLowerCase();
    pageChoices.clear();
    // A blank suite flow takes its starting page from its first insertion.
    // An exact page parent already has a fixed start.
    const context = nodes.length || pageScope ? position(nodes.at(-1)) : {};
    const insertionContext = leaves => context.url ? context : {url:leaves[0]?.url};
    const rows = (data?.flows ?? [])
      .filter((f) => !f.referenceOnly && (f.eligible || f.requiredPages?.length) &&
        !(f.reusedFrom && f.head === 1) &&
        !(pageDraft?.id && f.source?.id === pageDraft.id && f.source?.url === pageDraft.url) &&
        !referencesCurrent(f, f.head))
      .map(f=>{
        const ref={kind:"flow",flowId:f.id,revision:f.head};
        const leaves=leavesOf(ref);
        const [state]=assessed(leaves,insertionContext(leaves),pendingSource(ref));
        return [head(f).name+" · rev "+f.head+" · "+pageRange(f),f.id,state];
      });
    for (const c of data?.catalogues ?? []) {
      for (const f of c.flows) {
        if (c.url === pageDraft?.url && f.id === pageDraft.id) continue;
        const key = c.url + "|" + f.id;
        pageChoices.set(key, { requiredPages: f.requiredPages, source: {
          url: c.url, id: f.id, pageRevision: c.revision,
          elementRevision: c.elementRevision, journeyRevision: f.journeyRevision,
        } });
        const [state]=assessed(f.nodes,insertionContext(f.nodes),f.pendingReview);
        rows.push([f.name + " · " + c.url + " (page flow)", key, state]);
      }
    }
    // Starting a blank parent in the owning suite keeps the saved reference
    // in its original scope. Existing parents cannot switch ownership here.
    if (pageScope && pageDraft && !pageDraft.id && !nodes.length && !el("arrival").value) {
      for (const flow of pageDraft.suiteFlows ?? []) {
        const label=flow.name+" · start parent in owning suite";
        const existing=rows.find(r=>r[1]===flow.id);
        if (existing) existing[0]=label;
        else rows.push([label,flow.id,"Compatible"]);
      }
    }
    const matches = rows.sort((a,b)=>reviewOrder.indexOf(a[2])-reviewOrder.indexOf(b[2]))
      .map(([label,id,state])=>[label+" · "+state,id]).filter(([label]) => label.toLowerCase().includes(text));
    selectOptions(
      source,
      [[!rows.length ? "No saved flows in this scope" :
        !matches.length ? "No flows match your search" : "Choose a saved flow", ""], ...matches],
    );
    el("source-count").textContent = matches.length + " of " + rows.length + " available flows" +
      (pageDraft?.id || saved ? ". " + (saved ? head(saved).name : pageDraft.name) + " is being edited and cannot contain itself." : "") +
      (context.url ? " Insertion page · "+context.url+(context.predicted?" (predicted)":"") : "");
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
    if (end && node.transition) return node.transition.url;
    if (node.binding) return node.binding.url;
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
        v.nodes.forEach((child,i)=>{
          const tail=departure(child);
          const destination=tail.transition?.url || (v.nodes[i+1] ? leavesOf(v.nodes[i+1])[0].url : v.arrivalUrl);
          if (!destination || destination===tail.url) return;
          const state=tail.transition ? "Reviewed" : tail.step.action==="click" ? "Unverified" : "Incompatible";
          children.children[i].append(transitionBand(tail.url,destination,state));
          children.children[i+1]?.prepend(transitionBand(tail.url,destination,state,true));
        });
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
        const describe = (value) => {
          const parts = [label];
          if (t?.name) parts.push(t.name);
          if ("value" in n.step) parts.push(value?.trim() ? value : "Value required");
          summary.textContent = parts.join(" · ");
        };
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
        const summary = disclosure.querySelector("summary");
        summary.id = "gf-summary-" + index;
        const focusRow = position => {
          const next = el("steps").children[position];
          (next?.querySelector("summary") ?? el("step-editor").querySelector("summary")).focus();
        };
        const move = (d) => {
          [nodes[index + d], nodes[index]] = [nodes[index], nodes[index + d]];
          mark();
          render();
          focusRow(index + d);
        };
        const controls = make("div", null, "gf-row-actions");
        controls.setAttribute("role", "group");
        controls.setAttribute("aria-labelledby", summary.id);
        controls.append(
          button("Move up", () => move(-1), index === 0),
          button("Move down", () => move(1), index === nodes.length - 1),
          button("Remove", () => {
            nodes.splice(index, 1);
            mark();
            render();
            focusRow(Math.min(index, nodes.length - 1));
          }),
        );
        li.append(controls);
      }
      return li;
    }
    el("steps").replaceChildren(...nodes.map((n, i) => row(n, i, true)));
    refreshGuidance();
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
  let pendingStep;
  function actions() {
    pendingStep = { id: crypto.randomUUID() };
    el("value").value = "";
    selectOptions(
      action,
      element.value === "find-text"
        ? [["Find text", "find-text"]]
        : (target()?.actions ?? []).map((a) => [a.label, a.id]),
    );
    action.onchange();
    const timingArea = el("pending-timing");
    timingArea.replaceChildren();
    if (action.value && action.value !== "find-text" && element.value) {
      const timing = createFlowStepTiming("gf-pending")(pendingStep, nodes.length + 1, {
        hasNext: false, canWait: true,
        changed() { /* Values stay on the pending step until insertion. */ },
        mount(panel, open) { if (open) timingArea.append(panel); else panel.remove(); }
      });
      timingArea.prepend(timing.wrapper);
    }
  }
  action.onchange = () => {
    action.disabled = !element.value;
    pendingStep.action = action.value;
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
  // Native toggle events can arrive after the first selection. Initialise
  // synchronously, before the fields become interactive, and never reset it later.
  const composer = el("step-editor");
  composer.querySelector("summary").addEventListener("click", () => {
    if (!composer.open) elements();
  });
  composer.ontoggle = () => {
    if (composer.open && (!composer.contains(document.activeElement) ||
        document.activeElement === composer.querySelector("summary"))) page.focus();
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
      listSavedFlows();
      status.textContent = "Choose a saved flow, or select its source pages to start a new flow.";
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
    if (requestedPage && !page.value) status.textContent = "This page is no longer among the flow’s source pages. Choose another member page.";
  }
  function presentScope() {
    group.hidden = group.labels[0].hidden = !!pageScope || group.options.length <= 2;
    suite.hidden = suite.labels[0].hidden = true;
    el("page-lookup").hidden = !pageScope;
    el("title").textContent = pageScope ? "Compose from page flows" : "Suite flows";
    el("library").querySelector("summary").firstChild.textContent = pageScope ? "Saved page compositions " : "Saved suite flows ";
    choice.labels[0].textContent = pageScope ? "Saved page composition" : "Saved suite flow";
  }
  async function enterPageScope(anchorUrl, urls, id) {
    pageScope = { anchorUrl, catalogUrls: [...new Set([anchorUrl, ...urls])] };
    group.value = suite.value = "";
    presentScope();
    el("source-url").value = anchorUrl;
    const history = await call("discovery-elements/history", {}).catch(() => ({ urls: [] }));
    const origin = new URL(anchorUrl).origin;
    const known = [...new Set([...pageScope.catalogUrls, ...history.urls.filter(url => new URL(url).origin === origin || activeSuiteId && projectedPages(activeSuiteId).some(p=>p.url===url))])];
    selectOptions(el("scanned-source"), [["Choose a scanned page", ""], ...known.map(url => [url, url])]);
    el("scanned-source").value = anchorUrl;
    await load(id, anchorUrl);
  }
  function suiteOptions() {
    const address = groups.find((g) => g.id === group.value)?.pages[0]?.url;
    const linked = groupAssignments.find(link => link.groupId === group.value);
    const defaultSuite = suites.find(s => s.id === linked?.suiteId);
    selectOptions(suite, [
      [defaultSuite ? defaultSuite.name + " (suite default)" : "Default website suite", ""],
      ...suites
        .filter((s) => s.kind === "named" && address)
        .map((s) => [s.name, s.id]),
    ]);
  }
  let discoveryContext, pageDraft;
  async function openContext(wanted) {
    pageScope = undefined;
    presentScope();
    const [catalogue, listed, savedLibrary] = await Promise.all([call("discovery-url-groups/list", {}), requestJSON("/api/test-suites?includePages=1"), call("components/library", {})]);
    library = savedLibrary;
    groups = catalogue.groups;
    groupRevision = catalogue.revision;
    suites = listed.suites;
    groupAssignments = listed.groupAssignments ?? [];
    const sources = new Set(listed.membership.pages.flatMap(p => p.sources.filter(s => !s.retained && (!activeSuiteId || s.suiteId === activeSuiteId)).map(s => s.groupId)));
    const eligible = groups.filter(g => sources.has(g.id)).map(g => ({...g,
      pages:g.pages.filter(page => !groupAssignments.find(a => a.groupId === g.id)?.excluded?.includes(page.url))}));
    const wantedGroup = eligible.find(g => g.id === wanted?.groupId);
    const stored = wanted?.id && library.find(flow => flow.id === wanted.id && flow.groupId === wanted.groupId);
    if (wanted?.id && !stored) throw Error("The saved flow changed. Reopen the flow library.");
    const id = stored?.groupId ?? wantedGroup?.id ?? (eligible.some(g => g.id === active.groupId) ? active.groupId : eligible.length === 1 ? eligible[0].id : "");
    const sameGroup = active.groupId === id;
    selectOptions(group, [["Choose source pages", ""], ...eligible.map(g => [g.name + " · " + g.pages.map(p => p.url).join(", "), g.id])]);
    if (stored && !eligible.some(g => g.id === id)) {
      const original = groups.find(g => g.id === id);
      if (!original) throw Error("Saved flow source unavailable.");
      const recordedSource = new Option(original.name, id);
      recordedSource.disabled = true;
      group.add(recordedSource);
    }
    group.value = id;
    presentScope();
    suiteOptions();
    if (sameGroup && active.suiteId && (!activeSuiteId || active.suiteId === activeSuiteId)) suite.value = active.suiteId;
    if (stored) {
      if (stored.suiteId && !suites.some(s => s.id === stored.suiteId))
        suite.add(new Option("Retained suite · " + stored.suiteId.slice(0,8),stored.suiteId));
      suite.value = stored.suiteId ?? "";
    }
    await load(stored?.id ?? (sameGroup ? saved?.id : undefined), (wantedGroup && wanted?.page) ?? (sameGroup ? page.value : undefined));
    if (id && !group.value) status.textContent = "The selected source pages are no longer available.";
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
      await openContext(wanted);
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
    // The source changes the composition scope within the active workspace selection.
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
    const selected = !pageScope && library.find(f => f.id === choice.value);
    if (selected && (selected.groupId !== group.value || selected.suiteId !== (suite.value || null))) {
      void work(async () => {
        await openContext(selected);
      });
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
    } else if (id) setFlow(id);
    else startNew();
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
    if (requested.origin !== new URL(pageScope.anchorUrl).origin && !data.catalogues.some(c=>c.url===requested.href))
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
    const step = pendingStep;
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
        // A subset of a retained flow inherits its original page boundary.
        ...(saved ? {id:saved.id, mode:"variant"} : {mode:"save"}),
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
      status.textContent = !data ? "Choose source pages before saving." : !name.value.trim() ? "Enter a flow name before saving." : "Add a step or flow before saving.";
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
  const displayKind = kind => kind === "groups" ? "Suite pages" : kind;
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
      ...items.map((a) => new Option(displayKind(a.kind) + " · " + a.label, a.id)),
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
            displayKind(r.kind),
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
        ...options.map((o) => new Option(displayKind(o.kind) + " · " + o.label, o.id)),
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
