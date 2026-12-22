// A modal switch keeps the source workspace (including unapplied forms and
// catalogue context) mounted. Neither editor can save through the other.
const standardLayouts = new WeakMap();
let standardCanvas;

function standardView(data, source) {
  const view = {definition:data,...(source && {flowSource:source})};
  safeStandardView(view,sensitiveDraft);
  const block = {key:"standard",approved:true,view};
  const rows = projectPath([block],new Set(["standard"]));
  verifyProjection(view,rows);
  return block;
}

function editCanonicalStep(step) {
  const index = definition.steps.indexOf(step);
  const dialog = $("canvas-edit");
  $("canvas-edit-error").textContent = "";
  $("canvas-fields").replaceChildren();
  beginEdit($("canvas-fields"),step,index,undefined,{
    accept(next) {
      try {
        const steps = definition.steps.map(s=>s===step ? next : s);
        standardView({...definition,steps});
        return true;
      } catch(error) {
        $("canvas-edit-error").textContent = error.message;
        return false;
      }
    },
    applied() {
      dialog.close();
      blocks = [{...standardView(definition),title:$("test-name").value}];
      draw(true);
      status("Unsaved changes · Review and save in Standard editor.");
    },
    cancel:()=>dialog.close(),
  });
  dialog.showModal();
}

async function showStandardCanvas(prior) {
  $("switch-error").textContent = "";
  const original = definition, head = editingSavedId || lastSavedId;
  try {
    if (!original || saving || running || generatingDraft || editorLoading || incrementalPending ||
        !$("incremental-panel").hidden || $("step-list").querySelector(".edits"))
      throw Error("Finish or cancel the current edit or operation before switching.");
    const data = prior ? (await requestJSON("/api/tests/"+encodeURIComponent(head)+"/revisions/"+encodeURIComponent(prior))).definition : original;
    if (original !== definition || (editingSavedId || lastSavedId) !== head || currentWorkspace !== "draft")
      throw Error("The selected revision changed. Try again.");
    if (draft || busy || pendingVisual || standardCanvas)
      throw Error("A graphical draft or operation is open. Save and clear the other canvas first, or stay here.");
    const block = standardView(data,flowTestReview?.source);
    if (!prior) block.title = $("test-name").value;
    const builder = $("visual-builder");
    const dialog = $("canvas-editor");
    let layout = standardLayouts.get(data);
    const path=head && "/api/tests/"+encodeURIComponent(head)+"/layout";
    if(!layout && path) {
      const saved=await requestJSON(path+(prior?"?prior="+encodeURIComponent(prior):""));
      if(saved.layout) layout={...saved.layout,positions:new Map(saved.layout.positions)};
      if(original!==definition || head!==(editingSavedId || lastSavedId) || standardCanvas || currentWorkspace!=="draft")
        throw Error("The selected revision changed. Try again.");
    }
    const readOnly = !!(prior || flowTestReview);
    $("canvas-run").hidden=!prior || !data.sourceUrl;
    $("canvas-run").onclick=()=>{
      if(prior && standardCanvas?.data===data && data.sourceUrl)
        runRevision({fileId:prior,head,name:data.title,page:data.sourceUrl,version:data.version});
    };
    $("canvas-layout").hidden=!head || readOnly;
    $("canvas-layout").onclick=async()=>{
      if(!head || readOnly || standardCanvas?.data!==data) return;
      try {
        await runPost(path,{positions:[...positions],expanded:expanded.has("standard")});
        status("Layout saved for this revision. Test steps unchanged.");
      }catch(error){status(error.message,true);}
    };
    const suiteName = runSuites.find(s=>s.id===testSuiteChoice?.id)?.name;
    $("canvas-context").textContent = [
      prior ? "Historical revision · read only" : flowTestReview ? "Pinned flow · read only" :
        "Working copy · Select a step to edit its fields. Review and save in Standard editor.",
      suiteName || data.sourceUrl, prior || head || workingDraftId || "Unsaved",data.id,"v"+data.version,
    ].filter(Boolean).join(" · ");
    const anchor = document.createComment("Discovery canvas");
    builder.before(anchor);
    standardCanvas = {data,readOnly,anchor,layout:layout?.positions ?? new Map(),hidden:builder.hidden,library:vb("library").hidden,
      blocks,selected,positions,expanded:[...expanded],moved:[...moved],breaks:[...breaks]};
    blocks = [block];
    expanded.clear();
    if (layout?.expanded ?? !!flowTestReview) expanded.add(block.key);
    breaks.clear();
    moved.clear();
    selected = layout?.selected;
    vb("library").hidden = true;
    $("canvas-host").append(builder);
    builder.hidden = false;
    dialog.showModal();
    draw(true);
    status(readOnly ? "Read-only revision" : "Editing standard steps · No execution");
  } catch(error) {
    $("switch-error").textContent = error.message;
  }
}

