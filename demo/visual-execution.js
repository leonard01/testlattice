const runPost=(path,data)=>requestJSON(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});

function executionDialog(title) {
  const panel=make("dialog","","editor-switch execution-view");
  panel.setAttribute("aria-label",title);
  const heading=make("h2",title);
  panel.append(heading,button("Close results",()=>panel.close()));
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
  let id, polling=false;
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
      const job=await runPost("/api/run",{id:item.fileId,approvedRevision:item.fileId,testSuiteId:item.suiteId,
        baseURL:item.page,timeoutMs:Number(timeout.value)});
      id=job.id;
      cancel.hidden=false;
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
      const completed=(job.report?.steps ?? progress?.results ?? []).filter(r=>r.status!=="skipped").length;
      status.textContent=[job.report?.cancelled?"Cancelled":job.report?.status ?? job.state,
        completed+" / "+(progress?.total ?? job.report?.steps.length ?? "…")+" completed",
        (job.report?.durationMs ?? Math.max(0,Date.now()-Date.parse(job.startedAt)))+" ms",job.error,job.report?.error].filter(Boolean).join(" · ");
      if(terminal) cancel.hidden=true;
      body.replaceChildren(...(job.report?.steps ?? progress?.results ?? []).map(step=>make("p",step.description+" · "+step.status)));
      if(progress?.active) {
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
