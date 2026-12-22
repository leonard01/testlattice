// Keep the catalogue separate from undoable drafts. A refresh may invalidate
// a pin, but it can never rewrite that pin or its interaction.
const catalogues = new Map(), targetLoads = new Map();
const currentBlock = key => blocks.find(item => item.key === key);

function showBuilderCrop(block,panel,catalogue) {
  const target=block.target;
  const crop=builderCrops.get(target.id);
  if(!crop || crop.page!==block.page || crop.revision!==target.revision || targetProblem(block,catalogue)) {
    panel.append(make("p",crop?"Preview unavailable · stale target or revision.":"Preview unavailable or expired. Opt in when saving synthetic elements.","muted"));
    return;
  }
  const row=make("section","","builder-crop");
  row.dataset.crop=crop.url;
  const image=make("img");
  image.src=crop.url;
  image.alt="Scan-time crop of "+target.name;
  image.style.maxWidth="100%";
  row.append(image,button("Enlarge preview",async()=>{
    const params=new URLSearchParams({suiteId:draft.suiteId,url:block.page});
    const current=await requestJSON("/api/test-suites/targets?"+params).catch(()=>null);
    if(!row.isConnected) return;
    if(builderCrops.get(target.id)!==crop || targetProblem(block,current)) {
      row.replaceChildren(make("p","Preview unavailable · expired or stale revision."));
      return;
    }
    const dialog=executionDialog("Saved element preview");
    const box=make("div","","builder-crop");
    box.dataset.crop=crop.url;
    const large=image.cloneNode();
    large.style.width="100%";
    box.append(large);
    dialog.append(make("p",target.page+" · rev "+target.revision),box);
  }));
  panel.append(row);
}

function loadTargets(page) {
  if (!page || !draft || targetLoads.has(page)) return;
  const params = new URLSearchParams({ suiteId: draft.suiteId, url: page });
  const pending = requestJSON("/api/test-suites/targets?" + params);
  targetLoads.set(page, pending);
  pending.then(result => {
    if (targetLoads.get(page) !== pending || result.url !== page) return;
    catalogues.set(page, result);
  }).catch(() => {
    if (targetLoads.get(page) === pending) catalogues.set(page, { url: page, elements: [], failed: true });
  }).finally(() => {
    if (targetLoads.get(page) !== pending) return;
    targetLoads.delete(page);
    for (const block of blocks) if (block.page === page && !block.view) updateCard(block,false);
    queueReview();
    vb("target")?.populate();
    if (currentBlock(selected)?.kind==="IF" && currentBlock(selected).page===page) select(selected);
    if (draft && !graph.complete && !busy) {
      refreshCandidates();
      showCandidates();
      drawPorts();
    }
  });
}

function updateCard(block,edited = true) {
  if (edited) { syncWorking(); queueReview(); }
  const card = [...cards.children].find(card => card.dataset.id === block.key);
  if (!card) return;
  const title = draftTitle(block);
  card.querySelector("strong").textContent = title;
  card.title = title;
  if (block.view) return;
  const problem = localProblem(block);
  const issue = nodes.find(node => node.id === block.key)?.issue;
  card.dataset.incomplete = String(!!problem);
  if (card.getAttribute("aria-invalid") !== "true") card.querySelector("small").textContent = issue || problem || draftDetail(block);
  if (block.key === selected && vb("problem")) {
    vb("problem").textContent = problem;
    vb("problem").hidden = !problem;
  }
}

// Preserve native text selection and coalesce an edit into one history entry.
function bindInput(field, key, property) {
  let changed = false;
  field.onfocus = () => { changed = false; };
  field.oninput = () => {
    if (!changed) remember();
    changed = true;
    blocks = replaceFields(blocks, key, { [property]: field.value });
    updateCard(currentBlock(key));
    if (property === "description") {
      showCandidates();
      paintEdges();
    }
  };
}