function closeStandardCanvas() {
  const previous = standardCanvas;
  if (!previous) return;
  standardLayouts.set(previous.data,{positions,selected,expanded:expanded.has("standard")});
  const builder = $("visual-builder");
  previous.anchor.replaceWith(builder);
  builder.hidden = previous.hidden;
  vb("library").hidden = previous.library;
  ({blocks,selected,positions} = previous);
  expanded.clear();
  breaks.clear();
  moved.clear();
  for (const key of previous.expanded) expanded.add(key);
  for (const key of previous.breaks) breaks.add(key);
  for (const [key,value] of previous.moved) moved.set(key,value);
  standardCanvas = undefined;
  $("canvas-fields").replaceChildren();
  status("");
  draw();
  $("show-graphical").focus();
}

function editableRows(data) {
  return visualPost("steps",{suiteId:suite,graph:data,testId:binding?.testId,
    base:binding?.fileId || binding?.base,stamp:binding?.stamp});
}

// Graph-origin steps retain the exact target, timing and predecessor on the
// original node. Validate a proposed edit before replacing anything.
let stepEdit;
function editGraphRow(card,block) {
  if (stepEdit) return;
  const form = make("form",null,"edits");
  const apply = make("button","Apply changes");
  apply.type = "submit";
  const cancel = button("Cancel",()=>{
    form.remove();
    stepEdit = undefined;
    vb("standard-error").textContent = "";
  });
  const fields = new Map();
  function field(key,title,value) {
    const input = make("textarea");
    input.rows = 2;
    input.autocomplete = "off";
    input.value = value ?? "";
    const label = make("label",title);
    label.append(input);
    form.append(label);
    fields.set(key,input);
  }
  field("description","Description",block?.description);
  if (!block || block.expected !== undefined) field("expected",!block || block.assertion === "assert-url" ?
    "Expected URL / path" : block.assertion === "assert-count" ? "Expected element count" : "Expected text",block?.expected);
  if (block?.value !== undefined && draft?.iterations?.fill !== block.key) field("value","Input value",block.value);
  if(block?.locator!==undefined) field("locator","Target value",block.locator);
  if(block?.by==="role") field("role","Target role",block.role);
  if(block?.assertion==="assert-text") {
    field("match","Matching (exact or contains)",block.match);
    field("scope","Scope (target or search-results)",block.scope);
  }
  if(block?.kind==="Action") {
    field("timeoutMs","Step timeout in ms (blank for default)",block.timeoutMs);
    field("waitForNextMs","Maximum wait for next step in ms",block.waitForNextMs);
  }
  if (block?.destination && block.mode==="navigate") field("destination","Destination URL",block.destination);
  form.append(apply,cancel);
  stepEdit = form;
  card.append(form);
  fields.values().next().value.focus();
  form.onsubmit = async event=>{
    event.preventDefault();
    const before = authoredGraph();
    const candidate = structuredClone(before);
    const nextKey = block?.key ?? "item-"+(serial+1);
    let row = candidate.blocks.find(b=>b.key===nextKey);
    if (!block) {
      row = {key:nextKey,kind:"Verification",page:pagesOf(items.get(graph.prior.get("end"))).exit,assertion:"assert-url"};
      candidate.blocks.push(row);
      candidate.links = splitEdge(candidate.links,"end",nextKey);
    }
    for (const [key,input] of fields) {
      if (input.value !== String(row[key] ?? "") || !block) {
        if(key==="timeoutMs" || key==="waitForNextMs") {
          if(input.value==="") delete row[key];
          else row[key]=Number(input.value);
        } else row[key]=input.value;
      }
    }
    if (row.assertion === "assert-text" && row.expected !== block.expected) {
      if (!row.expected && !confirm("Assert an intentionally empty string?")) return;
      row.empty = !row.expected;
    }
    const error = vb("standard-error");
    error.textContent = "";
    apply.disabled = true;
    for (const input of fields.values()) input.readOnly = true;
    try {
      if (sensitiveDraft(candidate)) throw Error("Remove possible credential data before applying.");
      const {rows} = await editableRows(candidate);
      if (stepEdit !== form) return;
      if (fingerprint(before) !== fingerprint(authoredGraph())) throw Error("The working copy changed. Cancel and reopen this editor.");
      if (fingerprint(before) !== fingerprint(candidate)) {
        remember();
        if (block) blocks = replaceFields(blocks,nextKey,{timeoutMs:undefined,waitForNextMs:undefined,...row});
        else {
          ++serial;
          const prior = positions;
          blocks = [...blocks,row];
          links = candidate.links;
          if (!grouping) {
            const updated = reconcileLayout(autoLayout(visibleDraft().shown,true),prior,cardWidth,cardHeight);
            for (const [id,p] of updated) moved.set(id,p);
          }
        }
        selected = nextKey;
        draw(true);
      }
      stepEdit = undefined;
      showLinearSteps(rows);
    } catch(e) {
      if (stepEdit === form) {
        error.textContent = e.message+" The original draft is unchanged. Retry or cancel.";
        error.scrollIntoView({block:"center"});
      }
    } finally {
      apply.disabled = false;
      for (const input of fields.values()) input.readOnly = false;
    }
  };
}

