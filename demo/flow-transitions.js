// Both editors submit the authored prefix to the same deterministic runner.
// Nothing here changes an editor until the user explicitly confirms the result.
function transitionBand(from, to, state, arriving = false) {
  const label = arriving ? "First step after page switch" : "Switches page after this step";
  const band = make("div", label + " · " + state + " · " + from + " → " + to, "transition-band");
  band.dataset.state = state;
  return band;
}

async function configureTransition({snapshot, from, initial, fingerprint, choices, labels, apply, locked = false}) {
  if (document.querySelector("dialog[open]")) return;
  const baseline = JSON.stringify(snapshot());
  const dialog = make("dialog", null, "transition-dialog");
  dialog.setAttribute("aria-labelledby","transition-heading");
  const heading = make("h3","Configure transition");
  heading.id = "transition-heading";
  const prefix = make("ol");
  for (const label of labels) prefix.append(make("li",label));
  const field = make("label","Expected destination URL");
  const input = make("input");
  input.type = "url";
  input.placeholder = "Leave blank to check for an attempted destination";
  input.id = "transition-url";
  input.value = initial || "";
  input.readOnly = locked;
  field.htmlFor = input.id;
  const urls = make("datalist");
  urls.id = "transition-pages";
  const addresses = [...new Set(choices)].filter(address=>address && address!==from);
  for (const url of addresses) urls.append(new Option(url,url));
  input.setAttribute("list",urls.id);
  const hint = make("p",null,"muted");
  const time = make("select");
  for (const s of [1,2,3,5,10,15]) time.add(new Option(s+(s===1?" second":" seconds"),String(s*1000)));
  const timing = make("label","Observe after arrival ");
  timing.append(time);
  const status = make("p");
  status.setAttribute("role","status");
  const progress = make("progress");
  progress.hidden = true;
  progress.setAttribute("aria-label","Replaying steps");
  const inventory = make("div"), log = make("div"), results = make("div");
  const actions = make("div",null,"actions");
  const run = make("button","Replay steps and discover");
  const confirm = make("button","Confirm transition"), cancel = make("button","Cancel","secondary");
  confirm.hidden = true;
  actions.append(run,confirm,cancel);
  dialog.append(heading,make("p","Departing page · "+from),prefix,field,input,urls,hint,timing,
    make("p","Replay opens a fresh browser and repeats these steps. Clicks and submissions can repeat their side effects. Check the exact URL first."),
    progress,status,log,inventory,results,actions);
  document.body.append(dialog);
  let controller, pending, saving=false;
  const reset = () => {
    pending = undefined;
    confirm.hidden = true;
    results.replaceChildren();
    log.replaceChildren();
    inventory.replaceChildren();
    status.textContent = "";
  };
  const dismiss = () => {
    if (saving) return;
    controller?.abort();
    dialog.close();
    dialog.remove();
  };
  dialog.oncancel = e=>{e.preventDefault();dismiss();};
  cancel.onclick = dismiss;
  input.oninput = time.onchange = reset;
  function busy(active) {
    progress.hidden = !active;
    input.disabled = time.disabled = run.disabled = confirm.disabled = active;
    cancel.disabled = saving;
    cancel.textContent = active && !saving ? "Cancel replay" : "Cancel";
  }
  function check() {
    if (JSON.stringify(snapshot()) !== baseline) throw Error("The editor changed. Close this window and review the current step.");
  }
  const send = (body,signal)=>requestJSON("/api/components/reviewPrefix",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal
  });
  function buttonForAddress(url) {
    const use=make("button","Review this URL","secondary");
    use.onclick=()=>{
      input.value=url;
      reset();
      status.textContent="Check the exact address, then replay to discover controls.";
    };
    return use;
  }
  run.onclick = async () => {
    reset();
    let destination;
    try {
      check();
      if (input.value.trim()) destination = new URL(input.value.trim()).href;
      if (destination===from) throw Error("Choose a different destination. Same-page actions need no transition.");
    } catch(e) { status.textContent = e instanceof TypeError ? "Enter the full destination URL." : e.message; return; }
    controller = new AbortController();
    const {signal} = controller;
    const body = {...snapshot(),destination,confirmed:true,windowMs:Number(time.value)};
    if (destination && body.anchorUrl) body.catalogUrls = [...new Set([...body.catalogUrls,destination])];
    busy(true);
    status.textContent = "Replaying "+labels.length+" preceding steps and checking arrival…";
    try {
      const result = await send(body,signal);
      if (signal.aborted) return;
      check();
      const steps = result.report.steps;
      for (const [i,step] of steps.entries()) {
        const item = make("div",(i+1)+". "+step.description+" · "+step.status);
        if (step.transition) appendJourneyTransition(item,step.transition);
        if (step.error) item.append(make("p",step.error,"error"));
        log.append(item);
      }
      if (!destination) {
        const last=steps.at(-1)?.transition;
        const observed=last?.actualUrl || last?.attemptedUrl;
        if (observed && observed!==from) {
          status.textContent = (last.actualUrl ? "Observed " : "Attempted only · ")+observed;
          log.append(buttonForAddress(observed));
        } else status.textContent = "No safe destination identified. Same-page actions need no switch. Otherwise enter the expected URL and replay.";
        return;
      }
      if (!result.scanId || result.report.status !== "passed" || steps.at(-1)?.transition?.actualUrl !== destination)
        throw Error((result.report.error || "Arrival was not confirmed.") + " Check the triggering control and the exact destination, then replay.");
      pending = {body,scanId:result.scanId,proof:result.proof};
      status.textContent = "Reached · "+destination+(result.captureStatus==="partial"?" · Partial observation":"");
      inventory.append(make("h4","Saved destination controls ("+result.saved.length+")"));
      for (const e of result.saved) inventory.append(make("div",e.name+" · "+e.type));
      results.append(make("h4","Additional controls ("+result.elements.length+")"));
      for (const e of result.elements) {
        const row = make("div",null,"transition-control"), include = make("input"), alias = make("input");
        include.type = "checkbox";
        include.dataset.id = e.id;
        const label = make("label");
        label.append(include," "+(e.description?.text || e.name)+" · "+e.type);
        alias.value = e.refreshOptionsFor || e.name;
        alias.setAttribute("aria-label","Name for "+(e.description?.text || e.name));
        alias.readOnly = !!e.refreshOptionsFor;
        if (alias.readOnly) label.append(" · Refresh saved options");
        row.append(label,alias);
        results.append(row);
      }
      results.onchange = () => {confirm.textContent = results.querySelector(":checked") ?
        "Save selected controls and confirm transition" : "Confirm transition";};
      confirm.textContent = "Confirm transition";
      confirm.hidden = false;
      status.scrollIntoView({block:"nearest"});
    } catch(error) { if (!signal.aborted) status.textContent = error.message; }
    finally { controller = undefined; busy(false); }
  };
  confirm.onclick = async () => {
    if (!pending) return;
    const selected = Array.from(results.querySelectorAll("input:checked"),box=>{
      const name = box.closest(".transition-control").lastElementChild;
      return {id:box.dataset.id,name:name.value.trim(),...(name.readOnly && {refreshOptions:true})};
    });
    saving = true;
    busy(true);
    try {
      check();
      const {body,proof,scanId} = pending;
      const review = await send({...body,proof,scanId,...(selected.length && {selected})});
      check();
      await apply(review,body,selected.length);
      saving=false;
      dismiss();
    } catch(error) { status.textContent = error.message; }
    finally { saving=false; busy(false); }
  };
  dialog.showModal();
  input.focus();
  if (fingerprint) {
    const known = await Promise.all(addresses.map(async url=>{
      const bytes = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(url));
      return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("")===fingerprint ? url : undefined;
    }));
    const target = known.find(Boolean);
    if (target && dialog.open) {
      hint.textContent = "Known link destination · "+target+" · Awaiting replay";
      if (!input.value && !input.disabled) input.value=target;
    }
  }
}
