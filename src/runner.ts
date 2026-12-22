import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import {
  chromium,
  errors,
  type Browser,
  type BrowserContext,
  type ElementHandle,
  type Page,
  type Locator,
} from "playwright";
import { verificationSchema, parseDiscoveryRunDefinition, parseTestDefinition } from "./schema.js";
import { requiresExactText } from "./assertion-repair-policy.js";
import { assertCredentialsReviewed } from "./credential-guard.js";
import { coverageWarnings } from "./requirement-preservation.js";
import { ensureAllowedNavigation } from "./inspect.js";
import { installBrowserRequestPolicy, safeTransitionAddress } from "./browser-request-policy.js";
import { AmbiguousIntentError, discoverTarget, findLocatorAlternatives, findAssertionAlternatives, captureAssertionSearchIndex, captureElementSearchIndex, type ElementSearchEntry, type AssertionSearchEntry } from "./discovery.js";
import type { RunReport, TestAction, StepResult } from "./domain.js";
import { makeControlObservation, resolvedIntentLocator, type ControlObservation } from "./control-memory.js";
import { captureExecutionDiscovery, readPinnedDiscoveryIdentity, type ApplicationDiscovery } from "./application-discovery.js";
import { makeExecutionTransition, type ExecutionTransition } from "./execution-transition-memory.js";
import { attachFlowDemoFile, clickReviewedButtonPosition, DiscoveryRunFailure, discoveryStepTimeout, fillNativeFlowValue, flowRunMessage, pinFlowTarget, reviewedDiscoveredLink, reviewedTransitionEntry, restrictFlowPage, selectFlowOption, setFlowCheckbox, setFlowDisclosure, validateFlowNumber, type FlowTarget } from "./discovery-flow-run-policy.js";
import { isFlowNativeValueType } from "./discovery-flow-control-policy.js";
import type { PreviewCapture } from "./discovery-element-previews.js";
import type { FillEvidence } from "./iteration-run.js";
import type { TextFieldFacts } from "./text-field-facts.js";
import { captureVisibleFlowText, observeFlowText, type DiscoveryTextObservation } from "./discovery-visible-text.js";
import type { TextRegionLocator } from "./discovery-text-region.js";

import {evaluateCondition,observeCondition,reach,unobserved,type Decision,type Program} from "./conditional-evaluation.js";

