type Identity={id:string;name:string};
type Outcome="passed"|"failed"|"cancelled"|"unavailable";
type Member={state:string;verdict?:string};

export const asRunKey=(suite:Identity)=>"as-run:"+JSON.stringify([suite.id,suite.name]);

// Current membership selects executions, never the evidence inside one.
// A run remains discoverable under its original suite even at zero matches.
export function batchInScope(batch:{entries:readonly {fileId:string}[];testSuite?:Identity},
    scope:string,current:ReadonlyMap<string,string>,valid:boolean) {
  if (!scope) return {};
  if (!valid) return;
  if (scope.startsWith("current:")) {
    const currentMembers=batch.entries.filter(entry=>current.get(entry.fileId)===scope).length;
    if (currentMembers || batch.testSuite && "current:"+batch.testSuite.id===scope) return {currentMembers};
  } else if (batch.testSuite && asRunKey(batch.testSuite)===scope) return {};
}

// Both the History row and the opened report use the recorded set.
export function recordedOutcome(entries:readonly Member[],recorded?:Outcome) {
  const total=entries.length;
  let passed=0,failed=0,errors=0,cancelled=0,unavailable=0;
  for (const entry of entries) {
    if (entry.state==="error") errors++;
    else if (entry.state==="finished") {
      if (entry.verdict==="passed") passed++;
      else if (entry.verdict==="assertion-failed" || entry.verdict==="execution-error") failed++;
      else if (entry.verdict==="cancelled") cancelled++;
      else unavailable++;
    }
  }
  const completed=passed+failed+errors+cancelled+unavailable;
  const verdict:Outcome=failed || errors || recorded==="failed" ? "failed" :
    cancelled || recorded==="cancelled" ? "cancelled" :
    !total || passed!==total || recorded==="unavailable" ? "unavailable" : "passed";
  return {verdict,summary:{total,completed,passed,failed,errors,remaining:total-completed,
    ...(unavailable ? {unavailable}:{}),...(cancelled ? {cancelled}:{})}};
}
