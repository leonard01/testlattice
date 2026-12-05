import type { PageSnapshot } from "./inspect.js";

/** Narrow draft-only recovery of explicit, independently grounded tester intent.
 * Never invent a target or drop a scope/ordinal. Review remains mandatory.
 */
export function recoverGroundedGeneration(value: unknown, requirements: string, snapshot: PageSnapshot): {value: unknown; repairs: string[]} {
  const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (!record(value) || !Array.isArray(value.steps)) return {value, repairs: []};
  const originalSteps = value.steps;
  const repairs: string[] = [];
  // Only the standalone imperative is supported; explicit link-role constraints,
  // complex clauses and duplicate controls are not eligible for conversion.
  const clauses = requirements.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/).map(s=>s.trim());
  const steps = value.steps.map((step: unknown, index: number) => {
    if (!record(step) || !record(step.action)) return step;
    const action = step.action;
    const target = action.target;
    if (action.kind !== "click" || !record(target)) return step;
    const name = target.by==="role" && target.role==="link" && Object.keys(target).every(k=>["by","role","name"].includes(k))
      ? target.name : target.by==="label" && Object.keys(target).every(k=>["by","value"].includes(k))
      ? target.value : undefined;
    if(typeof name!=="string"||!name.trim())return step;
    if (!clauses.some(clause => clause === "Click " + name + "." || clause === "Click " + name)) return step;
    const matches = snapshot.controls.filter(c=>c.name===name || c.visibleText===name);
    // A button's accessible name is not necessarily a form label. Repair
    // only an exact requested click, with unique initial-page evidence and
    // no associated label with that name anywhere in the snapshot.
    if(target.by==="label" && matches.length===1 &&
       matches[0].kind==="button" && matches[0].name===name &&
       !matches[0].hidden && !matches[0].disabled &&
       !snapshot.controls.some(c=>c.label===name || c.placeholder===name) &&
       originalSteps.slice(0,index).every(prior=>record(prior)&&record(prior.action)&&
         (prior.action.kind==="fill"||prior.action.kind==="select-option"||
          prior.action.kind==="check"||prior.action.kind==="uncheck"||
          (prior.action.kind==="navigate"&&prior===originalSteps[0]&&prior.action.url===snapshot.url)))){
      repairs.push("grounded-button-name:steps["+index+"].action.target");
      return {...step,action:{...action,target:{by:"role",role:"button",name}}};
    }
    if (matches.length !== 1 || matches[0].kind !== "link" || matches[0].visibleText !== name ||
        matches[0].hidden || matches[0].disabled || snapshot.sampleText.includes(name)) return step;
    repairs.push("grounded-link-text:steps["+index+"].action.target");
    return {...step, action:{...action,target:{by:"text",value:name}}};
  });
  // Repair only a single, explicit verification clause and single assertion
  // when no intermediate navigation could invalidate initial-page grounding.
  const verificationClauses=clauses.filter(c=>/^(?:Verify|Assert|Check that|Confirm that)\b/i.test(c));
  const assertionIndices=steps.flatMap((step:unknown,i:number)=>
    record(step)&&record(step.action)&&typeof step.action.kind==="string"&&step.action.kind.startsWith("assert-")?[i]:[]);
  const navigationCount=steps.filter((step:unknown)=>record(step)&&record(step.action)&&step.action.kind==="navigate").length;
  if(verificationClauses.length===1&&assertionIndices.length===1&&navigationCount===1){
    const index=assertionIndices[0];
    const step=steps[index];
    if(record(step)&&record(step.action)){
      const action=step.action;
      const target=action.target;
      // A role without any name, scope or position does not specify the
      // requested subject. Do not replace explicit targets or constraints.
      if(record(target)&&target.by==="role"&&target.role==="status"&&Object.keys(target).length===2){
        const clause=verificationClauses[0];
        const equality=/^Verify the text of ([^.\r\n]+) equals ([^.\r\n]+)\.?$/.exec(clause);
        const visibility=/^Verify (?:that )?([^.\r\n]+) is visible\.?$/.exec(clause);
        if(equality&&action.kind==="assert-text"&&action.expected===equality[2]&&
          (action.match===undefined||action.match==="exact")&&!Object.hasOwn(action,"scope")){
          const name=equality[1];
          const matches=snapshot.controls.filter(c=>c.kind==="status"&&c.name===name);
          if(matches.length===1&&!matches[0].hidden){
            repairs.push("explicit-status-subject:steps["+index+"].action.target");
            steps[index]={...step,action:{...action,target:{by:"role",role:"status",name}}};
          }
        }else if(visibility&&action.kind==="assert-visible"){
          const name=visibility[1];
          // Do not assume visible text and a named control are interchangeable.
          if(snapshot.sampleText.includes(name)&&!snapshot.controls.some(c=>c.name===name||c.visibleText===name)){
            repairs.push("explicit-visible-text-subject:steps["+index+"].action.target");
            steps[index]={...step,action:{...action,target:{by:"text",value:name}}};
          }
        }
      }
    }
  }
  // A narrowly defined one-assertion request explicitly supplies both the
  // target text and substring. Do not infer an expected value from the DOM.
  // Reject compound or dynamic requests rather than changing their meaning.
  const match = /^Verify ([^.\n\r]+) contains the text ([^.\n\r]+)\.?$/.exec(requirements.trim());
  if (match && steps.length === 2 && record(steps[0]) && record(steps[0].action) &&
      steps[0].action.kind==="navigate" && record(steps[1]) && record(steps[1].action)) {
    const [,subject,expected] = match;
    const step=steps[1];
    const action=step.action;
    if (!record(action)) return {value:repairs.length?{...value,steps}:value,repairs};
    const target=action.target;
    if (subject!==expected && subject.includes(expected) && snapshot.sampleText.includes(subject) &&
        action.kind==="assert-text" &&
        ((action.expected===subject && (action.match===undefined || action.match==="exact")) ||
         (action.expected===expected && action.match==="contains")) && !Object.hasOwn(action,"scope") &&
        record(target) && ((target.by==="role" && target.role==="status" &&
          Object.keys(target).every(k=>["by","role"].includes(k))) ||
          (target.by==="text" && target.value===subject && Object.keys(target).length===2 &&
           action.expected===subject && action.match!=="contains"))) {
      repairs.push("explicit-contains-comparison:steps[1].action");
      steps[1]={...step,action:{...action,target:{by:"text",value:subject},expected,match:"contains"}};
    }
  }
  return {value:repairs.length?{...value,steps}:value,repairs};
}