export type RunProgress = {decisions?:Decision[];active?:string; total:number; results:StepResult[]};
interface RunEvents {
  locateText?:{id:string;observe:(observation:DiscoveryTextObservation)=>void};
  signal?:AbortSignal;
  progress?:(event:RunProgress)=>void;
}
export interface RunOptions extends RunEvents {
  baseURL: string;
  outputDir: string;
  headed?: boolean;
  timeoutMs?: number;
  /** Private, optional learning channel; not part of public run reports. */
  onVerifiedControl?: (observation: ControlObservation, stepId: string, label?:string) => void;
  onVerifiedTransition?: (observation: ExecutionTransition, stepId: string, label?:string) => void;
  onAssertionSearchIndex?: (stepId: string, entries: AssertionSearchEntry[]) => void;
  onElementSearchIndex?: (stepId: string, entries: ElementSearchEntry[]) => void;
}
type Target = Exclude<TestAction, { kind: "navigate" | "assert-url" }>["target"];
function locate(page: Page, target: Target): Locator {
  if (target.by === "role") {
    const scope = "within" in target ? target.within : undefined;
    const container = scope ? page.getByRole(scope.role).filter({has:page.getByText(scope.text,{exact:true})}) : page;
    let matches = container.getByRole(target.role, { name: target.name, exact: true });
    if ("hasText" in target && target.hasText) matches = matches.filter({has:page.getByText(target.hasText,{exact:true})});
    return "nth" in target && target.nth !== undefined ? matches.nth(target.nth) : matches;
  }
  if (target.by === "label")
    return page.getByLabel(target.value, { exact: true });
  if (target.by === "placeholder")
    return page.getByPlaceholder(target.value, { exact: true });
  if (target.by === "text")
    return page.getByText(target.value, { exact: true });
  if (target.by === "testid") return page.getByTestId(target.value);
  if (target.by === "id") return page.locator("css=[id=" + JSON.stringify(target.value) + "]");
  if (target.by === "css") return page.locator("css=" + target.value);
  if (target.by === "xpath") return page.locator("xpath=" + target.value);
  throw new Error("Intent targets must be grounded using live DOM discovery");
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
function navigationURL(url: string, base: URL): string {
  // Use the same application-aware resolver as preflight and export, while
  // retaining the established runner error for invalid/cross-origin targets.
  try {
    return ensureAllowedNavigation(url, base).href;
  } catch {
    throw new Error("Navigation must stay on the configured HTTP(S) application origin");
  }
}

/** Validate first. Each run owns a fresh context; an injected browser remains caller-owned. */
export async function runTest(
  input: unknown,
  options: RunOptions,
  suppliedBrowser?: Browser,
): Promise<RunReport> {
  return executeTest(input, options, suppliedBrowser);
}

type FlowTargets = ReadonlyMap<string, FlowTarget>;
export type ReviewedFlowTransition = { stepId: string; source: string; destination: string };

type FlowTextCapture = RunEvents & {
  iterationInput?: { stepId:string; field:TextFieldFacts; observe:(evidence:FillEvidence)=>void; unsafe:()=>void };
  approved?:{program?:Program;newText:Set<string>; paths:Map<string,string[]>};
  readinessWaits?: ReadonlyMap<string, number>;
  transitions?: readonly ReviewedFlowTransition[];
  afterStepId?: string;
  findSteps?: ReadonlySet<string>;
  regions?: ReadonlyMap<string, TextRegionLocator>;
  headingSteps?: ReadonlySet<string>;
  inspectStepId?: string;
  refineStepId?: string;
  areaPreview?: PreviewCapture;
  signal?: AbortSignal;
  onResult?: (stepId: string, observation: DiscoveryTextObservation) => void;
  elementObservation?: {
    before: (page: Page, reviewedURL: string, scope: string) => Promise<void>;
    after: (page: Page, reviewedURL: string, scope: string) => Promise<void>;
  };
};

/** Restricted, in-memory entry point for saved Discovery flows. */
export async function runDiscoveryFlow(
  input: unknown,
  baseURL: string,
  discoveryTargets: FlowTargets,
  suppliedBrowser?: Browser,
  timeoutMs?: number,
  textCapture?: FlowTextCapture,
): Promise<RunReport> {
  return executeTest(input, { baseURL, timeoutMs }, suppliedBrowser, discoveryTargets, textCapture);
}

/** Memory-only entry for a server-compiled, explicitly confirmed working
 * scope. No output directory, tracing, learning callbacks or permanent IDs. */
export function runVerification(input:unknown,baseURL:string,browser:Browser|undefined,
    events:RunEvents,bindings?:{targets:FlowTargets;capture:FlowTextCapture}) {
  return executeTest(input,{baseURL,...events},browser,bindings?.targets,bindings?.capture,true);
}

async function executeTest(
  input: unknown,
  options: Omit<RunOptions, "outputDir"> & { outputDir?: string },
  suppliedBrowser?: Browser,
  discovery?: FlowTargets,
  textCapture?: FlowTextCapture,
  verifying=false,
): Promise<RunReport> {
  const started = performance.now();
  const report: RunReport = {
    schemaVersion: 1,
    testId: null,
    title: null,
    status: "execution-error",
    startedAt: new Date().toISOString(),
    durationMs: 0,
    steps: [],
    artifacts: {},
    evidenceErrors: [],
  };
  const outputDir = options.outputDir === undefined ? undefined : resolve(options.outputDir);
  let flowPage: Awaited<ReturnType<typeof restrictFlowPage>> | undefined;
  let browser: Browser | undefined,
    context: BrowserContext | undefined,
    page: Page | undefined;
  let tracing = false;
  const signal = textCapture?.signal ?? options.signal;
  const approved = textCapture?.approved, program=approved?.program;
  const decisions:Decision[]=[];
  if (program) report.decisions=decisions;
  const progress = (event:RunProgress)=>(textCapture?.progress ?? options.progress)?.(
    program ? {...event,decisions:decisions.slice()} : event);
  const manualText = (id:string) => !approved || approved.newText.has(id) || textCapture?.findSteps?.has(id);
  // Playwright may return immediately from a second close while the first
  // close is still pending. Keep the execution lock until teardown finishes.
  let closing:Promise<void>|undefined;
  const closeContext = () => closing ??= context?.close();
  // Once a terminal observation exists, a request during teardown cannot
  // turn it into a cancellation (or hide the failure that stopped the run).
  let terminal=false;
  const cancel = () => { if (!terminal) void closeContext()?.catch(() => {}); };
  try {
    signal?.throwIfAborted();
    const definition = verifying ? verificationSchema.parse(input) : discovery && !approved ? parseDiscoveryRunDefinition(input) : parseTestDefinition(input);
    // Ordinary tests can include reviewed credentials. Discovery accepts
    // literal fixture values and checks public-control eligibility separately.
    if (!discovery || approved) assertCredentialsReviewed(definition);
    report.testId = definition.id;
    report.title = definition.title;
    const unresolvedCoverage = coverageWarnings(definition);
    if (unresolvedCoverage.length) report.coverageWarnings = unresolvedCoverage.map(row=>({id:row.id,text:row.text,issue:row.issue || "No valid executable step mapping."}));
    const timeout = options.timeoutMs ?? 5000;
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60000)
      throw new Error("timeoutMs must be an integer between 1 and 60000");
    const base = new URL(options.baseURL);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password
    )
      throw new Error("baseURL must be an HTTP(S) URL without credentials");
    const inspectIndex = definition.steps.findIndex(step => step.id === textCapture?.inspectStepId);
    const transitions = discovery ? textCapture?.transitions ?? [] : [];
    if (transitions.length > definition.steps.length - 1) throw new DiscoveryRunFailure("transition");
    const transitionByStep = new Map(transitions.map(transition => [transition.stepId, transition]));
    if (transitionByStep.size !== transitions.length)
      throw new DiscoveryRunFailure("transition");
    let precedingPage = base.href;
    let precedingBoundary = 0;
    for (const { stepId, source, destination } of transitions) {
      const index = definition.steps.findIndex(step => step.id === stepId);
      if (approved) for (const {action} of definition.steps.slice(precedingBoundary+1,index))
        if (action.kind==="navigate") precedingPage=action.url;
      const target = discovery?.get(stepId);
      if (index <= precedingBoundary || definition.steps[index]?.action.kind !== "click" ||
          !target?.identityFingerprint || target.positionTarget || !["link", "button"].includes(target.type) ||
          source !== (program ? program.steps.get(stepId)?.page : precedingPage) || destination === source ||
          !safeTransitionAddress(source, destination))
        throw new DiscoveryRunFailure("transition");
      precedingPage = destination;
      precedingBoundary = index;
    }
    for (const [index, step] of definition.steps.entries()) {
      if (step.action.kind === "navigate") navigationURL(step.action.url, base);
      if (step.action.kind === "assert-url") navigationURL(step.action.expected, base);
      if (discovery && (index ? step.action.kind !== "assert-text" && !discovery.has(step.id) &&
          !(approved && (step.action.kind.startsWith("assert-") || step.action.kind==="navigate")) : step.action.kind !== "navigate" || step.action.url !== base.href))
        throw new DiscoveryRunFailure("setup");
      if (discovery && step.action.kind === "assert-text" && manualText(step.id)) {
        const independent = textCapture?.findSteps?.has(step.id);
        if ((!step.action.expected.trim() && !(independent && inspectIndex > 0 && index >= inspectIndex && textCapture?.onResult)) ||
            (!independent && (index <= 1 || !discovery.has(definition.steps[index - 1].id)))) throw new DiscoveryRunFailure("setup");
      }
    }
    if (outputDir) await mkdir(outputDir, { recursive: true });
    browser =
      suppliedBrowser ?? (await chromium.launch({ headless: !options.headed }));
    context = await browser.newContext({ serviceWorkers: "block", ...((discovery || verifying) && { acceptDownloads: false }) });
    signal?.throwIfAborted();
    context.setDefaultTimeout(timeout);
    context.setDefaultNavigationTimeout(timeout);
    await installBrowserRequestPolicy(context, () => flowPage?.resourceOrigin() ?? base.origin);
    if (outputDir) {
      await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
      tracing = true;
    }
    // Do not close a context underneath newPage(). An abort during setup
    // must still stop before any navigation or other application contact.
    signal?.throwIfAborted();
    page = await context.newPage();
    signal?.addEventListener("abort", cancel, { once: true });
    signal?.throwIfAborted();
    const startupTimeout = Math.max(30_000, timeout);
    if (discovery) flowPage = await restrictFlowPage(context, page, base.href, startupTimeout);
    report.status = "passed";
    // Capture at most four eligible clicks per run. Only a matching main
    // document response supplies the status; missing status is partial evidence.
    let documentURL="",documentStatus:number|null=null,transitionAttempts=0;
    if(options.onVerifiedTransition)page.on("response",response=>{
      try{
        if(response.request().isNavigationRequest()&&response.frame()===page?.mainFrame()){
          documentURL=response.url();documentStatus=response.status();
        }
      }catch{/* Detached frame or document response; no observation. */}
    });
    const observedDocumentStatus=(url:string)=>{
      try{
        const a=new URL(url),b=new URL(documentURL);
        a.hash="";b.hash="";
        return a.href===b.href?documentStatus:null;
      }catch{return null;}
    };
    let suggestionBaseline: Awaited<ReturnType<typeof captureVisibleFlowText>> | undefined;
    let visibleTextBeforeAction: Awaited<ReturnType<typeof captureVisibleFlowText>> | undefined;
    let visibleTextAtStart: typeof visibleTextBeforeAction;
    const initialRegionText = new Map<string, Awaited<ReturnType<typeof captureVisibleFlowText>>>();
    let observationComplete = false;
    const defaultStepTimeout=timeout;
    let expectedPage = base.href;
    // The approved sequence is an instruction pool, ordered by structured
    // regions. Conditions with no intervening steps share the same offset.
    for (let index=0;index<=definition.steps.length;index++) {
      if (program) for (const gate of program.gates) {
        if (gate.offset!==index) continue;
        signal?.throwIfAborted();
        const state=reach(gate.scope,decisions);
        if (state!=="selected" || report.status!=="passed") {
          decisions.push(unobserved(gate,state==="selected"?"skipped":state));
          continue;
        }
        progress({active:gate.id,total:definition.steps.length,results:report.steps.slice()});
        const choice=await evaluateCondition(gate,observeCondition(page,gate,flowPage!.check),signal);
        decisions.push(choice);
        if (choice.outcome==="ERROR") {
          report.status="execution-error";
          report.error=gate.id+" · "+choice.error;
          terminal=true;
        }
      }
      if (index===definition.steps.length) break;
      const step=definition.steps[index];
      const mapping=program?.steps.get(step.id);
      if (program && !mapping) throw new DiscoveryRunFailure("setup");
      const state=mapping && reach(mapping.scope,decisions);
      signal?.throwIfAborted();
      const transition = transitionByStep.get(step.id);
      const result: StepResult = {
        id: step.id,
        description: step.description,
        actionKind: step.action.kind,
        // Page-root assertions are allowed, but can accidentally match text
        // in another product/card. Preserve this as advisory run evidence.
        ...((step.action.kind === "assert-text" && step.action.scope !== "search-results") ||
          step.action.kind === "assert-visible" || step.action.kind === "assert-count"
          ? { domWideAssertion: true } : {}),
        status: "skipped",
        durationMs: 0,
        ...((approved || transitions.length) && { pageUrl: mapping?.page ?? expectedPage }),
        ...(approved?.paths.has(step.id) && {componentPath:approved.paths.get(step.id)}),
        ...(transition && { transition: { expectedUrl: transition.destination } }),
      };
      if (state && (state!=="selected" || report.status!=="passed")) {
        result.reach=state==="selected" ? "skipped" : state;
        report.steps.push(result);
        continue;
      }
      if (transition) expectedPage = transition.destination;
      if (approved && step.action.kind==="navigate") expectedPage=step.action.url;
      report.steps.push(result);
      if (report.status !== "passed" || observationComplete) continue;
      progress?.({active:step.id,total:definition.steps.length,results:report.steps.slice(0,-1)});
      const stepStarted = performance.now();
      const flowTarget = discovery?.get(step.id);
      const readinessWaitMs = textCapture?.readinessWaits?.get(step.id);
      const timeout=approved && readinessWaitMs!==undefined ? readinessWaitMs : defaultStepTimeout;
      // The reviewed document can commit before its controls have rendered.
      const followsTransition = !!(program ? report.steps.slice(0,-1).reverse().find(s=>!s.reach)
        : report.steps[index-1])?.transition?.actualUrl;
      const targetTimeoutMs = flowTarget ? flowTarget.timeoutMs ?? readinessWaitMs ?? options.timeoutMs ??
        (transition || followsTransition || flowTarget.positionTarget ? timeout : undefined) : undefined;
      if (result.transition) result.transition.timeoutMs = targetTimeoutMs;
      let checkingAssertion = false;
      let pinned: ElementHandle | undefined;
      try {
        const action = step.action;
        if (result.pageUrl && index > 0 && flowPage) {
          if (flowPage.scope() !== result.pageUrl) throw new DiscoveryRunFailure("transition");
          await flowPage.check();
        }
        const elementObservation = flowPage && index > 0 && index === definition.steps.length - 1 ? textCapture?.elementObservation : undefined;
        if (elementObservation) {
          await flowPage?.check();
          await elementObservation.before(page, flowPage!.url(), flowPage!.scope());
          await flowPage?.check();
        }
        const stepTimeoutMs = targetTimeoutMs ?? timeout;
        if (approved || verifying) result.timeoutMs = index===0 && flowPage ? startupTimeout : stepTimeoutMs;
        const deadline = performance.now() + stepTimeoutMs;
        const remainingStepTime = () => {
          const remaining = Math.ceil(deadline - performance.now());
          if (remaining <= 0) throw discoveryStepTimeout(stepTimeoutMs);
          return remaining;
        };
        const remainingTimeout = targetTimeoutMs === undefined ? undefined : remainingStepTime;
        if (action.kind === "assert-text") {
          result.expected = action.expected;
          result.exactTextRequired = requiresExactText(definition, step);
          if (action.scope === "search-results") result.assertionScope = action.scope;
          result.textMatch = action.match ?? "exact";
        }
        if (action.kind === "navigate" && approved && flowPage && index>0) {
          const url = navigationURL(action.url,base);
          result.transition = {expectedUrl:url,timeoutMs:stepTimeoutMs};
          await flowPage.follow(url,async timeout=>{
            await page!.goto(url,{waitUntil:"commit",timeout});
          },remainingStepTime,flowPage.scope());
          result.transition.actualUrl=flowPage.scope();
          visibleTextAtStart=visibleTextBeforeAction=undefined;
          initialRegionText.clear();
        } else if (action.kind === "navigate") {
          const response = await page.goto(navigationURL(action.url, base), {
            waitUntil: "domcontentloaded",
            ...(flowPage && { timeout: startupTimeout }),
          });
          if (verifying && !flowPage && !response?.ok()) throw Error("Navigation failed.");
          if (flowPage) {
            await flowPage.check();
            if (!response?.ok()) throw new DiscoveryRunFailure("setup");
            if (textCapture?.findSteps?.size && textCapture.onResult) {
              if (Array.from(textCapture.findSteps).some(id => !textCapture.headingSteps?.has(id) && !textCapture.regions?.has(id)))
                visibleTextAtStart = await captureVisibleFlowText(page);
              for (const region of textCapture.regions?.values() ?? []) {
                const key = JSON.stringify(region);
                if (!initialRegionText.has(key)) initialRegionText.set(key, await captureVisibleFlowText(page, { region }));
              }
            }
          }
        } else if (flowPage && action.kind === "assert-text" && manualText(step.id)) {
          checkingAssertion = true;
          const independent = textCapture?.findSteps?.has(step.id);
          const authoring = textCapture?.refineStepId === step.id;
          const region = authoring ? undefined : textCapture?.regions?.get(step.id);
          const headingsOnly = textCapture?.headingSteps?.has(step.id);
          const before = headingsOnly ? undefined : region ? initialRegionText.get(JSON.stringify(region)) :
            independent ? visibleTextAtStart : visibleTextBeforeAction;
          if (!independent && !before) throw new DiscoveryRunFailure("action");
          await flowPage.check();
          const readiness = (authoring || action.expected.trim()) && readinessWaitMs !== undefined ? { timeoutMs: readinessWaitMs, signal } : undefined;
          if (textCapture?.iterationInput && independent && !authoring) result.expected = action.expected;
          const locate=verifying && independent && !region && !headingsOnly && options.locateText?.id===step.id ? options.locateText : undefined;
          const { observation, matched, areaError } = await observeFlowText(page, before, timeout, action.expected || undefined,
            independent ? "visible" : "new", { region, headingsOnly, authoring, includeLocations: !!locate || !!(independent && textCapture?.onResult && !region && !headingsOnly) }, readiness,
            authoring && textCapture?.areaPreview ? {url:flowPage.url(),capture:textCapture.areaPreview} : undefined, authoring ? suggestionBaseline : undefined);
          await flowPage.check();
          if (areaError) throw new DiscoveryRunFailure(areaError === "ambiguous" ? "textRegionAmbiguous" : "textRegionMissing");
          locate?.observe(observation);
          if (independent && observation.expectation && !authoring)
            result.flowText = { evidence: { count: observation.expectation.after, partial: observation.truncated } };
          if (textCapture?.inspectStepId === step.id) {
            textCapture.onResult?.(step.id, observation);
            observationComplete = true;
          } else if (!matched) {
            textCapture?.onResult?.(independent ? step.id : definition.steps[index - 1].id, observation);
            const mismatch = headingsOnly ? "visibleHeadingMissing" : independent ? "visibleTextMissing" : "newTextMissing";
            throw new DiscoveryRunFailure(observation.truncated ? "textCaptureLimit" : mismatch);
          }
        } else if (action.kind === "assert-url") {
          checkingAssertion = true;
          result.expected = navigationURL(action.expected, base);
          const deadline = performance.now() + timeout;
          while (true) {
            result.observed = page.url();
            if (result.observed === result.expected) break;
            const remaining = deadline - performance.now();
            if (remaining <= 0) {
              throw new Error("URL assertion failed: expected " +
                JSON.stringify(result.expected) + ", observed " + JSON.stringify(result.observed));
            }
            await delay(Math.min(50, remaining));
          }
        } else if (action.kind === "assert-text" && action.scope === "search-results") {
          // Never let the query echoed in the input, page heading or navigation
          // satisfy a search-result requirement. Inspect result CARDS only.
          checkingAssertion = true;
          result.expected = action.expected;
          result.textMatch = action.match ?? "exact";
          const expected = normalize(action.expected);
          if (action.target.by === "role" && action.target.within) {
            const scope = action.target.within;
            await page.getByRole(scope.role).filter({has:page.getByText(scope.text,{exact:true})}).waitFor({state:"attached",timeout});
          }
          if (["text","intent","label","placeholder"].includes(action.target.by)) {
            result.observedIsDiagnostic = true;
            result.observed = "Search-result assertions require an explicit record locator, not a query-text or form locator";
            throw new Error(result.observed);
          }
          const cards = locate(page, action.target);
          const deadline = performance.now() + timeout;
          while (true) {
            const count = await cards.count();
            // hasText searches hidden descendants too. Match only rendered
            // text from a visible record, then keep that same text as evidence.
            const visibleRecords = await cards.filter({ visible: true }).evaluateAll(nodes =>
              nodes.map(node => (node as HTMLElement).innerText ?? ""));
            const matched = visibleRecords.map(normalize).find(value =>
              action.match === "contains" ? value.includes(expected) : value === expected);
            if (matched !== undefined) {
              result.observedIsDiagnostic = false;
              result.observed = matched.slice(0, 500);
              break;
            }
            result.observedIsDiagnostic = true;
            result.observed = count === 0
              ? "No identifiable search-result cards on the page"
              : count + " result card(s) found, but none " + (action.match === "contains" ? "contains " : "equals ") + JSON.stringify(expected) + " in visible record text";
            const remaining = deadline - performance.now();
            if (remaining <= 0) {
              throw new Error("Search-result assertion failed: " + result.observed +
                ". The query shown elsewhere on the page is not a returned result.");
            }
            await delay(Math.min(100, remaining));
          }
        } else {
          let target: Locator;
          // Hover has a concrete locator by schema and must never invoke discovery.
          if (action.kind !== "hover" && action.target.by === "intent") {
            const { locator, evidence } = await discoverTarget(
              page, action.target,
              action.kind === "uncheck" ? "check" :
                action.kind === "assert-count" ? "assert-visible" : action.kind,
              timeout,
            );
            result.resolution = evidence;
            target = locator;
          } else {
            if (action.target.by === "role" && "within" in action.target && action.target.within) {
              const scope = action.target.within;
              const container = page.getByRole(scope.role).filter({has:page.getByText(scope.text,{exact:true})});
              // A strict wait refuses duplicate containers, even if just one contains the requested control.
              await container.waitFor({state:"attached",timeout});
            }
            target = locate(page, action.target);

          }
          // A saved exact link can end the flow without an authored boundary.
          // Continuing on another page still requires a reviewed transition.
          const terminalLinkFingerprint = !verifying && !program?.gates.some(g=>g.offset>index) && index === definition.steps.length - 1 &&
              !transition && action.kind === "click" && flowTarget?.type === "link"
            ? flowTarget.linkDestinationFingerprint : undefined;
          if (flowPage && (!approved || flowTarget)) {
            await flowPage.check();
            // An explicitly timed opening action can arrive before the page's
            // async scripts attach handlers. Wait briefly before pinning it.
            // Network quiet is advisory and shares the action's existing budget.
            if (flowTarget?.timeoutMs !== undefined && (index === 1 || transitionByStep.has(definition.steps[index - 1].id))) {
              const settlingMs = Math.min(1500, Math.floor(remainingStepTime() / 2));
              if (settlingMs > 0) {
                try { await page.waitForLoadState("networkidle", { timeout: settlingMs }); }
                catch (error) { if (!(error instanceof errors.TimeoutError)) throw error; }
              }
              signal?.throwIfAborted();
              await flowPage.check();
            }
            // Client-rendered tables may attach their reviewed page-size select after navigation.
            const openingSelect = index === 1 && action.kind === "select-option";
            const attachmentWaitMs = openingSelect ? remainingStepTime() : index > 1 ? Math.min(timeout, 1000) : 0;
            const wait = targetTimeoutMs === undefined ? undefined : { deadline, timeoutMs: targetTimeoutMs, checkPage: flowPage.check, signal, waitForIdentity: readinessWaitMs !== undefined };
            if (flowTarget?.positionTarget) {
              if (action.kind !== "click" || transition) throw new DiscoveryRunFailure("positionChanged");
            } else pinned = await pinFlowTarget(target,
              { ...flowTarget!, linkDestinationFingerprint: terminalLinkFingerprint,
                targetSourceUrl: flowTarget!.targetSourceUrl ?? flowPage.scope() },
              action.kind, flowPage.url(), attachmentWaitMs, wait, transition?.destination);
            await flowPage.check();
            const next = definition.steps[index + 1];
            if (next && next.id === textCapture?.refineStepId)
              suggestionBaseline = transition ? undefined : await captureVisibleFlowText(page, { authoring:true });
            if (textCapture?.afterStepId === step.id || next?.action.kind === "assert-text" && manualText(next.id) && !textCapture?.findSteps?.has(next.id)) {
              visibleTextBeforeAction = await captureVisibleFlowText(page);
            }
          }
          let controlObservation: ControlObservation | null = null;
          let controlLabel:string|undefined;
          if (options.onVerifiedControl) {
            try {
              let candidate = makeControlObservation(base.href, page.url(), action);
              const locator=action.target;
              if(candidate)controlLabel=locator.by==="role"?locator.name:locator.by==="label"||locator.by==="placeholder"?locator.value:undefined;
              if (!candidate && result.resolution && action.target.by === "intent") {
                const canonical = resolvedIntentLocator(action, result.resolution);
                if (canonical) {
                  const exact = locate(page, canonical);
                  // The live intent resolver uses operation eligibility filters.
                  // Never learn a broader locator unless it uniquely identifies
                  // that exact same element without those filters.
                  if (await exact.count() === 1 && await target.and(exact).count() === 1){
                    candidate = makeControlObservation(base.href, page.url(), {...action,target:canonical} as TestAction);
                    if(candidate)controlLabel=canonical.name;
                  }
                }
              }
              if (candidate && await target.count() === 1 && await target.isVisible())
                controlObservation = candidate;
            } catch { /* Learning must never change execution. */ }
          }
          if (pinned && flowTarget?.type === "file") await attachFlowDemoFile(pinned, remainingTimeout);
          else if (action.kind === "click") {
            let before:ApplicationDiscovery|undefined,observedName:string|undefined;
            if(options.onVerifiedTransition&&transitionAttempts<4){
              try{
                const canonical=action.target.by==="intent"&&result.resolution
                  ?resolvedIntentLocator(action,result.resolution):action.target;
                if(canonical?.by==="role"&&canonical.role==="button"&&canonical.name&&
                   canonical.name.length<=80&&Object.keys(canonical).every(k=>["by","role","name"].includes(k))){
                  transitionAttempts++;
                  const exact=page.getByRole("button",{name:canonical.name,exact:true});
                  if(await exact.count()===1&&await target.count()===1&&await target.and(exact).count()===1&&await target.isVisible()&&await target.isEnabled()){
                    before=await captureExecutionDiscovery(page,base.origin,observedDocumentStatus(page.url()));
                    observedName=canonical.name;
                  }
                }
              }catch{/* Optional observation never changes the action. */}
            }
            const click = async (clickTimeout?: number, noWaitAfter?: boolean) => {
              flowPage?.beginClick(step.id);
              try { await (pinned ?? target).click({timeout:clickTimeout ?? remainingTimeout?.(), noWaitAfter}); }
              finally { flowPage?.endClick(); }
            };
            const terminalDestination = flowPage && pinned && terminalLinkFingerprint
              ? await reviewedDiscoveredLink(pinned, flowPage.url(), terminalLinkFingerprint) : undefined;
            if (flowPage && flowTarget?.positionTarget) {
              if (!remainingTimeout) throw new DiscoveryRunFailure("positionChanged");
              await clickReviewedButtonPosition(page, flowTarget.positionTarget, flowPage.url(), remainingTimeout);
            } else if (flowPage && transition && remainingTimeout) {
              const submitted = pinned && flowTarget?.type === "button" &&
                await flowPage.clickNativeDocument(pinned, "button", click, remainingTimeout, stepTimeoutMs, transition.destination, flowTarget.nativeGetActionFingerprint);
              if (!submitted) {
                const entry = await reviewedTransitionEntry(pinned, flowPage.url(), transition.destination);
                await flowPage.follow(transition.destination, click, remainingTimeout, transition.source, entry, pinned);
              }
              result.transition!.actualUrl = flowPage.scope();
              visibleTextAtStart = undefined;
              visibleTextBeforeAction = undefined;
              initialRegionText.clear();
            } else if (flowPage && pinned && flowTarget?.sameDocumentLinkFingerprint) {
              await flowPage.clickSameDocumentLink(pinned, flowTarget.sameDocumentLinkFingerprint, click);
            } else if (flowPage && pinned && terminalDestination) {
              result.transition = { expectedUrl: terminalDestination, timeoutMs: stepTimeoutMs };
              await flowPage.follow(terminalDestination, click, remainingStepTime, flowPage.scope(), terminalDestination, pinned);
              result.transition.actualUrl = flowPage.scope();
            } else if (!flowPage || !pinned || !(flowTarget?.type === "button" || flowTarget?.type === "link") ||
                !await flowPage.clickNativeDocument(pinned, flowTarget.type, click, remainingStepTime, stepTimeoutMs, undefined,
                  flowTarget.nativeGetActionFingerprint)) await click();
            if(before?.status==="observed"&&observedName){
              try{
                const after=await captureExecutionDiscovery(page,base.origin,observedDocumentStatus(page.url()));
                const observation=makeExecutionTransition(before,after,base.origin,observedName);
                if(observation)options.onVerifiedTransition?.(observation,step.id,observedName);
              }catch{/* Optional observation never changes the verdict. */}
            }
          }
          else if (action.kind === "hover") await target.hover();
          else if (action.kind === "fill") {
            const type = flowTarget?.type;
            const iteration = textCapture?.iterationInput?.stepId === step.id ? textCapture.iterationInput : undefined;
            const readField = (includeValue:boolean) => pinned?.evaluate((node,{reviewed,includeValue}) => {
              if (!(node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement && ["text","search"].includes(node.type)) ||
                  !node.isConnected || !node.getClientRects().length || getComputedStyle(node).visibility !== "visible" ||
                  node.matches(':disabled,[readonly],[aria-readonly="true"]') || node.closest('[aria-disabled="true"],[inert]') ||
                  node.form?.querySelector('input[type="password"]') ||
                  /password|passcode|user.?name|secret|token|one.time|credit.card|cc-|login|email|otp/i.test(
                    ["id","name","autocomplete","aria-label","placeholder"].map(key => node.getAttribute(key)).join(" ") +
                    Array.from(node.labels ?? [],label => label.textContent ?? "").join(" "))) return;
              const kind = node instanceof HTMLTextAreaElement ? "textarea" : node.type;
              const pattern = node instanceof HTMLInputElement ? node.getAttribute("pattern") ?? undefined : undefined;
              if (reviewed.patternUnavailable || kind !== reviewed.kind || node.required !== reviewed.required ||
                  (node.minLength < 0 ? undefined : node.minLength) !== reviewed.min ||
                  (node.maxLength < 0 ? undefined : node.maxLength) !== reviewed.max || pattern !== reviewed.pattern) return;
              if (!includeValue) return { eligible:true as const };
              const { value } = node;
              if (value.length > 10000 || /\bbearer\s|password|passcode|secret|token|api.?key|authorization|\d{12}/i.test(value)) {
                return { eligible:true as const };
              }
              const { valid,valueMissing,tooShort,tooLong,patternMismatch,customError } = node.validity;
              return { eligible:true as const, value, validity:{valid,valueMissing,tooShort,tooLong,patternMismatch,customError} };
            }, { reviewed:iteration!.field,includeValue });
            if (iteration && !await readField(false)) {
              iteration.observe({method:"fill",difference:"drift"});
              throw new DiscoveryRunFailure("action","The reviewed field or native constraints changed.");
            }
            if (pinned && type && isFlowNativeValueType(type)) await fillNativeFlowValue(pinned, type, action.value, remainingTimeout);
            else {
              if (pinned && type === "number") await validateFlowNumber(pinned, action.value);
              if (pinned && type === "textbox") await flowPage?.rememberTextFill(pinned, action.value);
              try {
                await (pinned ?? target).fill(action.value, { timeout: remainingTimeout?.() });
              } catch (error) {
                iteration?.observe({method:"fill",requested:action.value,difference:"rejected"});
                throw error;
              }
              if (iteration) {
                await flowPage?.check();
                const identity = flowTarget?.identityFingerprint;
                const sameTarget = pinned && flowPage && identity && await readPinnedDiscoveryIdentity(page,pinned,
                  flowPage.url(),identity,flowTarget?.targetSourceUrl ?? flowPage.scope()).catch(() => undefined) === identity;
                const actual = sameTarget ? await readField(true)?.catch(() => undefined) : undefined;
                const observed = actual && "value" in actual ? actual.value : undefined;
                const validity = actual && "validity" in actual ? actual.validity : undefined;
                iteration.observe({
                  method:"fill",requested:action.value,observed,validity,
                  difference:!actual ? "drift" : observed === undefined ? "unavailable" : observed === action.value ? "exact" :
                    observed.length < action.value.length && action.value.startsWith(observed) ? "shorter-prefix" : "changed",
                });
              }
            }
          }
          else if (pinned && flowTarget?.type === "disclosure" && (action.kind === "check" || action.kind === "uncheck"))
            await setFlowDisclosure(pinned, action.kind === "check", remainingTimeout);
          else if (pinned && flowTarget?.type === "checkbox" && (action.kind === "check" || action.kind === "uncheck"))
            await setFlowCheckbox(pinned, action.kind === "check", remainingTimeout);
          else if (action.kind === "check") await (pinned ?? target).check({ timeout: remainingTimeout?.() });
          else if (action.kind === "uncheck") await (pinned ?? target).uncheck({ timeout: remainingTimeout?.() });
          else if (action.kind === "select-option") {
            if (pinned) await selectFlowOption(pinned, action.value, remainingTimeout);
            else await target.selectOption(action.value);
          }
          else if (action.kind === "press") await target.press(action.key);
          else if (action.kind === "assert-count") {
            // Zero elements is a valid expectation; do not require an attached target.
            checkingAssertion = true;
            result.expected = String(action.expected);
            const deadline = performance.now() + timeout;
            while (true) {
              const count = await target.count();
              result.observed = String(count);
              if (count === action.expected) break;
              const remaining = deadline - performance.now();
              if (remaining <= 0) {
                throw new Error("Count assertion failed: expected " +
                  action.expected + ", observed " + count);
              }
              await delay(Math.min(50, remaining));
            }
          } else if (action.kind === "assert-visible") {
            // Visibility is existential over the original locator's match set.
            // An explicit nth is already applied by locate(); never broaden it.
            const deadline = performance.now() + timeout;
            await target.first().waitFor({ state: "attached", timeout });
            checkingAssertion = true;
            result.expected = "visible";
            // Filter before first(): a hidden first match must not mask a
            // later visible match. Playwright retries against the live DOM.
            await target.filter({ visible: true }).first().waitFor({
              state: "visible", timeout: Math.max(1, Math.ceil(deadline - performance.now())),
            });
            result.observed = "visible";
          } else {
            // Text comparisons still require exactly one element.
            // Missing or ambiguous targets are execution errors.
            await target.waitFor({ state: "attached", timeout });
            if ((await target.count()) !== 1)
              throw new Error(
                "Assertion target must identify exactly one element",
              );
            checkingAssertion = true;
            if (action.kind === "assert-text") {
              result.expected = action.expected;
              result.textMatch = action.match ?? "exact";
              const expectedText = normalize(action.expected);
              const deadline = performance.now() + timeout;
              while (true) {
                const remaining = deadline - performance.now();
                // Never pass a nearly expired 1ms timeout to Playwright. Such
                // calls obscure a real expected/observed assertion mismatch.
                // A small floor permits one final DOM read before reporting.
                if (remaining <= 0 && result.observed !== undefined) {
                  throw new Error(
                    `Text assertion failed${action.match === "contains" ? " (contains)" : ""}: expected ${JSON.stringify(action.expected)}, observed ${JSON.stringify(result.observed)}`,
                  );
                }
                const readTimeout = Math.max(150, Math.ceil(remaining));
                // Read visibility and rendered text together so a hidden
                // element cannot pass even an empty-text assertion. Never
                // fall back to textContent, which includes hidden descendants.
                const rendered = await target.evaluate(node => {
                  if (!node.isConnected || !node.getClientRects().length ||
                      getComputedStyle(node).visibility !== "visible" ||
                      !node.getBoundingClientRect().width || !node.getBoundingClientRect().height) return null;
                  return node instanceof HTMLElement ? node.innerText : null;
                }, undefined, { timeout: readTimeout });
                if (rendered !== null) {
                  result.observed = normalize(rendered);
                  result.observedIsDiagnostic = false;
                  if (action.match === "contains"
                    ? result.observed.includes(expectedText) : result.observed === expectedText) break;
                } else {
                  result.observed = "Assertion target is not visible or has no rendered HTML text";
                  result.observedIsDiagnostic = true;
                }
                const timeLeft = deadline - performance.now();
                if (timeLeft <= 0) {
                  throw new Error(
                    `Text assertion failed${action.match === "contains" ? " (contains)" : ""}: expected ${JSON.stringify(action.expected)}, observed ${JSON.stringify(result.observed)}`,
                  );
                }
                await delay(Math.min(50, timeLeft));
              }
            }
          }
          // Only report after the actual action completed successfully.
          // The review server stages observations for explicit human approval.
          if (controlObservation) {
            try { options.onVerifiedControl?.(controlObservation,step.id,controlLabel); }
            catch { /* Learning must never change execution. */ }
          }
        }
        if (flowPage && action.kind !== "navigate") await flowPage.check();
        if (flowPage && textCapture?.afterStepId === step.id && visibleTextBeforeAction) {
          const { observation } = await observeFlowText(page, visibleTextBeforeAction, timeout);
          await flowPage.check();
          textCapture.onResult?.(step.id, observation);
        }
        if (elementObservation) {
          await elementObservation.after(page, flowPage!.url(), flowPage!.scope());
          await flowPage?.check();
        }
        result.status = "passed";
      } catch (error) {
        if (signal?.aborted) {
          result.status="cancelled";
          result.error="Cancelled during this step.";
          continue;
        }
        // Optional diagnostics must not let a later cancel replace an observed failure.
        terminal=true;
        if (!result.transition && flowPage?.blocked() && step.action.kind === "click" && (flowPage.attemptedUrl() || page.url() !== flowPage.url()))
          result.transition = { expectedUrl: flowPage.scope() };
        if (result.transition && URL.canParse(page.url())) {
          const observed = new URL(page.url());
          if ((observed.href !== (transition?.source ?? flowPage?.scope()) || !flowPage?.attemptedUrl()) && observed.origin === base.origin && !observed.username && !observed.password && !/[?#]/.test(observed.href))
            result.transition.actualUrl = observed.href;
          if (flowPage?.attemptedUrl()) result.transition.attemptedUrl = flowPage.attemptedUrl();
        }
        if (discovery) {
          if (textCapture?.iterationInput && (flowPage?.blocked() || error instanceof DiscoveryRunFailure &&
            /^(?:identity|position|navigation|transition|credential|sensitive|setup)/i.test(error.reason))) {
            textCapture.iterationInput.unsafe();
          }
          const failedTextCheck = error instanceof DiscoveryRunFailure &&
            (error.reason === "newTextMissing" || error.reason === "visibleTextMissing" || error.reason === "textCaptureLimit" ||
             error.reason === "visibleHeadingMissing" || error.reason === "textRegionMissing" || error.reason === "textRegionAmbiguous");
          result.status = report.status = (failedTextCheck || approved && checkingAssertion && !(error instanceof DiscoveryRunFailure) && !page.isClosed()) && !flowPage?.blocked() && !signal?.aborted ? "assertion-failed" : "execution-error";
          result.error = flowPage?.documentError() ?? (flowPage && step.action.kind === "navigate" && error instanceof errors.TimeoutError ? flowPage.startupTimeoutMessage
            : error instanceof DiscoveryRunFailure && error.reason === "timeout" ? error.message
            : flowPage?.blocked() ? flowRunMessage[transition ? "transition" : "navigation"] : error instanceof DiscoveryRunFailure ? error.message
            : error instanceof errors.TimeoutError && /intercepts pointer events|intercepting pointer events/i.test(error.message) ? flowRunMessage.pointerIntercepted
            : targetTimeoutMs !== undefined && error instanceof errors.TimeoutError ? discoveryStepTimeout(targetTimeoutMs).message
            : result.status==="assertion-failed" ? "The approved expectation was not met."
            : step.action.kind === "navigate" ? flowRunMessage.setup : flowRunMessage.action);
          continue;
        }
        result.status = checkingAssertion
          ? "assertion-failed"
          : "execution-error";
        if (verifying) {
          result.error=checkingAssertion ? "Expected result was not observed." : "The selected action or page could not be verified.";
          report.status=result.status;
          continue;
        }
        if (error instanceof AmbiguousIntentError) {
          // Evidence comes from the live DOM, not an AI guess or error parsing.
          // Execution deliberately stops without acting on any candidate.
          result.ambiguity = error.ambiguity;
        } else if (page && step.action.kind === "assert-text" &&
          step.action.scope !== "search-results" &&
          result.status === "assertion-failed") {
          try {
            // A selector may resolve successfully but point to the wrong
            // element (e.g. "Add to cart" instead of "Sauce Labs Backpack").
            // Search for the unchanged EXPECTED text, not the locator name,
            // and offer the tester exact DOM-backed alternatives.
            const alternatives = await findAssertionAlternatives(
              page, step.action.target, "assert-text", step.action.expected, true,
            );
            result.assertionAlternatives = alternatives; // Keep original locator/query even with no suggested matches.
          } catch {
            // Keep the failed assertion even if diagnostic search fails.
          }
        } else if (page && (step.action.kind === "click" || step.action.kind === "fill" || step.action.kind === "press") &&
          step.action.target.by !== "intent" && result.status === "execution-error" &&
          /Timeout.*exceeded|strict mode violation|waiting for getBy/i.test(message(error))) {
          try {
            const currentLocator = locate(page, step.action.target);
            // Only propose a replacement when the declared target no longer
            // resolves to exactly one element. Never override app action failures.
            if (await currentLocator.count() !== 1) {
              const alternatives = await findLocatorAlternatives(
                page, step.action.target, step.action.kind, step.description,
              );
              if (alternatives.candidates.length) result.locatorAlternatives = alternatives;
            } else if (step.action.kind === "click" &&
                /intercepts pointer events|intercepting pointer events/i.test(message(error))) {
              // The target exists and is unique: changing its index cannot
              // fix a popup obscuring the click. Keep this distinct from a
              // missing/ambiguous selector and never force a click.
              result.blockedClick = { reason: "pointer-interception" };
              const button = await currentLocator.elementHandle();
              if (button && step.action.target.by === "role" &&
                  step.action.target.role === "button" &&
                  /search/i.test(step.action.target.name ?? "")) {
                for (let i = report.steps.length - 2; i >= 0; i--) {
                  const prior = definition.steps[i];
                  if (prior.action.kind !== "fill" ||
                      prior.action.target.by === "intent" ||
                      report.steps[i]?.status !== "passed") continue;
                  const field = locate(page, prior.action.target);
                  if (await field.count() !== 1 || !await field.isVisible()) continue;
                  const input = await field.elementHandle();
                  if (!input) continue;
                  const sameForm = await button.evaluate((element, textField) => {
                    if (!(element instanceof HTMLInputElement) ||
                        element.type !== "submit" ||
                        !(textField instanceof HTMLInputElement) ||
                        !["text", "search"].includes(textField.type)) return false;
                    return !!element.form && element.form === textField.form;
                  }, input);
                  if (sameForm) {
                    result.blockedClick.submitWithEnter = {
                      sourceStepId: prior.id, target: prior.action.target,
                    };
                    break;
                  }
                }
              }
            }
          } catch {
            // Preserve the original failure even if optional discovery fails.
          }
        } else if (page && (step.action.kind === "assert-text" ||
            step.action.kind === "assert-visible") &&
          result.status === "execution-error") {
          try {
            // The assertion can fail because the model guessed an inaccessible
            // role/name (not only an explicit Playwright selector). Suggest
            // other verified targets when the original matches NOTHING.
            // Never override a real invisible element or change expectations.
            const missing = step.action.target.by === "intent" ||
              await locate(page, step.action.target).count() === 0;
            if (missing) {
              const alternatives = await findAssertionAlternatives(
                page, step.action.target, step.action.kind,
                step.action.kind === "assert-text" ? step.action.expected : undefined,
                step.action.kind === "assert-text",
              );
              result.assertionAlternatives = alternatives; // Keep original locator/query even with no suggested matches.
            }
          } catch {
            // Candidate discovery is best-effort; retain the original error.
          }
        }
        if (page && (step.action.kind === "assert-text" && step.action.scope !== "search-results" ||
            step.action.kind === "assert-visible") && options.onAssertionSearchIndex) {
          try {
            const index = await captureAssertionSearchIndex(page);
            options.onAssertionSearchIndex(step.id, index);
            result.assertionSearchAvailable = true;
          } catch {
            // Failed assertion and its screenshot remain available.
          }
        }
        if (page && options.onElementSearchIndex && !page.isClosed()) {
          try {
            const entries = await captureElementSearchIndex(page);
            options.onElementSearchIndex(step.id, entries);
            result.elementSearchAvailable = entries.length > 0;
          } catch {
            // Optional evidence must not replace the original execution verdict.
          }
        }
        result.error = message(error);
        report.status = result.status;
      } finally {
        if (!signal?.aborted && (report.status!=="passed" ||
            index===definition.steps.length-1 && !program?.gates.some(g=>g.offset>index))) terminal=true;
        if (pinned) await pinned.dispose().catch(() => {});
        result.durationMs = Math.round(performance.now() - stepStarted);
        progress?.({total:definition.steps.length,results:report.steps.slice()});
      }
    }
    if (!verifying && program && report.status==="passed" && !report.steps.some(s=>s.status==="passed" && s.actionKind?.startsWith("assert-")))
      throw new DiscoveryRunFailure("setup");
  } catch (error) {
    if (!(signal?.aborted && terminal)) {
      report.status = "execution-error";
      report.error = discovery ? flowRunMessage.setup : message(error);
    }
  } finally {
    if (program) for (const gate of program.gates.slice(decisions.length)) {
      const state=reach(gate.scope,decisions);
      decisions.push(unobserved(gate,state==="selected"?"skipped":state));
    }
    signal?.removeEventListener("abort", cancel);
    if (signal?.aborted && !terminal) {
      report.cancelled=true;
      report.status="cancelled";
      report.error="Cancelled by user.";
    }
    if (outputDir && report.status !== "passed" && !report.cancelled && page) {
      try {
        await page.screenshot({
          path: join(outputDir, "failure.png"),
          fullPage: true,
          timeout: 3000,
        });
        report.artifacts.screenshot = "failure.png";
      } catch (error) {
        report.evidenceErrors.push(`Screenshot: ${message(error)}`);
      }
    }
    if (outputDir && context && tracing) {
      try {
        await context.tracing.stop(
          report.status === "passed" || report.cancelled
            ? {}
            : { path: join(outputDir, "trace.zip") },
        );
        if (report.status !== "passed" && !report.cancelled) report.artifacts.trace = "trace.zip";
      } catch (error) {
        report.evidenceErrors.push(`Trace: ${message(error)}`);
      }
    }
    try {
      await flowPage?.settle();
      const events = await flowPage?.windowEvidence();
      if (events?.length) report.windowEvents = events;
    } catch (error) {
      report.evidenceErrors.push(`Window evidence: ${message(error)}`);
    }
    try {
      await closeContext();
    } catch (error) {
      report.evidenceErrors.push(`Context cleanup: ${message(error)}`);
    }
    if (!suppliedBrowser) {
      try {
        await browser?.close();
      } catch (error) {
        report.evidenceErrors.push(`Browser cleanup: ${message(error)}`);
      }
    }
    report.durationMs = Math.round(performance.now() - started);
    if (outputDir) {
      await mkdir(outputDir, { recursive: true });
      await writeFile(join(outputDir, "report.json"), JSON.stringify(report, null, 2) + "\n");
    }
  }
  return report;
}
