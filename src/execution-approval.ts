import {createHash} from "node:crypto";
import {z} from "zod";
import type {RunReport} from "./domain.js";

const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
export const executionApprovalSchema=z.object({
 runId:z.string().uuid(),
 stepFingerprint:fingerprint,
 precedingStepFingerprints:z.array(fingerprint).max(99),
 runVerdict:z.enum(["passed","assertion-failed","execution-error"]),
 approvedAt:z.string().datetime()
}).strict();
export type ExecutionApproval=z.infer<typeof executionApprovalSchema>;
export const executionStepFingerprint=(runId:string,stepId:string)=>createHash("sha256").update(JSON.stringify([runId,stepId])).digest("hex");

/** Record execution context, not inferred causal relationships.
 * Never store descriptions, entered values or assertion expectations. */
export function makeExecutionApproval(runId:string,report:RunReport,stepId:string):ExecutionApproval{
 const index=report.steps.findIndex(step=>step.id===stepId);
 if(index<0||report.steps[index].status!=="passed"||report.steps.slice(0,index).some(s=>s.status!=="passed"))
  throw new Error("Only a passed step with a successful execution prefix can be approved");
 return executionApprovalSchema.parse({runId,stepFingerprint:executionStepFingerprint(runId,stepId),
  precedingStepFingerprints:report.steps.slice(0,index).map(s=>executionStepFingerprint(runId,s.id)),
  runVerdict:report.status,approvedAt:new Date().toISOString()});
}
