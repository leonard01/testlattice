import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {makeExecutionApproval} from "../../dist/execution-approval.js";
import {makeGenerationMemoryTrace,memoryTraceEntry,memoryTraceSource,saveGenerationMemoryTrace,readGenerationMemoryTrace} from "../../dist/generation-memory-trace.js";

test("generation provenance records bounded fingerprinted context, not raw prompt content",async()=>{
 const workspace=await mkdtemp(join(tmpdir(),"generation-memory-trace-"));
 try{
  const operationId="8f22b9ae-9d52-4bca-8293-8b9bc87025df",runId="7f22b9ae-9d52-4bca-8293-8b9bc87025df";
  const approval=makeExecutionApproval(runId,{status:"passed",steps:[{id:"private step",status:"passed"}]},"private step");
  const hint="private locator and secret data".repeat(30);
  const entry=memoryTraceEntry("control",hint,[memoryTraceSource("private source identity",approval)]);
  assert.equal(entry.hintFingerprint,createHash("sha256").update(hint.slice(0,350)).digest("hex"));
  const trace=makeGenerationMemoryTrace(operationId,"https://private.example.test/path?secret=1",true,[entry]);
  await saveGenerationMemoryTrace(workspace,trace);
  assert.deepEqual(await readGenerationMemoryTrace(workspace,operationId),trace);
  const raw=await readFile(join(workspace,"generation-memory-traces",operationId+".json"),"utf8");
  for(const text of ["private locator","private source identity","private step","private.example.test","secret=1"])assert.ok(!raw.includes(text));
  assert.deepEqual(makeGenerationMemoryTrace(operationId,"https://example.test",false,[entry]).entries,[]);
  assert.equal(await readGenerationMemoryTrace(workspace,runId),null);
  await assert.rejects(()=>readGenerationMemoryTrace(workspace,"../secret"));
 }finally{await rm(workspace,{recursive:true,force:true});}
});
