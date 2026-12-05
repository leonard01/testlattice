// Independent, hand-authored expectations for the controlled laboratory.
// Coverage tags identify intended stimulus, not verified locator coverage.
const make=(id,title,instructions,expected,coverage)=>({id,title,instructions,expected,coverage,mode:"local",url:"http://127.0.0.1:3200/"});
const a=(kind,fields={})=>({kind,...fields});
export const capabilityCases=[
 make("C01","Accessible button","Click the Save record button. Verify the text of Save result equals Saved.",[a("click"),a("assert-text",{expected:"Saved",match:"exact"})],["role:button","click","assert-text:exact"]),
 make("C02","Associated label","Enter Test person into the field labelled Full name. Verify that the Submit details button is visible.",[a("fill",{value:"Test person"}),a("assert-visible")],["label","fill","assert-visible"]),
 make("C03","Placeholder","Fill the field with placeholder Search records with Notebook. Verify Reference text is visible.",[a("fill",{value:"Notebook",targetBy:"placeholder",targetValue:"Search records"}),a("assert-visible")],["placeholder","fill","text"]),
 make("C04","Accessible name","Click the button with accessible name Publish record. Verify Reference text is visible.",[a("click"),a("assert-visible")],["role:button","name","click"]),
 make("C05","Textarea","Enter Example notes into Notes. Verify Submit details is visible.",[a("fill",{value:"Example notes"}),a("assert-visible")],["role:textbox","label","fill"]),
 make("C06","Checkbox","Check Subscribe. Uncheck Subscribe. Verify Submit details is visible.",[a("check"),a("uncheck"),a("assert-visible")],["role:checkbox","check","uncheck"]),
 make("C07","Radio and selection","Select Express delivery using its radio button. Select North from Region. Verify Submit details is visible.",[a("check",{alternativeKinds:["click"]}),a("select-option"),a("assert-visible")],["role:radio","role:combobox","select-option"]),
 make("C08","Keyboard field","Enter Hello into Keyboard field. Press Enter in that same field. Verify the keyboard result equals Enter.",[a("fill",{value:"Hello"}),a("press",{key:"Enter"}),a("assert-text",{expected:"Enter",match:"exact"})],["press:Enter","fill","same-field"]),
 make("C09","List item scope","Within the list item Project Beta, click Archive. Verify the scoped action result equals Project Beta: Archive.",[a("click",{within:{role:"listitem",text:"Project Beta"}}),a("assert-text",{expected:"Project Beta: Archive",match:"exact"})],["within:listitem","role:button","click"]),
 make("C10","Article scope","Within the article Article Beta, click Bookmark. Verify the scoped action result equals Article Beta: Bookmark.",[a("click",{within:{role:"article",text:"Article Beta"}}),a("assert-text",{expected:"Article Beta: Bookmark",match:"exact"})],["within:article","click"]),
 make("C11","Row scope","Within the row Order Beta, click Inspect. Verify the scoped action result equals Order Beta: Inspect.",[a("click",{within:{role:"row",text:"Order Beta"}}),a("assert-text",{expected:"Order Beta: Inspect",match:"exact"})],["within:row","click"]),
 make("C12","Group scope","Within the group Group Beta, click Activate. Verify the scoped action result equals Group Beta: Activate.",[a("click",{within:{role:"group",text:"Group Beta"}}),a("assert-text",{expected:"Group Beta: Activate",match:"exact"})],["within:group","click"]),
 make("C13","Ordinal","Click the second Duplicate action button. Verify the ambiguity result equals Action 2.",[a("click",{nth:1}),a("assert-text",{expected:"Action 2",match:"exact"})],["nth","click"]),
 make("C14","Delayed control","Click Reveal delayed control. Click Delayed action when it appears. Verify the dynamic result equals Delayed action completed.",[a("click"),a("click"),a("assert-text",{expected:"Delayed action completed",match:"exact"})],["dynamic:delayed","click"]),
 make("C15","Contains","Verify Order confirmed successfully contains the text Order confirmed.",[a("assert-text",{expected:"Order confirmed",match:"contains"})],["assert-text:contains"]),
 make("C16","Count","Verify there are exactly two Duplicate action buttons.",[a("assert-count",{expected:2})],["assert-count","role:button"]),
 make("C17","Navigation","Click Open details page. Verify the URL ends up at /next?view=details#summary and verify Details ready is visible.",[a("click"),a("assert-url",{expectedPath:"/next?view=details#summary"}),a("assert-visible")],["assert-url","navigation"]),
 make("C18","Task lifecycle","Add a task called Review report. Mark Review report complete. Verify the task status equals 1 task, 1 completed. Delete Review report. Verify the task status equals 0 tasks, 0 completed.",[a("fill",{value:"Review report"}),a("check"),a("assert-text",{expected:"1 task, 1 completed",match:"exact"}),a("click"),a("assert-text",{expected:"0 tasks, 0 completed",match:"exact"})],["workflow","check","click","assert-text:exact"])
];
// Ordered subsequence check, NOT a complete semantic or browser execution oracle.
export function checkCapabilityDraft(definition,expected,base){
 const actions=definition.steps.map(s=>s.action);let cursor=0;const issues=[];
 const matches=(actual,required)=>{
  if(actual.kind!==required.kind&&!required.alternativeKinds?.includes(actual.kind))return false;
  for(const field of ["value","key","expected"])if(field in required&&actual[field]!==required[field])return false;
  if(required.match&&(actual.match??"exact")!==required.match)return false;
  if(required.scope!==undefined&&actual.scope!==required.scope)return false;
  if(required.targetBy&&actual.target?.by!==required.targetBy)return false;
  if(required.targetValue&&actual.target?.value!==required.targetValue)return false;
  if(required.targetName){
   const target=actual.target;
   if(!target||!["role","label","placeholder","text","intent"].includes(target.by))return false;
   if((target.by==="role"?target.name:target.value)!==required.targetName)return false;
   if(target.role&&required.targetRoles?.length&&!required.targetRoles.includes(target.role))return false;
   if(required.targetStrategies&&!required.targetStrategies.includes(target.by))return false;
  }
  if(required.urlPath){try{if(new URL(actual.url,base).href!==new URL(required.urlPath,base).href)return false;}catch{return false;}}
  if(required.nth!==undefined&&actual.target?.nth!==required.nth)return false;
  if(required.within&&(actual.target?.within?.role!==required.within.role||actual.target?.within?.text!==required.within.text))return false;
  if(required.expectedPath){try{if(new URL(actual.expected,base).href!==new URL(required.expectedPath,base).href)return false;}catch{return false;}}
  return true;
 };
 for(const requirement of expected){
  const index=actions.findIndex((action,i)=>i>=cursor&&matches(action,requirement));
  if(index<0){issues.push({missing:requirement});continue;}
  cursor=index+1;
 }
 return {passed:issues.length===0,issues,scope:"Partial ordered structural checks; additional actions, target identity and browser behaviour require independent verification"};
}