function configuration(node, panel) {
  const { block, id } = node;
  const append = (title, control) => {
    const label = make("label", title);
    control.setAttribute("aria-label", title);
    label.append(control);
    panel.append(label);
    return control;
  };
  const note = text => panel.append(make("p", text, "muted"));
  function choose(label, property, options, reset = {}) {
    const select = append(label, make("select"));
    for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
    select.value = block[property] ?? "";
    select.onchange = () => {
      const current = currentBlock(id);
      const pristineText=current.assertion==="find-text" && current.scope==="page" && !current.expected;
      if (!pristineText && Object.keys(reset).some(key => current[key] !== undefined && current[key] !== "") &&
          !confirm("Changing " + label.toLowerCase() + " clears dependent fields. Continue? You can undo this change.")) {
        select.value = current[property] ?? "";
        return;
      }
      const changes={...reset,[property]:select.value || undefined};
      if (property==="assertion" && select.value==="find-text") changes.scope="page";
      editBlock(id,changes);
    };
    return select;
  }
  function input(label, property, multiline = false) {
    const field = append(label, make(multiline ? "textarea" : "input"));
    if (!multiline) field.type = "text";
    field.autocomplete = "off";
    field.spellcheck = false;
    field.value = block[property] ?? "";
    bindInput(field, id, property);
    return field;
  }

  const propertiesPanel = panel;
  const advanced = make("details",null,"vb-advanced");
  advanced.append(make("summary","Advanced options"));
  advanced.open = panel.dataset.advanced === id;
  panel = advanced;
  const name = input("Node name", "description");
  name.maxLength = 200;
  name.placeholder = draftTitle({ ...block, description: "" });
  panel = propertiesPanel;
  if (node.kind === "Reusable flow") {
    const picker = append(block.view ? "Replace saved flow" : "Saved flow", make("select"));
    picker.id = "vb-source";
    picker.dataset.key = id;
    const warning = make("p", null, "vb-warning");
    warning.id = "vb-pin";
    panel.append(warning);
    populateFlowPicker(picker);
    note("Credential-backed flows are excluded.");
    panel.append(advanced);
    return;
  }
  if (node.kind==="Verification") {
    if (block.assertion==="find-text") {
      if (block.rowTextFrom) {
        const source = currentBlock(block.rowTextFrom);
        note(draft.iterations?.fill === source?.key && source?.target ?
          `Current row from Enter text on ${source.target.name} · Dataset v${draft.iterations.dataset.revision}` :
          "Attach dataset rows to the preceding Enter text step or replace this verification.");
      } else input("Expected text","expected",true);
      note("Text · Exact · "+(block.region ? "Area "+block.region.alias :
        block.scope==="heading" ? "Visible heading" : block.scope==="page" ? "Visible page text" : "Choose scope")+
        " · "+(block.page || "Choose a page"));
      if (block.scope==="page" && !block.rowTextFrom) panel.append(button("Find text location",()=>openVerification(true,id)));
    } else {
      note([checks[block.assertion] || "Choose an assertion",block.match,block.scope,
        block.empty && "Expect empty string",block.target?.name || block.locator].filter(Boolean).join(" · "));
    }
    panel.append(advanced);
    panel=advanced;
  }
  if (block.page && draftPages().has(block.page)) panel = advanced;
  const resetTarget = { target: undefined, action: undefined, value: undefined, timeoutMs: undefined, waitForNextMs: undefined };
  const page = append(node.kind === "Page transition" ? "Source page" : "Associated page", make("select"));
  pageOptions(page, draft.suiteId, block.page);
  page.onchange = () => {
    const current = currentBlock(id);
    if ((current.target || current.assertion && !(current.assertion==="find-text" && current.scope==="page" && !current.expected)) &&
        !confirm("Change page? This clears the saved target, interaction, timing and linked action. Review any retained assertion on the new page.")) {
      page.value = current.page ?? "";
      return;
    }
    editBlock(id, { page: page.value || undefined, ...resetTarget, afterKey: undefined,
      ...(current.region && {scope:undefined,region:undefined}) });
  };

  if (node.kind !== "Verification") panel = propertiesPanel;

  function savedTarget() {
    const picker = append("Saved element", make("select"));
    picker.id = "vb-target";
    picker.populate = () => {
      const catalogue = catalogues.get(block.page);
      const options = catalogue?.elements ?? [];
      const stale = block.target && targetProblem(block, catalogue);
      const prompt = !block.page ? "Choose a page first" : !catalogue ? "Loading targets…" :
        catalogue.failed ? "Unavailable · refresh library" : stale ? "Review and reselect target" :
        options.length ? "Choose a saved element" : "Save elements in Discovery";
      picker.replaceChildren(new Option(prompt, ""), ...options.map(item =>
        new Option(item.name + " (" + (discoveryElementTypes[item.type] ?? item.type) + ")", item.id)));
      picker.disabled = !options.length && !block.target;
      picker.value = stale ? "" : block.target?.id ?? "";
    };
    picker.onchange = () => {
      if (block.target && !confirm("Replace the saved target and clear its interaction, input and timing?")) {
        picker.populate();
        return;
      }
      const catalogue = catalogues.get(block.page);
      const item = catalogue?.elements.find(item => item.id === picker.value);
      const target = item && { ...item, page: block.page, revision: catalogue.elementRevision };
      editBlock(id, { ...resetTarget, target });
    };
    if (!catalogues.has(block.page)) loadTargets(block.page);
    picker.populate();
    if (block.target) {
      const details = make("details");
      details.append(make("summary", block.target.name + " · rev " + block.target.revision),
        make("p", "Element ID · " + block.target.id), make("p", block.target.page));
      advanced.append(details);
      showBuilderCrop(block,panel,catalogues.get(block.page));
      if (block.target.availabilityNote) note(block.target.availabilityNote);
    }
  }

  if (node.kind === "Action") {
    savedTarget();
    if (block.target) {
      const actions = Object.fromEntries(block.target.actions.map(item => [item.id, item.label]));
      const interactionField = choose("Interaction", "action", { "": "Choose interaction", ...actions }, { value: undefined });
      interactionField.disabled = !block.target.actions.length;
      vb("target")?.parentElement?.after(interactionField.parentElement);
      const option = interaction(block);
      if (option?.needsValue) {
        const field = input("Input value", "value", block.action === "fill");
        if (block.action === "fill" && !standardCanvas) {
          if (draft?.iterations?.fill === block.key) field.readOnly = true;
          panel.append(textValueControls(block));
        }
        field.placeholder = ({ "select-option": "Exact option label", "enter-number": "Number", "set-slider": "Slider value",
          "set-date": "YYYY-MM-DD", "set-time": "HH:mm", "set-color": "#336699" })[block.action] ?? "Non-sensitive text";
        if (block.action === "select-option" && block.target.selectOptions)
          panel.append(discoveryOptions(block.target.selectOptions, text => {
            field.focus();
            field.value = text;
            field.dispatchEvent(new Event("input"));
          }));
      }
      if (option) {
        const step = { ...block, id };
        const mount = make("div");
        const hasNext = hasFollowingStep(id);
        const timing = createFlowStepTiming("vb")(step, node.number ?? "in fragment", {
          hasNext, canWait: hasNext || block.waitForNextMs !== undefined,
          changed() {
            remember();
            blocks = replaceFields(blocks, id, { timeoutMs: step.timeoutMs, waitForNextMs: step.waitForNextMs });
            updateCard(currentBlock(id));
          },
          mount(editor, open) { mount.replaceChildren(...(open ? [editor] : [])); },
        });
        panel = advanced;
        panel.append(timing.wrapper, mount);
        note("Waits are maximums. Discovery observation windows apply only during review. There is no fixed delay.");
      }
    }
  } else if (node.kind === "Verification") {
    const clearLocator = { role: undefined, locator: undefined, target: undefined };
    choose("Assertion", "assertion", { "": "Choose assertion", ...checks, "find-text":"Text", "assert-text":"Text on target" }, {
      ...clearLocator, by: undefined, match: undefined, scope: undefined, region: undefined, expected: undefined, empty: undefined, afterKey: undefined, rowTextFrom: undefined,
    });
    const kind = block.assertion;
    if (["assert-text", "assert-count", "assert-visible"].includes(kind)) {
      choose("Target by", "by", { "": "Choose target", ...locatorLabels }, clearLocator);
      if (block.by === "saved") savedTarget();
      else if (block.by === "role") {
        choose("Role", "role", { "": "Choose role", ...Object.fromEntries(roles.map(role => [role, role])) });
        input("Accessible name (optional)", "locator");
      } else if (block.by) input("Target value", "locator");
    }
    if (kind === "assert-visible") note("The target must be visible.");
    function expectedInput(label,multiline=false) {
      const advanced=panel;
      panel=propertiesPanel;
      const field=input(label,"expected",multiline);
      panel.insertBefore(field.parentElement,advanced);
      panel=advanced;
      return field;
    }
    if (kind === "assert-url") expectedInput("Expected URL").placeholder = "Path or same-origin URL";
    if (kind === "assert-count") {
      expectedInput("Expected count").inputMode = "numeric";
      note("Use 0 to require no matches. Hidden matches still count.");
    }
    if (kind === "assert-text") {
      choose("Matching", "match", { "": "Choose matching", exact: "Exact", contains: "Contains" });
      choose("Scope", "scope", { "": "Choose scope", target: "Target", "search-results": "Search result records" });
      const empty = make("input");
      empty.type = "checkbox";
      empty.checked = !!block.empty;
      empty.onchange = () => {
        if (empty.checked && currentBlock(id).expected && !confirm("Replace the expected text with an empty string?")) {
          empty.checked = false;
          return;
        }
        editBlock(id, { empty: empty.checked, expected: empty.checked ? "" : undefined });
      };
      append("Expect empty string", empty);
    }
    if (kind === "find-text") {
      note("Exact visible text normalises whitespace. For Contains or an empty string, choose Text on target.");
      if (!block.rowTextFrom) choose("Scope","scope",{"":"Choose scope",page:"Whole page",heading:"Visible heading",
        ...(block.region && {region:"Area · "+block.region.alias})},{region:undefined});
    }
    if (kind === "assert-new-text") {
      const prior = predecessor(id);
      const options = { "": "Choose preceding action" };
      if (prior?.kind === "Action" && prior.page === block.page) options[prior.key] = draftTitle(prior);
      choose("After action", "afterKey", options);
    }
    if (["assert-text", "assert-new-text"].includes(kind) && !block.empty) expectedInput("Expected text",true);
  }
  if (node.kind === "Page transition") {
    choose("Transition type", "mode", { "": "Choose navigation", navigate: "Explicit navigation",
      interaction: "After interaction" }, { trigger: undefined, windowMs: undefined });
    const destination = append("Expected destination", make("select"));
    pageOptions(destination, draft.suiteId, block.destination);
    destination.onchange = () => editBlock(id, { destination: destination.value || undefined });
    if (block.mode === "interaction") {
      const previous = predecessor(id), pin = triggerPin(previous);
      const choices = { "": "Choose preceding click" };
      if (pin && previous.page === block.page) choices[pin] = draftTitle(previous) + " · " + previous.key;
      if (block.trigger && block.trigger !== pin) choices[block.trigger] = "Unavailable · previous click changed";
      const trigger = choose("Trigger action", "trigger", choices);
      if (block.trigger && block.trigger !== pin) trigger.selectedOptions[0].disabled = true;
      const window = append("Discovery observation window", make("select"));
      window.add(new Option("Default", ""));
      for (let n = 1; n <= 15; n++) window.add(new Option(n + (n === 1 ? " second" : " seconds"), String(1000 * n)));
      window.value = block.windowMs ?? "";
      window.onchange = () => editBlock(id, { windowMs: window.value ? Number(window.value) : undefined });
      const review = button("Review destination",()=>duringOperation(async()=>{
        if (!confirm("Open the source page and click this control once to verify the destination? Only review authorised test sites.")) return;
        const {reviewProof}=await visualPost("destination",{suiteId:suite,graph:authoredGraph(),key:id});
        editBlock(id,{reviewProof});
        resultText("Destination verified for this click and revision.");
      }));
      review.disabled=!pin || block.trigger!==pin || !block.destination;
      panel.append(review);
      if(block.reviewProof) note("Destination reviewed. Validation rechecks the exact click and revision.");
      note("Review only. The preceding click must reach this exact destination. No extra navigation or runtime delay is added.");
    } else if (block.mode === "navigate") {
      note("Open the selected same-origin page directly. This draft does not visit the page.");
    }
    propertiesPanel.append(advanced);
    return;
  }
  if (node.kind === "Action") propertiesPanel.append(advanced);
  const problem = make("p", localProblem(block), "vb-warning");
  problem.id = "vb-problem";
  problem.setAttribute("role", "status");
  problem.hidden = !problem.textContent;
  propertiesPanel.append(problem);
}
