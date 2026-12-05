// This ledger distinguishes fixture smoke evidence from agent generation/execution.
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
const domain=JSON.parse(readFileSync(new URL("../tests/capabilities/web-domain.json",import.meta.url),"utf8"));
const matrix=JSON.parse(readFileSync(new URL("../tests/capabilities/matrix.json",import.meta.url),"utf8"));
const fixtureChecks=[
 {route:"/",test:"scripts/check-capability-site.mjs",ids:"click hover fill check uncheck select-one press-key state:duplicate state:delayed state:replaced state:label-associated state:placeholder-only state:hidden count follow-link url".split(" ")},
 {route:"/native",test:"scripts/check-capability-site.mjs",ids:"select-many upload-file set-color contenteditable toggle open-tab close-tab download reset submit".split(" ")},
 {route:"/widgets",test:"scripts/check-capability-site.mjs",ids:"attribute value expanded selected".split(" ")},
 {route:"/interactions",test:"scripts/check-capability-site.mjs",ids:"double-click right-click middle-click pointer-up drag-and-drop scroll focus chord tab-navigation text-selection accept-dialog dismiss-dialog prompt-response state:covered state:detached".split(" ")},
 {route:"/contexts",test:"scripts/check-capability-site.mjs",ids:"same-origin-frame nested-frame open-shadow closed-shadow custom-element svg canvas coordinate-click mathml pseudo-element virtualized-list responsive-layout title back".split(" ")}
];
const widgetSmoke={accordion:"/widgets",button:"/",checkbox:"/",combobox:"/widgets",dialog:"/native",disclosure:"/native",grid:"/widgets",link:"/",listbox:"/widgets","menu-button":"/widgets","radio-group":"/",slider:"/widgets",spinbutton:"/widgets",switch:"/widgets",tabs:"/widgets",tooltip:"/widgets","tree-view":"/widgets"};
const actionMap={navigate:"navigate",click:"click",hover:"hover",fill:"fill",check:"check",uncheck:"uncheck","select-option":"select-one",press:"press-key","assert-visible":"visible","assert-text":"text-exact","assert-count":"count","assert-url":"url"};
export function coverageLedger(){
 const schemaActions=new Set(matrix.actions.map(a=>actionMap[a.id]));
 schemaActions.add("text-contains");
 const rows=[];
 const add=(domain,id,fields)=>rows.push({domain,id,...fields});
 for(const item of domain.tags)add("html",item.tag,{disposition:item.disposition,fixture: "not-mapped",agent:"unassessed"});
 for(const item of domain.inputs)add("input",item.type,{disposition:item.disposition,fixture:"presence-checked",route:"/native",test:"scripts/check-capability-site.mjs",agent:"unassessed"});
 for(const item of domain.widgets)add("widget",item.id,{fixture:widgetSmoke[item.id]?"smoke-check-defined":"not-mapped",...(widgetSmoke[item.id]?{route:widgetSmoke[item.id],test:"scripts/check-capability-site.mjs"}:{}),agent:"unassessed"});
 for(const item of domain.capabilities){
  const fixtures=fixtureChecks.filter(x=>x.ids.includes(item.id));
  add("capability",item.id,{category:item.category,fixture:fixtures.length?"smoke-check-defined":"not-mapped",routes:fixtures.map(x=>x.route),...(fixtures.length?{test:fixtures[0].test}:{}),agent:schemaActions.has(item.id)?"schema-supported":item.agentStatus});
 }
 for(const item of domain.ariaRoles)add("aria-role",item.role,{fixture:"not-mapped",agent:item.explicitTarget||item.scopeTarget?"schema-supported":item.agentStatus});
 for(const item of domain.abstractAriaRoles)add("abstract-role",item.role,{disposition:item.disposition,fixture:"not-applicable",agent:"not-applicable"});
 for(const item of domain.legacyTags)add("legacy-html",item.tag,{disposition:item.disposition,fixture:"not-mapped",agent:"unassessed"});
 for(const id of domain.additionalDomains)add("additional-domain",id,{fixture:"not-mapped",agent:"unassessed"});
 return rows;
}
export function coverageSummary(rows=coverageLedger()){
 const domains=[...new Set(rows.map(r=>r.domain))];
 return domains.map(domain=>{const items=rows.filter(r=>r.domain===domain);return {domain,total:items.length,smokeDefined:items.filter(r=>r.fixture==="smoke-check-defined").length,presenceChecked:items.filter(r=>r.fixture==="presence-checked").length,notMapped:items.filter(r=>r.fixture==="not-mapped").length,notApplicable:items.filter(r=>r.fixture==="not-applicable").length,schemaSupported:items.filter(r=>r.agent==="schema-supported").length}});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const rows=coverageLedger();
 if(process.argv.includes("--json"))console.log(JSON.stringify(rows,null,2));
 else if(process.argv.includes("--gaps"))console.table(rows.filter(r=>r.fixture==="not-mapped").map(({domain,id,agent})=>({domain,id,agent})));
 else{console.log("Fixture mappings (defined checks, not a claim of passing agent generation/execution):");console.table(coverageSummary(rows));}
}
