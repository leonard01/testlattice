import { setTimeout as delay } from "node:timers/promises";
import type { Browser, Page } from "playwright";
import { scanLivePageElements } from "./application-discovery.js";
import type { PreviewCapture, PreviewFrame } from "./discovery-element-previews.js";
import type { RunReport, TestAction, TestDefinition, TestStep } from "./domain.js";
import { DiscoveryRunFailure, flowRunMessage } from "./discovery-flow-run-policy.js";
import type { SavedDiscoveryElement } from "./discovery-element-store.js";
import { runDiscoveryFlow, type ReviewedFlowTransition } from "./runner.js";
import type { ResolvedManualFlow } from "./manual-discovery-flow-store.js";
import type { DiscoveryTextObservation } from "./discovery-visible-text.js";
import { buttonPositionDescription } from "./discovery-button-position.js";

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

function flowElementName(element: SavedDiscoveryElement) {
  return element.positionTarget ? element.name + " · " + buttonPositionDescription(element.positionTarget) : element.name;
}

export function mapManualFlow({ steps: source, url }: ResolvedManualFlow, identity: Pick<TestDefinition, "id" | "title" | "version">,
  continuation: readonly ResolvedManualFlow[] = []) {
  const steps = [...source, ...continuation.flatMap(page => page.steps)];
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
  const targets = new Map(steps.filter(item => "element" in item).map(({ step, element }) => [step.id, {
    type: element.type, identityFingerprint: element.identityFingerprint, timeoutMs: step.timeoutMs, positionTarget: element.positionTarget,
    sameDocumentLinkFingerprint: element.sameDocumentLinkFingerprint, nativeGetActionFingerprint: element.nativeGetActionFingerprint,
    linkDestinationFingerprint: element.linkDestinationFingerprint,
    targetSourceUrl: step.targetSourceUrl,
  }]));
  const definition: TestDefinition = {
    schemaVersion: 1, ...identity, sourceUrl: url,
    steps: [
      { id: navigationId, description: "Open saved page", action: { kind: "navigate", url } },
      ...actions,
    ],
  };
  return { definition, targets };
}

type ManualFlowCapture = Omit<NonNullable<Parameters<typeof runDiscoveryFlow>[5]>, "transitions"> & { transitionTo?: string };

export function manualRunBindings(flow:ResolvedManualFlow,identity:Pick<TestDefinition,"id"|"title"|"version">,
    continuation:readonly ResolvedManualFlow[],transitionTo?:string) {
  const { definition, targets } = mapManualFlow(flow, identity, continuation);
  const pages = [flow, ...continuation];
  const ordered = pages.flatMap(page => page.steps);
  const pageByStep = new Map(pages.flatMap(page => page.steps.map(({ step }) => [step.id, page.url] as const)));
  const transitions: ReviewedFlowTransition[] = pages.flatMap((page, index) => {
    const destination = pages[index + 1]?.url ?? transitionTo;
    return destination ? [{ stepId: page.steps.at(-1)?.step.id ?? "", source: page.url, destination }] : [];
  });
  const transitionByStep = new Map(transitions.map(transition => [transition.stepId, transition]));
  const findSteps = new Set(ordered.filter(({ step }) => step.action === "find-text").map(({ step }) => step.id));
  const regions = new Map(ordered.flatMap(({ step }) => step.action === "find-text" && step.region ? [[step.id, step.region.locator] as const] : []));
  const headingSteps = new Set(ordered.flatMap(({ step }) => step.action === "find-text" && step.target === "heading" ? [step.id] : []));
  const readinessWaits = new Map(ordered.flatMap(({ step }, index) => {
    const preceding = ordered[index - 1]?.step;
    return preceding && "elementId" in preceding && preceding.waitForNextMs !== undefined
      ? [[step.id, preceding.waitForNextMs] as const] : [];
  }));
  return {definition,targets,ordered,pageByStep,transitionByStep,transitions,findSteps,regions,headingSteps,readinessWaits};
}

