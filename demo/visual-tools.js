// Canvas selection and viewport are session-local. Only marked top-level
// authored nodes can move together. Inspection children retain their owners.
const marked = new Set();
let fitOnResize = true;
let multi = false, matches = [], matchIndex = -1, mapBounds, movedByPointer = false;
function resetTools() {
  marked.clear();
  multi = false;
  matchIndex = -1;
  vb("query").value = "";
  vb("validation").open = false;
  level = "all";
  liveIssues = [];
}

function updateMatches() {
  const query = vb("query").value.trim().toLowerCase();
  const active = matches[matchIndex]?.id;
  matches = [];
  if (query) {
    const ordered = graph.fragments.flat().map(key=>items.get(key)).filter(b=>b?.key);
    const byKey = new Map(blocks.map(b=>[b.key,b]));
    for (const item of ordered) {
      const b = byKey.get(item.key);
      const rows = b.view ? projectPath([b],new Set([b.key])).slice(1,-1) :
        [{id:b.key,title:draftTitle(b),kind:b.kind,page:b.page,destination:b.destination}];
      for (const row of rows) {
        const child = row.id !== b.key;
        const fields = [row.id,row.title,row.kind,row.page,row.destination,row.source?.element,row.source?.action,
          !child && b.target?.name,!child && b.reference?.name,!child && b.action,!child && b.assertion];
        if (fields.some(f=>typeof f === "string" && f.toLowerCase().includes(query))) matches.push({id:row.id,child});
      }
    }
  }
  matchIndex = matches.findIndex(m=>m.id === active);
  showMatchCount();
}

function showMatchCount() {
  const current = matches[matchIndex];
  vb("matches").textContent = !vb("query").value.trim() ? "" : !matches.length ? "No matches" :
    current ? (matchIndex+1)+" / "+matches.length+(current.child ? " · read-only flow step" : " · authored") :
      matches.length + (matches.length === 1 ? " match" : " matches");
  vb("prev").disabled = vb("next").disabled = !matches.length;
}

function revealNode(id,edge) {
  const owner = id.split("/")[0];
  if (owner !== "start" && !currentBlock(owner)) return;
  if (hasBranches()) for (const step of graph.ancestors.get(owner) ?? []) closedVisits.delete(step.id);
  const priorScale = scale;
  selected = id;
  if (id !== owner) expanded.add(owner);
  if (!positions.has(id) || !nodes.some(n=>n.id === id)) draw(true);
  const point = positions.get(id);
  if (!point) return;
  const card = [...cards.children].find(c=>c.dataset.id === id);
  card?.focus({preventScroll:true});
  if (edge) inspectEdge(edge);
  else select(id);
  scale = hasBranches() ? Math.max(.9,priorScale) : priorScale;
  fitOnResize = false;
  pan = {x:canvas.clientWidth/2-(point.x+cardWidth/2)*scale,y:canvas.clientHeight/2-(point.y+cardHeight/2)*scale};
  transform();
  canvas.scrollIntoView({block:"nearest"});
}

function stepMatch(direction) {
  if (!matches.length) return;
  matchIndex = matchIndex < 0 ? (direction > 0 ? 0 : matches.length-1) :
    (matchIndex+direction+matches.length)%matches.length;
  revealNode(matches[matchIndex].id);
  showMatchCount();
}

function refreshTools() {
  for (const key of marked) if (!items?.has(key)) marked.delete(key);
  if (grouping || !draft) { marked.clear(); multi = false; }
  vb("multi").disabled = grouping;
  vb("multi").setAttribute("aria-pressed",String(multi));
  vb("selected").textContent = grouping ? "Ungroup to move or connect nodes." :
    multi ? marked.size+" selected · Space to toggle, arrows to move" : "";
  for (const card of cards.children) card.dataset.marked = String(marked.has(card.dataset.id));
  paintMap();
}

function toggleMark(id) {
  if (!multi || !currentBlock(id)) return;
  if (marked.has(id)) marked.delete(id);
  else marked.add(id);
  refreshTools();
}

