function conditionEditor(b,panel) {
  const catalogue = catalogues.get(b.page);
  if (!catalogue && b.page) loadTargets(b.page);
  const root = structuredClone(b.condition);
  const commit = ()=>editBlock(b.key,{condition:structuredClone(root)});
  function field(parent,label,values,value,apply) {
    const input = make("select");
    input.setAttribute("aria-label",label);
    for (const option of values) input.add(new Option(...(Array.isArray(option)?option:[option,option])));
    input.value = value ?? "";
    input.onchange = ()=>apply(input.value);
    const row = make("label",label);
    row.append(input);
    parent.append(row);
    return input;
  }
  const advanced=make("details");
  advanced.append(make("summary","Advanced options"));
  const known=b.page && draftPages().has(b.page);
  pageOptions(field(known ? advanced : panel,"Condition page",[],b.page,page=>editBlock(b.key,{page:page || undefined})),draft.suiteId,b.page);
  field(advanced,"Condition timeout",[0,1,3,5,10].map(n=>[n?n+" s":"Immediate",String(n*1000)]),
    b.timeoutMs,value=>editBlock(b.key,{timeoutMs:Number(value)}));
  advanced.append(button("Refresh condition targets",()=>loadTargets(b.page)));
  const summary=make("p",conditionSummary(root));
  const warning=make("p",conditionProblem(b,catalogue),"vb-warning");
  warning.setAttribute("role","status");
  const leafCount = node=>node.children ? node.children.reduce((n,c)=>n+leafCount(c),0) : 1;
  const simple=root.children.length===1 && !root.children[0].children;
  function render(node,parent,depth,path) {
    const section = make("div","",simple && depth===1 ? "" : "condition-group");
    parent.append(section);
    if (node.children) {
      if (node.children.length>1) field(section,"Logic "+path,["AND","OR"],node.op,value=>{node.op=value;commit();});
      const children = node.children;
      children.forEach((child,i)=>{
        render(child,section,depth+1,path+"."+(i+1));
        if (children.length===1 && !child.children) return;
        const tools = make("div","","vb-tools");
        for (const [label,delta] of [["Up",-1],["Down",1],["Remove",0]]) {
          const move = button(label,()=>{
            children.splice(i,1);
            if (delta) children.splice(i+delta,0,child);
            commit();
          });
          move.disabled = !!delta && !children[i+delta];
          tools.append(move);
        }
        section.append(tools);
      });
      if (leafCount(root)<10 && children.length<10) {
        section.append(button("Add condition",()=>{children.push({type:"exists"});commit();}));
        if (depth<3) section.append(button("Add group",()=>{
          children.push({op:node.op==="AND"?"OR":"AND",children:[{type:"exists"}]});
          commit();
        }));
      }
      return;
    }
    const {type,target} = node;
    const suffix=simple ? "" : " "+path;
    field(section,"Observation"+suffix,observations,type,value=>{
      node.type=value;
      delete node.compare;
      delete node.expected;
      if (value==="URL matches" || !compatibleCondition(value,target?.type)) delete node.target;
      if (value==="count") Object.assign(node,{compare:"=",expected:"0"});
      else if (value==="input value" || value.startsWith("text ") || value==="URL matches") node.expected="";
      commit();
    });
    if (type!=="URL matches") {
      const candidates = (catalogue?.elements || []).filter(t=>compatibleCondition(type,t.type));
      const pinned = target && !targetProblem({page:b.page,target},catalogue);
      field(section,"Condition element"+suffix,[[target&&!pinned?"Reselect changed target":"Choose saved element",""],
        ...candidates.map(t=>[t.name,t.id])],pinned?target.id:"",id=>{
        const element=candidates.find(t=>t.id===id);
        if (element) node.target={id,name:element.name,type:element.type,page:b.page,
          revision:catalogue.elementRevision,targetIdentity:element.targetIdentity};
        else delete node.target;
        commit();
      });
    }
    if (type==="count") field(section,"Comparison"+suffix,["=","!=","<","<=",">",">="],node.compare,v=>{node.compare=v;commit();});
    if (node.expected!==undefined) {
      const label=make("label","Expected"+suffix), input=make("textarea");
      input.autocomplete="off";
      input.maxLength=2000;
      input.value=node.expected;
      input.oninput=()=>{
        remember();
        node.expected=input.value;
        blocks=replaceFields(blocks,b.key,{condition:structuredClone(root)});
        summary.textContent=conditionSummary(root);
        warning.textContent=conditionProblem(currentBlock(b.key),catalogue);
        updateCard(currentBlock(b.key));
      };
      label.append(input);
      section.append(label);
    }
    if (target) showBuilderCrop({page:b.page,target},section,catalogue);
  }
  render(root,panel,1,"1");
  panel.append(warning,summary,make("p",[b.page || "Page unresolved",b.timeoutMs ? b.timeoutMs/1000+" s" : "Immediate"].join(" · "),"muted"));
  if (catalogue?.failed) panel.append(make("p","Targets unavailable. Refresh condition targets in Advanced options.","vb-warning"));
  return advanced;
}