export async function runMappedManualFlow(flow: ResolvedManualFlow, identity: Pick<TestDefinition, "id" | "title" | "version">,
  browser?: Browser, timeoutMs?: number, capture?: ManualFlowCapture, continuation: readonly ResolvedManualFlow[] = []): Promise<RunReport> {
  const {definition,targets,ordered,pageByStep,transitionByStep,transitions,findSteps,regions,headingSteps,readinessWaits} =
    manualRunBindings(flow,identity,continuation,capture?.transitionTo);
  const report = await runDiscoveryFlow(definition, flow.url, targets, browser, timeoutMs, { ...capture, transitions, findSteps, regions, headingSteps, readinessWaits });
  const byId = new Map(report.steps.map(result => [result.id, result]));
  const navigation = byId.get(navigationId);
  const error = navigation?.status === "passed" ? undefined : navigation?.error ?? flowRunMessage.setup;
  const steps: RunReport["steps"] = ordered.map((item, index) => {
    const { step, actionLabel } = item;
    const transition = transitionByStep.get(step.id);
    const result = error ? undefined : byId.get(step.id);
    return {
      ...(item.componentPath && {componentPath:item.componentPath}),
      id: step.id, description: "element" in item ? actionLabel + " — " + flowElementName(item.element) :
        step.action === "find-text" && step.region ? actionLabel + " in " + step.region.alias : definition.steps[index + 1].description,
      actionKind: definition.steps[index + 1].action.kind,
      status: result?.status ?? "skipped", durationMs: result?.durationMs ?? 0,
      ...((transitions.length || item.componentPath) && { pageUrl: pageByStep.get(step.id) }),
      ...(result?.transition ? {transition:result.transition} : transition ? {transition:{expectedUrl:transition.destination}} : {}),
      ...(!("element" in item) && { expected: item.step.value,
        ...(step.action !== "find-text" || (!step.region && !step.target) ? { domWideAssertion: true as const } : {}), textMatch: "exact" as const }),
      ...(step.action === "find-text" && { flowText: { scope: textScopeName(step), ...result?.flowText } }),
      ...((result?.status === "execution-error" || result?.status === "assertion-failed") && { error: result.error ?? flowRunMessage.action }),
    };
  });
  return {
    schemaVersion: 1, testId: identity.id, title: identity.title, status: report.status, startedAt: report.startedAt,
    ...(report.windowEvents && {windowEvents:report.windowEvents}),
    durationMs: report.durationMs, steps, error, artifacts: {}, evidenceErrors: [],
    ...(!transitions.length && { discoveryFlow: { url: flow.url, flowId: flow.flowId, flowRevision: flow.flowRevision, elementRevision: flow.elementRevision } }),
  };
}

