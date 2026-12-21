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

function bodyForm(prefix) {
  return `<details class="bodyForm"><summary>Optional body check</summary><div class="grid">${select("Assertion",prefix+"kind",[
    ["","No additional body check"],["empty","Empty HTTP body"],["text","Exact text"],["contains","Contains text"],
    ["exists","JSON field exists"],["absent","JSON field absent"],["string","JSON string"],["number","JSON number"],
    ["boolean","JSON boolean"],["null","JSON null"]])}
    ${field("JSON pointer",prefix+"pointer","","placeholder=/id")+field("Value",prefix+"value")}
    </div><small>Text checks use the decoded string. Empty checks require a missing response body. JSON paths start with /.</small></details>`;
}
function bodyChecks(prefix) {
  const kind=value(prefix+"kind"),pointer=value(prefix+"pointer"),raw=$(prefix+"value").value;
  if(!kind) return [];
  if(kind==="empty") return [{kind:"exists",pointer:"",expected:false}];
  const text=kind==="text"||kind==="contains";
  if(!text && !pointer.startsWith("/")) throw Error("Enter a JSON pointer such as /id.");
  if(kind==="exists"||kind==="absent") return [{kind:"exists",pointer,expected:kind==="exists"}];
  if(kind==="boolean" && !["true","false"].includes(raw)) throw Error("Enter true or false.");
  if(kind==="number" && (!raw.trim()||!Number.isFinite(+raw))) throw Error("Enter a finite number.");
  if(kind==="contains"&&!raw) throw Error("Enter the expected text.");
  const expected=kind==="null"?null:kind==="number"?+raw:kind==="boolean"?raw==="true":raw;
  return [{kind:"body",pointer:text?"":pointer,op:kind==="contains"?"contains":"eq",expected}];
}
function describeCheck(c) {
  if(c.kind==="exists"&&!c.pointer&&!c.expected) return "Empty response";
  if(c.kind==="status-set") return "HTTP "+c.selectors.join(" or ");
  if(c.kind==="schema" && c.byStatus) return "Schema for returned status · "+c.byStatus;
  if(c.kind==="documented-status") return "HTTP "+c.responseCode;
  return [c.kind==="status"?"HTTP":c.kind,c.pointer,c.name,c.op,JSON.stringify(c.expected),c.responseCode,
    c.maximumMs&&c.maximumMs+" ms",c.min!==undefined?c.min+"–"+c.max:""].filter(Boolean).join(" ");
}
function caseSummary({test,requests}) {
  return requests.map((r,i)=>{
    const checks=test.chain[i].assertions;
    const params=r.parameters.map(p=>p.name+" = "+JSON.stringify(p.value)).join(" · ");
    return `<div class="case-summary"><strong>${verb(r.method)} ${esc(r.path)}</strong> · ${esc(test.name)}
      <p>${esc(test.generated?.rationale||"Manually authored request")}</p>
      <p>${esc(params)} ${esc(r.malformedJson??JSON.stringify(r.body))}</p>
      ${checks.map(a=>tag(describeCheck(a.check)+" · "+(a.decision?.kind||a.origin)+(a.suggestedFrom?" from "+a.suggestedFrom:""))).join(" ")}
      ${checks.some(a=>"pointer" in a.check)?"":tag("No body assertion")}</div>`;
  }).join("");
}
function notice(row) {
  const n=row.notices;
  const o=row.observation;
  return `<div class="callout ${row.high?"bad":""}"><strong>${esc(row.operation)} · ${esc(row.scenario)} · Spec revision ${row.revision??"—"}</strong>
    ${(row.guidance??[]).map(x=>`<p>${esc(x)}</p>`).join("")}
    ${(row.reasons??[]).map(x=>`<p class="warn">${esc(x)}</p>`).join("")}
    <p>Documented alternatives ${esc(row.codes.join(", ")||"unknown")} · Chosen ${esc(row.authored??(row.selectors?.join(" or ")||"—"))} · Observed ${row.observed??"—"} · Run ${row.execution??"—"}</p>
    <p>Conventional suggestions ${esc(row.suggestions.join(" / ")||"insufficient evidence")}</p>
    ${n.map(x=>`<p><strong>${x.level==="High"?"⚠ High · contract deviation":x.level}</strong> · ${esc(x.source)} ${esc(x.value)} · ${esc(x.reason)}</p>`).join("")}
    ${o?`<small>Observation ${esc(o.at)} · ${o.durationMs} ms · ${o.bytes} bytes · audit ${esc(o.auditId)}</small>`:""}</div>`;
}
function deviations(d,ack=false) {
  if(!d?.rows.length) return "";
  return `<section class="callout ${d.high?"bad":""}"><strong>${d.high?"⚠ High · significant deviation · "+d.high+" cases":""} ${d.low?"Low · "+d.low+" cases":""} ${d.medium?"Medium · "+d.medium+" cases":""}</strong>
    ${ack?" · Known deviations acknowledged at approval":""}
    <details><summary>Compare expectations and outcomes</summary>${d.rows.map(r=>`<details><summary>${esc(r.warning)} · ${esc(r.operation)} · ${esc(r.id)}</summary>${notice(r)}</details>`).join("")}</details></section>`;
}
function breakdown(b) {
  if(!b) return "";
  const counts=items=>items.map(x=>esc(x.label)+" × "+x.count).join(" · ");
  return `<div><b>${counts(b.operations)}</b><p>Sources · ${counts(b.sources)}<br>Techniques · ${counts(b.techniques)||"Manual"}</p>
    ${b.reasons.length?`<p class="warn">${counts(b.reasons)}</p>`:""}
    <details><summary>Representative requests and checks</summary>${b.samples.map(caseSummary).join("")}</details></div>`;
}
const scenarioSelect=()=>select("Scenario","scenario",[["unknown","Unspecified"],["valid","Valid input"],["creation","Create"],["processing","Process"],["invalid","Invalid field"],["missing","Missing resource"],["conflict","Conflict"]]);
let dirty=false,modalDirty=false,observedId,offsetNow=0;
const pending=()=>dirty||modalDirty||!!draft||!!rules.length;
let proposedName="";
const unsaved=()=>w && w.saved?.revision!==w.revision;
window.addEventListener("beforeunload",e=>{if(pending()||unsaved()||value("newName")){e.preventDefault();e.returnValue="";}});
document.addEventListener("input",e=>{
  if(e.target.closest("#newName,#named,#template,#allow,#post,#scenario,#mode,#stop,#compatible")) return;
  if(modal.contains(e.target)) modalDirty=true;
  else if(!e.target.closest("#filters,#resultFilters,#cases,#results") && e.target.id!=="appearance" &&
    (["builder","open","home"].includes(screen)||e.target.closest(".bodyForm")||e.target.id==="status")) dirty=true;
});
function clearConsent() {
  for(const key of ["allow","post"]) if($(key)) $(key).checked=false;
}
window.addEventListener("pageshow",e=>{
  clearConsent();$("appearance").value=localStorage.getItem("testlattice-appearance")||"dark";theme();
  if(e.persisted) {clearTimeout(poll);act(actions.home);}
});

let library,w,suite,approvalId,runId,screen,report,review,generated;
let working=false,poll,historyPending=false;
const names = {happy:"Standard happy path",negative:"Standard negative","happy-variance":"Increased happy variance",
  "negative-variance":"Increased negative variance",boundary:"Boundary cases",status:"Status checks","focused-negative":"Focused negative"};
