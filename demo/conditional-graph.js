// Structured, single-entry regions. Visit every vertex once, even with many
// sequential forks. A Join can only be consumed by its matching IF.
export function branchPlan(blocks, links) {
  const items = new Map(blocks.map(b => [b.key,b]));
  const next = new Map(), prior = new Map(), incoming = new Map(), outgoing = new Map();
  const order = [], ancestors = new Map(), joins = new Map();
  const result = {order, ancestors, joins, incoming, outgoing, next, prior, fragments:[order]};
  function requirePath(ok, key, message) {
    if (!ok) throw Error(key + " · " + message);
  }
  try {
    requirePath(items.size === blocks.length,"Start","Duplicate node identity.");
    items.set("start",{kind:"Start"});
    items.set("end",{kind:"End"});
    for (const key of items.keys()) { incoming.set(key,[]); outgoing.set(key,[]); }
    for (const edge of links) {
      requirePath(items.has(edge.from) && items.has(edge.to),edge.from,"Unknown connection.");
      outgoing.get(edge.from).push(edge);
      incoming.get(edge.to).push(edge.from);
    }
    for (const [id,b] of items) {
      const ins = incoming.get(id), outs = outgoing.get(id);
      if (b.kind === "IF") {
        requirePath(outs.length === 2 && outs.some(e=>e.arm==="TRUE") && outs.some(e=>e.arm==="FALSE"),id,
          "Connect exactly one TRUE and one FALSE output.");
        requirePath(items.get(b.join)?.kind==="Join" && !joins.has(b.join),id,"Choose a unique Join.");
        joins.set(b.join,id);
      } else {
        requirePath(outs.length === (id==="end"?0:1) && !outs[0]?.arm,id,"Check outgoing connection.");
        if (outs.length) next.set(id,outs[0].to);
      }
      requirePath(ins.length === (id==="start"?0:b.kind==="Join"?2:1),id,"Check incoming connections.");
      if (ins.length===1) prior.set(id,ins[0]);
    }
    function visit(key, scope) {
      requirePath(!ancestors.has(key),key,"Cycles and overlapping branches are unsupported.");
      ancestors.set(key,scope);
      order.push(key);
    }
    function walk(key, stop, scope) {
      while (key !== stop) {
        const b = items.get(key);
        requirePath(b && b.kind!=="Join" && key!=="end",key,"Return each arm to its own Join.");
        visit(key,scope);
        if (b.kind==="IF") {
          requirePath(scope.length<3,key,"At most three nested IF levels.");
          for (const arm of ["TRUE","FALSE"]) {
            const edge = outgoing.get(key).find(e=>e.arm===arm);
            walk(edge.to,b.join,[...scope,{id:key,arm}]);
          }
          key = b.join;
          visit(key,scope);
        }
        key = next.get(key);
      }
    }
    walk("start","end",[]);
    visit("end",[]);
    for (const id of items.keys()) requirePath(ancestors.has(id),id,"Unreachable node.");
    return {...result,complete:true};
  } catch (error) {
    return {...result,complete:false,error:error.message};
  }
}

export const observations = ["exists","not exists","visible","not visible","text equals","text contains","text excludes",
  "URL matches","count","enabled","disabled","checked","unchecked","input value"];
export function compatibleCondition(type,target) {
  if (type==="checked" || type==="unchecked") return target==="checkbox";
  if (type==="input value") return target==="textbox";
  if (type==="enabled" || type==="disabled") return ["button","textbox","checkbox","radio","dropdown","number"].includes(target);
  return true;
}

export function conditionProblem(b,catalogue) {
  if (!b.page || !b.condition || ![0,1000,3000,5000,10000].includes(b.timeoutMs)) return "Choose a page, condition and timeout.";
  let count = 0;
  function problem(node) {
    if (node.children) {
      if (!node.children.length) return "Add an observation or remove the empty group.";
      for (const child of node.children) {
        const issue = problem(child);
        if (issue) return issue;
      }
      return "";
    }
    if (++count>10) return "Use at most ten observations in each IF.";
    const {type,target,expected,compare} = node;
    if (type==="URL matches") {
      try {
        const url = new URL(expected,b.page);
        if (expected && expected.trim()===expected && !target && !compare &&
            url.origin===new URL(b.page).origin && !url.username && !url.password) return "";
      } catch {}
      return "Enter an exact URL or path on this origin.";
    }
    const saved = catalogue?.elements.find(t=>t.id===target?.id);
    if (!target || !saved || target.page!==b.page || target.revision!==catalogue.elementRevision ||
        saved.targetIdentity!==target.targetIdentity || saved.name!==target.name || saved.type!==target.type ||
        !compatibleCondition(type,target.type) || /password|passcode|one.time.code|user.?name|login|token|credential|secret/i.test(target.name))
      return "Select a compatible, current non-credential element.";
    if (type==="count") return compare && /^(0|[1-9]\d{0,3})$/.test(expected) ? "" : "Enter a count from 0 to 9999 and a comparison.";
    const value = type.startsWith("text ") || type==="input value";
    if (compare || value!==(expected!==undefined) || (type==="text contains" || type==="text excludes") && expected==="")
      return "Check the expected value and comparison.";
    return "";
  }
  return problem(b.condition);
}

export function conditionSummary(node) {
  if (!node) return "Configure condition";
  if (node.children) return "(" + (node.children.map(conditionSummary).join(" "+node.op+" ") || "Empty group") + ")";
  return [node.target?.name,node.type,node.compare,node.expected===undefined ? "" : JSON.stringify(node.expected)]
    .filter(Boolean).join(" ");
}