export async function verifyManualDiscoveryFlow(flow: ResolvedManualFlow, browser?: Browser,
  capture: { afterStepId?: string; refineStepId?: string; areaPreview?: PreviewCapture; signal?: AbortSignal } = {}, continuation: readonly ResolvedManualFlow[] = []) {
  const { steps: source, title, ...snapshot } = flow;
  const destination = continuation.at(-1);
  const steps = [...source, ...continuation.flatMap(page => page.steps)];
  const inspectStepId = capture.refineStepId ?? steps.find(({ step }) => step.action === "find-text" && !step.value)?.step.id;
  let textObservation: (DiscoveryTextObservation & { afterStepId: string }) | undefined;
  const report = await runMappedManualFlow(flow, { id: flow.flowId, title, version: Math.max(1, flow.flowRevision) }, browser, undefined, {
    ...capture, inspectStepId, onResult: (id, observation) => {
      const filled = observation.suggestions ? steps.flatMap(({step}) =>
        step.action === "fill" && step.value ? [step.value] : []) : [];
      textObservation = { ...observation, afterStepId: id,
        ...(observation.suggestions && {suggestions: observation.suggestions.filter(item =>
          !filled.some(value => item.text.includes(value)))}) };
    },
  }, continuation);
  const observed = !!inspectStepId && textObservation?.afterStepId === inspectStepId && report.status === "passed";
  const results = steps.map((item, index) => {
    const { step, actionLabel } = item;
    const { status, error, expected, flowText, pageUrl, transition } = report.steps[index];
    return { id: step.id, action: actionLabel, element: "element" in item ? flowElementName(item.element) : manualTextTargetName(item.step),
      status: observed && step.id === inspectStepId ? "observed" : status === "passed" ? "passed" : status === "skipped" ? "not-executed" : "failed",
      ...(pageUrl && { pageUrl }), ...(transition && { transition }),
      ...(flowText && { flowText, expected }),
      ...(error === flowRunMessage.navigationReview && "element" in item && {
        navigationReview: { url:item.step.targetSourceUrl ?? pageUrl ?? flow.url, id:item.element.id }
      }),
      ...(error && { reason: error }) };
  });
  return { ...snapshot, ...(destination && { destinationUrl: destination.url, destinationElementRevision: destination.elementRevision }),
    status: observed ? "observed" : report.status === "passed" ? "passed" : "failed", durationMs: report.durationMs, setupError: report.error, steps: results,
    ...(report.windowEvents && {windowEvents:report.windowEvents}),
    ...(textObservation && { textObservation }),
    passed: results.filter(step => step.status === "passed").length,
    failed: results.filter(step => step.status === "failed").length,
    notExecuted: results.filter(step => step.status === "not-executed").length };
}

const baselineCaptureMs = 1000;
const elementSampleIntervalMs = 125;
type ElementScan = Awaited<ReturnType<typeof scanLivePageElements>>;

async function sampleElements(page: Page, url: string, reviewedURL: string, remaining: number, signal?: AbortSignal, collectLinks = false) {
  signal?.throwIfAborted();
  const timer = new AbortController();
  try {
    return await Promise.race([
      scanLivePageElements(page, url, undefined, collectLinks, reviewedURL),
      delay(Math.max(0, remaining), undefined, { signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal }),
    ]);
  } catch {
    throw new DiscoveryRunFailure("elementCapture");
  } finally { timer.abort(); }
}

function elementStateSignature(scan: ElementScan) {
  return JSON.stringify(scan.elements.map(element => [element.locator.selector, element.identityFingerprint,
    element.type, element.visible, element.disabled, element.readOnly, element.flowNativeFormControl, element.flowTextEntry, element.positionCandidate,
    element.sameDocumentLinkFingerprint, element.nativeGetActionFingerprint,
    element.selectOptions && [element.selectOptions.count, element.selectOptions.partial, element.selectOptions.entries]]));
}

function canPreviewFlow(flow: ResolvedManualFlow, continuation: readonly ResolvedManualFlow[]) {
  return [flow, ...continuation].every(page => page.steps.every(({ step }) =>
    ["click", "expand", "collapse", "check", "uncheck", "select-radio", "turn-on", "turn-off", "find-text"].includes(step.action)));
}

