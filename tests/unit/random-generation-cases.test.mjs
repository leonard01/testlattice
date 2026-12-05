import test from "node:test";
import assert from "node:assert/strict";
import {randomGenerationCases,generationChecks} from "../../scripts/random-generation-cases.mjs";
test("seed reproduces instructions and independent expected data",()=>{
 const a=randomGenerationCases(42,32);
 assert.deepEqual(a,randomGenerationCases(42,32));
 assert.notDeepEqual(a,randomGenerationCases(43,32));
 assert.equal(new Set(a.map(x=>x.id)).size,32);
 assert.equal(new Set(a.map(x=>x.family)).size,5);
 for(const c of a)for(const value of c.expected.fills)assert.ok(c.instructions.includes(value));
});
test("seed and corpus size bounded",()=>{
 for(const [seed,count] of [[-1,2],[0,0],[0,33],[1.5,2]])assert.throws(()=>randomGenerationCases(seed,count));
});
test("static checks reject missing expected values and exact assertions",()=>{
 const expected={fills:["Alpha"],visible:["Alpha"],statuses:["1 task, 0 completed"]};
 const steps=[{action:{kind:"fill",value:"Alpha"}},{action:{kind:"assert-visible",target:{by:"text",value:"Alpha"}}},{action:{kind:"assert-text",expected:"1 task, 0 completed",match:"exact"}}];
 assert.equal(generationChecks({steps},expected).passed,true);
 assert.equal(generationChecks({steps:steps.slice(1)},expected).passed,false);
 assert.equal(generationChecks({steps:steps.slice(0,2)},expected).passed,false);
 assert.equal(generationChecks({steps:steps.map(s=>s.action.kind==="assert-text"?{action:{...s.action,match:"contains"}}:s)},expected).passed,false);
});