const theme = () => {
  const preference = $("appearance").value;
  document.documentElement.dataset.theme = preference==="system" ? matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light" : preference;
  $("api-content").dataset.theme=document.documentElement.dataset.theme;
  localStorage.setItem("testlattice-appearance",preference);
};
$("appearance").value = localStorage.getItem("testlattice-appearance") || "dark";
$("appearance").onchange = theme;
theme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change",theme);
const WELCOME_KEY = "ai-ui-testing-execution-explainer-v1";
try { $("welcome-note").hidden = localStorage.getItem(WELCOME_KEY) === "seen"; }
catch { $("welcome-note").hidden = false; }
$("welcome-dismiss").addEventListener("click", () => {
  $("welcome-note").hidden = true;
  try { localStorage.setItem(WELCOME_KEY, "seen"); } catch {}
});
const navigationToggle = $("navigation-toggle");
navigationToggle.addEventListener("click", () => {
  const navigation = $("main-navigation");
  navigation.hidden = !navigation.hidden;
  navigationToggle.setAttribute("aria-expanded", String(!navigation.hidden));
});
$("help-open").addEventListener("click", () => $("help-dialog").showModal());
$("help-close").addEventListener("click", () => $("help-dialog").close());
$("help-dialog").addEventListener("click", (event) => {
  if (event.target === $("help-dialog")) $("help-dialog").close();
});
$("main-navigation").addEventListener("click",event=>{
  const view=event.target.closest("button[data-view]")?.dataset.view;
  if(view) location.assign("/?module="+encodeURIComponent(view));
});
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
  working=true;document.body.setAttribute("aria-busy","true");
  $("notice").hidden=true;
  if ($("error")) $("error").hidden=true;
  const timer=setTimeout(()=>{ if(historyPending) return; $("busy").textContent=label; $("busy").hidden=false; },90);
  try { await fn(); } catch(e) { showError(e); }
  finally {
    clearTimeout(timer); $("busy").hidden=true; working=false;document.body.removeAttribute("aria-busy");
    // Workbench requests are serialized. Drain just one History intent after a results read.
    if(historyPending) {
      historyPending=false;
      if(screen==="results") await act(()=>actions.history());
    }
  }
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
  if(action==="stage" && b.dataset.id==="2" && (screen==="approval" || screen==="plan" && catalogue?.suite===suite?.id)) {act(actions.backReview);return;}
  if(action==="stopObservation"){void call("cancelObservation").catch(showError);return;}
  if (working && action!=="history") return;
  if((action==="home" || (action==="stage" && b.dataset.id==="0")) && unsaved() && !pending() &&
      !confirm("Leave without saving this suite? The working revision remains available under Recovery drafts.")) return;
  if(screen==="home" && value("newName") && ["open","openNamed","history","home","stage","live"].includes(action) &&
    !dirty && !confirm("Discard this unsaved suite name?")) return;
  if(["openNamed","suiteHistory","home","stage","open","history","suite","live","builder","plan","results","manual","warehouse","items"].includes(action) && pending()) {
    if(!confirm("Discard unsaved inputs and leave this view?")) return;
    dirty=modalDirty=false;rules=[];draft=null;
  }
  if(action==="history" && screen==="results" && working) {
    historyPending=true;
    $("busy").textContent="Opening history…"; $("busy").hidden=false;
    return;
  }
  act(()=>actions[action](b.dataset.id,b),({generate:"Generating tests and measuring coverage…",apply:"Saving new revision…",approve:"Pinning approved tests…"})[action]);
});
const stages=["Import","Generate","Review","Approve","Execute","Results"];
function page(name,stage,html) {
  clearTimeout(poll);
  modal.close();modal.replaceChildren();
  dirty=modalDirty=false;rules=[];draft=null;
  screen=name;
  $("returnRun").hidden=name==="live" || !library?.running && !library?.latest && !library?.unpublished;
  $("returnRun").textContent=library?.running?"Active execution":library?.unpublished?"Last attempt":"Latest results";
  $("steps").innerHTML=stages.map((s,i)=>`<button data-do="stage" data-id="${i}" ${stage===i?'aria-current="step"':""}
    ${[false,!w,!suite,!suite,!approvalId,!runId][i]?"disabled":""}><span>${i+1}</span>${s}</button>`).join("");
  main.innerHTML=(w && ["open","review","builder"].includes(name)?`<div class="line card" id="suiteBar">
    ${btn("home","‹ Suites","link")}<strong id="suiteTitle"></strong><span id="suiteState" role="status"></span>
    <div class="actions right">${btn("suiteHistory","Suite history")+btn("saveSuite","Save Suite","primary")}<span id="manageSuite"></span></div></div>`:"")+html;
  suiteState();
  main.focus({preventScroll:true});
  scrollTo(0,0);
}
actions.stage=i=>[actions.home,()=>actions.open(w.id),()=>openReview(),actions.approval,()=>actions.plan(approvalId),()=>actions.results(runId)][i]();
async function refresh(id=w.id,pin={}) {
  const old = suite?.id;
  if(w && w.id!==id) {selection.clear();catalogue=approvalScope=undefined;}
  w=await call("workspace",{api:id,...pin});
  suite=w.suites.find(s=>s.id===old);
}
function publicScope(base) {
  const example=library.examples.find(e=>e.base===base);
  if(!example) return "<p class=warn>Design only. External requests are disabled.</p>";
  return `<p class="warn">${example.enabled?"External example enabled. Confirm each send.":"External execution disabled."}
    ${esc(example.scope)} One at a time, at most one per second. No credentials or extra headers.</p>
    ${example.body?`<code>${esc(JSON.stringify(example.body))}</code>`:""}`;
}
function exampleHelp() {
  const link=(url,text)=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`;
  return `<details id="examples"><summary>Example APIs and import help</summary>
    <div class="stack"><p>External links open in a new tab. Importing a contract grants no permission to send test requests.</p>
    <p><strong>File</strong> · Find the snapshot in your checkout under <code>examples/api-specifications/public/</code> or open a current JSON link below and save it unchanged.
    Choose <strong>Specification file</strong>, set <strong>Override base URL</strong> to the listed base and select <strong>Import specification</strong>.</p>
    <p><strong>Online</strong> · Check <strong>Import from an authorised HTTPS URL</strong>, choose an approved API from the Specification URL dropdown and import. This fetches one current document. A saved snapshot can differ.</p>
    ${library.examples.map(e=>`<div class="stack"><h3>${esc(e.name)}</h3>
      <div class="line">${link(e.site,"Official project")} ${link(e.ui,e.name==="DummyJSON"?"API docs":"Swagger UI")} ${link(e.document,e.document.endsWith(".js")?"Embedded OpenAPI · use URL import":"Current JSON")}</div>
      <small>${e.snapshot?"Local snapshot · examples/api-specifications/public/"+esc(e.snapshot):"Download only · no bundled copy"}</small>
      <span>Base · ${esc(e.base)}</span>${publicScope(e.base)}</div>`).join("")}</div></details>`;
}
actions.capabilities=(_,button)=>{
  dialog("About API Testing",`<h3>Current capabilities</h3>
    <p>Generate deterministic tests from compatible Swagger or OpenAPI documents. Without a specification, register an API and author GET and POST requests manually.
    Review deterministic suggestions, confirm expectations, approve eligible tests and inspect coverage and execution evidence.</p>
    <h3>Current limitations</h3>
    <p>Automated discovery and generation without a specification are unavailable. Some constraints and application behaviours need manual checks.
    Only authorised local fixtures and specific public operations can run. Public examples require explicit consent, including separate POST permission.
    Fake REST API allows up to 20 requests per execution. Petstore allows one read. Other examples allow one GET or separately authorised POST. Public requests run one at a time, at most once per second.</p>
    <div>${btn("examples","Example APIs and import help","link")} · <a href="https://github.com/leonard01/testlattice/blob/release/v0.5.0/docs/api-workspace.md" target="_blank" rel="noopener noreferrer">API guide ↗</a></div>
    <h3>Planned enhancements · unavailable in this preview</h3>
    <p>First priority is discovery and generation without Swagger. Ideas include HAR and Postman imports, opt-in browser traffic discovery, framework-aware source scanning, reconciliation across catalogues and reverse-engineered provisional OpenAPI documents.</p>
    <p>Other proposals include adaptive percentage and standard deviation sampling, domain-specific profiles, community-contributed testing methods and integrated UI, API and database testing.</p>
    <p><a href="https://github.com/leonard01/testlattice/blob/release/v0.5.0/ROADMAP.md" target="_blank" rel="noopener noreferrer">Public roadmap ↗</a> ·
    <a href="https://github.com/leonard01/testlattice/issues/new" target="_blank" rel="noopener noreferrer">Contribute an idea ↗</a></p>`);
  modal.addEventListener("close",()=>button.focus({preventScroll:true}),{once:true});
};
actions.examples=()=>{
  modal.close();
  $("examples").open=true;
  $("examples").querySelector("summary").focus();
};
function suiteState(){
  if(!$("suiteBar")) return;
  $("suiteTitle").textContent=w.saved?.name||proposedName||"Untitled suite";
  $("suiteState").innerHTML=tag(unsaved()||pending()?"Unsaved changes":"Saved · revision "+w.revision,unsaved()||pending()?"warn":"ok");
  $("manageSuite").innerHTML=w.saved?btn("renameSuite","Rename","link")+btn("deleteSuite","Delete","link bad"):"";
}
document.addEventListener("input",()=>{if($("suiteState") && pending()) $("suiteState").innerHTML=tag("Unsaved changes","warn");});
actions.newSuite=()=>{
  $("creation").hidden=false;$("newName").focus();
};
actions.openNamed=async()=>{
  const entry=library.entries.find(x=>x.id===value("named"));
  if(!entry?.saved) throw Error("Select a saved suite.");
  if(entry.revision!==entry.saved.revision) {
    if(!confirm("Open saved revision "+entry.saved.revision+" as a new working revision? This supersedes recovery draft "+entry.revision+
      ". Earlier records remain on disk. Cancel to resume the recovery draft instead.")) return;
    await call("nameSuite",{api:entry.id,mode:"restore",sequence:entry.saved.sequence,revision:entry.revision});
  }
  await actions.open(entry.id,{openSequence:entry.saved.sequence,expectedRevision:entry.revision+(entry.revision===entry.saved.revision?0:1)});
};
const changeName=async(mode,name)=>{
  w.saved=await call("nameSuite",{mode,name,sequence:w.saved?.sequence??0});
  proposedName="";suiteState();
};
actions.saveSuite=async()=>{
  if(screen==="open" && dirty) await settings("configure");
  if(pending()) throw Error("Finish or discard pending edits before saving this suite.");
  if(w.saved || proposedName) return changeName("save",proposedName);
  dialog("Save Suite",field("Suite name","suiteName",w.name,"maxlength=160")+btn("confirmName","Save Suite","primary","save"));
};
actions.renameSuite=()=>dialog("Rename Suite",field("Suite name","suiteName",w.saved.name,"maxlength=160")+btn("confirmName","Rename","primary","rename"));
actions.confirmName=async mode=>{
  await changeName(mode,value("suiteName"));
  modalDirty=false;modal.close();suiteState();
};
actions.deleteSuite=async()=>{
  if(!confirm("Delete “"+w.saved.name+"” from Saved Suites and discard pending edits? Historical runs and approvals will be retained.")) return;
  await changeName("delete");await actions.home();
};
actions.home=async()=>{
  library=await call("home");
  w=suite=runId=approvalId=generated=report=review=editItem=observedId=approvalScope=approvalPlan=undefined;
  selection.clear();collapsed.clear();proposedName="";clearTimeout(searchTimer);
  const named=library.entries.filter(x=>x.saved).sort((a,b)=>a.saved.name.localeCompare(b.saved.name));
  const recovery=library.entries.filter(x=>x.revision!==x.saved?.revision);
  page("home",0,`<div class="line title"><div><h1>API workspace</h1><p>API Testing is an experimental POC. Automated test generation currently requires Swagger/OpenAPI. ${btn("capabilities","Read more","info-link")}</p></div><div class="right">${btn("manual","Register API")}</div></div>`+
    `<section id="suitePicker" class="card stack"><div class="line">
    ${btn("newSuite","+ New Suite","primary")}
    ${select("Saved Suites","named",[["","Select a suite…"],...named.map(x=>[x.id,x.saved.name+" · r"+x.saved.revision])])}
    ${btn("openNamed","Open Suite","","",true)}
    <div class="right">${btn("history","Execution history")}</div></div>
    <div id="creation" hidden>${field("New suite name","newName","","maxlength=160")}Choose a source below or register an API. Use Save Suite to keep this revision.</div>
    </section><div class="cols"><section class="card stack"><h2>Import a specification</h2><p>Swagger 2.0 or OpenAPI 3.0 · JSON or YAML · up to 1 MiB</p>
    ${exampleHelp()}
    <div class="line">${box("byUrl","Import from an authorised HTTPS URL")}</div>
    <label id="upload">Specification file<input type="file" accept=".json,.yaml,.yml" id="uploadFile"></label>
    <div id="remote" hidden>${select("Specification URL","url",[
      ["","Choose an approved API…"],
      ...library.documents.map(url=>{
        const name=library.examples.find(e=>e.document===url)?.name ??
          (url==="https://petstore.swagger.io/v2/swagger.json"?"Swagger Petstore v2 (import only)":"Approved document");
        return [url,name+" — "+url];
      })
    ])}
    <p>Only listed example document URLs are enabled. One document request.</p></div>
    <details><summary>Override base URL</summary>${field("Base URL","base")}</details>
    <div>${btn("upload","Import specification","primary")}</div></section>
    <section class="card stack">${tag("Controlled demo","ok")}<h2>Warehouse API</h2>
    <p>Explore inventory, shipments and reservations with six operations. Runs stay on this machine.</p>
    <div>${btn("warehouse","Import warehouse demo","primary")}</div>
    <small>Stateless synthetic data. No credentials needed.</small>
    <h3>Item verification</h3><p>Save a GET and verify a POST with its captured ID. One local record, reset when the review server restarts.</p>
    <div>${btn("items","Import item demo")}</div></section></div>
    ${heading("Recovery drafts","Existing API work and newer revisions. Open a draft and choose Save Suite to keep it.")}
    <section class="card">${recovery.length?table(["API","Base URL","Operations","Suites","Revision",""],recovery.map(x=>[
      esc(x.saved?.name||x.name),esc(x.base),x.operations,x.suites,x.revision,btn("open","Open","",x.id)])):"<p>Imported APIs and registered targets will appear here.</p>"}</section>`);
  $("named").value="";
  $("named").onchange=()=>main.querySelector('[data-do="openNamed"]').disabled=!value("named");
  $("byUrl").onchange=()=>{$("upload").hidden=checked("byUrl");$("remote").hidden=!checked("byUrl");};
};
actions.manual=()=>dialog("Register API",field("API name","apiName")+field("Base URL","manualBase")+btn("register","Save API","primary"));
async function ingest(data) {
  proposedName=value("newName");
  if(!$("creation").hidden && !proposedName) throw Error("Enter a name for the new suite.");
  if(proposedName && library.entries.some(x=>x.saved?.name.toLowerCase()===proposedName.toLowerCase())) throw Error("Choose an unused suite name.");
  const {id}=await call("import",data);
  await actions.open(id);
}
actions.register=()=>ingest({method:"manual",name:value("apiName"),base:value("manualBase")});
actions.items=()=>ingest({method:"items"});
actions.warehouse=()=>ingest({method:"warehouse"});
actions.upload=async()=>{
  if (checked("byUrl")) {
    if(!value("url")) throw Error("Choose an approved API under Specification URL.");
    return ingest({method:"url",url:value("url"),base:value("base")});
  }
  const file=$("uploadFile").files[0];
  if (!file || file.size>1048576) throw Error("Choose a specification file up to 1 MiB.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  let text="";
  for(let i=0;i<bytes.length;i+=8192) text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return ingest({method:"file",name:file.name,data:btoa(text),base:value("base")});
};
function generationForm(c) {
  return `<div class="card stack"><h2>Generate tests</h2><section id="policySummary" class="callout"></section>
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
  $("configuration").innerHTML=generationForm(c);policySummary();
  const toggle=()=>library.techniques.forEach(k=>$("pick-"+k).disabled=checked("complete"));
  $("complete").onchange=toggle;
  toggle();
  if ($("saved")) $("saved").onchange=()=>configureForm(w.configurations.find(x=>x.id===value("saved")));
}
actions.open=async (id,pin)=>{
  await refresh(id,pin?.openSequence?pin:{});
  suite=approvalId=runId=generated=undefined;
  const c=w.spec?.catalogue;
  page("open",1,heading(w.name,c?c.title+" · "+c.version+" · "+w.spec.dialect+" · Revision "+w.revision:w.base,
    btn("builder","Request builder")+(w.suites.length?btn("suite","Review latest suite","primary",w.suites.at(-1).id):""))+
    `<div class="stack">${w.suites.length||w.approvals.length?`<section class="card stack"><div class="line">
    <h2>Test sets</h2>${w.suites.map(s=>btn("suite",s.name+" · "+s.count+(s.policy?" · "+policyLabel(s.policy)+(s.overrides?" · "+s.overrides+" overrides":""):""),"",s.id)).join("")}</div>
    ${w.approvals.length?`<details><summary>Approved selections (${w.approvals.length})</summary>
    ${w.approvals.map(a=>btn("plan","Revision "+a.revision+" · "+a.count+" approved · "+date(a.at),"link",a.id)).join("")}</details>`:""}</section>`:""}
    ${c?`<div class="cols"><div class="card stack">
    <details id="provenance"><summary>${w.spec.source.kind==="url"?"Online import · "+esc(w.spec.source.url):"File snapshot · "+esc(w.spec.source.name)}</summary>
    <small>SHA-256 · ${esc(w.spec.digest)}</small></details>
    ${library.examples.some(e=>e.base===w.base)?publicScope(w.base):""}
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
actions.allOps=()=>{dirty=true;suiteState();document.querySelectorAll(".op:enabled").forEach(el=>el.checked=true);};
actions.noneOps=()=>{dirty=true;suiteState();document.querySelectorAll(".op").forEach(el=>el.checked=false);};
async function settings(action) {
  const selected=[...document.querySelectorAll(".op:checked")].map(el=>el.value);
  const techniques=checked("complete")?"complete":library.techniques.filter(t=>checked("pick-"+t));
  if(!selected.length || !techniques.length) throw Error("Select at least one eligible operation and one strategy.");
  $("generating").hidden=false;
  try {
    const result=await call(action,{base:value("base"),selected,policyScope:w.policy?.scope,policyRevision:w.policy?.revision,settings:{name:value("config"),seed:+value("seed"),
      variance:value("variance"),combinations:value("combinations"),limit:+value("limit"),techniques}});
    if(action==="configure") return actions.open(w.id);
    generated=result.report;
    await refresh();
    suite=w.suites.find(s=>s.id===result.id);
    await openReview(true);
  } finally { if($("generating")) $("generating").hidden=true; }
}
actions.configure=()=>settings("configure");
const recommended={invalid:"either",multiple:"documented",missing:"conventional",schema:"partial"};
const policyFields={
  invalid:["Invalid request without a mapped error",[["either","400 or 422"],["400","400 only"],["422","422 only"],["manual","Manual review"]]],
  multiple:["Multiple documented successes",[["documented","Applicable documented successes"],["conventional","Prefer conventional if supported"],["manual","Manual review"]]],
  missing:["No documented success",[["conventional","Conventional if purpose confirmed"],["manual","Manual review"]]],
  schema:["Unsupported response constraints",[["partial","Check supported constraints and warn"],["strict","Require complete support"]]]
};
const policyLabel=p=>p?(p.scope==="suite"?"Suite":"Application")+" policy · r"+p.revision:"Policy confirmation required";
function policySummary(){
  if(!$("policySummary")) return;
  $("policySummary").innerHTML=`<div class="line"><strong>${policyLabel(w.policy)}</strong>
    ${btn("policies","Expectation policies","link right")}</div>`+
    (w.policy?`<details><summary>Effective settings · ${w.operations.length} operation overrides</summary>
    ${Object.entries(policyFields).map(([key,[name,options]])=>`<p>${name} · ${options.find(([v])=>v===w.policy[key])[1]}</p>`).join("")}
    ${w.operations.length?pre(w.operations):""}</details>`:"<small>Confirm your settings on first generation.</small>");
}
function policyDialog(generate){
  const first=!w.application;
  const modes=[["application","Application defaults"],["suite","Override this suite"],["operation","Override one operation"]];
  if(w.policy?.scope==="suite") modes.push(["inherit","Remove suite override"]);
  dialog(first?"Configure expectation policies":"Expectation policies",`<div id="policyForm" class="stack">
    <p>${first?"Confirm a policy before generating tests. Recommended settings are shown below.":"Changes apply to future generation. Generate a new set to use them. Existing sets, approvals and runs keep their original policy."}</p>
    ${first?"<strong>Application defaults · inherited by new suites</strong>":select("Apply to","policyMode",modes,w.policy.scope)}
    <div id="policyOperation" hidden>${select("Operation","operationKey",w.spec.catalogue.operations.filter(o=>o.supported).map(o=>o.key))}</div>
    <div id="policyFields" class="grid"></div>
    <small>Applicable documented mappings take precedence. Operation rules override suite settings, then application defaults.
    Confirm an operation’s purpose before using a conventional success fallback. Unknown resources and material input uncertainty still need review.</small>
    <p>Low · inferred or ambiguous status. Medium · unusual expectation or partial coverage. High · significant deviation requiring acknowledgement. Approval never sends requests.</p>
    <div class="actions">${btn("cancelPolicy","Cancel")+btn("savePolicy",generate?"Save policies and generate tests":"Save policies","primary",generate?"generate":"edit")}</div>
    </div>`);
  function controls(){
    const mode=value("policyMode")||"application",one=mode==="operation";
    $("policyOperation").hidden=!one;
    const current=one?w.operations.find(r=>r.key===value("operationKey"))||{}:
      (mode==="application"?w.application:w.policy)||recommended;
    $("policyFields").innerHTML=mode==="inherit"?"<p>Future generation will inherit the application policy. Operation rules are retained.</p>":
      Object.entries(policyFields).map(([k,[label,options]])=>select(label,"policy-"+k,one?[["","Inherit"],...options]:options,current[k])).join("")+
      (one?select("Confirmed operation purpose","purpose",[["","Unknown"],["retrieval","Retrieval · 200"],["creation","Resource creation · 201"],["asynchronous","Accepted for processing · 202"]],current.purpose):"");
  }
  controls();
  if($("policyMode")) $("policyMode").onchange=controls;
  $("operationKey").onchange=controls;
  ($("policyMode")||$("policy-invalid")).focus();
}
actions.policies=()=>policyDialog(false);
actions.cancelPolicy=()=>{
  modalDirty=false;modal.close();modal.replaceChildren();suiteState();
  main.querySelector('[data-do="generate"]').focus();
};
actions.savePolicy=async intent=>{
  const mode=value("policyMode")||"application";
  const choices=Object.fromEntries(Object.keys(policyFields).map(k=>[k,value("policy-"+k)]).filter(([,v])=>v));
  if(mode==="operation"){
    choices.key=value("operationKey");
    if(value("purpose")) choices.purpose=value("purpose");
  }
  await call("savePolicy",{applicationRevision:w.application?.revision??0,mode,settings:choices});
  await refresh();
  actions.cancelPolicy();policySummary();
  if(intent==="generate") await settings("generate");
};
actions.generate=()=>w.policy?settings("generate"):policyDialog(true);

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
const filterKeys=["method","endpoint","technique","field","violation","state","source","reason","search"];
function scope() {
  return Object.fromEntries(filterKeys.map(k=>[k,value(k)]).filter(([,v])=>v));
}
const targetScope=()=>selection.size?{ids:[...selection]}:scope();
const filter=(id,label,values)=>select(label,id,[["","All"],...values]);
actions.suite=async id=>{suite=w.suites.find(s=>s.id===id);generated=approvalId=runId=undefined;await openReview();};
const reasonLabel=code=>({invalid:"Error status",access:"Access",resource:"Test data",uncertain:"Input constraints",
  protected:"Protected input",schema:"Response schema",ambiguous:"Success status",unknown:"Provenance",edited:"Edited request",missing:"Missing check"})[code]||code;
let catalogue;
async function openReview(fresh=false,retain=false) {
  const back=retain && screen!=="review" && catalogue?.suite===suite?.id;
  const filtersBefore=back?catalogue.filters:retain?scope():{},picked=retain?[...selection]:[],at=retain?offsetNow:0;
  const y=back?catalogue.y:retain?scrollY:0;
  if(!suite) throw Error("Open a suite first.");
  if(!retain) {collapsed.clear();catalogue=undefined;}
  selection.clear();rules=[];exclusions.clear();draft=null;
  review=await call("review",{generated:suite.generated});
  const f=review.facets,s=review.suggestions;
  page("review",2,heading(suite.name,w.name+" · Revision "+w.revision+" · "+(f.approved===f.total?"Approved":"Draft"),
    btn("open","Settings","",w.id)+`<span id="runAction" class="actions"></span>`)+
    `<div class="stack">${metrics([["Generated / saved",f.total],["Documented",f.documented],["Needs review",f.unresolved,"warn"],
      ["Ready",f.total-f.unresolved-f.approved],["Approved",f.approved,"ok"],...(generated?[["Duplicates removed",generated.duplicates]]:[])])}
    ${f.expectations?`<div class="line">${tag(policyLabel(f.expectations.policy))} ${tag(f.policy+" policy-derived")} ${tag(f.advisory+" with warnings","warn")} ${tag(f.restricted+" access restricted")}
      <small>Counts overlap. Public execution limits apply separately.</small></div>`:""}
    <div class="line">${f.unresolved?btn("pending","Review "+f.unresolved+" unresolved","warn"):""}${f.high?btn("high","⚠ High · "+f.high+" cases","bad"):""}</div>
    ${w.base.startsWith("https://")?publicScope(w.base):""}
    ${s.reasons.length?`<details open id="reviewReasons"><summary>Why cases need review · counts can overlap</summary>
      ${s.categories.map(r=>`<div class="line">${btn("reason",r.count+" · "+reasonLabel(r.code),"",r.code)}<span>${esc(r.label)}</span></div>`).join("")}</details>`:""}
    ${coverage(review.coverage)}
    <section class="card stack">
    <div class="line"><h2>Bulk expectations</h2>${tag(s.bulkEligible+" open for bulk decisions")}${review.undo?btn("undo","Undo last change","right"):""}</div>
    <p>Use Configure for matching decisions. Manual rules below can span different constraints. Check the preview. Documented and individual decisions stay protected.</p>
    <div class="line">${select("Suggested group","suggest",[
      ["filter","Selection or filtered cases"],["pending","All unresolved · "+f.unresolved],
      ...s.reasonGroups.map((x,i)=>["r"+i,x.label+" · "+x.ids.length]),
      ...s.endpoints.map((x,i)=>["e"+i,x.key+" · "+x.count]),...s.violations.map((x,i)=>["v"+i,x.violation+" · "+x.count])])}
      ${field("Expected HTTP status","status","","type=number min=100 max=599 placeholder=100–599")}
      ${btn("preview","Preview changes","primary") + btn("queue","Add rule","link")}
    </div>${bodyForm("bulk")}<div id="rules" hidden></div></section>
    <section class="card stack"><div class="line"><h2>Test catalogue</h2><span id="selected" role="status"></span><div class="actions" id="catalogueAction"></div>
      <div class="right actions">${btn("clear","Clear filters & selection","link")+btn("remove","Remove cases","link bad")}</div></div>
    <div id="filters" class="grid filters">${field("Search","search","","type=search placeholder=Search…")}
    ${filter("method","Method",["GET","POST"])+filter("endpoint","Endpoint",f.endpoints)+filter("technique","Technique",f.techniques.map(t=>[t,names[t]]))}
    ${filter("violation","Violation",f.violations)+filter("field","Field",f.fields)}
    ${filter("state","Approval",[["eligible","Ready"],["unresolved","Requires review"],["approved","Approved"]])}
    ${filter("reason","Review reason",s.categories.map(r=>[r.code,reasonLabel(r.code)+" · "+r.count]))}
    ${filter("source","Expectation",["documented","policy","unresolved","bulk","individual","human-confirmed"])}</div>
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
  for(const [k,v] of Object.entries(filtersBefore)) $(k).value=v;
  selection=new Set(picked);
  await list(at);
  if(retain) scrollTo(0,y);
}
actions.reason=async code=>{
  if(selection.size && !confirm("Clear the explicit selection to review this reason within the filters?")) return;
  selection.clear();$("reason").value=code;$("state").value="unresolved";$("suggest").value="filter";
  await list();$("selected").scrollIntoView({block:"center"});
};
actions.pending=()=>{if(selection.size&&!confirm("Clear the selection to show all unresolved cases?")) return;selection.clear();filterKeys.forEach(k=>$(k).value="");$("state").value="unresolved";$("suggest").value="pending";return list();};
actions.high=async()=>{const a=await call("approval",{scope:{}});dialog("Contract deviations",deviations(a.deviations));};
let visibleScope;
function selectedLabel() {
  const count=selection.size||visibleScope.total;
  const blocked=selection.size?review.suggestions.unresolvedIds.filter(id=>selection.has(id)).length:visibleScope.unresolved;
  const ready=count-blocked;
  const approved=selection.size?review.suggestions.approvedIds.filter(id=>selection.has(id)).length:visibleScope.approved;
  const summary=(ready-approved)+" ready · "+blocked+(blocked===1?" needs configuration":" need configuration")+(approved?" · "+approved+" already approved":"");
  $("selected").textContent=(selection.size?selection.size+" selected across pages · overrides filters":"No selection · all eligible cases within filters")+" · "+summary;
  const configure=selection.size?"Configure selected":"Configure tests";
  const buttons=(!count?tag("No matching tests"):"")+
    (blocked||selection.size?btn("configureCases",configure+" · "+(selection.size||blocked),ready?"":"primary"):"")+
    (ready?btn("approval","Run tests… · "+ready+" eligible","primary"):"");
  $("runAction").innerHTML=`<small>${summary}</small>`+buttons;
  $("catalogueAction").innerHTML=buttons;
}
const collapsed = new Set();
async function list(offset=0) {
  const data=await call("view",{scope:scope(),offset,collapsed:[...collapsed]});
  if(offset && !data.page.length) return list();
  offsetNow=offset;
  visibleScope=data;
  selectedLabel();
  $("cases").innerHTML=`<details><summary>${data.total} matches · ${data.groups.length} operations</summary>
    ${data.groups.map(g=>btn("collapse",(g.collapsed?"Show ":"Hide ")+g.key+" · "+g.count,"link",g.key)).join("")}</details>`+
    table(["Pick","Method","Endpoint","Case","Technique","Expectation","State","Action"],data.page.map(r=>[
      `<input type="checkbox" aria-label="Select ${esc(r.name)}" data-case="${r.id}" ${selection.has(r.id)?"checked":""}>`,verb(r.method),
      esc(r.endpoint),btn("inspect","Review · "+r.name,"link",r.id)+(r.warning?tag(r.high?"⚠ High":r.warning,r.high?"bad":"warn"):"")+(r.restricted?tag("Design only"):"")+r.reasons.map(x=>"<p>"+esc(x)+"</p>").join(""),esc([...new Set(r.tags.map(t=>t.technique))].join(", ")),esc(r.source),
      tag(({eligible:"Ready",unresolved:"Requires review",approved:"Approved"})[r.state],r.state==="unresolved"?"warn":r.state==="approved"?"ok":""),btn("configureRow","Review / Configure","",r.id)]))+pager(data.visible,offset,"catalogue");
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
  if(key.startsWith("r")) filter.ids=s.reasonGroups[n].ids;
  if(key.startsWith("e")) {
    const [method,endpoint]=s.endpoints[n].key.split(" ");
    filter={...filter,method,endpoint};
  }
  if(key.startsWith("v")) filter.violation=s.violations[n].violation;
  if(selection.size && key!=="filter"){
    filter.ids=filter.ids?filter.ids.filter(id=>selection.has(id)):[...selection];
    if(!filter.ids.length) throw Error("This group has no selected cases.");
  }
  if(key!=="filter" && !selection.size){
    const current=scope();
    for(const [k,v] of Object.entries(current)){
      if(filter[k]!==undefined && filter[k]!==v) throw Error("Group and filters do not overlap. Adjust the filters or choose another group.");
      filter[k]=v;
    }
  }
  const extra=bodyChecks("bulk");
  return {scope:filter,status,...(extra.length?{extra}:{})};
}
actions.queue=()=>{
  rules.push(rule());
  $("status").value="";$("bulkkind").value="";
  $("rules").hidden=false;
  $("rules").innerHTML=rules.map(r=>tag(r.status+" · "+(r.scope.ids?r.scope.ids.length+" selected":Object.values(r.scope).join(" / ")||"All"))).join(" ")+btn("clearRules","Clear rules","link");
};
actions.clearRules=()=>{dirty=!!value("status");rules=[];$("rules").hidden=true;};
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
    <p>${proposed.map(r=>[r.status,...(r.extra||[]).map(describeCheck)].map(esc).join(" · ")).join(" / ")} · Only the chosen expectations change. Other review reasons still apply.</p>
    <p>Protected cases include documented or individual decisions, changed requests and chains.</p>
    ${deviations(d.deviations)}${breakdown(d.breakdown)}
    <div id="affected" class="stack"></div><div class="dialog-actions actions">${btn("discard","Cancel") +btn("apply","Apply expectations","primary","",!!d.conflicts||!d.count)}</div>`);
  await actions.previewPage(0);
}
actions.previewPage=async offset=>{
  const data=await call("previewRows",{token:draft.token,offset:+offset});
  $("affected").innerHTML=table(["Case","Source",""],data.map(r=>[esc(r.name),esc(r.source),btn("exclude","Exclude","link",r.id)]))+pager(draft.conflicts||draft.count,+offset,"previewPage");
};
actions.exclude=id=>{exclusions.add(id);return previewChange();};
actions.discard=async()=>{
  const token=draft.token;
  draft=null;modal.close();modalDirty=dirty=false;
  for(const id of ["status","bulkkind","bulkpointer","bulkvalue"]) $(id).value="";
  actions.clearRules();
  try {await call("discard",{token});} finally {
    const old=w.revision;
    await refresh();
    if(old!==w.revision) await openReview(false,true);
    $("status").focus();suiteState();
  }
};
actions.close=()=>{if($("policyForm")) return actions.cancelPolicy();if(draft)return actions.discard();if(modalDirty&&!confirm("Discard unsaved case changes?"))return;modalDirty=false;modal.close();suiteState();
  if(screen==="review" && $("modalTitle")?.textContent.startsWith("Revision ")) return openReview(false,true);
};
modal.addEventListener("cancel",e=>{e.preventDefault();act(actions.close);});
async function changed() {
  draft=null;
  await refresh();
  await openReview(false,true);
}
actions.apply=async()=>{await call("apply",{token:draft.token});await changed();};
actions.undo=async()=>{await call("undo");await changed();};
actions.remove=async()=>{
  const scope=targetScope(),{count}=await call("remove",{scope});
  if(count && confirm("Remove "+count+" cases from a new draft revision? Previous approvals remain available.")){
    await call("remove",{scope,confirm:count});selection.clear();await changed();
  }
};
let decisionSource;
const consent=r=>`<p>One request to ${esc(w.base)} · ${verb(r.method)} ${esc(r.path)}. Even GET may have effects.</p>
  ${w.base.startsWith("https://")?publicScope(w.base):"<p>Warehouse is stateless. Item POST replaces the local record until server restart.</p>"}
  ${box("allow","Authorise one request to "+w.base)}${r.method==="POST"?box("post","Allow POST for this observation"):""}
  ${btn("observe","Send once")} ${btn("stopObservation","Cancel observation")}<div id="observed"></div>`;
actions.inspect=async (id,saved)=>{
  const confirming=Number.isInteger(saved);
  editItem=await call("inspect",{id});
  const {test,requests,context}=editItem;
  const p=await call("approval",{scope:{ids:[id]}});
  const fields=test.generated?.variations.map(v=>[v.field,v.constraint].filter(Boolean).join(" ")).filter(Boolean);
  dialog(confirming?"Revision "+saved+" saved · "+(p.count?"Confirm approval":"Further review required"):test.name,caseSummary(editItem)+
    `<p>${esc([...new Set(fields)].join(" · "))}</p>`+
    context.map(notice).join("")+
    requests.map((r,i)=>`<details><summary>Advanced · step ${i+1} · request, assertions and provenance</summary>
    ${pre({request:r,checks:test.chain[i].assertions,isolation:test.isolation,captures:test.chain[i].captures,resourceConfirmation:test.chain[i].resourceConfirmation,generated:test.generated})}</details>
    ${btn("editStep","Configure step "+(i+1),"",i)}`).join("")+
    `<p>${esc(p.target)} · ${p.count} eligible · ${p.requests} requests · ${p.post?"POST included":"No eligible POST"}. Approval sends no requests.</p>
    ${p.deviations.high?box("singleAck","Acknowledge high contract deviations"):""}
    ${btn("approveOne","Approve this case","primary",id,!p.count)}`);
  actions.approveOne=async()=>{
    let a;
    try {a=await call("approve",{scope:{ids:[id]},fingerprint:p.fingerprint,acknowledge:checked("singleAck"),confirm:1});}
    catch(e) {throw Error((confirming?"Revision "+saved+" saved. Approval incomplete. Review and retry, or reopen the case. ":"")+e.message);}
    approvalId=a.id;modalDirty=false;
    await openReview(false,true);
    $("notice").hidden=false;$("notice").textContent="Case approved. Choose Execute to authorise the request.";
  };
};
function choices(c,bulk=false) {
  const action=bulk?"groupChoice":"choose",label=bulk?"groupPicked":"picked";
  const documented=c.codes.filter(x=>/^\d{3}$/.test(x) && (c.scenario==="invalid"?Number(x)>=400:x.startsWith("2")));
  const ambiguous=c.reasonCodes.includes("ambiguous");
  return `<section class="card stack"><h3>Suggested expectations</h3>
    ${c.reasons.map(r=>`<p class="warn">${esc(r)}</p>`).join("")}
    <small>${c.scenario==="invalid"?"Listed errors are alternatives. 400 and 422 are common for invalid input, not confirmed mappings.":ambiguous?
      "Select the documented success that applies, or provide your own value.":"Confirm the contract for this request. Conventional values are examples only."}</small>
    <div class="line">${documented.map(x=>btn(action,"Documented "+x,"","documented-"+x)).join("")}
    ${c.suggestions.filter(x=>!documented.includes(String(x))).map(x=>btn(action,"Conventional "+x,"","inferred-"+x)).join("")}
    ${!bulk&&observedId&&c.observed?btn(action,"Observed "+c.observed,"","observed-"+c.observed):""}</div>
    <strong role="status" id="${label}">No new choice · enter a custom status below or close to keep the current expectation.</strong></section>`;
}
function pickStatus(input,label,button) {
  const [source,status]=button.dataset.id.split("-");
  $(input).value=status;
  $(label).textContent="Selected · "+button.textContent;
  modalDirty=true;
  return source;
}
actions.choose=(_,button)=>{decisionSource=pickStatus("override","picked",button);};
actions.groupChoice=(_,button)=>pickStatus("groupStatus","groupPicked",button);
actions.configureRow=async id=>{
  editItem=await call("inspect",{id});
  if(editItem.requests.length>1) return actions.inspect(id);
  actions.editStep("0");
};
let compatible;
actions.configureCases=async()=>{
  if(pending()) throw Error("Preview or clear your pending expectations first.");
  if(selection.size===1) return actions.configureRow([...selection][0]);
  compatible=await call("decisions",{scope:targetScope()});
  const {unresolved,first,groups}=compatible;
  if(!unresolved) { $("suggest").value="filter";$("status").focus();return; }
  if(unresolved===1) return actions.configureRow(first);
  const total=groups.reduce((sum,g)=>sum+g.ids.length,0);
  const fields=groups.flatMap(g=>g.parts??[]);
  compatible.groups=[...groups,...fields];
  dialog("Configure tests",`<p>${unresolved} require review · ${total} missing status decisions · ${unresolved-total} require other review.
    Groups share an operation, review reasons and violation type. Largest first.${fields.length?" Choose a single field below the main groups for exceptions.":""} Other blockers remain after a status decision.</p>
    ${groups.length?select("Compatible group","compatible",compatible.groups.map((g,i)=>[String(i),(i>=groups.length?"Single field · ":"")+g.ids.length+(g.ids.length===1?" case · ":" cases · ")+g.label])):""}
    <div id="groupDetail" class="stack"></div>`);
  if(!groups.length) {
    const item=await call("inspect",{id:first});
    $("groupDetail").innerHTML=caseSummary(item)+item.context.map(notice).join("")+
      btn("configureRow","Review this case","",first)+"<p>Review each actual resource against known data. Unsupported requirements and access restrictions stay blocked.</p>";
    return;
  }
  let last="0";
  $("compatible").onchange=()=>{
    if(working || (modalDirty&&!confirm("Discard this group’s pending choices?"))) { $("compatible").value=last;return; }
    last=value("compatible");
    $("compatible").disabled=true;
    act(showGroup);
  };
  await showGroup();
};
async function showGroup(){
  const group=compatible.groups[+value("compatible")];
  const example=await call("inspect",{id:group.ids[0]});
  modalDirty=false;
  $("groupDetail").innerHTML=`<p>${group.ids.length} in this group · ${compatible.unresolved-group.ids.length} other unresolved cases outside it</p>
    ${group.parts?`<details open><summary>Included fields</summary>${group.parts.map(part=>`<p>${part.ids.length} · ${esc(part.label)}</p>`).join("")}</details>`:""}
    <h3>Representative request</h3>${caseSummary(example)}
    ${choices(example.context[0],true)}${field("Expected HTTP status","groupStatus","","type=number min=100 max=599")}
    ${bodyForm("group")}${btn("groupPreview","Preview changes","primary")}
    <details><summary>Documented responses and restrictions</summary>${notice(example.context[0])}</details>`;
  $("compatible").disabled=false;
  $("groupStatus").oninput=()=>$("groupPicked").textContent="Custom status · "+value("groupStatus");
}
actions.groupPreview=async()=>{
  const status=+value("groupStatus");
  if(!Number.isInteger(status)||status<100||status>599) throw Error("Choose an explicit HTTP status from 100 to 599.");
  const group=compatible.groups[+value("compatible")];
  proposed=[{scope:{ids:group.ids},status,extra:bodyChecks("group")}];
  exclusions.clear();await previewChange();
};
actions.editStep=i=>{
  const r=editItem.requests[i],c=editItem.context[i];
  observedId=decisionSource=undefined;
  const documented=editItem.test.chain[i].assertions.some(a=>a.origin==="documented");
  dialog("Review / Configure",`<strong>${esc(c.operation)} · ${esc(w.base)}</strong>
    <div id="advice">${documented?notice(c):choices(c)}</div>
    ${documented?"<b>Documented status protected</b>":field("Individual expected status","override","","type=number")}
    ${c.reasonCodes.includes("resource")?`<label><input id="confirmResource" type="checkbox"> I verified this exact resource exists in the target test data</label>`:""}
    ${bodyForm("individual")}
    ${caseSummary(editItem)}${documented?"":notice(c)}
    <p>Adding a check keeps existing assertions. A new exact status replaces only a non-documented exact status. Changed requests require fresh review.</p>
    ${+i===0?`<details><summary>Observe response · optional</summary>${consent(r)}</details>`:""}
    <details><summary>Advanced · request and additional assertions</summary>
    <label>Request JSON<textarea rows="9" id="editRequest">${json(r)}</textarea></label>
    <label>Additional checks (JSON array)<textarea rows="3" id="editChecks">[]</textarea></label></details>
    <div class="actions">${btn("saveEdit","Save revision","",i)+btn("saveApprove","Save and approve…","primary",i)}</div>
    <small>Review the saved revision and confirm approval. No requests are sent.</small>`);
  if($("override")) $("override").oninput=()=>{decisionSource=undefined;$("picked").textContent="Custom status · "+value("override");};
  $("editRequest").oninput=()=>{clearConsent();observedId=decisionSource=undefined;};
};
actions.saveApprove=i=>actions.saveEdit(i,true);
actions.saveEdit=async (i,approve=false)=>{
  const r=parse("editRequest"),checks=[...bodyChecks("individual"),...parse("editChecks",[])];
  if(value("override")) checks.unshift({kind:"status",op:"eq",expected:+value("override")});
  const changedRequest=JSON.stringify(r)!==JSON.stringify(editItem.requests[i]);
  if(changedRequest && (decisionSource||checks.length)) throw Error("Save the changed request first, then review expectations on the new revision.");
  const id=editItem.test.id;
  if(!changedRequest && !checks.length && !checked("confirmResource")){
    if(approve===true) {modalDirty=false;return actions.inspect(id);}
    throw Error("Choose an expectation, change the request or confirm the resource before saving.");
  }
  const saved=await call("edit",{id,step:+i,checks:checks.length?checks:undefined,source:decisionSource,auditId:observedId,
    confirmResource:$("confirmResource")?.checked,request:changedRequest?r:undefined});
  modalDirty=false;
  try {
    await refresh();
    if(w.revision!==saved.revision) throw Error("A newer revision exists.");
    if(approve===true) return await actions.inspect(id,saved.revision);
    await openReview(false,true);
  } catch(e) {throw Error("Revision "+saved.revision+" saved. Reopen the case to review it. "+e.message);}
};
let approvalPlan;
actions.approval=async()=>{
  if(rules.length || value("status") || value("bulkkind")) throw Error("Preview or clear your pending expectations before approval.");
  if(screen==="review") {
    catalogue={suite:suite.id,filters:scope(),y:scrollY};
    approvalScope=targetScope();
  } else if(catalogue?.suite!==suite.id) approvalScope={};
  approvalPlan=await call("approval",{scope:approvalScope});
  const p=approvalPlan;
  page("approval",3,heading("Run setup · Approve eligible tests",suite.name+" · Revision "+w.revision,btn("backReview","Back to review"))+
    `<div class="stack">${metrics([["Ready for approval",p.count],["Requires review",p.unresolved,"warn"],["Planned requests",p.requests]])}
    <div class="card stack"><h2>${esc(p.target)}</h2>
    <p>Review includes any previously approved tests in scope. A new approval preserves earlier selections.</p>
    <p>${p.unresolved?"Cases missing confirmed expectations or requiring further review are excluded. ":""}Approval pins this selection and its current expectations. No requests are sent.</p>
    ${deviations(p.deviations)}${p.deviations.high?box("ack","I acknowledge the high contract deviations for this selection"):""}
    ${breakdown(p.breakdown)}
    <p>${!p.count?"Empty plan · no eligible requests.":p.post?"This selection contains POST requests. Execution needs separate permission.":"Read-only GET requests."}</p>
    <p>${approvalScope.ids?approvalScope.ids.length+" selected across pages":"All matching filters · "+esc(Object.values(approvalScope).join(" · ")||"all tests")} · ${p.unresolved} excluded</p>
    <details><summary>Selection scope</summary>${pre(approvalScope)}</details>
    <div>${p.unresolved?btn("resolve","Resolve outstanding cases"):""}${btn("approve","Approve "+p.count+" tests","primary","",!p.count)}</div></div></div>`);
};
actions.resolve=async()=>{await actions.backReview();await actions.configureCases();};
actions.backReview=()=>openReview(false,true);
actions.approve=async()=>{const a=await call("approve",{scope:approvalScope,fingerprint:approvalPlan.fingerprint,acknowledge:checked("ack"),confirm:approvalPlan.count});await actions.plan(a.id);};

let plan,groupFilter={},failedIds=new Set();
actions.plan=async id=>{
  approvalId=id;
  plan=await call("plan",{id});
  const p=plan,s=p.profile;
  page("plan",4,heading("Execute approved tests",p.name+" · Approved revision "+p.revision)+
    `<div class="stack">${metrics([["Approved tests",p.tests],["HTTP requests",p.count],["Profile",s?.profile||"Disabled"],
      ["Rate limit",s?s.rps+" / s":"—"],["Concurrency",s?.concurrency||"—"]])}
    ${deviations(p.deviations,!!p.acknowledged)}
    <section class="card stack"><h2>${esc(p.target)}</h2>
    ${p.reason?`<p class="bad">${esc(p.reason)}</p>`:`<p>Allow about ${Math.ceil(p.count/s.rps)} seconds at the rate limit, plus response time. Timeout up to ${s.timeoutMs/1000}s per request. No retries or redirect following.</p>
      ${p.external?publicScope(p.target):!p.warehouse?"<p>Local item fixture · restart server to reset.</p>":select("Warehouse behaviour","mode",[["clean","Baseline · normal validation"],["defects","Synthetic defects · controlled demo"]])}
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
  library.running=true;library.unpublished=false;
  await actions.live();
};
actions.live=async()=>{
  page("live",4,heading("Execution in progress","Completed tests retain their individual verdicts.",btn("cancel","Cancel execution","bad"))+
    `<section class="card stack"><h2 id="phase" aria-live="polite">Checking permissions…</h2><progress id="progress"></progress><div id="counts"></div></section>`);
  await tick();
};
async function tick() {
  const {state,terminal,approvalId:active}=await call("progress");
  if(active) approvalId=active;
  if(screen!=="live") return;
  if(!state) {await actions.home();throw Error("No active execution. Check History for published runs.");}
  if(terminal) {
    library.running=false;library.latest=terminal.runId;library.unpublished=!!terminal.error;
    if(terminal.runId) return actions.results(terminal.runId);
    page("terminal",4,heading("Execution ended","No result was published.")+
      `<div class="card stack"><p class="bad">${esc(terminal.error)}</p>
       <strong>${terminal.dispatched} of ${terminal.planned} requests dispatched</strong>
       <div class="line">${btn("plan","Return to plan","primary",approvalId)+btn("history","Open history")}</div></div>`);
    return;
  }
  const o=state.outcomes,done=state.total-state.pending-state.active;
  $("progress").max=state.total||1;
  $("progress").value=done;
  $("phase").textContent=state.phase+" · "+done+" of "+state.total+" complete";
  $("counts").innerHTML=metrics([["Passed",o.passed,"ok"],["Assertion failures",o["assertion-failed"],"bad"],["Errors",o["execution-error"]],["Outstanding",state.total-done],["Cancelled",o.cancelled]]);
  poll=setTimeout(()=>{if(screen==="live") tick().catch(showError);},450);
}
actions.cancel=async()=>{await call("cancel");if($("phase")) $("phase").textContent="Cancelling…";};
let scopedHistory=false;
actions.suiteHistory=()=>actions.history(0,true);
actions.history=async(offset,scoped=false)=>{
  scopedHistory=scoped===true;
  const data=await call("history",{offset:+offset||0,scoped:scopedHistory});
  page("history",5,heading("Execution history",scopedHistory?(w.saved?.name||w.name)+" · All revisions":"Each run opens its own approved revision.",scopedHistory?btn("open","Back to suite","",w.id):"")+
    `<section class="card stack">${data.total?table(["Started","Run","Revision","Cases","Duration",""],data.items.map(r=>[
      date(r.startedAt),r.id.slice(0,8),r.revision,r.total+(r.high?" · ⚠ High "+r.high:""),r.durationMs+" ms",btn("results","Open results","",r.id)])):"<p>No saved executions.</p>"}${pager(data.total,+offset||0,scopedHistory?"suitePage":"history",20)}</section>`);
};
actions.suitePage=offset=>actions.history(offset,true);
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
    ${report.expectations?`<details><summary>${policyLabel(report.expectations.policy)} · Approved settings</summary>${pre(report.expectations)}</details>`:""}
    ${deviations(report.deviations,!!report.acknowledged)}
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
  const tableHost=$("results");
  const d=await call("rows",{run:runId,filter,offset:+n});
  if(historyPending || !tableHost || tableHost!==$("results")) return;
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
    ${deviations({rows:detail.deviations,high:+detail.deviations.some(r=>r.high)},detail.acknowledged)}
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
  const acknowledge=!!report.acknowledged && confirm("Acknowledge previously reviewed high contract deviations for this rerun?");
  if(report.acknowledged&&!acknowledge) return;
  const a=await call("rerun",{run:runId,all,ids:[...failedIds],acknowledge});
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

let requestItem,proposals=[],accepted=[];
actions.builder=async()=>{
  page("builder",1,heading("Request builder",w.base,btn("open","Back to API","",w.id))+
    `<div class="cols"><section class="card stack">
    ${select("Start from","template",[["","New request"],...w.requests.map(r=>["r"+r.id,r.name]),...(w.spec?.catalogue?.operations||[]).filter(o=>o.selected).map(o=>["o"+o.key,o.key])])}
    <div id="request" class="stack"></div></section><section class="card stack"><h2>Response and verification</h2>
    <div id="response" class="stack"><p>Save a request to define checks or authorise one observation.</p></div></section></div>`);
  let last="";
  $("template").onchange=()=>act(async()=>{
    if(dirty && !confirm("Discard unsaved changes to this request or its checks?")) {$("template").value=last;return;}
    const x=value("template");
    last=x;
    requestForm(!x?undefined:x[0]==="r"?await call("request",{id:x.slice(1)}):await call("template",{operation:x.slice(1)}),x[0]==="r");
  });
  requestForm();
};
function requestForm(r={name:"New request",method:"GET",path:"/",parameters:[]},saved=false) {
  requestItem=r;
  accepted=[];observedId=undefined;dirty=!saved&&!!r.id;suiteState();
  $("request").innerHTML=field("Name","requestName",r.name)+`<div class="grid">${select("Method","requestMethod",["GET","POST"],r.method)+field("Path","path",r.path)}</div>
    <label>Parameters and headers · JSON array<textarea id="params" rows="5">${json(r.parameters)}</textarea></label>
    <small>Example · [{"in":"query","name":"limit","value":1}]</small>
    <label>Body<textarea id="body" rows="6">${esc(r.malformedJson??JSON.stringify(r.body,null,2)??"")}</textarea></label>
    <details><summary>Advanced transport</summary>${field("Timeout (ms)","timeout",r.timeoutMs??"","type=number min=25 max=15000")}
    ${box("malformed","Send as intentionally malformed JSON",!!r.malformedJson)}
    ${w.basic?box("basic","Use the local synthetic Basic reference",!!r.auth):"<small>Basic references require a configured local fixture. Never enter secrets into requests.</small>"}
    </details>${btn("saveRequest","Save request","primary")}`;
  $("response").innerHTML=saved?observationForm():"<p>Save the request before observing or creating a test.</p>";
  $("request").oninput=()=>{$("response").innerHTML="<p>Save the changed request first.</p>";};
}
function observationForm() {
  return consent(requestItem)+`<hr><h2>Explicit checks</h2>${scenarioSelect()}${bodyForm("builder")}
    ${field("Expected status","expected","","type=number")}
    <div id="checkSummary"></div><details><summary>Advanced · additional assertions</summary><label>Other checks · JSON array<textarea rows="5" id="checks">[]</textarea></label></details>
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
  const request={name:value("requestName"),method,path,timeoutMs:+value("timeout")||undefined,parameters:parse("params",[]),
    operation:requestItem.operation?.key===method+" "+path?requestItem.operation:undefined,
    body:checked("malformed")?undefined:parse("body"),malformedJson:checked("malformed")?value("body"):undefined};
  const saved=await call("saveRequest",{request,basic:checked("basic")});
  w.revision=saved.revision;
  await refresh();
  requestForm(await call("request",{id:saved.id}),true);
};
actions.observe=async()=>{
  const editing=modal.open;
  if(editing && JSON.stringify(parse("editRequest"))!==JSON.stringify(editItem.requests[0])) throw Error("Save the request before observation.");
  const id=editing?editItem.requests[0].id:requestItem.id;
  const grant=permit(w.base,1,false,w.base.startsWith("https://"));
  clearConsent();observedId=undefined;
  $("observed").textContent="Observing one request…";
  let r;
  try {r=await call("observe",{id,permit:grant,scenario:value("scenario")||"unknown"});}
  catch(e){$("observed").textContent="No HTTP status available.";throw e;}
  observedId=r.auditId;
  if(editing) {
    const c=await call("advice",{id:editItem.test.id,auditId:observedId});
    $("advice").innerHTML=$("override")?choices(c):notice(c);
    $("observed").innerHTML=notice(c)+pre(r.response);
    return;
  }
  accepted=[];proposals=r.suggestions.filter(x=>x.check);
  $("observed").innerHTML=`<p>HTTP ${r.status} · ${r.durationMs} ms · ${r.responseBytes} bytes</p>${notice(r.context)}${pre(r.response)}
  ${r.suggestions.filter(x=>x.followUp).map(x=>`<p>Suggested follow-up · ${esc(x.followUp)} using ${esc(x.capturePointer)}. No extra request has been sent.</p>`).join("")}
  <h3>Select a suggestion to add it</h3>${proposals.map((p,i)=>btn("suggestion",p.origin+" · "+p.check.kind+" "+(p.check.pointer??p.check.expected??""),"link",i)).join("")}`;
};
actions.suggestion=i=>{
  accepted.push(+i);dirty=true;
  const next=[...parse("checks",[]),proposals[i].check];
  $("checks").value=JSON.stringify(next,null,2);
  $("checkSummary").innerHTML=next.map(c=>tag(describeCheck(c))).join(" ");
};
actions.createTest=async()=>{
  const checks=[...bodyChecks("builder"),...parse("checks",[])];
  if(value("expected")) checks.unshift({kind:"status",op:"eq",expected:+value("expected")});
  const follow=value("follow")?{requestId:value("follow"),pointer:value("pointer"),parameter:value("parameter"),type:value("captureType"),status:+value("getStatus")}:undefined;
  const x=await call("createTest",{id:requestItem.id,checks,follow,accepted,scenario:value("scenario"),auditId:observedId});
  await refresh();await actions.suite(x.id);
};
act(actions.home);