// Secondary identity audit. Keep the original structural verdict for comparable
// baselines; these checks are independent, intentionally stricter diagnostics.
// A plausible name is not proof of a unique, actionable DOM match.
const identityRules={
 C01:[["click","Save record",["button"]],["assert-text","Save result",["status"]]],
 C02:[["fill","Full name",["textbox"]],["assert-visible","Submit details",["button"]]],
 C03:[["fill","Search records",["textbox"]],["assert-visible","Reference text",[]]],
 C04:[["click","Publish record",["button"]],["assert-visible","Reference text",[]]],
 C05:[["fill","Notes",["textbox"]],["assert-visible","Submit details",["button"]]],
 C06:[["check","Subscribe",["checkbox"]],["uncheck","Subscribe",["checkbox"]],["assert-visible","Submit details",["button"]]],
 C07:[["radio","Express delivery",["radio"]],["select-option","Region",["combobox"],"north"],["assert-visible","Submit details",["button"]]],
 C08:[["fill","Keyboard field",["textbox"]],["press","Keyboard field",["textbox"]]],
 C09:[["click","Archive",["button"]]],
 C10:[["click","Bookmark",["button"]]],
 C11:[["click","Inspect",["button"]]],
 C12:[["click","Activate",["button"]]],
 C13:[["click","Duplicate action",["button"]]],
 C14:[["click","Reveal delayed control",["button"]],["click","Delayed action",["button"]]],
 C15:[["assert-text","Order confirmed successfully",[]]],
 C16:[["assert-count","Duplicate action",["button"]]],
 C17:[["click","Open details page",["link"]],["assert-visible","Details ready",[]]],
 C18:[["fill","Task name",["textbox"],"Review report"],["click","Add task",["button"]],["complete","Complete Review report",["checkbox"]],["assert-text",null,[],"1 task, 1 completed"],["click","Delete task",["button"],undefined,{role:"listitem",text:"Review report"}],["assert-text",null,[],"0 tasks, 0 completed"]]
};
export function auditCapabilityIdentity(id,definition){
 const rules=identityRules[id];
 if(!rules)return null;
 const actions=definition.steps.map(s=>s.action);
 const issues=[],matched=[];
 let cursor=0;
 for(const [kind,name,roles,value,within] of rules){
  const acceptableKinds=kind==="radio"?["click","check"]:kind==="complete"?["check"]:[kind];
  const index=actions.findIndex((action,i)=>{
   if(i<cursor||!acceptableKinds.includes(action.kind))return false;
   const target=action.target;
   if(!target)return false;
   // C18 binds workflow assertions to their actual place in the sequence.
   if(name===null)return action.expected===value&&(action.match??"exact")==="exact";
   if(target.role&&roles.length&&!roles.includes(target.role))return false;
   if(id==="C17"&&kind==="click"&&!["text","intent"].includes(target.by))return false;
   if(kind==="radio"&&!["role","label"].includes(target.by))return false;
   if(kind==="radio"&&target.by==="role"&&target.role!=="radio")return false;
   // Role/name, visible text, labels and intent are possible candidate
   // descriptions. A separate execution oracle verifies actual resolution.
   if(!["role","label","placeholder","text","intent"].includes(target.by))return false;
   const named=(target.by==="role"?target.name:target.value)===name;
   const scopedTask=id==="C18"&&target.by==="role"&&target.within?.role==="listitem"&&target.within?.text==="Review report"&&!target.hasText&&target.nth===undefined;
   // The fixture has one checkbox and one button per task row. A scoped role
   // without an invented accessible name is a valid dynamic locator.
   const scopedDynamic=scopedTask&&target.name===undefined&&((kind==="complete"&&target.role==="checkbox")||(name==="Delete task"&&target.role==="button"));
   if(!named&&!scopedDynamic)return false;
   if(kind==="complete"&&(target.hasText||target.nth!==undefined||(target.within&&!scopedTask)))return false;
   if(value!==undefined&&action.value!==value)return false;
   if(within&&(target.within?.role!==within.role||target.within?.text!==within.text))return false;
   return true;
  });
  if(index<0)issues.push({kind,name,roles,...(value===undefined?{}:name===null?{expected:value}:{value}),...(within?{within}:{})});
  else{matched.push({kind,name,step:index+1,strategy:actions[index].target.by});cursor=index+1;}
 }
 return {passed:issues.length===0,issues,matched,scope:"Named-target and option-value diagnostics only; exact DOM resolution, scope, extra actions and runtime effects are not established"};
}