async function observeElements(page: Page, url: string, reviewedURL: string, windowMs: number, signal?: AbortSignal, capture?: PreviewCapture, collectLinks = false) {
  const started = performance.now();
  const deadline = started + windowMs;
  let last: ElementScan | undefined;
  let lastSampleAt = started;
  let signature: string | undefined;
  let stable = false;
  while (performance.now() < deadline) {
    const current = await sampleElements(page, url, reviewedURL, deadline - performance.now(), signal, collectLinks);
    if (!current) {
      // A sample started near the deadline may use the rest of the budget.
      // Recent agreeing samples still describe the last observable state.
      stable &&= performance.now() - lastSampleAt <= elementSampleIntervalMs * 2;
      break;
    }
    const currentSignature = elementStateSignature(current);
    stable = signature === currentSignature;
    signature = currentSignature;
    last = current;
    lastSampleAt = performance.now();
    const remaining = deadline - lastSampleAt;
    if (remaining <= 0) break;
    await delay(Math.min(elementSampleIntervalMs, remaining), undefined, { signal });
    if (remaining <= elementSampleIntervalMs) break;
  }
  const observedForMs = Math.round(performance.now() - started);
  if (!last) throw new DiscoveryRunFailure("elementCapture");
  if (!stable) return { ...last, status: "partial" as const,
    limitations: [...last.limitations, "The observed controls could not be confirmed stable within the observation window."], stable, observedForMs };
  if (capture && !signal?.aborted) {
    let frame: PreviewFrame | undefined;
    const pictured = await scanLivePageElements(page, url,
      Object.assign((image: PreviewFrame) => { frame = image; }, { onStatus: capture.onStatus }), collectLinks, reviewedURL).catch(() => undefined);
    if (!signal?.aborted && frame && pictured && elementStateSignature(pictured) === signature) {
      capture(frame);
      return { ...pictured, stable, observedForMs };
    }
    if (frame) capture.onStatus?.({ reason: "unstable" });
  }
  return { ...last, stable, observedForMs };
}

function compareElements(before: ElementScan, after: ElementScan & { stable: boolean }, catalog: SavedDiscoveryElement[]) {
  return after.elements.map(element => {
    type Control = ElementScan["elements"][number] | SavedDiscoveryElement;
    const atPosition = (previous: Control) => previous.locator.selector === element.locator.selector;
    const sameIdentity = (previous: Control) => !!element.identityFingerprint && previous.identityFingerprint === element.identityFingerprint;
    const sameTarget = (previous: Control) => atPosition(previous) && sameIdentity(previous) && previous.type === element.type;
    const prior = before.elements.find(sameTarget);
    const saved = catalog.find(sameTarget);
    const overlaps = catalog.filter(candidate => !candidate.positionTarget && atPosition(candidate));
    const beforeAtPosition = before.elements.find(atPosition);
    const previous = overlaps.find(item => item.identityFingerprint && item.identityFingerprint === beforeAtPosition?.identityFingerprint) ??
      (overlaps.length === 1 ? overlaps[0] : undefined);
    const changedFrom = !saved && element.identityFingerprint && previous?.identityFingerprint && !catalog.some(sameIdentity)
      ? previous.name : undefined;
    const needsReview = !saved && (!element.identityFingerprint || (!prior && before.elements.some(item => atPosition(item) || sameIdentity(item))) ||
      overlaps.length > 0 || catalog.some(sameIdentity));
    const signature = (control: Control | undefined) => control?.selectOptions &&
      JSON.stringify([control.selectOptions.count, control.selectOptions.partial, control.selectOptions.entries]);
    const canRefreshOptions = !!(after.stable && saved && element.selectOptions && signature(saved) !== signature(element));
    const changes = changedFrom ? ["Target changed"] : needsReview ? ["Identity needs review"] : prior ? [
      ...(canRefreshOptions ? ["Observed options changed"] : []),
      ...(prior.visible !== element.visible ? [element.visible ? "Became visible" : "Became hidden"] : []),
      ...(prior.disabled !== element.disabled ? [element.disabled ? "Became disabled" : "Became enabled"] : []),
      ...(prior.readOnly !== element.readOnly ? [element.readOnly ? "Became read-only" : "Became editable"] : []),
    ] : [!saved && before.status === "observed" && after.stable ? "Newly observed" : "Observed after step"];
    const supported = element.flowNativeFormControl !== false &&
      (element.type !== "textbox" || element.flowTextEntry === true) &&
      (element.type !== "file" || element.flowNativeFormControl === true);
    const savedPosition = element.positionCandidate && catalog.find(item =>
      item.positionTarget && JSON.stringify(item.positionTarget) === JSON.stringify(element.positionCandidate));
    return { ...element, changes, savedAs: saved?.name ?? savedPosition?.name, changedFrom, canRefreshOptions,
      canSave: after.stable && supported && !needsReview && !saved,
      canReviewTarget: after.status === "observed" && supported && !!changedFrom,
      canSavePosition: after.status === "observed" && after.stable && !!element.positionCandidate && !savedPosition };
  });
}

