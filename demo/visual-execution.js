const runPost=(path,data)=>requestJSON(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});

function executionDialog(title) {
  const panel=make("dialog","","editor-switch execution-view");
  panel.setAttribute("aria-label",title);
  const heading=make("h2",title);
  panel.append(heading,button(title==="Saved element preview"?"Close preview":"Close results",()=>panel.close()));
  panel.onclose=()=>panel.remove();
  document.body.append(panel);
  panel.showModal();
  return panel;
}

function runRevision(item) {
  const panel=executionDialog("Run approved revision");
  const status=make("p"), body=make("section"), follow=make("input");
  status.setAttribute("role","status");
  follow.type="checkbox";
  follow.checked=true;
  const label=make("label","Follow execution ");
  label.append(follow);
  const timeout=document.getElementById("run-timeout").cloneNode(true);
  timeout.removeAttribute("id");
  timeout.removeAttribute("aria-describedby");
  timeout.value=document.getElementById("run-timeout").value;
  const timing=make("label","Default step timeout ");
  timing.append(timeout);
  let id, model, polling=false;
  const cancel=button("Cancel run",async()=>{
    cancel.disabled=true;
    status.textContent="Cancellation requested. Waiting for runner confirmation.";
    try {await runPost("/api/run/cancel",{id});}
    catch(error) {status.textContent=error.message;}
  });
  const refresh=button("Reconnect",()=>watch());
  const launch=button("Run this revision",async()=>{
    launch.disabled=timeout.disabled=true;
    status.textContent="Starting approved revision…";
    try {
      const job=await runPost("/api/run",{id:item.fileId,approvedRevision:item.fileId,revisionHead:item.head,testSuiteId:item.suiteId,
        baseURL:item.page,timeoutMs:Number(timeout.value)});
      id=job.id;
      cancel.hidden=false;
      model=await fetchGraph(id).catch(()=>null);
      await watch();
    } catch(error) {
      status.textContent=error.message+" Check Execution History before starting again.";
    }
  });
  async function watch() {
    if(polling || !panel.open) return;
    polling=true;
    refresh.hidden=true;
    try {
      const job=await requestJSON("/api/runs/"+encodeURIComponent(id));
      if(!panel.open || job.id!==id || job.fileId!==item.fileId) return;
      const terminal=job.state!=="running";
      const progress=job.progress;
      const completed=(job.report?.steps ?? progress?.results ?? []).filter(r=>r.status!=="skipped" && r.status!=="cancelled").length;
      const group=job.report?.iterationGroup;
      status.textContent=[!terminal?"Running":job.report?.cancelled?"Cancelled":job.report?.status ?? job.state,
        group ? `${group.rows.filter(row=>row.verdict!=="incomplete" && row.verdict!=="skipped").length} / ${group.rows.length} iterations attempted` :
          completed+" / "+(progress?.total ?? job.report?.steps.length ?? "…")+" completed",
        (job.report?.durationMs ?? Math.max(0,Date.now()-Date.parse(job.startedAt)))+" ms",job.error,job.report?.error].filter(Boolean).join(" · ");
      if(terminal) {
        cancel.hidden=true;
        if (model?.tree) model=await fetchGraph(id).catch(()=>null);
      }
      else if(cancel.disabled) status.textContent+=" · Cancellation pending";
      if(group) renderIterationGroup(body,group);
      else if(model && model.id===id && model.fileId===item.fileId) drawResults(body,model,job,follow.checked);
      else body.textContent="Exact revision unavailable. No nodes mapped.";
      if(terminal) body.prepend(button("Inspect history",()=>inspectRun(id)));
      if(!model && progress?.active) {
        const current=make("p","Running · "+progress.active);
        body.append(current);
        if(follow.checked) current.scrollIntoView({block:"nearest"});
      }
      if(!terminal) setTimeout(watch,350);
    } catch(error) {
      status.textContent="Status unavailable. Execution may still be active. "+error.message;
      refresh.hidden=false;
    } finally {polling=false;}
  }
  refresh.hidden=cancel.hidden=true;
  panel.append(make("h3",item.name+" · approved v"+item.version),make("p",item.page+" · "+item.fileId),
    make("p","Only this saved revision will run. Working changes stay in the editor. Closing this window leaves an active run in Execution History."),
    timing,label,launch,cancel,refresh,status,body);
}

// Use canonical IDs, never row numbers, to join immutable definitions to events.
function evidenceRows(model,job) {
  const live=job.state==="running", report=job.report;
  const results=new Map((report?.steps ?? job.progress?.results ?? []).map(s=>[s.id,s]));
  return model.steps.map(step=>{
    const result=results.get(step.id);
    let state=result?.reach ?? result?.status ?? (live ? (step.id===job.progress?.active?"running":"pending"):"unknown");
    if(report?.cancelled && state==="execution-error") state="cancelled";
    const duration=!result?.reach && state!=="skipped" ? result?.durationMs : undefined;
    return {step,result,state,duration};
  });
}

