import { randomUUID } from "node:crypto";
import type { RunReport, StepResult } from "./domain.js";
import type { SealedIterations } from "./iteration-contract.js";
import type { resolveIterations } from "./iteration-plan.js";
import type { TextFieldFacts } from "./text-field-facts.js";
import { sensitiveDraft } from "../demo/visual-model.js";

export type FillEvidence = {
  method: "fill";
  requested?: string;
  observed?: string;
  difference: "exact" | "shorter-prefix" | "changed" | "rejected" | "unavailable" | "drift";
  validity?: { valid:boolean; valueMissing:boolean; tooShort:boolean; tooLong:boolean; patternMismatch:boolean; customError:boolean };
};
export type IterationVerdict = RunReport["status"] | "blocked" | "skipped" | "incomplete";
export type IterationAttempt = {
  rowId:string;
  attemptId?:string;
  verdict:IterationVerdict;
  durationMs?:number;
  tags:string[];
  fill?:FillEvidence;
  assertionId?:string;
  steps:StepResult[];
  reason?:string;
};
export type IterationGroup = {
  kind:"iteration-report/v1";
  datasetRevision:number;
  seed:string;
  approvalDigest:string;
  field:TextFieldFacts;
  fillStep:string;
  completion:"running" | "complete" | "cancelled" | "incomplete";
  rows:IterationAttempt[];
};

function safeValue(value: string | undefined) {
  return value === undefined || sensitiveDraft({blocks:[],value}) ||
    /\bbearer\s|password|passcode|secret|token|api.?key|authorization|\d{12}/i.test(value) ? undefined : value;
}

function safeStep(step:StepResult): StepResult {
  return {
    id:step.id,description:step.description,status:step.status,durationMs:step.durationMs,
    actionKind:step.actionKind,textMatch:step.textMatch,reach:step.reach,
    expected:safeValue(step.expected),observed:safeValue(step.observed),
    observedIsDiagnostic:step.observedIsDiagnostic,
    flowText:step.flowText?.evidence?.count === undefined ? undefined : { evidence:{
      count:step.flowText.evidence.count, partial:step.flowText.evidence.partial,
    } },
    error:step.status === "assertion-failed" ? "The approved expectation was not met." :
      step.status === "execution-error" ? "The reviewed action could not be completed." : undefined,
  };
}

export function iterationReport(base: RunReport, group: IterationGroup): RunReport {
  const rows = group.rows;
  const allPassed = group.completion === "complete" && rows.length > 0 && rows.every(row => row.verdict === "passed");
  const cancelled = group.completion === "cancelled";
  const status = allPassed ? "passed" : cancelled ? "cancelled" :
    rows.some(row => ["blocked","incomplete","execution-error","skipped"].includes(row.verdict)) ? "execution-error" : "assertion-failed";
  return {...base,status,cancelled,
    error:status === "passed" ? undefined : group.completion === "incomplete" ? "The iteration run was interrupted." : undefined,
    iterationGroup:structuredClone(group)};
}

