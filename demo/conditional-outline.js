// Shared read-only projection. Use region boundaries, never flatten arms into
// a list or render the common continuation once per possible path.
function conditionalOutline(tree,model,job,previous) {
  const plan=branchPlan(tree.blocks,tree.links);
  const root=make("div","","branch-tree");
  if (plan.error) { root.textContent=plan.error; return root; }
  const decisions=job?.report?.decisions ?? job?.progress?.decisions ?? [];
  const rows=job ? evidenceRows(model,job) : [];
  const byId=new Map(tree.blocks.map(b=>[b.key,b]));
  function disclosure(parent,title,id,open=true) {
    const box=make("details");
    box.open=previous?.get(id) ?? open;
    box.dataset.group=id;
    box.append(make("summary",title));
    parent.append(box);
    return box;
  }
  if (model) {
    const coverage=model.coverage || [];
    const seen=coverage.reduce((n,c)=>n+Number(c.TRUE>0)+Number(c.FALSE>0),0);
    root.append(make("strong","Selected path verdict · "+(job.report?.cancelled ? "Cancelled" : job.report?.status || job.state)),
      make("p","Revision "+model.version+" · "+seen+" / "+coverage.length*2+
        " outcomes exercised in retained runs. Coverage includes completed decisions before a later failure or cancellation."));
    for (const c of coverage) {
      const missing=["TRUE","FALSE"].filter(k=>!c[k]);
      root.append(make("p",[c.id,"TRUE "+c.TRUE,"FALSE "+c.FALSE,"ERROR "+c.ERROR,
        !c.TRUE&&!c.FALSE&&!c.ERROR && "Unexecuted",
        missing.length && "Change fixture state to exercise "+missing.join(" and ")].filter(Boolean).join(" · ")));
    }
  }
  function walk(parent,id,stop,unselected=false) {
    while (id!==stop) {
      const b=byId.get(id);
      if (b?.kind==="IF") {
        const choice=decisions.find(d=>d.id===id);
        const state=choice?.reach==="selected" ? choice.outcome : choice?.reach ||
          (job?.progress?.active===id?"running":job?.report?"unknown":"pending");
        const head=disclosure(parent,"IF "+id+(job?" · "+state:"")+" · "+conditionSummary(b.condition),id);
        head.dataset.outcome=state;
        const config=disclosure(head,[b.page,b.timeoutMs?b.timeoutMs+" ms":"Immediate",
          choice && choice.durationMs+" ms elapsed","Conditions"].filter(Boolean).join(" · "),id+"/logic",!!choice);
        if (choice?.error) config.open=true;
        if (choice?.error) config.append(make("p",choice.error,"vb-warning"));
        const simple=b.condition.children.length===1 && !b.condition.children[0].children;
        function describe(group,path) {
          group.children.forEach((child,i)=>{
            const key=path+"."+(i+1);
            if (child.children) return describe(child,key);
            const leaf=choice?.leaves.find(l=>l.path===key);
            config.append(make("p",[!simple && key,conditionSummary(child),child.target && "rev "+child.target.revision,
              leaf?.outcome,leaf && "Observed "+(leaf.observed===undefined?"unavailable":JSON.stringify(leaf.observed)),
              leaf && leaf.durationMs+" ms"].filter(Boolean).join(" · ")));
          });
        }
        describe(b.condition,"1");
        for (const arm of ["TRUE","FALSE"]) {
          const to=plan.outgoing.get(id).find(e=>e.arm===arm).to;
          const taken=["TRUE","FALSE"].includes(state);
          const label=unselected ? "not taken" : taken ? state===arm?"selected":"not taken" : "unknown";
          const branch=disclosure(head,(arm==="FALSE"?"ELSE · ":"")+arm+" · "+id+(job?" · "+label:""),id+"/"+arm);
          if (to===b.join) branch.append(make("p","Direct to "+b.join));
          walk(branch,to,b.join,label==="not taken");
        }
        id=b.join;
      } else {
        const group=rows.filter(r=>r.step.owner===id);
        const label=!b ? (id==="start"?"Start · "+tree.page:"End") :
          b.kind==="Join" ? "Join "+id+" · Common continuation after "+plan.joins.get(id) :
          [id,b.kind,b.reference?.name || b.description,b.action || b.assertion,b.target?.name,b.region?.alias || b.scope,
            b.expected!==undefined && JSON.stringify(b.expected),b.destination].filter(Boolean).join(" · ");
        if (!group.length && (!b || b.kind==="Join")) parent.append(make("p",label));
        else {
          const info=disclosure(parent,label+(group.length?" · "+(group.length===1 ? group[0].state : aggregateRows(group)):""),id,false);
          if (!job) info.append(make("pre",JSON.stringify(b,null,2)));
          for (const row of group) info.append(make("pre",row.step.description+" · "+row.step.id+"\n"+evidenceText(row)));
          if (group.length) info.dataset.outcome=group[0].state;
        }
        id=plan.next.get(id);
      }
    }
  }
  walk(root,"start",undefined);
  return root;
}
