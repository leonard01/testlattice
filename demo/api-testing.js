const $ = id => document.getElementById(id);
const main = $("main"),modal = $("modal");
const esc = v => String(v ?? "").replace(/[&<>"']/g,c => "&#"+c.charCodeAt(0)+";");
const json = v => esc(JSON.stringify(v,null,2));
const pre = v => `<pre>${json(v)}</pre>`;
const btn = (action,label,cls="",id="",disabled=false) =>
  `<button type="button" class="${cls}" data-do="${action}" data-id="${esc(id)}" ${disabled?"disabled":""}>${esc(label)}</button>`;
const options = (items,current="") => items.map(x => {
  const [value,text] = Array.isArray(x) ? x : [x,x];
  return `<option value="${esc(value)}" ${value===current?"selected":""}>${esc(text)}</option>`;
}).join("");
const select = (label,id,items,current) => `<label>${label}<select id="${id}">${options(items,current)}</select></label>`;
const field = (label,id,value="",attrs="") => `<label>${label}<input id="${id}" value="${esc(value)}" ${attrs}></label>`;
const box = (id,label,checked=false) => `<label class="check"><input type="checkbox" id="${id}" ${checked?"checked":""}>${esc(label)}</label>`;
const heading = (title,sub,actions="") => `<div class="line title"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div><div class="right actions">${actions}</div></div>`;
const tag = (label,cls="") => `<span class="tag ${cls}">${esc(label)}</span>`;
const verb = method => `<span class="verb ${method==="GET"?"get":"post"}">${esc(method)}</span>`;
const metrics = list => `<div class="metrics">${list.map(([label,value,cls])=>`<div><small>${label}</small><strong class="${cls||""}">${esc(value)}</strong></div>`).join("")}</div>`;
const table = (headers,rows) => `<div class="scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead>
<tbody>${rows.map(row=>`<tr>${row.map(c=>`<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const pager = (total,offset,action,size=25) => `<div class="line"><p>${total?offset+1:0}–${Math.min(offset+size,total)} of ${total}</p>
<div class="right actions">${btn(action,"Previous","",offset-size,!offset)}${btn(action,"Next","",offset+size,offset+size>=total)}</div></div>`;
const value = id => $(id)?.value.trim() || "";
const checked = id => !!$(id)?.checked;
const date = iso => new Date(iso).toLocaleString();
const parse = (id,alt) => {
  try { return value(id) ? JSON.parse(value(id)) : alt; }
  catch { throw Error("Check the JSON in "+$(id).closest("label").textContent.split("\n")[0]+"."); }
};
const actions = {};
let library,w,suite,approvalId,runId,screen,report,review,generated;
let working=false,poll;
const names = {happy:"Standard happy path",negative:"Standard negative","happy-variance":"Increased happy variance",
  "negative-variance":"Increased negative variance",boundary:"Boundary cases",status:"Status checks","focused-negative":"Focused negative"};
const theme = () => {
  const preference = $("theme").value;
  document.documentElement.dataset.theme = preference==="system" ? matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light" : preference;
  localStorage.setItem("testlattice-appearance",preference);
};
$("theme").value = localStorage.getItem("testlattice-appearance") || "dark";
$("theme").onchange = theme;
theme();
async function call(action,data={}) {
  const response = await fetch("/api/workbench",{method:"POST",headers:{"Content-Type":"application/json","X-TestLattice":"workspace"},
    body:JSON.stringify({action,api:w?.id,revision:w?.revision,suite:suite?.id,...data})});
  const body = await response.json();
  if (!response.ok) throw Error(body.error);
  return body;
}
function showError(e) {
  const notice = modal.open ? $("error") : $("notice");
  notice.hidden=false;
  notice.textContent=e.message;
  notice.scrollIntoView({block:"nearest"});
}
async function act(fn,label="Loading…") {
  if (working) return;
  working=true;
  $("notice").hidden=true;
  if ($("error")) $("error").hidden=true;
  const timer=setTimeout(()=>{ $("busy").textContent=label; $("busy").hidden=false; },90);
  try { await fn(); } catch(e) { showError(e); }
  finally { clearTimeout(timer); $("busy").hidden=true; working=false; }
}
function dialog(title,html) {
  modal.innerHTML=`<div class="line head"><h2 id="modalTitle">${esc(title)}</h2>${btn("close","Close","right")}</div>
    <div role="alert" id="error" hidden></div><div class="stack">${html}</div>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop=0;
}
actions.close=()=>modal.close();
document.addEventListener("click",e=>{
  const b=e.target.closest("button[data-do]");
  if (!b || b.disabled) return;
  const action=b.dataset.do;
  act(()=>actions[action](b.dataset.id,b),({generate:"Generating tests and measuring coverage…",apply:"Saving new revision…",approve:"Pinning approved tests…"})[action]);
});
const stages=["Import","Generate","Review","Approve","Execute","Results"];
function page(name,stage,html) {
  clearTimeout(poll);
  modal.close();
  screen=name;
  sessionStorage.setItem("api-screen",JSON.stringify({name,api:w?.id,suite:suite?.id,runId,approvalId}));
  $("steps").innerHTML=stages.map((s,i)=>`<button data-do="stage" data-id="${i}" ${stage===i?'aria-current="step"':""}
    ${[false,!w,!suite,!suite,!approvalId,!runId][i]?"disabled":""}><span>${i+1}</span>${s}</button>`).join("");
  main.innerHTML=html;
  main.focus({preventScroll:true});
  scrollTo(0,0);
}
actions.stage=i=>[actions.home,()=>actions.open(w.id),()=>openReview(),actions.approval,()=>actions.plan(approvalId),()=>actions.results(runId)][i]();
async function refresh(id=w.id) {
  const old = suite?.id;
  w=await call("workspace",{api:id});
  suite=w.suites.find(s=>s.id===old);
}
actions.home=async()=>{
  library=await call("home");
  w=suite=runId=approvalId=generated=undefined;
  page("home",0,heading("API workspace","Import a contract or start with the controlled warehouse.",btn("manual","Register API"))+
    `<div class="cols"><section class="card stack"><h2>Import a specification</h2><p>Swagger 2.0 or OpenAPI 3.0 · JSON or YAML · up to 1 MiB</p>
    <div class="line">${box("byUrl","Import from an authorised HTTPS URL")}</div>
    <label id="upload">Specification file<input type="file" accept=".json,.yaml,.yml" id="uploadFile"></label>
    <div id="remote" hidden>${field("Specification URL","url",library.documents[1],'list="urls"')}<datalist id="urls">${options(library.documents)}</datalist>
    <p>Only the two Swagger Petstore specification URLs in this list are enabled. One document request.</p></div>
    <details><summary>Override base URL</summary>${field("Base URL","base")}</details>
    <div>${btn("upload","Import specification","primary")}</div></section>
    <section class="card stack">${tag("Controlled demo","ok")}<h2>Warehouse API</h2>
    <p>Explore inventory, shipments and reservations with six operations. Runs stay on this machine.</p>
    <div>${btn("warehouse","Import warehouse demo","primary")}</div>
    <small>Uses the bundled OpenAPI document. No credentials needed.</small></section></div>
    ${heading("Saved APIs","Resume a draft, open an approval or view execution history.",library.running?btn("live","View active execution","primary"):btn("history","Execution history"))}
    <section class="card">${library.entries.length?table(["API","Base URL","Operations","Suites","Revision",""],library.entries.map(x=>[
      esc(x.name),esc(x.base),x.operations,x.suites,x.revision,btn("open","Open","",x.id)])):"<p>Imported APIs and registered targets will appear here.</p>"}</section>`);
  $("byUrl").onchange=()=>{$("upload").hidden=checked("byUrl");$("remote").hidden=!checked("byUrl");};
};
actions.manual=()=>dialog("Register API",field("API name","apiName")+field("Base URL","manualBase")+btn("register","Save API","primary"));
async function ingest(data) {
  const {id}=await call("import",data);
  await actions.open(id);
}
actions.register=()=>ingest({method:"manual",name:value("apiName"),base:value("manualBase")});
actions.warehouse=()=>ingest({method:"warehouse"});
actions.upload=async()=>{
  if (checked("byUrl")) return ingest({method:"url",url:value("url"),base:value("base")});
  const file=$("uploadFile").files[0];
  if (!file || file.size>1048576) throw Error("Choose a specification file up to 1 MiB.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  let text="";
  for(let i=0;i<bytes.length;i+=8192) text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return ingest({method:"file",name:file.name,data:btoa(text),base:value("base")});
};
function generationForm(c) {
  return `<div class="card stack"><h2>Generate tests</h2>
    ${w.configurations.length?select("Saved configuration","saved",[["","New configuration"],...w.configurations.map(x=>[x.id,x.name+" · "+x.limit])],c.id):""}
    <div class="grid">${field("Configuration name","config",c.name)}${field("Test limit","limit",c.limit,'type="number" min="1" max="5000"')}</div>
    ${box("complete","Complete · all supported strategies",c.techniques==="complete")}
    <p>Complete uses every applicable strategy within the limit. It cannot guarantee exhaustive coverage.</p>
    <div class="stack" id="strategies">${library.techniques.map(t=>box("pick-"+t,names[t],c.techniques==="complete"||c.techniques.includes(t))).join("")}</div>
    <details><summary>Advanced settings</summary><div class="grid">
    ${field("Seed","seed",c.seed,'type="number" min="0"')+select("Variance","variance",["low","medium","high"],c.variance)+select("Combinations","combinations",["representative","pairwise","exhaustive"],c.combinations)}</div></details>
    <div class="actions">${btn("configure","Save settings") + btn("generate","Generate tests","primary")}</div>
    <div id="generating" hidden><p>Generating and checking coverage…</p><progress aria-label="Generating"></progress></div></div>`;
}
const defaults={name:"Complete run",seed:27,limit:1000,variance:"high",combinations:"pairwise",techniques:"complete"};
function configureForm(c=defaults) {
  $("configuration").innerHTML=generationForm(c);
  const toggle=()=>library.techniques.forEach(k=>$("pick-"+k).disabled=checked("complete"));
  $("complete").onchange=toggle;
  toggle();
  if ($("saved")) $("saved").onchange=()=>configureForm(w.configurations.find(x=>x.id===value("saved")));
}
actions.open=async id=>{
  suite=approvalId=runId=generated=undefined;
  await refresh(id);
  const c=w.spec?.catalogue;
  page("open",1,heading(w.name,c?c.title+" · "+c.version+" · "+w.spec.dialect+" · Revision "+w.revision:w.base,
    btn("builder","Request builder")+(w.suites.length?btn("suite","Review latest suite","primary",w.suites.at(-1).id):""))+
    `<div class="stack">${w.suites.length||w.approvals.length?`<section class="card stack"><div class="line">
    <h2>Saved suites</h2>${w.suites.map(s=>btn("suite",s.name+" · "+s.count,"",s.id)).join("")}</div>
    ${w.approvals.length?`<details><summary>Approved selections (${w.approvals.length})</summary>
    ${w.approvals.map(a=>btn("plan","Revision "+a.revision+" · "+a.count+" approved · "+date(a.at),"link",a.id)).join("")}</details>`:""}</section>`:""}
    ${c?`<div class="cols"><div class="card stack">
    ${field("Base URL","base",w.base)}
    <div class="line"><h2>Operations · ${c.operations.length}</h2>${btn("allOps","Select eligible","link right") +btn("noneOps","Clear","link")}</div>
    ${c.warnings.length?`<details class="banner"><summary>Import warnings (${c.warnings.length})</summary>${c.warnings.map(n=>`<p>${esc(n)}</p>`).join("")}</details>`:""}
    <div>${c.operations.map((o,i)=>`<div class="operation"><div class="line"><label class="check">
    <input type="checkbox" class="op" value="${esc(o.key)}" ${o.supported?o.selected?"checked":"":"disabled"}>${verb(o.method)}<code>${esc(o.path)}</code></label>
    ${o.supported?"":tag("Unsupported","warn")}</div><details><summary>${o.parameters.length} parameters · ${o.body?"JSON body · ":""}${Object.keys(o.responses).join(", ")}</summary>
    ${pre({parameters:o.parameters,body:o.body,responses:o.responses})}</details></div>`).join("")}</div>
    </div><section id="configuration"></section></div>`:btn("builder","Build a request","primary")}</div>`);
  if(c) configureForm(w.configurations.at(-1));
};
actions.allOps=()=>document.querySelectorAll(".op:enabled").forEach(el=>el.checked=true);
actions.noneOps=()=>document.querySelectorAll(".op").forEach(el=>el.checked=false);
async function settings(action) {
  const selected=[...document.querySelectorAll(".op:checked")].map(el=>el.value);
  const techniques=checked("complete")?"complete":library.techniques.filter(t=>checked("pick-"+t));
  if(!selected.length || !techniques.length) throw Error("Select at least one eligible operation and one strategy.");
  $("generating").hidden=false;
  try {
    const result=await call(action,{base:value("base"),selected,settings:{name:value("config"),seed:+value("seed"),
      variance:value("variance"),combinations:value("combinations"),limit:+value("limit"),techniques}});
    if(action==="configure") return actions.open(w.id);
    generated=result.report;
    await refresh();
    suite=w.suites.find(s=>s.id===result.id);
    await openReview(true);
  } finally { if($("generating")) $("generating").hidden=true; }
}
actions.configure=()=>settings("configure");
actions.generate=()=>settings("generate");

const dimensions=["operations","fields","constraints","techniques","pairwise"];
const fraction=x=>x?.total!==undefined?x.covered+" / "+x.total:x?.state||"—";
function coverage(c) {
  if(!c) return "";
  return `<details class="card"><summary>Generation coverage & omissions · ${c.truncated?"Budget reached":"View details"} · Sampled pairs ${fraction(c.pairwise)}</summary>
    ${metrics(dimensions.map(k=>[k,fraction(c[k])]))}<p>Input probes only. Overlapping techniques and sampled pairs do not establish business coverage.</p>
    ${(c.omitted||[]).map(x=>`<p>${esc(x)}</p>`).join("")}
    ${generated?.budget?.omittedTechniques?.length?pre(generated.budget.omittedTechniques):""}
    <details><summary>Missing probes</summary>${pre(Object.fromEntries(dimensions.map(k=>[k,c[k]?.missing])))}</details></details>`;
}
let selection=new Set(),rules=[],exclusions=new Set(),draft,editItem,approvalScope,searchTimer;
const filterKeys=["method","endpoint","technique","field","violation","state","source","search"];
function scope() {
  return Object.fromEntries(filterKeys.map(k=>[k,value(k)]).filter(([,v])=>v));
}
const targetScope=()=>selection.size?{ids:[...selection]}:scope();
const filter=(id,label,values)=>select(label,id,[["","All"],...values]);
actions.suite=async id=>{suite=w.suites.find(s=>s.id===id);generated=approvalId=runId=undefined;await openReview();};
async function openReview(fresh=false) {
  if(!suite) throw Error("Open a suite first.");
  collapsed.clear();selection.clear();rules=[];exclusions.clear();draft=null;
  review=await call("review",{generated:suite.generated});
  const f=review.facets,s=review.suggestions;
  page("review",2,heading(suite.name,w.name+" · Revision "+w.revision+" · "+(f.approved===f.total?"Approved":"Draft"),
    btn("open","Settings","",w.id)+btn("approval","Review approval","primary"))+
    `<div class="stack">${metrics([["Generated / saved",f.total],["Documented",f.documented],["Needs review",f.unresolved,"warn"],
      ["Ready",f.total-f.unresolved-f.approved],["Approved",f.approved,"ok"],...(generated?[["Duplicates removed",generated.duplicates]]:[])])}
    ${coverage(review.coverage)}
    <section class="card stack">
    <div class="line"><h2>Bulk expectations</h2>${tag(s.bulkEligible+" eligible")}${review.undo?btn("undo","Undo last change","right"):""}</div>
    <p>Choose a group or use the catalogue filters. Documented and individual decisions stay protected.</p>
    <div class="line">${select("Suggested group","suggest",[
      ["filter","Filtered cases"],["pending","All unresolved · "+f.unresolved],
      ...s.endpoints.map((x,i)=>["e"+i,x.key+" · "+x.count]),...s.violations.map((x,i)=>["v"+i,x.violation+" · "+x.count])])}
      ${field("Expected HTTP status","status","","type=number min=100 max=599 placeholder=100–599")}
      ${btn("preview","Preview changes","primary") + btn("queue","Add rule","link")}
    </div><div id="rules" hidden></div></section>
    <section class="card stack"><div class="line"><h2>Test catalogue</h2><span id="selected" class="sub"></span>
      <div class="right actions">${btn("clear","Clear filters & selection","link")+btn("remove","Remove cases","link bad")}</div></div>
    <div id="filters" class="grid filters">${field("Search","search","","type=search placeholder=Search…")}
    ${filter("method","Method",["GET","POST"])+filter("endpoint","Endpoint",f.endpoints)+filter("technique","Technique",f.techniques.map(t=>[t,names[t]]))}
    ${filter("violation","Violation",f.violations)+filter("field","Field",f.fields)}
    ${filter("state","Approval",[["eligible","Ready"],["unresolved","Requires review"],["approved","Approved"]])}
    ${filter("source","Expectation",["documented","unresolved","bulk","individual","human-confirmed"])}</div>
    <div id="cases" class="stack"></div></section></div>`);
  const filters=$("filters");
  function updateFilters(delay=0) {
    clearTimeout(searchTimer);
    if ($("filters")!==filters) return;
    if (working || delay) searchTimer=setTimeout(()=>updateFilters(),delay||50);
    else act(()=>list());
  }
  filters.onchange=e=>{if(e.target.id!=="search") updateFilters();};
  $("search").oninput=()=>updateFilters(220);
  await list();
}
function selectedLabel() {
  $("selected").textContent=selection.size?selection.size+" selected across pages · selection takes priority":"Actions use all filtered cases";
}
const collapsed = new Set();
async function list(offset=0) {
  const data=await call("view",{scope:scope(),offset,collapsed:[...collapsed]});
  selectedLabel();
  $("cases").innerHTML=`<details><summary>${data.total} matches · ${data.groups.length} operations</summary>
    ${data.groups.map(g=>btn("collapse",(g.collapsed?"Show ":"Hide ")+g.key+" · "+g.count,"link",g.key)).join("")}</details>`+
    table(["Pick","Method","Endpoint","Case","Technique","Expectation","State"],data.page.map(r=>[
      `<input type="checkbox" aria-label="Select ${esc(r.name)}" data-case="${r.id}" ${selection.has(r.id)?"checked":""}>`,verb(r.method),
      esc(r.endpoint),btn("inspect",r.name,"link",r.id),esc([...new Set(r.tags.map(t=>t.technique))].join(", ")),esc(r.source),
      tag(({eligible:"Ready",unresolved:"Requires review",approved:"Approved"})[r.state],r.state==="unresolved"?"warn":r.state==="approved"?"ok":"")]))+pager(data.visible,offset,"catalogue");
  $("cases").onchange=e=>{
    const id=e.target.dataset.case;
    if(!id) return;
    if(e.target.checked) selection.add(id); else selection.delete(id);
    $("suggest").value="filter";
    selectedLabel();
  };
}
actions.collapse=id=>{if(collapsed.has(id)) collapsed.delete(id);else collapsed.add(id);return list();};
actions.catalogue=id=>list(+id);
actions.clear=()=>{selection.clear();collapsed.clear();filterKeys.forEach(k=>$(k).value="");$("suggest").value="filter";return list();};
function rule() {
  const status=+value("status");
  if(!Number.isInteger(status)||status<100||status>599) throw Error("Enter an explicit HTTP status from 100 to 599.");
  const key=value("suggest"),n=+key.slice(1),s=review.suggestions;
  let filter={state:"unresolved"};
  if(key==="filter") filter=targetScope();
  if(key.startsWith("e")) {
    const [method,endpoint]=s.endpoints[n].key.split(" ");
    filter={...filter,method,endpoint};
  }
  if(key.startsWith("v")) filter.violation=s.violations[n].violation;
  return {scope:filter,status};
}
actions.queue=()=>{
  rules.push(rule());
  $("status").value="";
  $("rules").hidden=false;
  $("rules").innerHTML=rules.map(r=>tag(r.status+" · "+(r.scope.ids?r.scope.ids.length+" selected":Object.values(r.scope).join(" / ")||"All"))).join(" ")+btn("clearRules","Clear rules","link");
};
actions.clearRules=()=>{rules=[];$("rules").hidden=true;};
let proposed=[];
actions.preview=async()=>{
  proposed=value("status")||!rules.length?[...rules,rule()]:[...rules];
  exclusions.clear();
  await previewChange();
};
async function previewChange() {
  draft=await call("preview",{rules:proposed.map(r=>({...r,scope:{...r.scope,exclude:[...exclusions]}}))});
  const d=draft;
  dialog(d.conflicts?"Conflicting expectations":"Preview expectations",
    metrics([["Matched",d.matched],["Would change",d.count],["Protected",d.protected],["Conflicts",d.conflicts,"bad"],["Still unresolved",d.unresolved]])+
    `<p>${d.conflicts?"Incompatible status choices affect the same cases. Exclude those cases or cancel and revise the rules.":"Explicit HTTP choices · "+proposed.map(r=>r.status).join(", ")+" · "+exclusions.size+" excluded"}</p>
    <div id="affected" class="stack"></div><div class="dialog-actions actions">${btn("discard","Cancel") +btn("apply","Apply expectations","primary","",!!d.conflicts||!d.count)}</div>`);
  await actions.previewPage(0);
}
actions.previewPage=async offset=>{
  const data=await call("previewRows",{token:draft.token,offset:+offset});
  $("affected").innerHTML=table(["Case","Source",""],data.map(r=>[esc(r.name),esc(r.source),btn("exclude","Exclude","link",r.id)]))+pager(draft.conflicts||draft.count,+offset,"previewPage");
};
actions.exclude=id=>{exclusions.add(id);return previewChange();};
actions.discard=async()=>{await call("discard",{token:draft.token});draft=null;modal.close();};
actions.close=()=>draft?actions.discard():modal.close();
modal.addEventListener("cancel",e=>{e.preventDefault();act(actions.close);});
async function changed() {
  draft=null;
  await refresh();
  await openReview();
}
actions.apply=async()=>{await call("apply",{token:draft.token});await changed();};
actions.undo=async()=>{await call("undo");await changed();};
actions.remove=async()=>{
  const scope=targetScope(),{count}=await call("remove",{scope});
  if(count && confirm("Remove "+count+" cases from a new draft revision? Previous approvals remain available.")){
    await call("remove",{scope,confirm:count});await changed();
  }
};
actions.inspect=async id=>{
  editItem=await call("inspect",{id});
  const {test,requests}=editItem;
  dialog(test.name,`<p>${esc(test.generated?.rationale||"Manually authored")} · ${test.reviewRequired?"Review required":"Resolved"}</p>
    ${requests.map((r,i)=>`<details ${i===0?"open":""}><summary>${verb(r.method)} ${esc(r.path)}</summary>
    <h3>Assertions and sources</h3>${pre(test.chain[i].assertions)}<h3>Request</h3>${pre(r)}
    ${btn("editStep","Edit step","link",i)}</details>`).join("")}
    <details><summary>Generation rationale and variation</summary>${pre(test.generated)}</details>`);
};
actions.editStep=i=>{
  const r=editItem.requests[i];
  dialog("Edit case",`<p>Leave the status blank to keep expectations. Request changes need fresh review. Any new checks replace individual or bulk checks on this step.</p>
  ${field("Individual expected status","override","","type=number")}
  <details><summary>Request and other checks</summary>
  <label>Request JSON<textarea rows="9" id="editRequest">${json(r)}</textarea></label>
  <label>Additional checks (JSON array)<textarea id="editChecks">[]</textarea></label></details>
  ${btn("saveEdit","Save revision","primary",i)}`);
};
actions.saveEdit=async i=>{
  const r=parse("editRequest"),checks=parse("editChecks",[]);
  if(value("override")) checks.unshift({kind:"status",op:"eq",expected:+value("override")});
  await call("edit",{id:editItem.test.id,step:+i,checks:checks.length?checks:undefined,
    request:JSON.stringify(r)===JSON.stringify(editItem.requests[i])?undefined:r});
  await changed();
};
let approvalPlan;
actions.approval=async()=>{
  if(rules.length || value("status")) throw Error("Preview or clear your pending expectations before approval.");
  approvalScope=screen==="review"?targetScope():{};
  approvalPlan=await call("approval",{scope:approvalScope});
  const p=approvalPlan;
  page("approval",3,heading("Approve eligible tests",suite.name+" · Revision "+w.revision,btn("backReview","Back to review"))+
    `<div class="stack">${metrics([["Ready for approval",p.count],["Requires review",p.unresolved,"warn"],["Planned requests",p.requests]])}
    <div class="card stack"><h2>${esc(p.target)}</h2>
    <p>${p.unresolved?"Cases missing confirmed expectations or requiring further review are excluded. ":""}Approval pins this selection and its current expectations. No requests are sent.</p>
    <p>${p.post?"This selection contains POST requests. Execution needs separate permission.":"Read-only GET requests."}</p>
    <details><summary>Selection scope</summary>${pre(approvalScope)}</details>
    <div>${btn("approve","Approve "+p.count+" tests","primary","",!p.count)}</div></div></div>`);
};
actions.backReview=()=>openReview();
actions.approve=async()=>{const a=await call("approve",{scope:approvalScope,fingerprint:approvalPlan.fingerprint,confirm:approvalPlan.count});await actions.plan(a.id);};

let plan,groupFilter={},failedIds=new Set();
actions.plan=async id=>{
  approvalId=id;
  plan=await call("plan",{id});
  const p=plan,s=p.profile;
  page("plan",4,heading("Execute approved tests",p.name+" · Approved revision "+p.revision)+
    `<div class="stack">${metrics([["Approved tests",p.tests],["HTTP requests",p.count],["Profile",s?.profile||"Disabled"],
      ["Rate limit",s?s.rps+" / s":"—"],["Concurrency",s?.concurrency||"—"]])}
    <section class="card stack"><h2>${esc(p.target)}</h2>
    ${p.reason?`<p class="bad">${esc(p.reason)}</p>`:`<p>Allow about ${Math.ceil(p.count/s.rps)} seconds at the rate limit, plus response time. Timeout up to ${s.timeoutMs/1000}s per request. No retries or redirect following.</p>
      ${p.external?`<p class="warn">One external GET /store/order/1. No credentials or modifications.</p>`:select("Warehouse behaviour","mode",[["clean","Baseline · normal validation"],["defects","Synthetic defects · controlled demo"]])}
      ${box("allow","I authorise "+p.count+" requests to "+p.target)}
      ${p.post?box("post","Allow POST requests for this execution"):""}
      ${box("stop","Stop starting cases after the first non-pass")}
      <div>${btn("start","Run approved tests","primary")}</div>`}</section></div>`);
};
function permit(target,count,bulk,external) {
  if(!checked("allow") || ($("post")&&!checked("post"))) throw Error("Confirm the target and any POST permission before sending requests.");
  return {target,count,authorised:true,allowPost:checked("post"),allowBulk:bulk,allowPublic:external};
}
actions.start=async()=>{
  await call("start",{id:approvalId,permit:permit(plan.target,plan.count,plan.tests>1,plan.external),defects:value("mode")==="defects",stop:checked("stop")});
  await actions.live();
};
actions.live=async()=>{
  page("live",4,heading("Execution in progress","Completed tests retain their individual verdicts.",btn("cancel","Cancel execution","bad"))+
    `<section class="card stack"><h2 id="phase" aria-live="polite">Checking permissions…</h2><progress id="progress"></progress><div id="counts"></div></section>`);
  await tick();
};
async function tick() {
  const {state,terminal}=await call("progress");
  if(screen!=="live") return;
  if(!state) throw Error("No active run. Check history for completed runs. Interrupted work may have no saved evidence.");
  if(terminal?.runId) return actions.results(terminal.runId);
  if(terminal?.error) throw Error(terminal.error);
  const o=state.outcomes,done=state.total-state.pending-state.active;
  $("progress").max=state.total||1;
  $("progress").value=done;
  $("phase").textContent=state.phase+" · "+done+" of "+state.total+" complete";
  $("counts").innerHTML=metrics([["Passed",o.passed,"ok"],["Assertion failures",o["assertion-failed"],"bad"],["Errors",o["execution-error"]],["Outstanding",state.total-done],["Cancelled",o.cancelled]]);
  poll=setTimeout(()=>{if(screen==="live") tick().catch(showError);},450);
}
actions.cancel=async()=>{await call("cancel");$("phase").textContent="Cancelling…";};
actions.history=async offset=>{
  const data=await call("history",{offset:+offset||0});
  page("history",5,heading("Execution history","Each run opens its own approved revision.")+
    `<section class="card stack">${data.total?table(["Started","Run","Revision","Cases","Duration",""],data.items.map(r=>[
      date(r.startedAt),r.id.slice(0,8),r.revision,r.total,r.durationMs+" ms",btn("results","Open results","",r.id)])):"<p>No saved executions.</p>"}${pager(data.total,+offset||0,"history",20)}</section>`);
};
actions.results=async id=>{
  runId=id;groupFilter={};failedIds.clear();
  report=await call("summary",{run:id});
  if (suite?.id !== report.suiteId) w=suite=generated=undefined;
  approvalId=report.approvalId;
  const {dimensions:d,totals:t,generation:g,catalogue:c}=report;
  const operation=Object.entries(d.operation);
  const errorCount=d.verdict["execution-error"]?.planned||0;
  const cancelled=d.verdict.cancelled?.planned||0;
  const failures=Object.values(d.assertion||{}).reduce((n,x)=>n+x.failed,0);
  const duration=report.durationMs;
  page("results",5,heading("Execution results",date(report.startedAt)+" · Revision "+report.revision+" · Run "+id.slice(0,8),
    btn("export","Export JSON")+btn("history","History")+btn("repeat","Run again","primary"))+
    `<div class="stack">
    ${metrics([["Planned",t.approved],["Executed",t.executed],["Passed",t.passed,"ok"],["Failed tests",t.failed,"bad"],["Failed assertions",failures,"bad"],
      ["Errors",errorCount],["Cancelled",cancelled],["Unexecuted",t.unexecuted]])}
    <progress aria-label="Passed tests out of planned tests" max="${t.approved}" value="${t.passed}"></progress>
    <div class="line"><b>${(duration/1000).toFixed(2)} s · ${duration?(1000*report.steps.executed/duration).toFixed(1):"—"} requests/s</b>
      <p>${d.error?.suspended?.planned||0} suspended · ${d.verdict.blocked?.planned||0} blocked · ${d.verdict["safety-blocked"]?.planned||0} policy blocks · ${d.verdict.unverified?.planned||0} unverified · ${d.verdict.skipped?.planned||0} skipped</p></div>
    <div class="cols"><section class="card stack"><h2>Endpoint results</h2>
    ${table(["Operation","Sent","Passed","Failed","Unsent"],operation.map(([key,x])=>[
      btn("operation",key,"link",key),x.executed,tag(x.passed,"ok"),tag(x.failed,x.failed?"bad":""),x.unexecuted]))}</section>
    <section class="card stack"><h2>Coverage</h2>${g?table(["Input probes","Generated","Approved","Executed","Passed"],dimensions.map(k=>[k,...["generated","approved","executed","passed"].map(stage=>fraction(g[stage][k]))])):"<p>Manual tests have no generation denominator.</p>"}
    <p>${c.truncated?"Generation budget reached. ":""}${c.unsupported.length} unsupported operations. Probe coverage is limited to the modelled inputs.</p>
    <details><summary>Warnings and omissions</summary>${pre(c)}</details></section></div>
    <section class="card stack"><div class="line"><h2>Failure groups</h2>
    ${t.failed?btn("rerunAll","Review rerun of "+t.failed+" failures","right"):""}</div>
    <div class="line">${Object.entries(d.assertionIssue||{}).map(([category,x])=>tag(category+" · "+x.planned,"bad")).join("")}</div>
    <p>Cases with similar evidence are grouped together. A shared cause has not been established.</p>
    <div id="groups" class="stack"></div></section>
    <section class="card stack" id="records"><div class="line"><h2>Individual results</h2>${btn("resetRows","All results","link")+btn("rerunSelected","Rerun selected failures","right")}</div>
    <div id="resultFilters" class="grid filters">${field("Search results","query")+filter("verdict","Verdict",Object.keys(d.verdict))+
      filter("criterion","Technique",Object.keys(d.technique||{}))+filter("response","Status",Object.keys(d.observed||{}))}</div>
    <div id="results" class="stack"></div></section></div>`);
  await actions.groupPage(0);
  await actions.rowPage(0);
  $("resultFilters").onchange=()=>act(()=>actions.rowPage(0));
};
actions.repeat=()=>actions.plan(report.approvalId);
actions.groupPage=async n=>{
  const d=await call("groups",{run:runId,offset:+n});
  $("groups").innerHTML=d.total?table(["Operation","Category","Observed","Fields","Cases",""],d.items.map(x=>[
    esc(x.operation),esc(x.category+" · "+(x.assertion||x.reason)),esc(x.status||"—"),esc(x.fields.join(", ")||"—"),x.count,
    btn("members","View cases","",x.id)]))+pager(d.total,+n,"groupPage",20):"<p>No grouped failures or execution issues.</p>";
};
actions.rowPage=async n=>{
  const filter={...groupFilter,search:value("query")||undefined,technique:value("criterion")||undefined,observed:+value("response")||undefined,verdict:value("verdict")||undefined};
  const d=await call("rows",{run:runId,filter,offset:+n});
  $("results").innerHTML=(groupFilter.group?tag("Selected failure group"):groupFilter.operation?tag(groupFilter.operation):"")+
    table(["Pick","Case","Operation","Expected","Observed","Verdict","Time",""],d.items.map(r=>[
      r.verdict==="assertion-failed"?`<input type="checkbox" aria-label="Choose failure" data-result="${r.testId}" ${failedIds.has(r.testId)?"checked":""}>`:"",
      esc(r.name),esc(r.operations.join(" → ")),esc(r.expected.join(", ")),esc(r.observed.join(", ")),tag(r.verdict,r.verdict==="passed"?"ok":"bad"),r.durationMs+" ms",
      btn("evidence","Inspect","",r.testId)]))+pager(d.total,+n,"rowPage");
  $("results").onchange=e=>{const id=e.target.dataset.result;if(e.target.checked) failedIds.add(id);else failedIds.delete(id);};
};
async function focusRows(filter) {
  groupFilter=filter;failedIds.clear();
  for(const id of ["query","criterion","response","verdict"]) $(id).value="";
  await actions.rowPage(0);$("records").scrollIntoView();
}
actions.members=id=>focusRows({group:id});
actions.operation=id=>focusRows({operation:id});
actions.resetRows=()=>focusRows({});
actions.evidence=async id=>{
  const detail=await call("detail",{run:runId,id});
  const {result,steps,generated}=detail;
  dialog("Test evidence",`<div class="line">${tag(result.outcome,result.outcome==="passed"?"ok":"bad")}<code>${id}</code></div>
    <p>${esc(generated?.rationale||"Explicit manual check")}</p>
    ${steps.map((s,i)=>{
      const e=result.steps[i];
      return `<section class="card stack"><h2>${verb(s.request.method)} ${esc(s.request.path)} · ${s.blocked?"Blocked":s.dispatched?"Dispatched":"Not sent"}</h2>
      <p>HTTP ${e?.statusCode??"—"} · ${e?.durationMs??0} ms · ${esc(e?.error)}</p>
      ${table(["Check","Source","Expected","Observed","Outcome"],s.assertions.map(a=>{
        const c=e?.assertions.find(c=>c.assertionId===a.id);
        return [esc(a.kind),esc(a.decision?.kind||a.origin),esc(c?.expected),esc(c?.actual),esc(c?.outcome||"Unevaluated")];
      }))}
      <details><summary>Approved request</summary>${pre(s.request)}</details>
      <details><summary>Redacted response</summary>${pre(e?.response)}</details></section>`;
    }).join("")}
    <details><summary>Generation, decisions and timing</summary>${pre({generated,rules:detail.rules,revision:detail.revision,steps,audit:detail.audit})}</details>`);
};
async function rerun(all) {
  const count=all?report.totals.failed:failedIds.size;
  if(!count) throw Error("Choose an assertion failure first.");
  if(!confirm("Approve "+count+" failed tests from revision "+report.revision+" for a separate run?")) return;
  const a=await call("rerun",{run:runId,all,ids:[...failedIds]});
  await actions.plan(a.id);
}
actions.rerunSelected=()=>rerun(false);
actions.rerunAll=()=>rerun(true);
actions.export=async()=>{
  const {json}=await call("export",{run:runId});
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob([json],{type:"application/json"}));
  link.download="api-results-"+runId+".json";
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};

let requestItem,proposals=[];
actions.builder=async()=>{
  page("builder",1,heading("Request builder",w.base,btn("open","Back to API","",w.id))+
    `<div class="cols"><section class="card stack">
    ${select("Start from","template",[["","New request"],...w.requests.map(r=>["r"+r.id,r.name]),...(w.spec?.catalogue?.operations||[]).filter(o=>o.selected).map(o=>["o"+o.key,o.key])])}
    <div id="request" class="stack"></div></section><section class="card stack"><h2>Response and verification</h2>
    <div id="response" class="stack"><p>Save a request to define checks or authorise one observation.</p></div></section></div>`);
  $("template").onchange=()=>act(async()=>{
    const x=value("template");
    requestForm(!x?undefined:x[0]==="r"?await call("request",{id:x.slice(1)}):await call("template",{operation:x.slice(1)}),x[0]==="r");
  });
  requestForm();
};
function requestForm(r={name:"New request",method:"GET",path:"/",parameters:[]},saved=false) {
  requestItem=r;
  $("request").innerHTML=field("Name","requestName",r.name)+`<div class="grid">${select("Method","requestMethod",["GET","POST"],r.method)+field("Path","path",r.path)}</div>
    <label>Parameters and headers · JSON array<textarea id="params" rows="5">${json(r.parameters)}</textarea></label>
    <small>Example · [{"in":"query","name":"limit","value":1}]</small>
    <label>Body<textarea id="body" rows="6">${esc(r.malformedJson??JSON.stringify(r.body,null,2)??"")}</textarea></label>
    ${box("malformed","Send as intentionally malformed JSON",!!r.malformedJson)}
    ${w.basic?box("basic","Use the local synthetic Basic reference",!!r.auth):"<small>Basic references require a configured local fixture. Never enter secrets into requests.</small>"}
    ${btn("saveRequest","Save request","primary")}`;
  $("response").innerHTML=saved?observationForm():"<p>Save the request before observing or creating a test.</p>";
  $("request").oninput=()=>{$("response").innerHTML="<p>Save the changed request first.</p>";};
}
function observationForm() {
  const external=w.base.startsWith("https://");
  const warning=external?"<p class=warn>"+(library.publicEnabled?"Only one external GET /store/order/1 on Petstore v3 is eligible. No credentials, POST or redirects.":"External operation execution is disabled.")+"</p>":"";
  return warning+box("allow","Authorise one request to "+w.base)+(requestItem.method==="POST"?box("post","Allow POST for this observation"):"")+
    btn("observe","Send once")+`<div id="observed"></div><hr><h2>Explicit checks</h2>
    ${field("Expected status","expected","","type=number")}
    <label>Other checks · JSON array<textarea rows="5" id="checks">[]</textarea></label>
    <details><summary>Assertion examples</summary>${pre([{kind:"body",pointer:"/id",op:"eq",expected:1},{kind:"exists",pointer:"/id",expected:true},
      {kind:"header",name:"content-type",op:"contains",expected:"json"},{kind:"response-time",maximumMs:1000}])}</details>
    ${requestItem.method==="POST"&&!requestItem.auth?`<details><summary>Verify with a saved GET</summary>
    <div class="stack"><p>One additional request per test. Save a GET with a path parameter first.</p>
    ${select("Follow-up request","follow",[["","No follow-up"],...w.requests.filter(r=>r.method==="GET").map(r=>[r.id,r.name])])}
    <div class="grid">${field("Capture pointer","pointer","/id")+select("Captured type","captureType",["number","string","boolean"])+field("GET path parameter","parameter","id")+field("Expected GET status","getStatus","","type=number")}</div></div></details>`:""}
    ${btn("createTest","Create test","primary")}`;
}
actions.saveRequest=async()=>{
  const method=value("requestMethod"),path=value("path");
  const request={name:value("requestName"),method,path,parameters:parse("params",[]),
    operation:requestItem.operation?.key===method+" "+path?requestItem.operation:undefined,
    body:checked("malformed")?undefined:parse("body"),malformedJson:checked("malformed")?value("body"):undefined};
  const saved=await call("saveRequest",{request,basic:checked("basic")});
  w.revision=saved.revision;
  requestForm(await call("request",{id:saved.id}),true);
};
actions.observe=async()=>{
  const r=await call("observe",{id:requestItem.id,permit:permit(w.base,1,false,w.base.startsWith("https://"))});
  proposals=r.suggestions.filter(x=>x.check);
  $("observed").innerHTML=`<p>HTTP ${r.status} · ${r.durationMs} ms · ${r.responseBytes} bytes</p>${pre(r.response)}
  ${r.suggestions.filter(x=>x.followUp).map(x=>`<p>Suggested follow-up · ${esc(x.followUp)} using ${esc(x.capturePointer)}. No extra request has been sent.</p>`).join("")}
  <h3>Select a suggestion to add it</h3>${proposals.map((p,i)=>btn("suggestion",p.origin+" · "+p.check.kind+" "+(p.check.pointer??p.check.expected??""),"link",i)).join("")}`;
};
actions.suggestion=i=>{$("checks").value=JSON.stringify([...parse("checks",[]),proposals[i].check],null,2);};
actions.createTest=async()=>{
  const checks=parse("checks",[]);
  if(value("expected")) checks.unshift({kind:"status",op:"eq",expected:+value("expected")});
  const follow=value("follow")?{requestId:value("follow"),pointer:value("pointer"),parameter:value("parameter"),type:value("captureType"),status:+value("getStatus")}:undefined;
  const x=await call("createTest",{id:requestItem.id,checks,follow});
  await refresh();await actions.suite(x.id);
};
act(async()=>{
  const last=JSON.parse(sessionStorage.getItem("api-screen")||"null");
  if(!last||last.name==="home") return actions.home();
  library=await call("home");
  try {
    if(last.api) {await refresh(last.api);suite=w.suites.find(s=>s.id===last.suite);}
    if(last.name==="results") return await actions.results(last.runId);
    if(last.name==="plan") return await actions.plan(last.approvalId);
    if(last.name==="live") return await actions.live();
    if(last.name==="history") return await actions.history(0);
    if(suite) return await openReview();
    if(w) return await actions.open(w.id);
  } catch(e) {await actions.home();showError(e);return;}
  await actions.home();
});