export async function discoverManualFlowElements(flow: ResolvedManualFlow, catalog: SavedDiscoveryElement[], windowMs: number,
  browser?: Browser, signal?: AbortSignal, continuation: readonly ResolvedManualFlow[] = [], capture?: PreviewCapture, collectLinks = false,
  recallReached?: (url: string) => Promise<SavedDiscoveryElement[]>,
  reviewedPage?: (source: string, reached: string) => Promise<boolean>) {
  if (capture && !canPreviewFlow(flow, continuation)) capture.onStatus?.({ reason: "sensitive" });
  let before: ElementScan | undefined;
  let after: Awaited<ReturnType<typeof observeElements>> | undefined;
  const pageUrl = continuation.at(-1)?.url ?? flow.url;
  let baselineScope = pageUrl, observedScope = pageUrl, observedAddress = pageUrl;
  const report = await runMappedManualFlow(flow, { id: flow.flowId, title: flow.title, version: Math.max(1, flow.flowRevision) }, browser, undefined, {
    signal, elementObservation: {
      before: async (page, reviewedURL, scope) => {
        baselineScope = scope;
        before = await sampleElements(page, scope, reviewedURL, baselineCaptureMs, signal);
        if (!before) throw new DiscoveryRunFailure("elementCapture");
      },
      after: async (page, reviewedURL, scope) => {
        // A submitted query becomes a catalogue identity only when the user
        // already reviewed that exact URL in a group containing the source.
        observedScope = reviewedURL !== scope && await reviewedPage?.(pageUrl, reviewedURL) ? reviewedURL : scope;
        observedAddress = reviewedURL;
        after = await observeElements(page, observedScope, reviewedURL, windowMs, signal, canPreviewFlow(flow, continuation) ? capture : undefined, collectLinks);
      },
    },
  }, continuation);
  if (report.status !== "passed" || !before || !after) return {
    status: "failed" as const, elements: [],
    error: report.error ?? report.steps.find(step => step.status === "execution-error" || step.status === "assertion-failed")?.error ?? flowRunMessage.elementCapture,
  };
  const reached = observedScope !== pageUrl;
  if (reached && !recallReached) return {
    status: "failed" as const, elements: [],
    error: "The reviewed interaction reached another page. Review that destination before saving its controls.",
  };
  const reachedCatalog = reached ? await recallReached!(observedScope) : catalog;
  const comparable = baselineScope === observedScope ? before : { ...after, elements: [] };
  return { ...after, observedScope, observedAddress, elements: compareElements(comparable, after, reachedCatalog), windowMs };
}

export async function discoverDestinationElements(flow: ResolvedManualFlow, url: string, catalog: SavedDiscoveryElement[],
  windowMs: number, browser?: Browser, signal?: AbortSignal, continuation: readonly ResolvedManualFlow[] = [], capture?: PreviewCapture) {
  if (capture && !canPreviewFlow(flow, continuation)) capture.onStatus?.({ reason: "sensitive" });
  let observed: Awaited<ReturnType<typeof observeElements>> | undefined;
  const report = await runMappedManualFlow(flow, { id: flow.flowId, title: flow.title, version: 1 }, browser, undefined, {
    signal,
    transitionTo: url,
    elementObservation: { before: async () => {}, after: async (page, reviewedURL) => {
      observed = await observeElements(page, url, reviewedURL, windowMs, signal, canPreviewFlow(flow, continuation) ? capture : undefined);
    } },
  }, continuation);
  return { report, observed, saved: catalog };
}
