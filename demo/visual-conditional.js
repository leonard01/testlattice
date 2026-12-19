let branchInsertion;
const hasBranches = () => !!draft && blocks.some(b=>b.kind==="IF");

function chooseBranch(edge) {
  insertBefore = undefined;
  branchInsertion = branchInsertion===edge ? undefined : edge;
  updateTools();
  paintBranches();
  vb("palette").firstChild.focus({preventScroll:true});
}

function insertConditional(block,before) {
  const edge = branchInsertion || links.find(e=>e.to===before);
  if (!graph.complete || !edge || !links.includes(edge) || grouping)
    return status("Ungroup and connect the path first, then choose an insertion arrow.",true);
  if (blocks.length+(block.join?2:1)>500) return status("Draft limit reached.",true);
  const page = pagesOf(items.get(edge.from)).exit;
  if (!block.reference && block.kind!=="Reusable flow") block.page = page;
  const added = [block], paths = [{...edge,to:block.key}];
  if (block.join) {
    added.push({kind:"Join",key:block.join});
    for (const arm of ["TRUE","FALSE"]) paths.push({from:block.key,to:block.join,arm});
  }
  paths.push({from:block.join || block.key,to:edge.to});
  const updated = links.flatMap(e=>e===edge?paths:[e]);
  const plan = branchPlan([...blocks,...added],updated);
  if (plan.error) return status(plan.error,true);
  remember();
  links = updated;
  blocks = [...blocks,...added];
  closedVisits.delete(edge.from);
  selected = block.key;
  branchInsertion = insertBefore = undefined;
  status("");
  draw(true);
}

function deleteConditional(block) {
  if (!block || block.kind==="Join") return;
  const ids = new Set([block.key]);
  if (block.join) {
    ids.add(block.join);
    for (const [key,path] of graph.ancestors) if (path.some(s=>s.id===block.key)) ids.add(key);
  }
  if (!confirm("Delete "+ids.size+" node(s) including any enclosed branches? Undo is available.")) return;
  remember();
  const after = graph.next.get(block.join || block.key);
  links = links.filter(e=>!ids.has(e.from)).map(e=>e.to===block.key ? {...e,to:after} : e);
  blocks = blocks.filter(b=>!ids.has(b.key));
  for (const key of ids) { expanded.delete(key); closedVisits.delete(key); moved.delete(key); }
  selected = after;
  branchInsertion = undefined;
  draw(true);
}

function branchIssues(rows) {
  const issues = [];
  const error = (node,message)=>issues.push({severity:"error",node,code:"branch.invalid",message});
  if (graph.error) error(undefined,graph.error);
  if (!startingPages(draft.suiteId).includes(draft.page)) error("start","Choose a current starting page on Begin test.");
  for (const row of rows) {
    const b = items.get(row.key);
    if (row.problem || row.stale) error(row.key,row.problem || "Check the saved flow revision.");
    const entries = graph.incoming.get(row.key).map(k=>pagesOf(items.get(k)).exit);
    if (b.kind==="Join" ? new Set(entries).size!==1 : entries[0]!==row.entry)
      error(row.key,"Match the incoming pages or add reviewed transitions.");
  }
  return issues;
}

function branchProjection() {
  suggestions = [];
  const shown = [], arrows = [], last = new Map();
  for (const id of graph.order) {
    const b = items.get(id);
    if (b.kind==="Join") {
      const incoming=graph.incoming.get(id).map(key=>pagesOf(items.get(key)).exit);
      items.set(id,{...b,page:incoming.every(p=>p===incoming[0]) ? incoming[0] : undefined});
    }
    const scope = graph.ancestors.get(id);
    if (scope.some(s=>closedVisits.has(s.id))) continue;
    const branch = scope.at(-1);
    const label = [branch?.arm,b.kind,id.startsWith("item-")?id:""].filter(Boolean).join(" · ");
    const children = b.view ? projectPath([b],expanded).slice(2,-1) : [];
    const closed = b.join && closedVisits.has(id);
    const issue = b.key && !b.view ? localProblem(b) : "";
    const detail = closed ? (graph.order.indexOf(b.join)-graph.order.indexOf(id)-1)+" hidden nodes · expand in Properties" :
      b.join ? "TRUE ↙   ↘ FALSE  ·  "+b.timeoutMs+" ms" : graph.joins.has(id) ? "After "+graph.joins.get(id) : draftDetail(b);
    shown.push({id,owner:id,kind:b.kind,label,title:b.key?draftTitle(b):id==="start"?"Begin test":b.kind,page:pagesOf(items.get(id)).entry,
      block:b.key?b:undefined,incomplete:!!issue,detail:issue || detail});
    let tail = id;
    for (const child of children) {
      arrows.push({from:tail,to:child.id});
      shown.push({...child,owner:id});
      tail = child.id;
    }
    last.set(id,tail);
  }
  for (const edge of links) {
    if (!last.has(edge.from)) continue;
    const collapsed = edge.arm && closedVisits.has(edge.from);
    const to = collapsed ? items.get(edge.from).join : edge.to;
    arrows.push({from:last.get(edge.from),to,edge,collapsed});
  }
  return {shown,arrows,problem:graph.error};
}