export async function runIterations(options:{
  startedAt:string; approvalDigest:string; plan:SealedIterations;
  resolved:ReturnType<typeof resolveIterations>; signal:AbortSignal;
  execute:(row:ReturnType<typeof resolveIterations>[number], observe:(evidence:FillEvidence)=>void, unsafe:()=>void)=>Promise<RunReport>;
  checkpoint:(report:RunReport)=>Promise<void>;
  onTerminal:()=>void;
}) {
  const { resolved, plan, signal, execute, checkpoint } = options;
  const started = performance.now();
  const base:RunReport = {
    schemaVersion:1,testId:resolved[0].definition.id,title:resolved[0].definition.title,
    executionKind:"graphical",status:"execution-error",startedAt:options.startedAt,durationMs:0,steps:[],
    artifacts:{},evidenceErrors:[],
  };
  const group:IterationGroup = {
    kind:"iteration-report/v1",datasetRevision:plan.selection.dataset.revision,seed:plan.seed,
    approvalDigest:options.approvalDigest,field:plan.field,fillStep:plan.fillStep,completion:"running",
    rows:resolved.map(({row}) => ({rowId:row.id,tags:row.tags,verdict:"incomplete",steps:[]})),
  };
  const report = () => iterationReport({...base,durationMs:Math.round(performance.now()-started)},group);
  let unsafe = false;
  try {
    await checkpoint(report());
    for (const [index,row] of resolved.entries()) {
      if (signal.aborted || unsafe) break;
      const attempt = group.rows[index];
      attempt.attemptId = randomUUID();
      await checkpoint(report());
      if (signal.aborted) {
        delete attempt.attemptId;
        break;
      }
      const now = performance.now();
      let fill:FillEvidence|undefined;
      let policyBlocked = false;
      try {
        const result = await execute(row,evidence => {
          fill = { ...evidence, requested:safeValue(evidence.requested), observed:safeValue(evidence.observed) };
        },() => { policyBlocked = true; });
        attempt.steps = result.steps.map(safeStep);
        attempt.assertionId = row.assertionId;
        attempt.fill = fill ?? {method:"fill",requested:safeValue(row.row.value),difference:"unavailable"};
        const application = attempt.steps.find(step => step.id === row.assertionId);
        const cleanupFailed = result.evidenceErrors.some(message => /cleanup|window evidence/i.test(message));
        const drift = attempt.fill.difference === "drift";
        unsafe = cleanupFailed || drift || policyBlocked || (result.status === "execution-error" &&
          (!result.steps.length || result.steps[0].status !== "passed" || attempt.fill.difference === "unavailable"));
        const observedDifference = ["shorter-prefix","changed","drift"].includes(attempt.fill.difference);
        const missingApplicationEvidence = application?.status !== "passed" ||
          application.actionKind === "assert-text" && application.observed === undefined &&
          !(application.flowText?.evidence?.count && application.flowText.evidence.count > 0);
        attempt.verdict = result.status === "cancelled" ? "cancelled" :
          observedDifference || result.status === "passed" && (attempt.fill.difference !== "exact" ||
            attempt.fill.observed === undefined || missingApplicationEvidence) ? "blocked" : result.status;
        if (cleanupFailed) {
          attempt.verdict = "blocked";
          attempt.reason = "Browser cleanup could not be verified.";
        } else if (drift) attempt.reason = "The reviewed field identity or native constraints changed.";
        else if (policyBlocked) attempt.reason = "The browser refused to continue under the approved execution policy.";
        else if (observedDifference) attempt.reason = "The field retained a different value. Review the input handling.";
        else if (attempt.verdict === "blocked") attempt.reason = "Required input or application evidence was unavailable.";
      } catch {
        unsafe = true;
        attempt.verdict = signal.aborted ? "cancelled" : "execution-error";
        attempt.reason = "The browser could not complete this iteration.";
      }
      attempt.durationMs = Math.round(performance.now()-now);
      if (index + 1 === resolved.length || signal.aborted || unsafe) break;
      await checkpoint(report());
    }
  } catch {
    unsafe = true;
    base.evidenceErrors.push("The iteration journal could not be saved.");
  }
  for (const attempt of group.rows) {
    if (attempt.attemptId || attempt.verdict !== "incomplete") continue;
    attempt.verdict = "skipped";
    attempt.reason = signal.aborted ? "Cancelled before dispatch." : "Execution stopped after an unsafe or unavailable result.";
  }
  group.completion = signal.aborted ? "cancelled" : unsafe ? "incomplete" : "complete";
  options.onTerminal();
  const final = report();
  await checkpoint(final).catch(() => {
    final.evidenceErrors.push("The final iteration journal could not be saved.");
    final.status = "execution-error";
    final.iterationGroup!.completion = "incomplete";
  });
  return final;
}