function showLinearSteps(rows) {
  const list = vb("step-list");
  list.replaceChildren();
  vb("origin").textContent = [draft.name,draft.suiteName,binding?.testId || "Unsaved",
    binding?.fileId || binding?.base,dirty ? "Working copy" : binding?.status,draft.description].filter(Boolean).join(" · ");
  let index = 0;
  for (const {key,steps} of rows) {
    const block = currentBlock(key);
    if (block?.mode==="interaction") list.append(make("p",key+" · After interaction → "+block.destination+" · reviewed click, no extra step"));
    if (block?.reference) list.append(make("h3",block.reference.name+" · "+key),make("p",pinLabel(block.reference)+" · pinned, read only","muted"));
    for (const step of steps) {
      const card = standardStepCard(step,index++);
      card.dataset.key = key;
      const info = make("details");
      const datasetBound = draft.iterations?.fill === key && step.action.kind === "fill";
      if (datasetBound) card.querySelector(".action").textContent = "Enter text · selected dataset values";
      let displayed = step;
      if (datasetBound) displayed = {...step,action:{...step.action,value:"Selected after dataset approval"}};
      if (block?.rowTextFrom) displayed = {...step,action:{...step.action,expected:"Resolved per selected dataset row"}};
      info.append(make("summary","Technical details"),make("pre",JSON.stringify(displayed,null,2)));
      card.append(info);
      if (block?.reference) {
        const source = block.view?.flowSource.steps.find(s=>key+"/"+s.id===step.id);
        if (source) {
          card.querySelector(".action").textContent = [source.action,source.element,
            source.destinationUrl && "Switch page → "+source.destinationUrl,
            JSON.stringify(step.action.expected ?? step.action.value)].filter(Boolean).join(" · ");
          card.querySelector(".pill.warn")?.remove();
          card.append(make("p",[source.pageUrl || block.reference.url,source.componentPath?.join(" › "),
          source.afterStepId && "After "+source.afterStepId,source.timeoutMs && flowTimeoutLabel(source.timeoutMs),
          source.waitForNextMs && nextStepWaitLabel(source.waitForNextMs)].filter(Boolean).join(" · "),"muted"));
        }
      } else if (block) {
        if (["find-text","assert-new-text"].includes(block.assertion)) {
          card.querySelector(".pill.warn")?.remove();
          const source = block.rowTextFrom && currentBlock(block.rowTextFrom);
          card.querySelector(".action").textContent = block.rowTextFrom ?
            [rowTextLabel, source?.target?.name && "Enter text on " + source.target.name].filter(Boolean).join(" · ") : checks[block.assertion]+" · "+(block.region?.alias || block.scope || "page")+" · "+JSON.stringify(block.expected);
        }
        card.append(make("p",[block.page,block.afterKey && "After "+block.afterKey,
          block.timeoutMs && flowTimeoutLabel(block.timeoutMs),block.waitForNextMs && nextStepWaitLabel(block.waitForNextMs)]
          .filter(Boolean).join(" · "),"muted"));
        card.append(make("p","Editable fields below. Change action type, saved target or connections on the canvas.","muted"));
        card.append(button("Edit fields",()=>editGraphRow(card,block)));
        if (block.action === "fill") card.append(textValueControls(block));
      }
      list.append(card);
    }
  }
  vb("add-check").disabled = index >= 100;
}

