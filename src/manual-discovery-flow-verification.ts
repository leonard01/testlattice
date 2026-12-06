import type { Browser } from "playwright";
import type { RunReport, TestAction, TestDefinition, TestStep } from "./domain.js";
import { flowRunMessage } from "./discovery-flow-run-policy.js";
import { runDiscoveryFlow } from "./runner.js";
import type { ResolvedManualFlow } from "./manual-discovery-flow-store.js";
import type { DiscoveryTextObservation } from "./discovery-visible-text.js";

const navigationId = "initial-navigation";

export function manualTextTargetName(step: Extract<ResolvedManualFlow["steps"][number]["step"], { action: "find-text" | "assert-new-text" }>) {
  if (step.action === "find-text") {
    if (step.target === "heading") return "Visible heading";
    if (step.region) return step.region.alias;
  }
  return "Visible page text";
}

function textScopeName(step: Extract<ResolvedManualFlow["steps"][number]["step"], { action: "find-text" }>) {
  return step.region?.alias ?? (step.target === "heading" ? "Visible headings" : "Whole page");
}

export function mapManualFlow({ steps, url }: ResolvedManualFlow, identity: Pick<TestDefinition, "id" | "title" | "version">) {
  const actions: TestStep[] = steps.map(item => {
    if (!("element" in item)) return { id: item.step.id, description: item.step.action === "find-text" && item.step.target === "heading"
      ? item.actionLabel + " in a visible heading" : item.actionLabel,
      action: { kind: "assert-text", target: { by: "css", value: "body" }, match: "exact", expected: item.step.value, provenance: "requirements" } };
    const { step, actionLabel, element } = item;
    const target = { by: "css" as const, value: element.locator.selector };
    let action: TestAction;
    switch (step.action) {
      case "fill":
      case "set-slider":
      case "set-date":
      case "set-time":
      case "set-color":
      case "enter-number": action = { kind: "fill", target, value: step.value }; break;
      case "clear": action = { kind: "fill", target, value: "" }; break;
      case "select-option": action = { kind: "select-option", target, value: step.value }; break;
      case "select-radio":
      case "expand":
      case "turn-on": action = { kind: "check", target }; break;
      case "collapse":
      case "turn-off": action = { kind: "uncheck", target }; break;
      case "attach-demo-file": action = { kind: "click", target }; break;
      default: action = { kind: step.action, target };
    }
    return { id: step.id, description: actionLabel, action };
  });
  const targets = new Map(steps.filter(item => "element" in item).map(({ step, element }) => [step.id, element]));
  const definition: TestDefinition = {
    schemaVersion: 1, ...identity, sourceUrl: url,
    steps: [
      { id: navigationId, description: "Open saved page", action: { kind: "navigate", url } },
      ...actions,
    ],
  };
  return { definition, targets };
}

export async function runMappedManualFlow(flow: ResolvedManualFlow, identity: Pick<TestDefinition, "id" | "title" | "version">,
  browser?: Browser, timeoutMs?: number, capture?: Parameters<typeof runDiscoveryFlow>[5]): Promise<RunReport> {
  const { definition, targets } = mapManualFlow(flow, identity);
  const findSteps = new Set(flow.steps.filter(({ step }) => step.action === "find-text").map(({ step }) => step.id));
  const regions = new Map(flow.steps.flatMap(({ step }) => step.action === "find-text" && step.region ? [[step.id, step.region.locator] as const] : []));
  const headingSteps = new Set(flow.steps.flatMap(({ step }) => step.action === "find-text" && step.target === "heading" ? [step.id] : []));
  const report = await runDiscoveryFlow(definition, flow.url, targets, browser, timeoutMs, { ...capture, findSteps, regions, headingSteps });
  const byId = new Map(report.steps.map(result => [result.id, result]));
  const navigation = byId.get(navigationId);
  const error = navigation?.status === "passed" ? undefined : navigation?.error ?? flowRunMessage.setup;
  const steps: RunReport["steps"] = flow.steps.map((item, index) => {
    const { step, actionLabel } = item;
    const result = error ? undefined : byId.get(step.id);
    return {
      id: step.id, description: "element" in item ? actionLabel + " — " + item.element.name :
        step.action === "find-text" && step.region ? actionLabel + " in " + step.region.alias : definition.steps[index + 1].description,
      actionKind: definition.steps[index + 1].action.kind,
      status: result?.status ?? "skipped", durationMs: result?.durationMs ?? 0,
      ...(!("element" in item) && { expected: item.step.value,
        ...(step.action !== "find-text" || (!step.region && !step.target) ? { domWideAssertion: true as const } : {}), textMatch: "exact" as const }),
      ...(step.action === "find-text" && { flowText: { scope: textScopeName(step), ...result?.flowText } }),
      ...((result?.status === "execution-error" || result?.status === "assertion-failed") && { error: result.error ?? flowRunMessage.action }),
    };
  });
  return {
    schemaVersion: 1, testId: identity.id, title: identity.title, status: report.status, startedAt: report.startedAt,
    durationMs: report.durationMs, steps, error, artifacts: {}, evidenceErrors: [],
    discoveryFlow: { url: flow.url, flowId: flow.flowId, flowRevision: flow.flowRevision, elementRevision: flow.elementRevision },
  };
}

export async function verifyManualDiscoveryFlow(flow: ResolvedManualFlow, browser?: Browser,
  capture: { afterStepId?: string; refineStepId?: string; signal?: AbortSignal } = {}) {
  const { steps, title, ...snapshot } = flow;
  const inspectStepId = capture.refineStepId ?? steps.find(({ step }) => step.action === "find-text" && !step.value)?.step.id;
  let textObservation: (DiscoveryTextObservation & { afterStepId: string }) | undefined;
  const report = await runMappedManualFlow(flow, { id: flow.flowId, title, version: Math.max(1, flow.flowRevision) }, browser, undefined, {
    ...capture, inspectStepId, onResult: (id, observation) => { textObservation = { ...observation, afterStepId: id }; },
  });
  const observed = !!inspectStepId && textObservation?.afterStepId === inspectStepId && report.status === "passed";
  const results = steps.map((item, index) => {
    const { step, actionLabel } = item;
    const { status, error, expected, flowText } = report.steps[index];
    return { id: step.id, action: actionLabel, element: "element" in item ? item.element.name : manualTextTargetName(item.step),
      status: observed && step.id === inspectStepId ? "observed" : status === "passed" ? "passed" : status === "skipped" ? "not-executed" : "failed",
      ...(flowText && { flowText, expected }),
      ...(error && { reason: error }) };
  });
  return { ...snapshot, status: observed ? "observed" : report.status === "passed" ? "passed" : "failed", durationMs: report.durationMs, setupError: report.error, steps: results,
    ...(textObservation && { textObservation }),
    passed: results.filter(step => step.status === "passed").length,
    failed: results.filter(step => step.status === "failed").length,
    notExecuted: results.filter(step => step.status === "not-executed").length };
}