function aggregateRows(rows) {
  const counts=new Map();
  for(const {state} of rows) counts.set(state,(counts.get(state)??0)+1);
  const first=["execution-error","assertion-failed","cancelled","blocked","unknown","running","pending","skipped","not taken","passed"].find(s=>counts.has(s));
  const measured=rows.filter(r=>r.state!=="skipped");
  const duration=measured.length && measured.every(r=>Number.isFinite(r.duration)) ?
    measured.reduce((sum,r)=>sum+r.duration,0)+" ms":"unknown duration";
  return [first,...Array.from(counts,([s,n])=>n+" "+s),duration].join(" · ");
}

function evidenceText(row) {
  if(!row) return "Unmatched";
  const {step,result,state,duration}=row;
  const action=step.action;
  const display=value=>value==null?"unavailable":JSON.stringify(value);
  return [
    state+" · "+(duration==null?"unknown duration":duration+" ms"),
    "Page "+(result?.pageUrl ?? step.page ?? "unknown"),
    ["Action "+(step.meta?.action ?? action.kind),result?.textMatch ?? action.match,action.scope].filter(Boolean).join(" · "),
    "Target "+display(action.target ?? action.url ?? (action.kind==="assert-url" ? "Page URL":undefined)),
    "Expected "+display(result?.expected ?? action.expected ?? result?.transition?.expectedUrl),
    (result?.observedIsDiagnostic?"Diagnostic ":"Observed ")+display(result?.observed ?? result?.transition?.actualUrl ?? result?.flowText?.evidence),
    result?.transition?.attemptedUrl && "Attempted "+result.transition.attemptedUrl,
    "Step limit "+(result?.timeoutMs ?? result?.transition?.timeoutMs ?? "unavailable")+(result?.timeoutMs || result?.transition?.timeoutMs?" ms":""),
    result?.componentPath?.join(" › "),result?.error,
  ].filter(Boolean).join("\n");
}

function compareEvidence(a,b,container) {
  if (a.tree || b.tree || a.job.report?.iterationGroup || b.job.report?.iterationGroup) {
    container.replaceChildren(make("h3","Selected run → comparison run"));
    for (const model of [a,b]) {
      container.append(make("h4",model.title+" · v"+model.version+" · "+model.id));
      const box=make("div");
      drawResults(box,model,model.job,false);
      container.append(box);
    }
    return;
  }
  const before=new Map(evidenceRows(a,a.job).map(row=>[row.step.id,row]));
  const after=new Map(evidenceRows(b,b.job).map(row=>[row.step.id,row]));
  container.replaceChildren(make("h3","Selected run → comparison run"),
    make("p",a.id+" → "+b.id+" · matched by stable IDs within this test. Changes do not establish a cause."));
  for(const key of new Set([...before.keys(),...after.keys()])) {
    const left=before.get(key), right=after.get(key);
    const change=!left?"Added":!right?"Removed":JSON.stringify(left.step)===JSON.stringify(right.step)?"Unchanged":"Modified";
    const line=make("details");
    line.append(make("summary",change+" · "+key+" · "+(left?.state??"—")+" → "+(right?.state??"—")),
      make("pre",evidenceText(left)+"\n↓\n"+evidenceText(right)));
    container.append(line);
  }
}

// Render a read-only map. Coordinates only affect presentation. Selecting a
// node discloses evidence in the canonical-order list below the map.
function resultMap(rows,model,container) {
  const points=new Map(model.layout ?? []);
  const nodes=rows.map(({step},i)=>{
    const key=step.meta?.instance ?? step.id;
    const standard="standard/"+encodeURIComponent(step.id)+(step.action.kind==="navigate"?"/page":"");
    const position=points.get(step.id) ?? points.get(standard) ?? points.get(key);
    return {id:step.id,key,position,i};
  });
  const columns=Math.max(1,Math.min(4,Math.floor((window.innerWidth-115)/240)));
  const initial=new Map(nodes.map(({id,i})=>[id,{x:(i%columns)*240,y:Math.floor(i/columns)*110}]));
  const pins=new Map(nodes.flatMap(({id,position,key},i)=>position && nodes.findIndex(n=>n.key===key)===i?[[id,position]]:[]));
  const coords=reconcileLayout(initial,pins,210,86);
  const map=make("div","","result-map");
  const x=Math.min(...[...coords.values()].map(p=>p.x)), y=Math.min(...[...coords.values()].map(p=>p.y));
  for(const {id,i} of nodes) {
    const row=rows[i], point=coords.get(id);
    const node=button((i+1)+" · "+row.state+"\n"+row.step.description,()=>{
      const card=[...container.querySelectorAll(".execution-card")].find(el=>el.dataset.group===id);
      for(let parent=card;parent && parent!==container;parent=parent.parentElement)
        if(parent.tagName==="DETAILS") parent.open=true;
      card?.scrollIntoView({block:"center"});
      card?.querySelector("summary").focus({preventScroll:true});
    });
    node.dataset.state=row.state;
    node.title=id;
    node.style.left=(point.x-x+10)+"px";
    node.style.top=(point.y-y+10)+"px";
    map.append(node);
  }
  return map;
}