function activateCard(id) {
  if (!movedByPointer) toggleMark(id);
  movedByPointer = false;
  select(id);
}

function shiftCards(card,origin,dx,dy) {
  const id = card.dataset.id, start = positions.get(id);
  const delta = {x:origin.x+dx/scale-start.x,y:origin.y+dy/scale-start.y};
  const keys = marked.has(id) ? marked : new Set([id]);
  for (const target of cards.children) {
    const key = target.dataset.id;
    if (!keys.has(key)) continue;
    const p = positions.get(key);
    positions.set(key,{x:p.x+delta.x,y:p.y+delta.y});
    if (!grouping) moved.set(key,positions.get(key));
    place(target);
  }
  paintMap();
}

function paintMap() {
  const map = vb("map");
  map.hidden = !draft || !vb("map-toggle").checked || !nodes.length;
  if (map.hidden) return;
  const ctx = map.getContext("2d"), points = [...positions.values()];
  const xs = points.map(p=>p.x), ys = points.map(p=>p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs)-left+cardWidth, height = Math.max(...ys)-top+cardHeight;
  const ratio = Math.min((map.width-28)/width,(map.height-28)/height);
  const x = (map.width-width*ratio)/2-left*ratio, y = (map.height-height*ratio)/2-top*ratio;
  mapBounds = {x,y,ratio};
  ctx.clearRect(0,0,map.width,map.height);
  const style = getComputedStyle(map);
  const accent = style.getPropertyValue("--ui-primary").trim();
  for (const [key,p] of positions) {
    ctx.fillStyle = marked.has(key) || key === selected ? accent : style.getPropertyValue("--ui-muted").trim();
    ctx.fillRect(x+p.x*ratio,y+p.y*ratio,cardWidth*ratio,cardHeight*ratio);
  }
  const a = Math.max(2,x-pan.x/scale*ratio), b = Math.max(2,y-pan.y/scale*ratio);
  const right = Math.min(map.width-2,x+(canvas.clientWidth-pan.x)/scale*ratio);
  const bottom = Math.min(map.height-2,y+(canvas.clientHeight-pan.y)/scale*ratio);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(a,b,Math.max(2,right-a),Math.max(2,bottom-b));
}

function initTools() {
  const builder = document.getElementById("visual-builder"), map = vb("map");
  const full = enabled => {
    builder.classList.toggle("vb-full",enabled);
    vb("full").setAttribute("aria-pressed",String(enabled));
    vb("full").title = enabled ? "Exit full screen" : "Full screen";
    vb("full").setAttribute("aria-label",vb("full").title);
    vb("full").focus({preventScroll:true});
    if (!enabled) builder.scrollIntoView({block:"nearest"});
    paintMap();
  };
  vb("full").onclick = () => full(!builder.classList.contains("vb-full"));
  document.addEventListener("keydown",event => {
    if (event.key === "Escape" && builder.classList.contains("vb-full") && !document.querySelector("dialog[open], :popover-open")) {
      event.preventDefault();
      full(false);
    }
  },true);
  vb("query").oninput = () => { matchIndex = -1; updateMatches(); };
  vb("query").onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); vb("query").focus({preventScroll:true}); }
  };
  vb("prev").onclick = () => stepMatch(-1);
  vb("next").onclick = () => stepMatch(1);
  vb("multi").onclick = () => { multi = !multi; marked.clear(); refreshTools(); };
  vb("map-toggle").onchange = paintMap;
  map.onpointerdown = e => {
    e.stopPropagation();
    const {x,y,ratio} = mapBounds, rect = map.getBoundingClientRect();
    fitOnResize = false;
    pan = {x:canvas.clientWidth/2-((e.clientX-rect.left)*map.width/rect.width-x)*scale/ratio,
      y:canvas.clientHeight/2-((e.clientY-rect.top)*map.height/rect.height-y)*scale/ratio};
    transform();
  };
  new ResizeObserver(() => {
    if (fitOnResize && canvas.clientWidth && nodes.length) fit();
    else paintMap();
  }).observe(canvas);
}