function initSwitching() {
  // The Discovery workspace is hidden while Standard editor is active.
  document.body.append($("canvas-editor"));
  $("show-graphical").onclick = ()=>showStandardCanvas();
  $("prior-open").onclick = ()=>showStandardCanvas($("prior-revision").value);
  $("canvas-return").onclick = ()=>$("canvas-editor").close();
  $("canvas-editor").onclose = closeStandardCanvas;
  const dialog = vb("standard-view");
  vb("standard").onclick = async ()=>{
    if (!draft) return loadSavedForEditing(blocks[0]?.fileId);
    vb("add-check").hidden=hasBranches();
    vb("origin").nextElementSibling.hidden=hasBranches();
    if (hasBranches()) {
      const data=authoredGraph();
      if (sensitiveDraft(data)) return status("Remove sensitive data before switching.",true);
      vb("standard-error").textContent="";
      vb("origin").textContent=draft.name+" · Read only · Return to Graphical builder to edit";
      vb("step-list").replaceChildren(conditionalOutline(data));
      dialog.showModal();
      return;
    }
    let rows;
    await duringOperation(async ()=>{
      const data = authoredGraph();
      if (sensitiveDraft(data)) throw Error("Remove sensitive data before switching.");
      if(!graph.complete) {
        const disconnected=blocks.filter(b=>!graph.prior.has(b.key) || !graph.next.has(b.key));
        throw Error("Connect Start through every node to End before switching. Cannot order "+(disconnected.map(b=>b.key).join(", ") || "the disconnected path")+". Your draft is unchanged.");
      }
      const response = await editableRows(data);
      if (fingerprint(data) !== fingerprint(authoredGraph())) throw Error("The draft changed. Retry the switch.");
      rows = response.rows;
    });
    if (!rows) return;
    vb("standard-error").textContent = "";
    showLinearSteps(rows);
    dialog.showModal();
  };
  vb("add-check").onclick = ()=>editGraphRow(vb("step-list"));
  vb("back").onclick = ()=>dialog.requestClose();
  dialog.oncancel = event=>{
    if (stepEdit && !confirm("Discard only the unapplied fields and return to the canvas?")) event.preventDefault();
  };
  dialog.onclose = ()=>{
    stepEdit = undefined;
    vb("step-list").replaceChildren();
    vb("more").focus({preventScroll:true});
  };
}
