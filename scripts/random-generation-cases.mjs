// Seeded, synthetic generation corpus. The model never supplies the oracle.
export function randomGenerationCases(seed,count) {
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff||!Number.isInteger(count)||count<1||count>32)throw Error("Invalid seed/count");
  let state=seed>>>0;
  const next=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state;};
  const pick=a=>a[next()%a.length];
  const cases=[];
  for(let i=0;i<count;i++){
    const name=pick(["Review report","Alpha","Budget plan","Release checklist","Meeting notes","QA audit"])+" "+(i+1);
    const second=pick(["Beta","Follow-up","Draft","Invoice"])+" "+(i+1);
    const add=n=>pick([`Add a task called "${n}".`,`Create a task named "${n}".`,`Enter "${n}" into the task field and add it.`]);
    const visible=n=>pick([`Verify "${n}" is visible.`,`Check that "${n}" appears in the task list.`]);
    const status=(tasks,done)=>`Verify the status equals "${tasks} ${tasks===1?"task":"tasks"}, ${done} completed".`;
    const complete=n=>pick([`Mark "${n}" complete.`,`Complete the task named "${n}".`]);
    const remove=n=>pick([`Delete "${n}".`,`Remove the task named "${n}".`]);
    // Cycle families to guarantee breadth rather than rely on random chance.
    const family=i%5;
    let clauses,expected;
    if(family===0){clauses=[add(name),visible(name)];expected={fills:[name],visible:[name],statuses:[]};}
    if(family===1){clauses=[add(name),complete(name),status(1,1)];expected={fills:[name],visible:[],statuses:["1 task, 1 completed"],complete:[name]};}
    if(family===2){clauses=[add(name),add(second),visible(name),visible(second),status(2,0)];expected={fills:[name,second],visible:[name,second],statuses:["2 tasks, 0 completed"]};}
    if(family===3){clauses=[add(name),visible(name),complete(name),status(1,1),remove(name),status(0,0)];expected={fills:[name],visible:[name],statuses:["1 task, 1 completed","0 tasks, 0 completed"],complete:[name],remove:[name]};}
    if(family===4){clauses=[status(0,0),add(name),status(1,0)];expected={fills:[name],visible:[],statuses:["0 tasks, 0 completed","1 task, 0 completed"]};}
    cases.push({id:"RND-"+String(i+1).padStart(3,"0"),title:["Add and verify","Complete and count","Two tasks","Full lifecycle","Initial and final status"][family],mode:"local",url:"http://127.0.0.1:3000/",instructions:clauses.join(pick([" ","\n"])),expected,seed,family});
  }
  return cases;
}
// Deliberately partial static oracle. No claim of runtime correctness or full semantic fidelity.
export function generationChecks(definition,expected){
  if(!expected)return null;
  const actions=definition.steps.map(s=>s.action);
  const fills=actions.filter(a=>a.kind==="fill").map(a=>a.value);
  const statuses=actions.filter(a=>a.kind==="assert-text"&&(a.match??"exact")==="exact").map(a=>a.expected);
  const issues=[];
  if(JSON.stringify(fills)!==JSON.stringify(expected.fills))issues.push("Fill values/order differ");
  let cursor=0;for(const value of statuses)if(value===expected.statuses[cursor])cursor++;
  if(cursor!==expected.statuses.length)issues.push("Missing or out-of-order exact status assertions");
  for(const name of expected.visible){
    const found=actions.some(a=>(a.kind==="assert-visible"&&((a.target?.by==="text"&&a.target.value===name)||a.target?.hasText===name))||(a.kind==="assert-text"&&a.expected===name));
    if(!found)issues.push("Missing explicit named assertion: "+name);
  }
  return {passed:issues.length===0,issues,scope:"partial static checks: fills and explicit assertions only; completion/deletion and locator correctness unverified"};
}
