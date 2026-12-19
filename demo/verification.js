// Modal presentation is shared by both editor projections. The session
// capability is kept in this tab only, outside draft history and recovery.
const standardVerifySessions=new WeakMap();
let visualVerifySession;
const verifyScopes={entire:"Entire test",through:"Up to selected step",step:"Selected individual step",flow:"Selected reusable flow"};
function verifyLabel(row) {
  const arm=row.branch.map(b=>b.id+" "+b.arm).join(" / ");
  const label=row.label===row.kind && row.target ? row.target : row.label;
  return [arm,row.owner,label,label===row.kind ? undefined : row.kind].filter(Boolean).join(" · ");
}
function verifyEvidence(row,result) {
  const display=v=>v===undefined?"unavailable":JSON.stringify(v);
  const lines=[
    "Step "+row.id,"Page "+row.page,row.destination && "Destination "+row.destination,
    row.target && "Target "+row.target,"Expected "+display(row.expected),
    "Observed "+display(result?.observed),result?.error,
    "Duration "+(result?.durationMs==null?"unavailable":result.durationMs+" ms"),
    "Timeout "+(result?.timeoutMs ?? row.timeoutMs ?? 5000)+" ms",
    row.waitMs!=null && "Readiness limit "+row.waitMs+" ms"
  ];
  for (const leaf of result?.details ?? []) lines.push([leaf.path,leaf.type,leaf.outcome,
    "Expected "+display(leaf.expected),"Observed "+display(leaf.observed),leaf.durationMs+" ms"].join(" · "));
  return lines.filter(Boolean).join("\n");
}
function verifySummary(attempt) {
  const {plan,started,verdict}=attempt;
  return [new Date(started).toLocaleTimeString(),verifyScopes[plan.scope.kind],plan.scope.target,
    plan.snapshot.slice(0,10),verdict].filter(Boolean).join(" · ");
}
function compareAttempts(a,b,box) {
  if (a.started>b.started) [a,b]=[b,a];
  box.replaceChildren(make("h3","Compare working snapshots"),make("p",verifySummary(a)+" → "+verifySummary(b)));
  const index=attempt=>new Map(attempt.plan.rows.map(row=>[row.id,{row,result:attempt.results.find(s=>s.id===row.id)}]));
  const left=index(a),right=index(b);
  for (const id of new Set([...left.keys(),...right.keys()])) {
    const from=left.get(id),to=right.get(id);
    const change=!from ? "Added to scope" : !to ? "Removed from scope" :
      fingerprint(from.row)===fingerprint(to.row) ? "Unchanged" : "Changed";
    const detail=make("details");
    detail.open=change!=="Unchanged" || from?.result?.state!==to?.result?.state;
    detail.append(make("summary",[change,id,(from?.result?.state || "unmatched")+" → "+(to?.result?.state || "unmatched")].join(" · ")));
    for (const entry of [from,to]) detail.append(make("pre",entry ?
      verifyLabel(entry.row)+"\n"+verifyEvidence(entry.row,entry.result) : "Unmatched · evidence unavailable"));
    box.append(detail);
  }
}

