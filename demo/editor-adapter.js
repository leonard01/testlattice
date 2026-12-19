// Same definition object in both editors. Reconstruct from the displayed
// sequence as a guard against dropped, duplicated or mis-associated steps.
export function verifyProjection(view, rows) {
  const {definition,flowSource} = view;
  const steps = rows.filter(row=>row.step);
  const initial = flowSource ? [definition.steps[0]] : [];
  const restored = {...view,definition:{...definition,steps:[...initial,...steps.map(row=>row.step)]}};
  if (flowSource) restored.flowSource = {...flowSource,steps:steps.map(row=>row.source)};
  if (new Set(definition.steps.map(s=>s.id)).size !== definition.steps.length ||
      JSON.stringify(restored) !== JSON.stringify(view))
    throw Error("Cannot preserve every step and binding in order. Keep editing in Standard editor.");
}

// Coordinates are keyed by step/instance, never by ordinal. Keep the old
// positions, then place only new rows in free grid cells.
export function reconcileLayout(initial, previous, width, height) {
  const result = new Map();
  for (const key of initial.keys()) if (previous.has(key)) result.set(key,previous.get(key));
  for (const [key,point] of initial) {
    if (result.has(key)) continue;
    let {x,y} = point;
    while ([...result.values()].some(p=>Math.abs(p.x-x)<width && Math.abs(p.y-y)<height)) y += height + 40;
    result.set(key,{x,y});
  }
  return result;
}

export function safeStandardView(view, sensitive) {
  const {definition,flowSource} = view;
  const blocks = definition.steps.map(({description,action},i)=>({
    value:action.value,description:[description,JSON.stringify(action.target),flowSource?.steps[i-1]?.element].join(" "),
  }));
  if (sensitive({view,blocks}) || blocks.some(b=>b.value !== undefined &&
      /password|passcode|username|one.time|credential|secret|login|verification.code|auth.token|\botp\b/i.test(b.description)) ||
      (blocks.some(b=>/password|sign.in|login/i.test(b.description)) &&
       blocks.some(b=>b.value !== undefined && /email|user|account/i.test(b.description))))
    throw Error("Possible credential content. Keep this test in Standard editor and remove sensitive input.");
  for (const [i,step] of definition.steps.entries()) {
    if (!["navigate","click","check","uncheck","fill","select-option","press","hover","assert-url",
        "assert-text","assert-visible","assert-count"].includes(step.action.kind))
      throw Error("Step "+(i+1)+" uses an unsupported action. The source is unchanged.");
  }
  if (definition.steps[0]?.action.kind !== "navigate")
    throw Error("No explicit initial navigation. Keep this test in Standard editor.");
}
