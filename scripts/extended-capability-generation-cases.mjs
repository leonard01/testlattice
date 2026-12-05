// Extended generation-only cases. The original 18-case baseline is frozen.
import {readFileSync} from "node:fs";
const matrix=JSON.parse(readFileSync(new URL("../tests/capabilities/matrix.json",import.meta.url),"utf8"));
const make=(id,title,fixturePath,instructions,expected,coverage)=>({
 id,title,fixturePath,instructions,expected,coverage,mode:"local",url:"http://127.0.0.1:3200"+fixturePath
});
const a=(kind,fields={})=>({kind,...fields});
const named=(kind,name,roles=[],fields={})=>a(kind,{targetName:name,targetRoles:roles,...fields});
const exact=expected=>a("assert-text",{expected,match:"exact"});
const keyboard=matrix.keys.map((key,i)=>make(
 "K"+String(i+1).padStart(2,"0"),"Keyboard: "+key,"/focused?module=form",
 'Press the '+key+' key in the field labelled Keyboard field. Verify the keyboard result equals "'+key+'".',
 [named("press","Keyboard field",["textbox"],{key}),exact(key)],["press","key:"+key]
));
export const extendedCapabilityCases=[
 ...keyboard,
 make("X01","Hover reveal","/widgets",
 'Hover over the Help button. Verify the tooltip text "Use synthetic data only" is visible.',
 [named("hover","Help",["button"],{targetStrategies:["role","text"]}),named("assert-visible","Use synthetic data only",[])],
 ["hover","assert-visible","widget:tooltip"]),
 make("X02","Native dropdown option value","/native",
 'Select Green from Native single selection. Verify the selection status equals "single-select: g".',
 [named("select-option","Native single selection",["combobox"],{value:"g"}),exact("single-select: g")],
 ["select-option","native-select","option-value"]),
 make("X03","Custom dropdown option","/widgets",
 'Open the Choose plan dropdown. Click the Professional option. Verify the plan status equals "Selected plan: Professional".',
 [named("click","Choose plan",["combobox"]),named("click","Professional",["option"]),exact("Selected plan: Professional")],
 ["click","custom-combobox","option"]),
 make("X04","Autocomplete dynamic option","/widgets",
 'Enter "Ce" in the City field. Click the Cebu suggestion. Verify the city status equals "Selected city: Cebu".',
 [named("fill","City",["combobox","textbox"],{value:"Ce"}),named("click","Cebu",["option"]),exact("Selected city: Cebu")],
 ["fill","click","autocomplete","state:dynamic"]),
 make("X05","Replaced control","/focused?module=dynamic",
 'Click Replace control. Click Replacement control after it appears. Verify the dynamic result equals "Replacement clicked".',
 [named("click","Replace control",["button"]),named("click","Replacement control",["button"]),exact("Replacement clicked")],
 ["click","state:replaced"]),
 make("X06","Zero matching elements","/focused?module=assertion",
 'Verify that the number of elements matching the exact text "Nonexistent fixture record" is zero.',
 [named("assert-count","Nonexistent fixture record",[],{expected:0,targetBy:"text"})],
 ["assert-count","zero-count","text"]),
 make("X07","Scoped checkbox state","/focused?module=scope",
 'Within the list item Project Beta, check Complete project, then uncheck Complete project in that same list item. Verify Project Beta is visible.',
 [named("check","Complete project",["checkbox"],{within:{role:"listitem",text:"Project Beta"}}),named("uncheck","Complete project",["checkbox"],{within:{role:"listitem",text:"Project Beta"}}),named("assert-visible","Project Beta",[])],
 ["check","uncheck","within:listitem"]),
 make("X08","Direct same-origin navigation","/focused?module=navigation",
 'Navigate to /next?view=details#summary. Verify the resulting URL is /next?view=details#summary. Verify Details ready is visible.',
 [a("navigate",{urlPath:"/next?view=details#summary"}),a("assert-url",{expectedPath:"/next?view=details#summary"}),named("assert-visible","Details ready",[])],
 ["navigate","assert-url","assert-visible"])
];