// Measure sibling lanes independently. The join goes below the longer arm.
function branchLayout() {
  const points = new Map(), rows = new Map();
  for (const node of nodes) {
    if (!rows.has(node.owner)) rows.set(node.owner,[]);
    rows.get(node.owner).push(node.id);
  }
  function lane(id,stop) {
    const parts = [];
    let width = 1;
    while (id!==stop) {
      parts.push(rows.get(id));
      const b = items.get(id);
      if (b?.join) {
        if (!closedVisits.has(id)) {
          const arms = ["TRUE","FALSE"].map(arm=>lane(graph.outgoing.get(id).find(e=>e.arm===arm).to,b.join));
          width = Math.max(width,arms[0].width+arms[1].width);
          parts.push({arms});
        }
        id = b.join;
      } else id = graph.next.get(id);
    }
    return {parts,width};
  }
  function placeLane({parts},x,y) {
    for (const part of parts) {
      if (part.arms) {
        const [a,b] = part.arms;
        y = Math.max(placeLane(a,x-b.width*140,y),placeLane(b,x+a.width*140,y));
      } else for (const id of part) {
        points.set(id,{x,y});
        y += cardHeight+86;
      }
    }
    return y;
  }
  placeLane(lane("start",undefined),0,0);
  return points;
}

function paintBranches() {
  vb("ports").replaceChildren();
  vb("proposals").replaceChildren();
  vb("inserts").replaceChildren();
  vb("edges").replaceChildren(...edges.map(({from,to,edge,collapsed})=>{
    const a = positions.get(from), b = positions.get(to);
    const arm = edge?.arm, side = arm==="TRUE"?-1:arm==="FALSE"?1:0;
    const x = a.x+cardWidth/2, y = a.y+cardHeight, end = b.x+cardWidth/2;
    const direct = arm && items.get(edge.from).join===to;
    const joining = graph.joins.has(to);
    const mid = joining && !direct ? b.y-40 : y+40;
    const path = document.createElementNS("http://www.w3.org/2000/svg","path");
    const exitSide = joining && !direct ? (x<end?-1:1) : 0;
    const lane = direct ? x+side*106 : end+exitSide*48;
    path.setAttribute("d","M"+(x+side*48)+" "+y+" V"+mid+" H"+lane+
      (direct?" V"+(b.y-20)+" H"+(end+side*48):"")+" V"+b.y);
    if (edge) {
      const plus = button(arm ? arm+(collapsed?" …":" +") : "+",()=>collapsed ? revealNode(from) : chooseBranch(edge));
      plus.className = "vb-insert";
      if (arm) plus.dataset.arm=arm;
      plus.style.left = (arm ? x+side*76 : joining ? lane+exitSide*42 : lane+24)+"px";
      plus.style.top = mid+"px";
      plus.setAttribute("aria-label",(collapsed?"Show IF ":"Insert after ")+edge.from+(arm?" "+arm:""));
      plus.setAttribute("aria-pressed",String(branchInsertion===edge));
      vb("inserts").append(plus);
    }
    return path;
  }));
}

function branchProperties(b,panel) {
  if (b.kind==="Join") {
    panel.append(make("p","Join "+b.key+" · common steps after "+graph.joins.get(b.key)),
      button("Insert after Join",()=>chooseBranch(graph.outgoing.get(b.key)[0])));
    return;
  }
  const advanced=conditionEditor(b,panel);
  const closed = closedVisits.has(b.key);
  panel.append(make("h4","IF "+b.key+" → Join "+b.join),button(closed?"Expand branches":"Collapse branches",()=>{
    remember();
    if (closed) closedVisits.delete(b.key); else closedVisits.add(b.key);
    draw(true);
  }));
  for (const arm of ["TRUE","FALSE"]) panel.append(button("Insert on "+arm,()=>{
    chooseBranch(graph.outgoing.get(b.key).find(e=>e.arm===arm));
  }));
  panel.append(advanced);
  panel.append(button("Delete IF and branches",()=>deleteConditional(b)));
}
