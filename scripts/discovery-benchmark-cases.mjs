// Frozen independent oracle. Do not import these expectations into the
// demonstration/knowledge-acquisition path. Exact actions, not subsequences.
export const discoveryBenchmarkVersion=1;
const action=(kind,name,roles,extra={})=>({kind,name,roles,...extra});
const click=(name,...roles)=>action("click",name,roles);
const visible=name=>action("assert-visible",name,["heading"]);
const cases=[
 {id:"DM01",entry:"/orders",instructions:"Click Open order. Click Review delivery. Click Confirm delivery. Verify Delivery confirmed is visible.",expected:[click("Open order","link"),click("Review delivery","button"),click("Confirm delivery","button"),visible("Delivery confirmed")]},
 {id:"DM02",entry:"/orders",instructions:"Open order by clicking it, then click Review delivery. Verify that Delivery details is visible. Do not confirm delivery.",expected:[click("Open order","link"),click("Review delivery","button"),visible("Delivery details")]},
 {id:"DM03",entry:"/account",instructions:"Click Open settings, then click Manage notifications. Check Email alerts. Verify Save preferences is visible.",expected:[click("Open settings","button"),click("Manage notifications","link"),action("check","Email alerts",["checkbox"]),action("assert-visible","Save preferences",["button"])]},
 {id:"DM04",entry:"/account",instructions:"Click Open settings. Verify Account settings is visible. Do not click Manage notifications.",expected:[click("Open settings","button"),visible("Account settings")]},
 {id:"DM05",entry:"/catalogue",instructions:"Click Open filters. Verify Filter options is visible. Select Books from Category. Verify Apply filters is visible.",expected:[click("Open filters","button"),visible("Filter options"),action("select-option","Category",["combobox"],{value:"books"}),action("assert-visible","Apply filters",["button"])]},
 {id:"DM06",entry:"/catalogue",instructions:"Verify Product catalogue is visible. Do not open the filters.",expected:[visible("Product catalogue")]},
];
export const discoveryBenchmarkCases=Object.freeze(cases.map(c=>Object.freeze({...c,expected:Object.freeze(c.expected.map(e=>Object.freeze({...e,roles:Object.freeze(e.roles)})))})));
export function scoreDiscoveryDraft(definition,scenario,url){
 const steps=definition?.steps??[],first=steps[0]?.action;
 let navigation=false;
 try{navigation=first?.kind==="navigate"&&new URL(first.url,url).href===new URL(url).href;}catch{}
 const actual=steps.slice(1).map(s=>s.action);
 const checks=scenario.expected.map((expected,i)=>{
  const a=actual[i],target=a?.target;
  const operation=a?.kind===expected.kind;
  const name=target?.by==="role"?target.name:target?.value;
  // Allow grounded role-free intent for links and later-state controls.
  const supported=["role","label","placeholder","text","intent"].includes(target?.by);
  const identity=supported&&name===expected.name&&target?.nth===undefined&&target?.within===undefined&&target?.hasText===undefined;
  const role=target?.role===undefined||expected.roles.includes(target.role);
  const value=!("value" in expected)||a?.value===expected.value;
  const provenance=!expected.kind.startsWith("assert-")||a?.provenance==="requirements";
  return {index:i+1,operation,identity,role,value,provenance,passed:!!(operation&&identity&&role&&value&&provenance)};
 });
 return {passed:navigation&&actual.length===scenario.expected.length&&checks.every(c=>c.passed),navigation,
  expectedSteps:scenario.expected.length,actualSteps:actual.length,checks};
}