function openVerification(visual,findId) {
  const original=definition;
  if (!visual && !standardVerifySessions.has(original)) standardVerifySessions.set(original,crypto.randomUUID());
  const session=visual ? (visualVerifySession ??= crypto.randomUUID()) : standardVerifySessions.get(original);
  const send=(action,data={})=>runPost("/api/verification/"+action,{session,...data});
  const panel=executionDialog("Verify working draft");
  panel.classList.add("verify-panel");
  const controls=make("div","","verify-tools"), scope=make("select"), target=make("select");
  const notice=make("p","","verify-status"), preview=make("section"), historyBox=make("section");
  const alert=make("p","","error");
  notice.setAttribute("role","status");
  alert.setAttribute("role","alert");
  const labelled=(label,select)=>{
    const item=make("label",label);
    select.setAttribute("aria-label",label);
    item.append(select);
    return item;
  };
  const targetLabel=labelled("Verify target",target);
  const source=()=>{
    if (visual) {
      if (!draft || session!==visualVerifySession || busy || pendingVisual || stepEdit)
        throw Error("Finish the edit and reopen Verify on this working copy.");
      return {graph:authoredGraph()};
    }
    if (original!==definition || saving || running || generatingDraft || editorLoading || incrementalPending ||
        !$("incremental-panel").hidden || $("step-list").querySelector(".edits"))
      throw Error("Apply or cancel the pending edit before verifying.");
    if (flowTestReview && !flowTestReview.draftId) throw Error("Create a fresh working flow draft before verification.");
    return {definition,baseURL:selectedBaseURL,flowDraftId:flowTestReview?.draftId};
  };
  let timer,expiry,epoch=0,attempts=[],current=[],changed=[],chosen,other,active;
  const review=button("Review scope",()=>plan());
  const reset=()=>{epoch++;preview.replaceChildren();alert.textContent="";review.disabled=!!active;};
  const nameOf=b=>b.key+" · "+(b.reference?.name || draftTitle(b));
  function populate() {
    reset();
    const flow=scope.value==="flow";
    const choices=visual ? [...blocks].sort((a,b)=>graph.order.indexOf(a.key)-graph.order.indexOf(b.key))
      .filter(b=>b.kind!=="Join" && (!flow || b.reference)).map(b=>[nameOf(b),b.key]) :
      flow ? [[flowTestReview.source.name,flowTestReview.draftId]] : original.steps.map(s=>[s.id+" · "+s.description,s.id]);
    target.replaceChildren(...choices.map(([name,id])=>new Option(name,id)));
    const preferred=visual ? selected?.split("/")[0] : standardCanvas && nodes.find(n=>n.id===selected)?.step?.id;
    if (choices.some(([,id])=>id===preferred)) target.value=preferred;
    targetLabel.hidden=scope.value==="entire";
  }
  for (const [id,name] of Object.entries(verifyScopes))
    if (id!=="flow" || (visual ? blocks.some(b=>b.reference) : flowTestReview?.draftId)) scope.add(new Option(name,id));
  scope.onchange=populate;
  target.onchange=reset;
  controls.append(labelled("Verification scope",scope),targetLabel,review);
  panel.append(make("p","Working draft · Includes unsaved changes. Verification never saves, approves or updates permanent history."),
    controls,notice,alert,preview,historyBox);
  if (findId) scope.value="through";
  populate();
  if (findId) {
    target.value=findId;
    controls.before(make("p","Find text location · Review the prefix through this check. Confirm only if it is safe to replay. A unique match may offer a narrower area."));
  }
  panel.addEventListener("close",()=>{epoch++;clearTimeout(timer);clearTimeout(expiry);});

  function scheduleExpiry(expires) {
    clearTimeout(expiry);
    if (expires) expiry=setTimeout(()=>{
      attempts=[];current=[];active=undefined;
      clearTimeout(timer);
      reset();render();
      notice.textContent="Temporary results expired.";
    },Math.max(1,expires-Date.now()));
  }
  async function plan() {
    reset();
    const turn=epoch;
    review.disabled=true;
    try {
      const selection={kind:scope.value,...(scope.value!=="entire" && {target:target.value})};
      const {plan,receipt,expires}=await send("plan",{scope:selection,source:source()});
      if (!panel.open || turn!==epoch) return;
      scheduleExpiry(expires);
      const list=make("ol");
      for (const row of plan.rows) {
        const item=make("li",verifyLabel(row)+(row.id===plan.targetId?" · target":""));
        item.append(make("div",[row.page,row.destination && "→ "+row.destination,row.target,
          row.expected!==undefined && "Expect "+JSON.stringify(row.expected),
          row.timeoutMs!=null && row.timeoutMs+" ms",row.waitMs!=null && "Ready within "+row.waitMs+" ms"].filter(Boolean).join(" · "),"muted"));
        list.append(item);
      }
      preview.append(make("h3",[plan.title,verifyScopes[selection.kind],selection.target,plan.snapshot.slice(0,10)].filter(Boolean).join(" · ")),
        make("p",(plan.conditional?"Across possible paths · ":"")+plan.actions+" action"+(plan.actions===1?"":"s")+
          " including navigation · "+plan.assertions+" assertion"+(plan.assertions===1?"":"s")+
          " · "+plan.pages+" distinct page"+(plan.pages===1?"":"s")),
        make("p",selection.kind==="entire"?"Starts in a fresh browser.":"The starting page and listed earlier steps are prerequisites. Review them before continuing."));
      if (plan.conditional) preview.append(make("p","Actual observations choose the path. A branch target may not be reached."));
      preview.append(list);
      if (plan.outside.length) preview.append(make("p","Outside scope · "+plan.outside.join(", ")));
      const confirmRun=button("Confirm and verify",async()=>{
        confirmRun.disabled=true;
        scope.disabled=target.disabled=review.disabled=true;
        try {
          const {id}=await send("start",{source:source(),scope:selection,receipt,confirm:true});
          if (!panel.open) return;
          chosen=id;
          preview.replaceChildren();
          notice.textContent="Starting verification…";
          await refresh(false);
        } catch(error) {
          alert.textContent=error.message;
          preview.replaceChildren();
          scope.disabled=target.disabled=review.disabled=false;
        }
      });
      preview.append(make("p","This working snapshot will interact with the application. Clicks and submissions can change real data. Only use authorised synthetic pages. No permanent run will be created.","verify-warn"),confirmRun);
      confirmRun.scrollIntoView({block:"nearest"});
    } catch(error) {
      if (turn!==epoch) return;
      alert.textContent="Blocked · "+error.message;
      if (scope.value==="step") preview.append(button("Review required prefix",()=>{scope.value="through";plan();}));
    } finally {if (turn===epoch && !active) review.disabled=false;}
  }

  async function locate(row,attempt,region) {
    try {
      const data=await send("list",{source:source()});
      if (!panel.open) return;
      current=data.current || [];
      changed=data.changed || [];
      scheduleExpiry(data.expires);
      if (data.expired) {attempts=[];render();notice.textContent="Temporary results expired.";return;}
    } catch {current=[];}
    if (!current.includes(attempt.id)) {
      render();
      alert.textContent="This snapshot is outdated. Review the current draft before locating this step.";
      return;
    }
    if (visual) {
      if (row.owner!=="start" && !currentBlock(row.owner)) {alert.textContent="Node removed.";return;}
      panel.close();
      if (vb("standard-view").open) vb("standard-view").close();
      revealNode(row.owner);
      if (region) editBlock(row.owner,{scope:"region",region});
    } else {
      const index=original.steps.findIndex(s=>s.id===row.id);
      if (index<0 || original!==definition) {alert.textContent="Working step changed.";return;}
      panel.close();
      if (standardCanvas) $("canvas-editor").close();
      const card=$("step-list").querySelectorAll(".step")[index];
      card.tabIndex=-1;
      card.focus();
      card.scrollIntoView({block:"center"});
    }
  }
  function render() {
    const open=new Set([...historyBox.querySelectorAll("details[open]")].map(d=>d.dataset.step));
    historyBox.replaceChildren();
    scope.disabled=target.disabled=review.disabled=!!active;
    if (!attempts.length) {notice.textContent="No temporary results. Latest five attempts expire after 60 minutes of inactivity.";return;}
    const a=attempts.find(t=>t.id===chosen) ?? attempts[0];
    chosen=a.id;
    const elapsed=a.durationMs ?? Math.max(0,Date.now()-a.started);
    const completed=a.results.filter(r=>["passed","TRUE","FALSE","ERROR","execution-error","assertion-failed"].includes(r.state)).length;
    notice.textContent=["Verification · "+a.verdict,completed+" completed",elapsed+" ms",
      a.verdict==="running"?"Immutable working snapshot":current.includes(a.id)?"Current working snapshot at last check":
        changed.includes(a.id) ? "Outdated · Working draft changed. Even edits outside a verified prefix can invalidate its result. Verify again for current evidence." :
        "Outdated · Earlier draft or dependency state. Verify again for current evidence."].join(" · ");
    const tools=make("div","","verify-tools");
    const picker=make("select");
    for (const item of attempts) picker.add(new Option(verifySummary(item),item.id));
    picker.value=a.id;
    picker.onchange=()=>{chosen=picker.value;refresh(true);};
    tools.append(labelled("Temporary attempt",picker));
    if (active) {
      tools.append(button("Cancel verification",async()=>{
        try {await send("cancel",{id:active.id});notice.textContent="Cancellation requested…";}
        catch(error) {alert.textContent=error.message;}
      }));
    } else {
      tools.append(button("Verify again",()=>{
        scope.value=a.plan.scope.kind;
        if (!scope.value) {alert.textContent="Scope no longer available.";return;}
        populate();
        if (a.plan.scope.target) target.value=a.plan.scope.target;
        plan();
      }),button("Clear results",async()=>{
        try {await send("clear");scheduleExpiry();reset();attempts=[];current=[];render();}
        catch(error) {alert.textContent=error.message;}
      }));
    }
    historyBox.append(tools,make("p","Latest five attempts · expire after 60 minutes of inactivity. Screenshots and traces unavailable.","muted"));
    if (a.location) {
      const {count,partial,region}=a.location;
      const row=a.plan.rows.find(r=>r.id===a.plan.targetId);
      const message=partial ? "Incomplete observation. Location unavailable." :
        !count ? "No exact match on the reached page." :
        count>1 ? count+" exact matches. Location is ambiguous." :
        "One exact match. "+(region ? "Area · "+region.alias : "No unique supported area.");
      historyBox.append(make("p",row.page+" · "+message));
      if (region && current.includes(a.id) && !active) historyBox.append(
        button("Refine search to "+region.alias,()=>locate(row,a,region)));
    }
    if (a.error) historyBox.append(make("p",a.error,"error"));
    if (!active && attempts.length>1) {
      const compare=make("select"),box=make("section"),bar=make("div","","verify-tools");
      for (const item of attempts) if (item.id!==a.id) compare.add(new Option(verifySummary(item),item.id));
      if (other && attempts.some(t=>t.id===other && other!==a.id)) compare.value=other;
      compare.onchange=()=>{other=compare.value;box.replaceChildren();};
      bar.append(labelled("Compare with",compare),button("Compare attempts",()=>compareAttempts(a,attempts.find(t=>t.id===compare.value),box)));
      historyBox.append(bar,box);
    }
    for (const row of a.plan.rows) {
      const evidence=a.results.find(s=>s.id===row.id), state=evidence?.state || "unavailable";
      const box=make("details");
      box.dataset.step=row.id;
      box.dataset.state=state;
      box.open=open.has(row.id) || /failed|error|ERROR/.test(state);
      box.append(make("summary",state+" · "+verifyLabel(row)),make("pre",verifyEvidence(row,evidence)));
      if (!active) box.append(button(visual?"Go to node":"Go to step",()=>locate(row,a)));
      historyBox.append(box);
    }
    if (a.plan.outside.length) historyBox.append(make("p","Outside scope · "+a.plan.outside.join(", ")));
  }
  async function refresh(inspect) {
    try {
      const data=await send("list",inspect?{source:source()}:{});
      if (!panel.open) return;
      attempts=data.attempts;
      active=attempts.find(t=>t.verdict==="running");
      if (!active && !inspect && attempts.length) return refresh(true);
      current=data.current || [];
      changed=data.changed || [];
      render();
      scheduleExpiry(data.expires);
      clearTimeout(timer);
      if (active) timer=setTimeout(()=>refresh(false),400);
    } catch(error) {
      alert.textContent=error.message;
      notice.textContent="Verification unavailable. Reopen to check status before starting another attempt.";
    }
  }
  review.disabled=true;
  refresh(true);
}
function initVerification() {
  $("verify-standard").onclick=()=>openVerification(false);
  vb("verify").onclick=()=>openVerification(!!draft);
  vb("verify-standard").onclick=()=>openVerification(true);
}