function drawResults(container,model,job,follow) {
  if (job.report?.iterationGroup) {
    renderIterationGroup(container,job.report.iterationGroup);
    return;
  }
  if (model.tree) {
    const previous=new Map([...container.querySelectorAll("details")].map(d=>[d.dataset.group,d.open]));
    container.replaceChildren(conditionalOutline(model.tree,model,job,previous));
    if (follow && job.progress?.active) {
      const id=model.steps.find(s=>s.id===job.progress.active)?.owner || job.progress.active;
      container.querySelector('[data-group="'+CSS.escape(id)+'"]')?.scrollIntoView({block:"nearest"});
    }
    return;
  }
  const rows=evidenceRows(model,job);
  const open=new Set([...container.querySelectorAll("details[open]")].map(d=>d.dataset.group));
  const first=!container.childElementCount;
  container.replaceChildren();
  const group=(title,items,key)=>{
    const details=make("details");
    details.dataset.group=key;
    const active=items.some(r=>r.state==="running");
    details.open=open.has(key) || (first && items.some(r=>/failed|error/.test(r.state))) || (active && follow);
    details.append(make("summary",title+" · "+aggregateRows(items)));
    return details;
  };
  container.append(resultMap(rows,model,container));
  let page,visit,flow;
  const visits=[];
  for(const row of rows) {
    const url=row.step.page ?? model.sourceUrl;
    if(!visit || url!==page || row.step.action.kind==="navigate") {
      visits.push(visit={url,rows:[]});
      page=url;
    }
    visit.rows.push(row);
  }
  for(const [index,v] of visits.entries()) {
    const panel=group("Visit "+(index+1)+" · "+v.url,v.rows,"page/"+index);
    if(first && visits.length===1) panel.open=true;
    container.append(panel);
    let parent=panel;
    flow=undefined;
    for(const row of v.rows) {
      const {step,state}=row;
      const id=step.meta?.flow && step.meta.instance;
      if(id && id!==flow) {
        parent=group(step.meta.flow+" · "+id,v.rows.filter(r=>r.step.meta?.instance===id),index+"/"+id);
        panel.append(parent);
      }
      if(!id) parent=panel;
      flow=id;
      const card=make("details","","execution-card");
      card.dataset.group=step.id;
      card.dataset.state=state;
      card.open=open.has(step.id);
      card.append(make("summary",state+" · "+step.description+" · "+step.id),make("pre",evidenceText(row)));
      parent.append(card);
      if(state==="running" && follow) card.scrollIntoView({block:"nearest"});
    }
  }
}

const fetchGraph=id=>requestJSON("/api/runs/"+encodeURIComponent(id)+"/graph");
async function inspectRun(id) {
  const panel=executionDialog("Execution history");
  const info=make("p","Loading exact revision…"), content=make("section");
  panel.append(info,content);
  try {
    const model=await fetchGraph(id);
    if(!panel.open || model.id!==id) return;
    const {job}=model;
    info.textContent=[model.title,"v"+model.version,model.fileId,id,job.report?.cancelled?"Cancelled":job.report?.status ?? job.state,
      job.report?.durationMs!=null?job.report.durationMs+" ms":"Duration unavailable",job.error,job.report?.error].filter(Boolean).join(" · ");
    const select=make("select");
    select.setAttribute("aria-label","Historical execution");
    for(const run of model.history) select.add(new Option([run.startedAt,"v"+(run.version??"?"),run.status==="cancelled"?"Cancelled":run.status,run.id].join(" · "),run.id));
    select.value=id;
    const comparison=make("section");
    const compare=button("Compare runs",async()=>{
      const other=select.value;
      if(other===id || !other) return comparison.replaceChildren(make("p","Choose another execution of this test."));
      comparison.textContent="Loading comparison…";
      try {
        const second=await fetchGraph(other);
        if(panel.open && select.value===other && second.id===other && second.history.some(r=>r.id===id))
          compareEvidence(model,second,comparison);
      } catch {comparison.textContent="Cannot verify both revisions. Comparison unavailable.";}
    });
    select.onchange=()=>comparison.replaceChildren();
    content.append(select,button("View selected run",()=>{if(select.value){panel.close();inspectRun(select.value);}}),compare,comparison);
    const artifacts=make("p","Evidence ");
    for(const [kind,label] of [["report","Run log"],["screenshot","Screenshot"],["trace","Trace"]]) {
      if(!job.artifacts?.[kind]) artifacts.append(" · "+label+" unavailable");
      else {
        const link=make("a",label);
        link.href=job.artifacts[kind];
        link.target="_blank";
        link.rel="noopener";
        artifacts.append(" · ",link);
      }
    }
    const view=make("section");
    content.append(artifacts,view);
    drawResults(view,model,job,false);
  } catch {info.textContent="Exact revision or evidence unavailable. Open the original report in Execution History.";}
}
document.getElementById("graph-result").onclick=event=>inspectRun(event.currentTarget.dataset.run);
