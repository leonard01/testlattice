import { estimateModelTokens } from "./token-estimation.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatasetError, DatasetStore, datasetIdSchema, datasetRevisionSchema } from "./dataset-store.js";
import { generateText } from "./generators/text.js";
import { MAX_DATASET_BYTES } from "./generators/contracts.js";
import { textExport } from "./generators/exports.js";
import { createQuickTextGenerator } from "./quick-text-generator.js";
import { TextMetadataError, type TextFieldMetadataProvider } from "./text-field-metadata.js";
import { existsSync, type Dirent } from "node:fs";
import { mkdir, readFile, readdir, rm, unlink, writeFile, rmdir } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { executionNodes, prepareExecution, resolveInstructions } from "./visual-execution.js";
import { resolveIterations } from "./iteration-plan.js";
import { iterationReport, runIterations } from "./iteration-run.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { createVerificationSessions } from "./verification-session.js";
import type { Sources } from "./visual-compiler.js";
import { createVisualStorage } from "./visual-storage.js";
import { loadLayout, saveLayout } from "./standard-layout.js";
import { previousFiles, readPrevious, retainPrevious } from "./standard-revisions.js";
import { checkEditorContent } from "./editor-projection.js";
import { VisualIssue } from "./visual-graph.js";
import { generateDraft, GeneratedDraftValidationError, InspectionAccessError, type ModelProvider } from "./generation.js";
import { assertInstructionCoverageReviewed } from "./requirement-preservation.js";
import { draftQualityWarnings } from "./draft-diagnostics.js";
import { generateIncrementalProposal } from "./incremental-generation.js";
import { fixtureProvider } from "./local-providers.js";
import { effectiveGroqMode, requestGroq, GroqProviderError, GroqTransportError } from "./hosted-providers.js";
import { createUsageStore, summarizeUsage, type UsageRecord } from "./ai-usage.js";
import { createResponseCapture } from "./response-diagnostics.js";
import { parseTestDefinition } from "./schema.js";
import { requiresExactText } from "./assertion-repair-policy.js";
import { assertCredentialsReviewed, unresolvedCredentialSteps } from "./credential-guard.js";
import { getApplicationMemory, type MemorySuggestion } from "./application-memory.js";
import { getControlMemoryContext, retainApprovedControls, classifyControlObservation, type ControlObservation } from "./control-memory.js";
import { retainApprovedTransitions, classifyTransitionObservation, type ExecutionTransition } from "./execution-transition-memory.js";
import { listDraftsWithDiagnostics, readDraft, saveDraft, draftSchema, deleteDraft } from "./draft-storage.js";
import { ensureAllowedNavigation } from "./inspect.js";
import {filterInitialMemoryHints} from "./initial-memory-validation.js";
import { discoverApplication, saveApplicationDiscovery, discoveryPageURLs, discoverApplicationPages, discoveryLimits, scanPageElements } from "./application-discovery.js";
import { canonicalDiscoveryPageURL, createDiscoveryElementStore, DiscoveryElementStoreError } from "./discovery-element-store.js";
import { createManualDiscoveryFlowStore } from "./manual-discovery-flow-store.js";
import { discoverManualFlowElements, runMappedManualFlow, verifyManualDiscoveryFlow } from "./manual-discovery-flow-verification.js";
import { createElementPreviewStore, type PreviewAvailability, type PreviewCapture, type PreviewFrame, type PreviewStatus } from "./discovery-element-previews.js";
import { flowRunMessage } from "./discovery-flow-run-policy.js";
import { createSavedFlowTests, isSavedFlowTest, savedFlowTestView } from "./saved-flow-tests.js";
import { createTwoPageDiscovery, journeyPages } from "./two-page-discovery.js";
import { createDiscoveryScanHistory } from "./discovery-scan-history.js";
import { createWorkspaceTransfer } from "./workspace-transfer.js";
import { createFlowComposition } from "./flow-composition.js";
import { createDiscoveryUrlGroups } from "./discovery-url-groups.js";
import { createGuidedDiscovery } from "./guided-discovery.js";
import { readDiscoveryFlowWorkspace, saveDiscoveryFlowWorkspace, DiscoveryFlowStorageError } from "./discovery-flow-storage.js";
import { DiscoveryCredentialVaultError } from "./discovery-credential-vault.js";
import { createDiscoveryCredentials } from "./discovery-credentials.js";
import { createManualDiscoveryAccounts } from "./manual-discovery-accounts.js";
import { createManualDiscoveryCredentialStore } from "./manual-discovery-credentials.js";
import { runManualCredentialFlow } from "./manual-credential-flow-runner.js";
import { createDiscoveryAuth, supportsDiscoveryAuthEntry } from "./discovery-auth.js";
import { suggestDiscoveryAuthentication } from "./discovery-auth-suggestions.js";
import { readDiscoveryKnowledge, updateDiscoveryName, updateDiscoveryNames } from "./discovery-knowledge.js";
import { getReconciledDiscoveryHints } from "./discovery-generation.js";
import { searchCapturedAssertionText, searchCapturedElements, type ElementSearchEntry, type AssertionSearchEntry } from "./discovery.js";
import { runDiscoveryFlow, runTest, type RunProgress, type RunOptions } from "./runner.js";
import { renderRunReportHtml, runReportContentPolicy } from "./run-report-html.js";
import { asRunKey, batchInScope, recordedOutcome } from "./history-outcomes.js";
import { historySiteOf, runTrends } from "./run-trends.js";
import { suiteJournal, digest } from "./suite-journal.js";
import { createTestSuiteStore, lifecycleInput, suiteChoiceSchema, TestSuiteStoreError } from "./test-suite-store.js";
import {makeExecutionApproval,executionStepFingerprint} from "./execution-approval.js";
import {makeGenerationMemoryTrace,saveGenerationMemoryTrace,readGenerationMemoryTrace,memoryTraceEntry,memoryTraceSource} from "./generation-memory-trace.js";
import {readExecutionQuarantine,isExecutionQuarantined,quarantineExecutionStep} from "./execution-memory-quarantine.js";
import { preflightSelectors } from "./preflight.js";
import { generatePlaywrightSpec } from "./export.js";
import { buildTraceabilityReport } from "./traceability.js";
import { SAVED_NAME, websiteOrigin, websiteDirectory, listSavedFiles, findSavedFile } from "./site-storage.js";
import type { Browser } from "playwright";
import type { RunReport, TestDefinition } from "./domain.js";

const MAX_BODY_BYTES = 110_000;
const MAX_REQUIREMENTS_CHARS = 12_000;
const RUN_ID = /^[a-f0-9-]{36}$/;
const MAX_RUN_HISTORY = 1000;
const MAX_SUITE_HISTORY = 1000;
const HISTORY_PAGE_SIZE = 10;
const MAX_SUITE_CASES = 10;
const MAX_ELEMENT_EVIDENCE_RUNS = 20;
const ELEMENT_EVIDENCE_TTL_MS = 30 * 60 * 1000;
const advancedDiscoveryRoutes = new Set([
  "/api/discovery-knowledge", "/api/discovery-knowledge/name", "/api/discovery-knowledge/names",
  "/api/discover-application", "/api/discover-pages", "/api/guided-discovery/start",
  "/api/guided-discovery/capture", "/api/guided-discovery/attest", "/api/guided-discovery/close",
]);

type RunJob = {
  controller?:AbortController;
  progress?:RunProgress;
  revisionDigest?:string;
  evidenceProof?:string;
  id: string;
  fileId: string;
  state: "running" | "finished" | "error";
  startedAt: string;
  outputDir: string;
  report?: RunReport;
  error?: string;
  /** Short-lived DOM evidence held in memory, never included in reports. */
  assertionSearchIndex?: Map<string, AssertionSearchEntry[]>;
  elementSearchIndex?: { capturedAt: number; entries: Map<string, ElementSearchEntry[]> };
  suiteId?: string;
  testSuite?: SuiteIdentity;
  baseURL?: string;
  version?: number;
  learning?: {capturedAt:number;controls:Map<string,ControlObservation>;transitions:Map<string,ExecutionTransition>;labels:Map<string,string>;approved:Set<string>};
};

type SuiteIdentity = { id: string; name: string; kind: "named" | "default" };

type SuiteEntry = {
  fileId: string;
  title: string;
  baseURL?: string;
  version?: number;
  state: "queued" | "running" | "finished" | "error";
  runId?: string;
  verdict?: RunReport["status"];
  durationMs?: number;
  error?: string;
};

type SuiteJob = {
  id: string;
  state: "running" | "finished";
  startedAt: string;
  finishedAt?: string;
  baseURL: string;
  testSuite?: SuiteIdentity;
  entries: SuiteEntry[];
  recordedVerdict?: "passed" | "failed" | "cancelled" | "unavailable";
};

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}

async function readJSON(req: IncomingMessage, maxBytes=MAX_BODY_BYTES): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw new Error("This endpoint requires application/json");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maxBytes) throw new Error("Request too large");
    chunks.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Error("Invalid JSON request");
  }
}

function localOrigin(req: IncomingMessage): boolean {
  const host = req.headers.host ?? "";
  const origin = req.headers.origin;
  return /^127\.0\.0\.1:\d+$/.test(host) && (!origin || origin === "http://" + host);
}

function requestDetails(body: unknown): { baseURL: string; requirements: string; provider: "groq" | "fixture" } {
  if (!body || typeof body !== "object") throw new Error("Expected a request object");
  const data = body as Record<string, unknown>;
  if (typeof data.baseURL !== "string" || !data.baseURL.trim()) {
    throw new Error("Please enter the application URL");
  }
  const url = new URL(data.baseURL);
  ensureAllowedNavigation(url.href, url);
  if (typeof data.requirements !== "string" || !data.requirements.trim()) {
    throw new Error("Enter a test instruction or import a requirements file");
  }
  if (data.requirements.length > MAX_REQUIREMENTS_CHARS) {
    throw new Error("Requirements exceed 12,000 characters");
  }
  if (data.provider !== "groq" && data.provider !== "fixture") {
    throw new Error("Choose an explicit generation provider (groq or fixture)");
  }
  return { baseURL: url.href, requirements: data.requirements, provider: data.provider };
}

function validatedBaseURL(raw: unknown): URL {
  if (typeof raw !== "string") throw new Error("Application URL is required");
  const base = new URL(raw);
  ensureAllowedNavigation(base.href, base);
  return base;
}

function verifyNavigations(definition: TestDefinition, base: URL): void {
  for (const step of definition.steps) {
    if (step.action.kind === "navigate") ensureAllowedNavigation(step.action.url, base);
    if (step.action.kind === "assert-url") ensureAllowedNavigation(step.action.expected, base);
  }
}

function firstFailure(report: RunReport) {
  return report.steps.find((step) =>
    step?.status === "assertion-failed" || step?.status === "execution-error",
  );
}

/** Deterministic diagnostic suggestions. No AI call and no silent assertion repair. */
export function diagnoseRun(report: RunReport): { kind: string; explanation: string; suggestion: string } {
  if (report.status === "passed") return {
    kind: "passed",
    explanation: "All steps passed.",
    suggestion: "The result shows successful execution, not proof that the scenario is complete or requirements are correct.",
  };
  const step = firstFailure(report);
  const error = step?.error ?? report.error ?? "";
  if (report.executionKind === "saved-flow") return {
    kind: report.error ? "flow-setup" : "flow-interaction",
    explanation: error || "The saved-flow run could not complete.",
    suggestion: "Check the page or update the flow in Discovery, then generate and review a new test.",
  };
  if (report.status === "assertion-failed") return {
    kind: "assertion-mismatch",
    explanation: "The browser found the assertion target, but its content did not match the expected result.",
    suggestion: "Compare expected and observed values with the requirements. Check whether an earlier action changed the page. Do not change an expectation simply to make the test pass.",
  };
  if (/Ambiguous intent|strict mode violation|exactly one element/i.test(error)) return {
    kind: "ambiguous-target",
    explanation: "The proposed target identifies multiple possible elements.",
    suggestion: "Review the step and specify its surrounding section, role or exact target. Do not pick the first match blindly.",
  };
  if (/Could not resolve intent|waiting for getBy|locator\.|Timeout .* exceeded|Target closed/i.test(error)) return {
    kind: "locator-or-timing",
    explanation: "An interaction or target lookup could not complete.",
    suggestion: "Check the target's role, visible text and nearby context; compare the DOM evidence and screenshot. A longer timeout only helps genuinely slow pages.",
  };
  if (/browserType\.launch|browser has been closed|Executable doesn't exist/i.test(error)) return {
    kind: "environment",
    explanation: "The browser could not launch or was unexpectedly closed.",
    suggestion: "Check the Playwright Chromium installation and available system memory, then retry headless.",
  };
  return {
    kind: "execution-error",
    explanation: "The runner encountered an execution error that needs investigation.",
    suggestion: "Review the first failed step, the captured error, screenshot, and Playwright trace.",
  };
}

// Share only a small projection of a report. Arbitrary runner messages can
// contain entered values, local paths, or URLs even when the target is ordinary.
const savedFlowDiagnostics = new Set<string>(Object.values(flowRunMessage));
const sensitiveReportLabel = /\b(?:login|log in|sign[ -]?in|user[ -]?name|password|passcode|passphrase|credentials?|token|secret|api[ _-]?key|authorization|bearer)\b/iu;
const privateReportText = /[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\.|[\\/][A-Za-z0-9_.~-]+[\\/]|(?:^|\s)[/\\]\S|\b[A-Z]:[\\/]|@|[A-Za-z0-9_-]{30,}|[\u0000-\u001f\u007f]/iu;
// Descriptions of value-entry actions can include their authored inputs.
const portableStepNameKinds = new Set(["click", "hover", "check", "uncheck", "assert-text", "assert-visible", "assert-count"]);

function containsPrivateReportText(value: unknown) {
  return typeof value === "string" && (sensitiveReportLabel.test(value) || privateReportText.test(value));
}

function shareReportText(value: unknown) {
  return typeof value === "string" && value.length <= 500 && !containsPrivateReportText(value) ? value : undefined;
}

function failureShareDetails(report: RunReport, diagnosis: ReturnType<typeof diagnoseRun>) {
  const step = firstFailure(report);
  const comparable = step?.status === "assertion-failed" &&
    (step.actionKind === "assert-text" || step.actionKind === "assert-count" || step.actionKind === "assert-visible");
  const sensitive = [report.title, step?.description, step?.expected, step?.observed, step?.flowText?.scope]
    .some(containsPrivateReportText);
  const rawError = step?.error ?? report.error;
  const diagnostic = report.executionKind === "saved-flow"
    ? rawError && savedFlowDiagnostics.has(rawError) ? rawError : undefined
    : diagnosis.kind === "assertion-mismatch" && step?.observedIsDiagnostic
      ? "The runner could not record a comparison value for this assertion."
      : diagnosis.explanation;
  return {
    testName: !sensitive ? shareReportText(report.title) : undefined,
    stepDescription: comparable && !sensitive ? shareReportText(step.description) : undefined,
    expected: comparable && !sensitive ? shareReportText(step.expected) : undefined,
    observed: comparable && !sensitive && !step.observedIsDiagnostic ? shareReportText(step.observed) : undefined,
    scope: comparable && !sensitive ? shareReportText(step.flowText?.scope) : undefined,
    exactMatches: comparable && !sensitive ? step.flowText?.evidence : undefined,
    diagnostic,
  };
}

/**
 * Lightweight loopback-only test review UI. No API keys are sent to the browser.
 * Saving an approved draft never executes it. Safe for local development only:
 * there is deliberately no public-network listener or user authentication.
 */
export async function createReviewServer(outputDir = "generated", suppliedBrowser?: Browser, groqOverride?: ModelProvider, discoveryVaultKey?: string,
  authenticationDiscovery = false, { experimentalMemory = false, advancedDiscovery: guidedDiscoveryOptIn = false,
    manualCredentialDiscovery = false, elementTargetReview = false, textFieldMetadata }: {
      experimentalMemory?:boolean; advancedDiscovery?:boolean; manualCredentialDiscovery?:boolean;
      elementTargetReview?:boolean; textFieldMetadata?:TextFieldMetadataProvider;
    } = {}) {
  // Only an isolated server created for tests or benchmarks can opt in.
  const advancedDiscovery = experimentalMemory && guidedDiscoveryOptIn;
  const authenticationDiscoveryEnabled = experimentalMemory && authenticationDiscovery;
  // Temporary release gate: production reinterpretation is disabled; injected mock providers retain regression coverage.
  const incrementalReinterpretationEnabled = groqOverride !== undefined;
  const [groupEditor, groupScript, transitionScript] = await Promise.all(["group-flows.html","group-flows.js","flow-transitions.js"].map(file => readFile(new URL("../demo/"+file,import.meta.url),"utf8")));
  const html = (await readFile(new URL("../demo/review.html", import.meta.url), "utf8")).replace(
    "const incrementalReinterpretationEnabled = false;",
    "const incrementalReinterpretationEnabled = " + incrementalReinterpretationEnabled + ";",
  ).replace("const authenticationDiscoveryEnabled = false;", "const authenticationDiscoveryEnabled = " + authenticationDiscoveryEnabled + ";")
    .replace("const advancedDiscoveryEnabled = false;", "const advancedDiscoveryEnabled = " + advancedDiscovery + ";")
    .replace("const experimentalMemoryEnabled = false;", "const experimentalMemoryEnabled = " + experimentalMemory + ";")
    .replace("const manualCredentialDiscoveryEnabled = false;", "const manualCredentialDiscoveryEnabled = " + manualCredentialDiscovery + ";")
    .replace("const elementTargetReviewEnabled = false;", "const elementTargetReviewEnabled = " + elementTargetReview + ";");
  const [builder, ...modules] = await Promise.all(["visual-builder.html", "visual-model.js", "visual-graph.js",
    "conditional-graph.js", "condition-editor.js", "visual-conditional.js", "conditional-outline.js", "visual-connections.js", "visual-properties.js", "visual-persistence.js", "visual-diagnostics.js",
    "visual-review.js", "visual-tools.js", "editor-adapter.js", "editor-switch.js", "visual-execution.js", "verification.js", "visual-builder.js", "generators.js"]
    .map(file => readFile(new URL("../demo/" + file, import.meta.url), "utf8")));
  const renderedHtml = html.replace("<!-- group-flow-editor -->", () => groupEditor)
    .replace("/* group-flow-script */", () => transitionScript + "\n" + groupScript)
    .replace("<!-- visual-builder -->", () => builder)
    .replace("/* visual-module */", () => "const visualWorkspace = " +
      JSON.stringify(createHash("sha256").update(resolve(outputDir)).digest("hex")) + ";\n" + modules.join("\n"));
  const savedDir = resolve(outputDir);
  const datasets = new DatasetStore(join(savedDir, "datasets"));
  const testSuites = createTestSuiteStore(savedDir, () => listApproved(true));
  const discoveryElements = createDiscoveryElementStore(savedDir);
  const previews = createElementPreviewStore();
  type PreviewElement = Parameters<typeof previews.retain>[3][number];
  function previewObservation(reviewId?: string, enabled = false) {
    let frame: PreviewFrame | undefined, status: PreviewStatus | undefined;
    const capture: PreviewCapture | undefined = enabled && reviewId && discoveryElements.hasReview(reviewId)
      ? Object.assign((image: PreviewFrame) => { frame = image; }, { onStatus: (report: PreviewStatus) => { status = report; } })
      : undefined;
    return {
      capture,
      evidence(url: string | undefined, elements: PreviewElement[]) {
        const preview = url && reviewId && discoveryElements.hasReview(reviewId) ? previews.retain(reviewId, url, frame, elements) : undefined;
        const targets = Object.fromEntries(elements.flatMap(({ id, locator }) => {
          const reason = status?.targets?.[locator.selector];
          return reason ? [[id, reason]] : [];
        }));
        const previewStatus: PreviewAvailability = { reason: preview ? "available" : !enabled ? "disabled" :
          frame ? elements.some(element => frame?.targets.some(target => target.selector === element.locator.selector)) ? "budget" : "no-eligible" :
            status?.reason ?? "unsupported", scanned: elements.length,
          available: preview?.elementIds.length ?? 0, targets,
          ...(status?.coverage && { coverage: status.coverage }) };
        if (status?.detail) previewStatus.detail = status.detail;
        else if (previewStatus.reason === "unsupported" && !capture) previewStatus.detail = "review";
        return { previewStatus, ...(preview && { preview }) };
      },
    };
  }
  function flowPreviewInput(body: unknown) {
    const record = body && typeof body === "object" && !Array.isArray(body) ? body : undefined;
    if (!record) return { payload: body, collectLinks:false, ...previewObservation() };
    const { previewReviewId, collectPageSuggestions, ...payload } = record as Record<string, unknown>;
    const collectLinks = collectPageSuggestions === true;
    if (!("previewReviewId" in record)) return {payload, collectLinks, ...previewObservation()};
    return { payload, collectLinks, ...previewObservation(typeof previewReviewId === "string" ? previewReviewId : undefined, true) };
  }
  function refinementEvidence(result: Awaited<ReturnType<typeof verifyManualDiscoveryFlow>>, observation: ReturnType<typeof flowPreviewInput>) {
    const text = result.textObservation;
    if (!text?.previewTargets) return result;
    const {previewTargets, ...observed} = text;
    const areas = previewTargets.map(target => ({key:target.key, id:randomUUID(), locator:{selector:target.selector}}));
    const url = result.destinationUrl ?? result.url;
    const {preview} = observation.evidence(url, areas);
    return {...result, textObservation:{...observed, ...(preview && {areaPreview:{
      url, observationId:preview.id, ids:Object.fromEntries(areas.filter(area => preview.elementIds.includes(area.id)).map(area => [area.key,area.id]))
    }})}};
  }
  const manualCredentials = createManualDiscoveryCredentialStore(savedDir, discoveryVaultKey);
  const manualFlows = createManualDiscoveryFlowStore(savedDir, discoveryElements, manualCredentials, manualCredentialDiscovery);
  async function reviewedPage(source: string, reached: string) {
    if (canonicalDiscoveryPageURL(reached) !== reached) return false;
    const { pages } = await testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(), null);
    const owners = (url:string) => pages.find(p=>p.url === url)?.sources
      .flatMap(s=>s.suiteId && !s.retained ? [s.suiteId] : []) ?? [];
    const targets = new Set(owners(reached));
    return owners(source).some(owner=>targets.has(owner));
  }
  const twoPage = createTwoPageDiscovery(savedDir, manualFlows, discoveryElements, suppliedBrowser, reviewedPage);
  const savedFlowTests = createSavedFlowTests(savedDir, manualFlows, twoPage);
  const transfer=createWorkspaceTransfer(savedDir,savedFlowTests);
  const journal = suiteJournal(savedDir);
  await journal.recover();
  await transfer.recover();
  let flowVerificationRunning = false;
  let closingReplay:Promise<void> | undefined;
  const discoveryScanHistory = createDiscoveryScanHistory(savedDir);
  async function prepareDiscoveryScan(value: string, reviewId?: string, capturePreview = false, collectLinks = false) {
    const address = canonicalDiscoveryPageURL(value);
    const observation = previewObservation(reviewId, capturePreview);
    const report = await scanPageElements(validatedBaseURL(value).href, suppliedBrowser, observation.capture, collectLinks, !!reviewId);
    // The browser result and frame are private to this attempt until its caller accepts it.
    async function publish() {
      if (reviewId !== undefined && !discoveryElements.hasReview(reviewId))
        throw new DiscoveryElementStoreError(409, "The Elements review has closed. Start a new review.");
      const matched = report.requestedPageMatched && (report.status === "observed" || report.status === "partial");
      if (matched && address && reviewId) {
        // Even an accepted empty page supersedes the old controls and preview.
        discoveryElements.forgetReviewPage(reviewId, address);
        previews.forgetPage(reviewId, address);
      }
      const scan = discoveryElements.registerScan(value, report, undefined, reviewId);
      const evidence = observation.evidence(scan.scanId ? address : undefined, report.elements);
      let historyWarning: string | undefined;
      if (matched && address) {
        try { await discoveryScanHistory.record(address); }
        catch { historyWarning = "The scan succeeded, but this page could not be added to scan history."; }
      }
      return { ...report, ...scan, historyWarning, ...evidence };
    }
    return { report, publish };
  }
  async function checkSuiteContext(input: unknown) {
    if (!input || typeof input !== "object") return;
    const revision = "expectedSuiteRevision" in input ? input.expectedSuiteRevision : undefined;
    const owner = "expectedSuiteId" in input ? input.expectedSuiteId : undefined;
    const groupId = "groupId" in input && input.groupId;
    if (revision === undefined && owner === undefined && !groupId) return;
    const catalogue = await testSuites.read();
    const link = catalogue.groupAssignments?.find(a => a.groupId === groupId);
    const pages = "selected" in input && Array.isArray(input.selected) ? input.selected.map(p => p?.url) : [];
    if ("url" in input) pages.push(input.url);
    if (link && (catalogue.suites.some(s => s.id === link.suiteId && s.retired) ||
        pages.some(url => link.excluded?.includes(url))))
      throw new DiscoveryElementStoreError(409,"This page is retained. Attach it to an active suite before scanning or sharing.");
    if (revision !== undefined && catalogue.revision !== revision)
      throw new DiscoveryElementStoreError(409, "Suite membership changed. Refresh the selected suite and try again.");
    if (owner !== undefined && (!("groupId" in input) || !catalogue.groupAssignments?.some(link => link.groupId === input.groupId && link.suiteId === owner)))
      throw new DiscoveryElementStoreError(409, "The destination no longer belongs to this suite.");
  }
  const discoveryUrlGroups = createDiscoveryUrlGroups(savedDir, async (address, reviewId, capturePreview) => {
    try { return await prepareDiscoveryScan(address, reviewId, capturePreview, true); }
    catch {
      const report = { status: "unavailable" as const, elements: [], observedAt: new Date().toISOString(),
        requestedPageMatched: false, limitations: ["The browser could not scan this page."] };
      return { report, publish: async () => report };
    }
  }, discoveryElements, (request, persist) => serializePersistence(async () => {
    await checkSuiteContext(request);
    return persist();
  }), async (catalogue, designated) => {
    await journal.commit(catalogue, await testSuites.planGroups(catalogue.groups, designated));
  }, (id,url) => previews.forgetPage(id,url));
  const components = createFlowComposition(savedDir, discoveryUrlGroups, manualFlows, twoPage,
    async id => (await testSuites.read()).suites.find(s => s.id === id)?.id,
    async (groupId,suiteId) => {
      const data = await testSuites.read();
      const link = data.groupAssignments?.find(a => a.groupId === groupId);
      const retired = !link || data.suites.some(s => (s.id === link.suiteId || s.id === suiteId) && s.retired);
      return { retired, excluded:link?.excluded ?? [] };
    }, async suiteId => {
      const membership = await testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(),suiteId);
      return {urls:membership.pages.map(p=>p.url),groups:[...new Set(membership.pages.flatMap(p=>p.sources.map(s=>s.groupId)))]};
    });
  const discoveryCredentials = createDiscoveryCredentials(savedDir, discoveryVaultKey);
  const manualAccounts = createManualDiscoveryAccounts(savedDir, manualCredentials);
  const discoveryAuth = createDiscoveryAuth(savedDir, discoveryVaultKey);
  const authOperations = {
    prepare: discoveryAuth.prepare, run: discoveryAuth.run, retain: discoveryAuth.retain,
    list: discoveryAuth.list, quarantine: discoveryAuth.quarantine,
    suggest: (input: unknown) => suggestDiscoveryAuthentication(input, suppliedBrowser),
  };
  const resultsDir = resolve(outputDir === "generated" ? "run-results" : join(outputDir, "run-results"));
  const usageStore = createUsageStore(join(savedDir,"ai-usage"));
  function trackAI(operation: UsageRecord["operation"]) {
    const capture = createResponseCapture();
    const operationId=randomUUID();
    const records: UsageRecord[]=[];
    let modelCall=0, storageFailed=false;
    const provider: ModelProvider=async request=>{
      const call=++modelCall;
      capture.start(call, effectiveGroqMode(request.responseMode));
      const output = groqOverride ? await groqOverride(request) : await requestGroq(request,fetch,async attempt=>{
        try { records.push(await usageStore.record(operationId,operation,call,attempt)); }
        catch { storageFailed=true; records.push({...attempt,id:randomUUID(),operationId,operation,modelCall:call}); }
      }, raw=>capture.providerError(call,raw), evidence=>capture.evidence(call,evidence));
      capture.raw(call, output);
      return output;
    };
    return {operationId,provider, observeResponse: capture.observe, snapshot:async (validation: "accepted" | "rejected")=>{
      if (records.length) {
        try { await usageStore.recordResult({operationId,validation}); }
        catch { storageFailed=true; }
      }
      return {operationId,records,storageFailed,modelCalls:modelCall,summary:summarizeUsage(records), responseDiagnostics: capture.snapshot()};
    }};
  }
  const jobs = new Map<string, RunJob>();
  const suites = new Map<string, SuiteJob>();
  let activeRun: string | null = null;
  let activePreflight = false;
  let activeDeletion = false;
  let activeLearning = false;
  function captureLearning(job:RunJob,stepId:string,observation:ControlObservation|ExecutionTransition,label?:string){
    job.learning??={capturedAt:Date.now(),controls:new Map(),transitions:new Map(),labels:new Map(),approved:new Set()};
    if("before" in observation){if(job.learning.transitions.size<4)job.learning.transitions.set(stepId,observation);}
    else if(job.learning.controls.size<128)job.learning.controls.set(stepId,observation);
    if(label&&label.length<=80&&(job.learning.controls.has(stepId)||job.learning.transitions.has(stepId)))job.learning.labels.set(stepId,label);
  }
  function learningOptions(job: RunJob): Pick<RunOptions, "onVerifiedControl" | "onVerifiedTransition"> {
    if (!experimentalMemory) return {};
    return {
      onVerifiedControl: (observation, stepId, label) => captureLearning(job, stepId, observation, label),
      onVerifiedTransition: (observation, stepId, label) => captureLearning(job, stepId, observation, label),
    };
  }
  function pruneLearning(){
    const now=Date.now();
    const candidates=[...jobs.values()].filter(job=>{
      if(job.learning&&job.state!=="running"&&now-job.learning.capturedAt>=ELEMENT_EVIDENCE_TTL_MS)delete job.learning;
      return !!job.learning&&job.state!=="running";
    });
    while(candidates.length>MAX_ELEMENT_EVIDENCE_RUNS){const old=candidates.shift();if(old)delete old.learning;}
  }
  async function learningSummary(job:RunJob){
    pruneLearning();
    const pending=job.learning,url=job.baseURL;
    if(job.state!=="finished"||!pending||!job.report||!url)return [];
    const quarantine=await readExecutionQuarantine(savedDir,url).catch(()=>null);
    return Promise.all(job.report.steps.filter(step=>step.status==="passed"&&(pending.controls.has(step.id)||pending.transitions.has(step.id)||pending.approved.has(step.id))).map(async step=>{
      const control=pending.controls.get(step.id),transition=pending.transitions.get(step.id);
      const controlStatus=control?await classifyControlObservation(savedDir,url,control):null;
      const transitionStatus=transition?await classifyTransitionObservation(savedDir,url,transition):null;
      const retained=pending.approved.has(step.id);
      const statuses=[controlStatus,transitionStatus].filter(s=>s!==null);
      const blocked=quarantine===null?"unavailable":isExecutionQuarantined(quarantine,makeExecutionApproval(job.id,job.report!,step.id))?"quarantined":null;
      const status=blocked??(retained?"known":statuses.includes("unavailable")?"unavailable":statuses.includes("conflict")?"conflict":
        statuses.every(s=>s==="known")?"known":statuses.includes("stale")?"stale":"new");
      const prefix=job.report!.steps.slice(0,job.report!.steps.indexOf(step)).map(s=>s.id);
      return {stepId:step.id,control:!!control,transition:!!transition,retained,controlStatus,transitionStatus,status,
        targetLabel:pending.labels.get(step.id),
        controlEvidence:control?{operation:control.operation,strategy:control.strategy,role:control.role}:null,
        transitionEvidence:transition?{samePage:transition.before.page===transition.after.page,
          beforeState:transition.before.state.slice(0,12),afterState:transition.after.state.slice(0,12),
          beforeVisibleControls:transition.before.controls.filter(c=>c.visible).length,
          afterVisibleControls:transition.after.controls.filter(c=>c.visible).length}:null,
        precedingStepIds:prefix
      };
    }));
  }
  async function learningQuarantineSummary(job:RunJob){
    if(job.state!=="finished"||!job.report||!job.baseURL)return [];
    const roots=await readExecutionQuarantine(savedDir,job.baseURL).catch(()=>null);
    if(!roots)return [];
    let blocked=false;
    return job.report.steps.filter(step=>step.status==="passed").map(step=>{
      blocked=blocked||roots.has(executionStepFingerprint(job.id,step.id));
      return {stepId:step.id,quarantined:blocked};
    });
  }
  const guidedDiscovery=createGuidedDiscovery(savedDir,suppliedBrowser);

  function pruneElementEvidence() {
    const now = Date.now();
    const retained = [...jobs.values()].filter(job => {
      if (job.elementSearchIndex && now - job.elementSearchIndex.capturedAt >= ELEMENT_EVIDENCE_TTL_MS) delete job.elementSearchIndex;
      return !!job.elementSearchIndex;
    });
    while (retained.length > MAX_ELEMENT_EVIDENCE_RUNS) {
      const oldest = retained.shift();
      if (oldest) delete oldest.elementSearchIndex;
    }
  }
  function retainElementEvidence(job: RunJob, stepId: string, entries: ElementSearchEntry[]) {
    if (!entries.length) return;
    job.elementSearchIndex ??= { capturedAt: Date.now(), entries: new Map() };
    job.elementSearchIndex.entries.set(stepId, entries);
    pruneElementEvidence();
  }
  function registerRun(fileId: string, suiteId?: string, baseURL?: string, testSuite?: SuiteIdentity, version?: number): RunJob {
    pruneElementEvidence();
    const id = randomUUID();
    const job: RunJob = {
      id, fileId, state: "running", startedAt: new Date().toISOString(),
      outputDir: join(resultsDir, id), assertionSearchIndex: new Map(), suiteId, baseURL, testSuite, version,
    };
    jobs.set(id, job);
    while (jobs.size > MAX_RUN_HISTORY) {
      const oldest = jobs.keys().next().value;
      if (!oldest || oldest === activeRun) break;
      jobs.delete(oldest);
    }
    return job;
  }

  function suiteSnapshot(suite: SuiteJob) {
    const {verdict,summary}=recordedOutcome(suite.entries,suite.recordedVerdict);
    return {
      id: suite.id, state: suite.state, startedAt: suite.startedAt,
      finishedAt: suite.finishedAt, baseURL: suite.baseURL, testSuite: suite.testSuite,
      verdict: suite.state === "running" ? "running" : verdict,
      summary,
      tests: suite.entries.map((entry) => ({
        ...entry,
        report: entry.runId && jobs.has(entry.runId)
          ? "/api/runs/" + entry.runId + "/report.json" : undefined,
        conditional:!!(entry.runId && jobs.get(entry.runId)?.report?.decisions),
        detailAvailable: Boolean(entry.runId && jobs.has(entry.runId)),
      })),
      report: suite.state === "finished"
        ? "/api/suites/" + suite.id + "/report.json" : undefined,
    };
  }


  // Run reports and suite reports are already persisted by the execution layer.
  // Keep a small metadata sidecar for the saved-test identity and suite membership;
  // no secret inputs, browser state or captured DOM evidence are stored here.
  async function persistRun(job: RunJob, state: "finished" | "error"): Promise<void> {
    await mkdir(job.outputDir, { recursive: true });
    if (state === "finished" && job.report?.executionKind) {
      if (job.report.decisions || job.report.iterationGroup) job.evidenceProof=await savedFlowTests.sealVisual("run",
        [job.id,job.fileId,job.revisionDigest,job.report]);
      await replaceDiscoveryJSON(join(job.outputDir, "report.json"), JSON.stringify(job.report, null, 2) + "\n", true);
    }
    await replaceDiscoveryJSON(join(job.outputDir, "run-metadata.json"), JSON.stringify({
      schemaVersion: 1, fileId: job.fileId, suiteId: job.suiteId,
      startedAt: job.startedAt, state, error: job.error, baseURL: job.baseURL, testSuite: job.testSuite, version: job.version,
      revisionDigest:job.revisionDigest,evidenceProof:job.evidenceProof,
    }, null, 2) + "\n",true);
  }

  function suiteIdentity(value: unknown): SuiteIdentity | undefined {
    if (!value || typeof value !== "object") return;
    const { id, name, kind } = value as Partial<SuiteIdentity>;
    if (typeof id === "string" && id.length <= 2060 && typeof name === "string" && name.length <= 2048 &&
        (kind === "named" || kind === "default")) return { id, name, kind };
  }

  function validISO(value: unknown): value is string {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
  }
  function validRunReport(value: unknown): value is RunReport {
    if (!value || typeof value !== "object") return false;
    const report = value as Partial<RunReport>;
    return report.schemaVersion === 1 &&
      ["passed", "assertion-failed", "execution-error", "cancelled"].includes(report.status ?? "") &&
      (report.cancelled===undefined || typeof report.cancelled==="boolean") &&
      Array.isArray(report.steps) &&
      typeof report.durationMs === "number" &&
      (typeof report.title === "string" || report.title === null) &&
      !!report.artifacts && typeof report.artifacts === "object";
  }

  // Restore only completed histories. An interrupted test must never be
  // displayed as passed. Corrupt/partial data is skipped rather than executed.
  async function restoreHistory(): Promise<void> {
    let dirs: string[] = [];
    try {
      dirs = (await readdir(resultsDir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && RUN_ID.test(entry.name))
        .map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const restored: RunJob[] = [];
    for (const id of dirs) {
      const folder = join(resultsDir, id);
      let report: RunReport | undefined;
      let metadata: unknown;
      try {
        const parsed: unknown = JSON.parse(await readFile(join(folder, "report.json"), "utf8"));
        if (validRunReport(parsed)) report = parsed;
      } catch { /* Legacy runner error or interrupted run */ }
      try {
        metadata = JSON.parse(await readFile(join(folder, "run-metadata.json"), "utf8")) as unknown;
      } catch { /* Pre-history runs have report.json but no metadata */ }
      if (!metadata || !report) {
        try {
          const checkpoint = JSON.parse(await readFile(join(folder,"iteration-journal.json"),"utf8"));
          const { proof, details, report: partial } = checkpoint;
          if (validRunReport(partial) && partial.iterationGroup &&
              await savedFlowTests.verifyVisual("run",[id,details.fileId,details.revisionDigest,partial],proof)) {
            const group = partial.iterationGroup;
            if (group.completion === "running") {
              group.completion = "incomplete";
              for (const row of group.rows) if (row.verdict === "incomplete") {
                row.verdict = row.attemptId ? "incomplete" : "skipped";
                row.reason = row.attemptId ? "Interrupted during execution." : "Interrupted before dispatch.";
              }
            }
            report = iterationReport(partial,group);
            metadata = {...details,evidenceProof:await savedFlowTests.sealVisual("run",[id,details.fileId,details.revisionDigest,report])};
          }
        } catch { /* A missing or unverifiable journal cannot attest a result. */ }
      }
      const details = metadata && typeof metadata === "object"
        ? metadata as Record<string, unknown> : {};
      const state = details.state === "error" ? "error" : "finished";
      if (!report && state !== "error") continue;
      const startedAt = validISO(details.startedAt) ? details.startedAt :
        report && validISO(report.startedAt) ? report.startedAt : undefined;
      if (!startedAt) continue;
      if ((report?.decisions || report?.iterationGroup) && !(typeof details.evidenceProof==="string" &&
        await savedFlowTests.verifyVisual("run",[id,details.fileId,details.revisionDigest,report],details.evidenceProof))) continue;
      restored.push({
        evidenceProof:typeof details.evidenceProof==="string" ? details.evidenceProof : undefined,
        id,
        fileId: typeof details.fileId === "string" && SAVED_NAME.test(details.fileId)
          ? details.fileId : "",
        state, startedAt, outputDir: folder, testSuite: suiteIdentity(details.testSuite),
        version: typeof details.version === "number" ? details.version : undefined,
        revisionDigest:typeof details.revisionDigest==="string" ? details.revisionDigest : undefined,
        ...(typeof details.baseURL === "string" ? { baseURL: details.baseURL } : {}),
        ...(report && state === "finished" ? { report } : {}),
        ...(state === "error" && typeof details.error === "string"
          ? { error: details.error } : {}),
        ...(typeof details.suiteId === "string" && RUN_ID.test(details.suiteId)
          ? { suiteId: details.suiteId } : {}),
      });
    }
    restored.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const job of restored.slice(-MAX_RUN_HISTORY)) jobs.set(job.id, job);

    let suiteDirs: string[] = [];
    try {
      suiteDirs = (await readdir(join(resultsDir, "suites"), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && RUN_ID.test(entry.name))
        .map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const restoredSuites: SuiteJob[] = [];
    for (const id of suiteDirs) {
      try {
        const parsed: unknown = JSON.parse(await readFile(
          join(resultsDir, "suites", id, "report.json"), "utf8"));
        if (!parsed || typeof parsed !== "object") continue;
        const saved = parsed as Record<string, unknown>;
        if (saved.id !== id || saved.state !== "finished" ||
            !validISO(saved.startedAt) || !validISO(saved.finishedAt) ||
            typeof saved.baseURL !== "string" ||
            !Array.isArray(saved.tests) || saved.tests.length < 1 ||
            saved.tests.length > MAX_SUITE_CASES) continue;
        const entries: SuiteEntry[] = [];
        let valid = true;
        for (const item of saved.tests) {
          if (!item || typeof item !== "object") { valid = false; break; }
          const entry = item as Record<string, unknown>;
          if (typeof entry.fileId !== "string" || !SAVED_NAME.test(entry.fileId) ||
              typeof entry.title !== "string" ||
              (entry.state !== "finished" && entry.state !== "error") ||
              (entry.runId !== undefined && (typeof entry.runId !== "string" || !RUN_ID.test(entry.runId))) ||
              (entry.verdict !== undefined &&
                !["passed", "assertion-failed", "execution-error", "cancelled"].includes(String(entry.verdict)))) {
            valid = false; break;
          }
          entries.push({
            fileId: entry.fileId, title: entry.title,
            baseURL: typeof entry.baseURL === "string" ? entry.baseURL : undefined,
            version: typeof entry.version === "number" ? entry.version : undefined,
            state: entry.state,
            ...(typeof entry.runId === "string" ? { runId: entry.runId } : {}),
            ...(typeof entry.verdict === "string"
              ? { verdict: entry.verdict as RunReport["status"] } : {}),
            ...(typeof entry.durationMs === "number" ? { durationMs: entry.durationMs } : {}),
            ...(typeof entry.error === "string" ? { error: entry.error } : {}),
          });
        }
        if (!valid) continue;
        restoredSuites.push({
          id, state: "finished", startedAt: saved.startedAt,
          finishedAt: saved.finishedAt, baseURL: saved.baseURL, testSuite: suiteIdentity(saved.testSuite),
          entries,
          recordedVerdict: saved.verdict==="passed" || saved.verdict==="failed" || saved.verdict==="unavailable" ||
            saved.verdict==="cancelled" ? saved.verdict : undefined,
        });
      } catch { /* Ignore corrupt or interrupted suite snapshots */ }
    }
    restoredSuites.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const suite of restoredSuites.slice(-MAX_SUITE_HISTORY)) suites.set(suite.id, suite);
  }
  await restoreHistory();

  async function historySuites() {
    // Historical reports remain readable even if the current catalogue fails.
    const current = await testSuites.list().catch(() => ({ suites: [] }));
    const byTest = new Map<string, string>();
    const filters = current.suites.map(suite => {
      const key = "current:" + suite.id;
      for (const test of suite.tests) byTest.set(test.id, key);
      return { key, label: "Current · " + suite.name };
    });
    if (jobs.size) {
      for (const [id,key] of [...byTest]) {
        const ancestors = await previousFiles(savedDir,id).catch(()=>new Map<string,string>());
        for (const prior of ancestors.keys()) byTest.set(prior,key);
      }
    }
    const recorded = new Map<string, string>();
    const record = (suite?: SuiteIdentity) => {
      if (suite?.kind === "named") recorded.set(asRunKey(suite), "As run · " + suite.name);
    };
    for (const suite of suites.values()) if (suite.state === "finished") record(suite.testSuite);
    for (const run of jobs.values()) if (run.state !== "running") record(run.testSuite);
    for (const [key, label] of recorded) filters.push({ key, label });
    return { byTest, filters };
  }

  // Batch members appear under the batch once, with their own reports retained.
  async function historySnapshot(requestedSite = "", requestedPage = 1, verdict = "", search = "", scope = "") {
    const catalogue = await historySuites();
    const selectedScope = catalogue.filters.some(filter => filter.key === scope) ? scope : "";
    const inScope = (fileId: string, testSuite?: SuiteIdentity) =>
      !scope || (selectedScope.startsWith("current:") ? catalogue.byTest.get(fileId) === selectedScope
        : testSuite && asRunKey(testSuite) === selectedScope);
    type HistoryEntry = {
      kind: "batch" | "single";
      conditional?:boolean;
      id: string;
      siteUrl: string;
      startedAt: string;
      verdict: "passed" | "failed" | "unavailable" | "cancelled";
      currentMembers?:number;
      title: string;
      testSuite?: SuiteIdentity;
      summary: { total: number; passed: number; failed: number; errors: number };
    };
    const entries: HistoryEntry[] = [];
    for (const suite of suites.values()) {
      if (suite.state !== "finished") continue;
      const siteUrl = historySiteOf(suite.baseURL);
      const match=batchInScope(suite,scope,catalogue.byTest,!!selectedScope);
      if (!match) continue;
      const {verdict:outcome,summary}=recordedOutcome(suite.entries,suite.recordedVerdict);
      entries.push({
        kind:"batch",conditional:suite.entries.some(m=>m.runId && jobs.get(m.runId)?.report?.decisions),
        id:suite.id,siteUrl,testSuite:suite.testSuite,startedAt:suite.startedAt,title:suite.testSuite?.name ?? siteUrl,
        verdict:outcome,summary,...match,
      });
    }
    for (const run of jobs.values()) {
      // Batch members are counted exclusively under their suite execution.
      if (run.suiteId || run.state === "running" || !inScope(run.fileId, run.testSuite)) continue;
      const siteUrl = historySiteOf(run.baseURL);
      const cancelled=run.report?.cancelled || run.report?.status==="cancelled";
      const passed = !cancelled && run.report?.status === "passed";
      entries.push({
        kind: "single", conditional:!!run.report?.decisions, id: run.id, siteUrl, testSuite: run.testSuite,
        startedAt: run.startedAt, verdict: cancelled ? "cancelled" : passed ? "passed" : "failed",
        title: run.report?.title ?? "One test script",
        summary: { total: 1, passed: passed ? 1 : 0,
          failed: run.report && !passed && !cancelled ? 1 : 0,
          errors: run.state === "error" ? 1 : 0 },
      });
    }
    entries.sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
    const counts = new Map<string, number>();
    for (const entry of entries) counts.set(
      entry.siteUrl, (counts.get(entry.siteUrl) ?? 0) + 1);
    const sites = [...counts.entries()].map(([siteUrl, executions]) => ({
      siteUrl,
      label: siteUrl === "__legacy__" ? "Older / unknown website" : siteUrl,
      executions,
    }));
    const selectedSiteUrl = requestedSite === "__all__" ? "__all__" : requestedSite || sites[0]?.siteUrl || "";
    const term = search.trim().toLowerCase();
    const scoped = entries.filter(entry =>
      (selectedSiteUrl === "__all__" || entry.siteUrl === selectedSiteUrl) &&
      (!term || (entry.title + " " + entry.siteUrl + " " + (entry.testSuite?.name ?? "")).toLowerCase().includes(term)));
    const matching = scoped.filter(entry => !verdict || entry.verdict === verdict);
    const pages = Math.max(1, Math.ceil(matching.length / HISTORY_PAGE_SIZE));
    const page = Math.min(requestedPage, pages);
    return {
      sites, selectedSiteUrl, suiteFilters: catalogue.filters, selectedScope: scope, page, pages,
      pageSize: HISTORY_PAGE_SIZE, total: matching.length,
      overallTotal: entries.length,
      scopedTotal: scoped.length,
      passed: scoped.filter(entry => entry.verdict === "passed").length,
      failed: scoped.filter(entry => entry.verdict === "failed").length,
      cancelled: scoped.filter(entry=>entry.verdict==="cancelled").length,
      unavailable: scoped.filter(entry=>entry.verdict==="unavailable").length,
      entries: matching.slice((page - 1) * HISTORY_PAGE_SIZE, page * HISTORY_PAGE_SIZE),
    };
  }

  async function readApprovedFile(file: string, id: string) {
    const input = JSON.parse(await readFile(file, "utf8")) as unknown;
    if ((input as {kind?:unknown})?.kind === "visual-approved") {
      const graphical=await visual.readApproved(input,id,file);
      return {definition:graphical.definition,graphical,flowSource:undefined,flowTest:null};
    }
    const graphical=undefined;
    if (!isSavedFlowTest(input)) return { graphical, definition: parseTestDefinition(input), flowSource: undefined, flowTest: null };
    const flowTest = await savedFlowTests.read(input, id);
    if (dirname(file) !== websiteDirectory(savedDir, flowTest.flow.url))
      throw new Error("The saved-flow test is stored under the wrong website.");
    return { graphical, ...savedFlowTestView(flowTest), flowTest };
  }

  async function readApproved(id: string) {
    return readApprovedFile(await findSavedFile(savedDir, id), id);
  }

  async function readSaved(id: string): Promise<TestDefinition> {
    const saved = await readApproved(id);
    if (saved.graphical) throw Error("Open this revision in the graphical builder.");
    if (saved.flowTest) throw new Error("This operation is unavailable for saved-flow tests. View or run the test individually in Run Tests.");
    return saved.definition;
  }

  function ensureNoExecutionForDeletion() {
    if (activeRun || activePreflight || [...jobs.values()].some((job) => job.state === "running")) {
      throw new Error("Cannot delete approved scripts or website suites during an active run or preflight");
    }
  }

  async function listApproved(all = false) {
    const files = await listSavedFiles(savedDir);
    const paths = files;
    const superseded=new Set<string>();
    const unverifiable=new Set<string>();
    const tests: Array<{
      id: string; title: string; steps: number;
      sourceUrl: string | null; siteUrl: string | null;
      kind?: "saved-flow"|"graphical"; pinnedSuiteId?:string; logicalId?:string;
    }> = [];
    for (const entry of paths) {
      try {
        const { definition, flowTest, graphical } = await readApprovedFile(entry.path, entry.id);
        if (graphical?.base) superseded.add(graphical.base);
        if (graphical && !graphical.signature) continue;
        const sourceUrl = definition.sourceUrl ?? null;
        tests.push({
          id: entry.id, title: definition.title, steps: definition.steps.length,
          sourceUrl, siteUrl: sourceUrl ? websiteOrigin(sourceUrl) : null,
          ...(graphical && {kind:"graphical" as const,pinnedSuiteId:graphical.graph.suiteId,logicalId:graphical.testId}),
          ...(flowTest && { kind: "saved-flow" as const }),
        });
      } catch {
        // A damaged successor must not silently promote an older signed
        // snapshot. Use untrusted metadata only to withhold the lineage.
        try {
          const raw=JSON.parse(await readFile(entry.path,"utf8"));
          if(raw?.kind==="visual-approved" && typeof raw.testId==="string") unverifiable.add(raw.testId);
        } catch { /* Cannot identify a damaged file without metadata. */ }
      }
    }
    const heads=tests.filter(t=>!superseded.has(t.id) && (!t.logicalId || !unverifiable.has(t.logicalId)));
    return all ? heads : heads.slice(0,1000);
  }

  class TestNameConflict extends Error {}
  let persistenceTail: Promise<unknown> = Promise.resolve();
  function serializePersistence<T>(operation: () => Promise<T>): Promise<T> {
    const result = persistenceTail.then(async () => { await journal.recover(); return operation(); });
    persistenceTail = result.catch(() => {});
    return result;
  }
  async function suiteLifecycle(input:unknown) {
    const parsed = lifecycleInput.safeParse(input);
    if (!parsed.success) throw new TestSuiteStoreError(400,"Choose a suite and review its current pages.");
    const {confirmation,...op} = parsed.data;
    const catalogue = await testSuites.list();
    const suite = catalogue.suites.find(s => s.kind === "named" && s.id === op.suiteId);
    const groups = await discoveryUrlGroups.readCatalogue();
    const stale = () => new TestSuiteStoreError(409, "Suite or assets changed. Refresh and review the change again.");
    if (!suite || catalogue.revision !== op.expectedRevision || groups.revision !== op.expectedGroupRevision) throw stale();
    const links = catalogue.groupAssignments?.filter(a => a.suiteId === suite.id) ?? [];
    const owners = new Set(links.map(link => link.groupId));
    const affected = links.flatMap(link => {
      const source = groups.groups.find(g => g.id === link.groupId);
      if (!source) throw new TestSuiteStoreError(409,"Restore missing page source "+link.groupId+" from a workspace backup first.");
      return source.pages.filter(p => (!op.url || p.url === op.url) && (op.action === "restore"
        ? link.groupId === op.groupId && link.excluded?.includes(p.url) : !link.excluded?.includes(p.url)))
        .map(p => ({groupId:source.id, url:p.url, key:p.observation?.key}));
    });
    if (op.url && !affected.length) throw stale();
    const urls = new Set(affected.map(p => p.url));
    const graph = await components.inventory();
    const dependencies = graph.flows.filter(f => (f.suiteId === suite.id || (!f.suiteId && f.groupId && owners.has(f.groupId))) &&
      (!op.url || f.urls.includes(op.url)));
    for (const flow of dependencies) {
      if (!groups.groups.some(g => g.id === flow.groupId) || !flow.urls.every(url=>groups.groups.some(g=>g.pages.some(p=>p.url===url))))
        throw new TestSuiteStoreError(409, "Restore the original pages for saved flow "+flow.id+" before changing this suite.");
    }
    let elements = 0, ordinary = 0;
    const revisions = [];
    for (const url of urls) {
      const saved = await manualFlows.recall({url});
      elements += saved.elements.length;
      ordinary += saved.flows.length;
      revisions.push([url,saved.elementRevision,saved.revision]);
    }
    const summary = {pages:urls.size, observations:affected.filter(p => p.key).length, elements, ordinary,
      explicit:dependencies.filter(f => f.suiteId).length, inherited:dependencies.filter(f => !f.suiteId).length,
      tests:suite.tests.length};
    const token = digest(JSON.stringify([op,affected,graph.revision,revisions,suite.tests.map(t => t.id),summary]));
    if (!confirmation) return {summary,confirmation:token};
    if (token !== confirmation) throw stale();
    const result = await testSuites.lifecycle(op, [...new Set(affected.map(p => p.groupId))]);
    if (op.action !== "restore") for (const link of links) {
      discoveryUrlGroups.retirePages(link.groupId, affected.filter(p => p.groupId === link.groupId).map(p => p.url));
    }
    return result;
  }

  async function syncPageGroups() {
    await testSuites.reconcileGroups((await discoveryUrlGroups.list({})).groups);
  }
  const nameKey = (value: string) => value.trim().toLowerCase();
  async function assertUniqueName(name: string, sourceUrl: string | undefined, approvedId?: string, draftId?: string, logicalId?:string) {
    const site = sourceUrl ? websiteOrigin(sourceUrl) : null;
    const key = nameKey(name);
    const conflict = () => new TestNameConflict("A test named \"" + name.trim() + "\" already exists in this website suite. Choose a different name.");
    if ((await listApproved(true)).some(item => item.id !== approvedId && (!logicalId || item.logicalId!==logicalId) && item.siteUrl === site && nameKey(item.title) === key)) throw conflict();
    if (!site) return;
    const listing = await listDraftsWithDiagnostics(savedDir, true);
    if (listing.drafts.some(item => item.id !== draftId && item.siteUrl === site && nameKey(item.title) === key)) throw conflict();
  }

  async function visualChoices(suiteId:string) {
    const catalogue = await testSuites.list([]);
    if (typeof suiteId !== "string" || !catalogue.suites.some(s => s.kind === "named" && s.id === suiteId))
      throw new DiscoveryElementStoreError(400, "Choose an existing test suite.");
    const { urls, flows, boundSources, insertionCopies } = await components.suiteChoices(suiteId, catalogue.groupAssignments ?? []);
    const choices = await Promise.all(urls.map(url => savedFlowTests.choices({ url })));
    const pageFlows = choices.flatMap(page => page.flows
      .filter(flow => !boundSources.has(JSON.stringify([page.url, flow.id])))
      .map(flow => ({ ...flow, url: page.url, revision: page.revision, elementRevision: page.elementRevision })));
    // An unedited insertion copy pins a parent. Prefer the current
    // source when present, but keep independent edits and orphaned copies.
    const represented = new Set([...boundSources, ...pageFlows.map(f => JSON.stringify([f.url, f.id]))]);
    const componentsToShow = flows.filter(flow => {
      const source = insertionCopies.get(flow.id);
      return !source || !represented.has(source);
    });
    const membership = await testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(), suiteId);
    return {pages:membership.pages.map(page => page.url),
      startingPages:membership.pages.filter(p=>p.sources.some(source=>source.startingPage)).map(p=>p.url),
      flows:[...pageFlows,...componentsToShow],
      credentialFlowsExcluded:choices.some(page => page.credentialFlowsExcluded)};
  }

  const visualSources=async (suiteId:string):Promise<Sources> => ({
    verifyDestination:(payload,proof)=>savedFlowTests.verifyVisual("destination",payload,proof),
    ...await visualChoices(suiteId), targets:manualFlows.draftTargets, recall:discoveryElements.recall,
    foreignPages:new Set((await testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(),null)).pages
      .filter(page => page.sources.every(source => source.suiteId !== suiteId)).map(page => page.url)),
    async source(ref) {
      if (!ref.component) return savedFlowTests.visualSource({url:ref.url,id:ref.id,testName:ref.name,
        expectedRevision:ref.revision,expectedElementRevision:ref.elementRevision,expectedJourneyRevision:ref.journeyRevision});
      const {flow, continuation} = await components.resolve(ref.component,true);
      return {pages:[flow,...continuation]};
    },
  });
  async function suiteTargets(suiteId:string,url:string) {
    const membership = await testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(),suiteId);
    if (!membership.pages.some(page => page.url === url))
      throw new DiscoveryElementStoreError(400,"Choose a page in this suite.");
    return manualFlows.draftTargets(url);
  }
  const quickText = createQuickTextGenerator({
    workspace:savedDir,datasets,provider:textFieldMetadata,
    loadTarget:async ({suiteId,field}) => {
      const targets = await suiteTargets(suiteId,field.pageUrl);
      if (String(targets.elementRevision) !== field.revision) return;
      return targets.elements.find(target => target.id === field.elementId &&
        target.targetIdentity === field.fingerprint && target.actions.some(action => action.id === "fill"))?.textFieldFacts;
    },
  });
  const visual = createVisualStorage(savedDir,visualSources, (name,url,id)=>assertUniqueName(name,url,undefined,undefined,id),savedFlowTests,async ({definition,bindings},ms)=>{
    const [click,boundary]=bindings as [{target:import("./discovery-flow-run-policy.js").FlowTarget},
      {transition:import("./runner.js").ReviewedFlowTransition}];
    const transition=boundary.transition;
    const report=await runDiscoveryFlow(definition,transition.source,new Map([[transition.stepId,{...click.target,timeoutMs:ms}]]),
      suppliedBrowser,ms,{transitions:[transition]});
    return report.status==="passed" && report.steps.at(-1)?.transition?.actualUrl===transition.destination;
  },datasets);

  const verification=createVerificationSessions({graphical:visualSources,flow:savedFlowTests.forVerification},
    suppliedBrowser,id=>{
      if (activeRun || activePreflight || activeDeletion || flowVerificationRunning || transferring)
        throw new VisualIssue("Finish the active operation before verifying a draft.");
      const owner="verify:"+id;
      activeRun=owner;
      flowVerificationRunning=true;
      return ()=>{
        if (activeRun===owner) {activeRun=null;flowVerificationRunning=false;}
      };
    });

  async function writeNewApproved(sourceUrl: string | undefined, record: (id: string) => unknown) {
    const id = "reviewed-" + Date.now() + "-" + randomUUID().slice(0, 8) + ".json";
    const directory = sourceUrl ? websiteDirectory(savedDir, sourceUrl) : savedDir;
    const file = join(directory, id);
    const payload = await record(id);
    await mkdir(directory, { recursive: true });
    await writeFile(file, JSON.stringify(payload, null, 2) + "\n", { flag: "wx" });
    return { id, file };
  }

  /**
   * A revision supersedes an approved test rather than creating another
   * visible version. Write and validate the replacement first; only then
   * archive the superseded bytes outside the runnable catalogue.
   */
  async function saveApproved(
    definition: TestDefinition,
    replacesId?: string,
    base?: URL,
    draftId?: string,
    suiteChoice?: unknown,
  ): Promise<{ id: string; file: string; replacedId?: string; version:number }> {
    return serializePersistence(async () => {
    let replacedPath: string | undefined;
    if (activeDeletion) throw new Error("Cannot save a test while deleting a website suite");
    if (replacesId) {
      if (!SAVED_NAME.test(replacesId)) throw new Error("Invalid test to replace");
      if ([...jobs.values()].some((job) => job.fileId === replacesId && job.state === "running") ||
          (activeRun && suites.get(activeRun)?.entries.some((entry) => entry.fileId === replacesId))) {
        throw new Error("Cannot replace a test while it is running in a test suite");
      }
      const previous = await readSaved(replacesId);
      definition = {...definition,id:previous.id,version:previous.version+1};
      replacedPath = await findSavedFile(savedDir, replacesId);
    }
    const sourceUrl = base?.href ?? definition.sourceUrl;
    const approved = parseTestDefinition(sourceUrl
      ? { ...definition, sourceUrl } : definition);
    // Working drafts may hold unresolved credentials; executable scripts may not.
    assertCredentialsReviewed(approved);
    assertInstructionCoverageReviewed(approved);
    if (draftId) {
      const draft = await readDraft(savedDir, draftId);
      if (draft.sourceApprovedId !== replacesId || !sourceUrl || websiteOrigin(draft.baseURL) !== websiteOrigin(sourceUrl)) throw new Error("Working draft does not match the test being approved");
      if (suiteChoice === undefined) suiteChoice = draft.suiteChoice;
    }
    const placement = await testSuites.prepareApproval(suiteChoice, sourceUrl, replacesId);
    await assertUniqueName(approved.title, sourceUrl, replacesId, draftId);
    const { id, file } = await writeNewApproved(sourceUrl, () => approved);
    try { await placement?.assign(id); }
    catch (error) {
      await unlink(file);
      throw error;
    }
    if (replacesId && replacedPath) {
      try {
        await retainPrevious(savedDir,id,replacesId,replacedPath);
        if (dirname(replacedPath) !== savedDir) await rmdir(dirname(replacedPath)).catch(() => {});
      } catch (error) {
        // Never leave a new duplicate if removing the superseded test failed.
        await unlink(file).catch(() => {});
        await placement?.restore();
        throw error;
      }
      // Completed reports retain their original immutable file IDs.
    }
    if (draftId) await deleteDraft(savedDir, draftId).catch(() => {});
    return { id, file, version:approved.version, ...(replacesId ? { replacedId: replacesId } : {}) };
    });
  }

  function revisionDigest(saved:Awaited<ReturnType<typeof readApproved>>) {
    return createHash("sha256").update(JSON.stringify([saved.definition,saved.graphical?.signature,saved.flowSource])).digest("hex");
  }

  function executeSavedCase(job: RunJob, saved: Awaited<ReturnType<typeof readApproved>>, base: URL, timeoutMs: number) {
    job.revisionDigest=revisionDigest(saved);
    const controller=job.controller=new AbortController();
    const events={signal:controller.signal,progress:(event:RunProgress)=>{job.progress=event;}};
    if (saved.graphical) {
      const item = saved.graphical;
      if (item.iterations) {
        const plan = item.iterations;
        const resolved = resolveIterations(item.graph,item,plan);
        return runIterations({
          startedAt:job.startedAt,approvalDigest:job.revisionDigest,plan,resolved,signal:controller.signal,
          onTerminal:() => { job.controller = undefined; },
          execute:async (row,observe,unsafe) => {
            const {targets,capture} = resolveInstructions(row);
            return runDiscoveryFlow(row.definition,base.href,targets,suppliedBrowser,timeoutMs,{
              ...capture,signal:controller.signal,iterationInput:{stepId:plan.fillStep,field:plan.field,observe,unsafe},
            });
          },
          checkpoint:async report => {
            const details = {
              fileId:job.fileId,startedAt:job.startedAt,baseURL:job.baseURL,testSuite:job.testSuite,
              version:job.version,revisionDigest:job.revisionDigest,state:"finished",
            };
            const proof = await savedFlowTests.sealVisual("run",[job.id,job.fileId,job.revisionDigest,report]);
            await replaceDiscoveryJSON(join(job.outputDir,"iteration-journal.json"),JSON.stringify({details,report,proof}),true);
            job.report = report;
          },
        });
      }
      const {targets,capture}=prepareExecution(saved.graphical);
      return runDiscoveryFlow(saved.definition,base.href,targets,suppliedBrowser,timeoutMs,{...capture,...events})
        .then((report):RunReport=>({...report,executionKind:"graphical"}));
    }
    if (saved.flowTest) return runMappedManualFlow(saved.flowTest.flow, saved.definition, suppliedBrowser, timeoutMs,
      {signal:controller.signal}, journeyPages(saved.flowTest.journey)).then((report): RunReport => ({ ...report, executionKind: "saved-flow" }));
    return runTest(saved.definition, {
      ...learningOptions(job), ...events, baseURL: base.href, outputDir: job.outputDir, timeoutMs,
      onAssertionSearchIndex: (stepId, entries) => job.assertionSearchIndex?.set(stepId, entries),
      onElementSearchIndex: (stepId, entries) => retainElementEvidence(job, stepId, entries),
    }, suppliedBrowser);
  }

  // Resolve by exact file ancestry. Names and legacy definition IDs can collide.
  async function graphResult(job:RunJob) {
    const files=await listSavedFiles(savedDir);
    let file=files.find(f=>f.id===job.fileId)?.path;
    let lineage=new Set([job.fileId]);
    for(const head of files) {
      const parents=await previousFiles(savedDir,head.id);
      if(head.id===job.fileId || parents.has(job.fileId)) {
        file ??= parents.get(job.fileId);
        lineage=new Set([head.id,...parents.keys()]);
        break;
      }
    }
    if(!file) throw Error();
    const saved=await readApprovedFile(file,job.fileId);
    if(job.revisionDigest && job.revisionDigest!==revisionDigest(saved)) throw Error();
    const {definition,graphical,flowSource}=saved;
    checkEditorContent(definition,flowSource);
    if(job.version!==undefined && job.version!==definition.version) throw Error();
    if(graphical) {
      lineage=new Set((await visual.list(graphical.graph.suiteId)).flatMap(r=>
        r.testId===graphical.testId && "fileId" in r && r.runnable ? [r.fileId] : []));
    }
    const steps=graphical?.iterations ? [] : graphical ? executionNodes(graphical) : definition.steps.slice(flowSource ? 1 : 0);
    const ids=new Set(steps.map(step=>step.id));
    if(job.report && (job.report.testId!==definition.id || job.report.steps.some(s=>!ids.has(s.id)) ||
      new Set(job.report.steps.map(s=>s.id)).size!==job.report.steps.length)) throw Error();
    const history=[...jobs.values()].filter(other=>lineage.has(other.fileId) && other.state==="finished")
      .map(({id,fileId,startedAt,version,report})=>({id,fileId,startedAt,version,status:report?.cancelled?"cancelled":report?.status}));
    const tree=graphical?.graph.schemaVersion===2 ? graphical.graph : undefined;
    const coverage=tree?.blocks.filter(b=>b.kind==="IF").map(({key})=>{
      const counts={id:key,TRUE:0,FALSE:0,ERROR:0};
      for (const run of jobs.values()) {
        if (run.fileId!==job.fileId || run.state!=="finished" || run.revisionDigest!==job.revisionDigest ||
          !run.evidenceProof) continue;
        const decision=run.report?.decisions?.find(d=>d.id===key && d.reach==="selected");
        if (decision && decision.outcome!=="not evaluated") counts[decision.outcome]++;
      }
      return counts;
    });
    return {id:job.id,fileId:job.fileId,version:definition.version,title:definition.title,steps,history,tree,coverage,
      layout:graphical?.graph.moved ?? (await loadLayout(savedDir,job.fileId))?.positions,sourceUrl:definition.sourceUrl,flowSource,job:await snapshot(job)};
  }

  async function snapshot(job: RunJob) {
    const diagnosis = job.report && !job.report.cancelled && job.report.status!=="cancelled" ? diagnoseRun(job.report) : undefined;
    return {
      id: job.id, fileId: job.fileId, state: job.state, startedAt: job.startedAt, baseURL: job.baseURL,
      testSuite: job.testSuite, version: job.version,
      progress:job.state==="running" && job.progress ? job.progress : undefined,
      report: job.report, error: job.error,
      learningCandidates: experimentalMemory ? await learningSummary(job) : [],
      learningQuarantine: experimentalMemory ? await learningQuarantineSummary(job) : [],
      diagnosis,
      shareableFailure: job.report && job.report.status !== "passed" && diagnosis
        ? failureShareDetails(job.report, diagnosis) : undefined,
      artifacts: job.report ? {
        report: "/api/runs/" + job.id + "/report.json",
        ...(job.report.artifacts.screenshot ? {
          screenshot: "/api/runs/" + job.id + "/failure.png",
        } : {}),
        ...(job.report.artifacts.trace ? {
          trace: "/api/runs/" + job.id + "/trace.zip",
        } : {}),
      } : {},
    };
  }
  let requests=0, transferring=false;
  // Older workspaces first materialize their group defaults here. A damaged catalogue
  // is reported by its API without preventing the rest of the review app from opening.
  await syncPageGroups().catch(error => {
    if (!(error instanceof TestSuiteStoreError || error instanceof DiscoveryElementStoreError)) throw error;
  });
  let portal:ReturnType<typeof import("./api/workbench.js").workbench>|undefined;
  const reviewServer=createServer((req, res) => {
    if(transferring){json(res,409,{error:"An import is in progress. Retry when it finishes."});return;}
    requests++;
    res.once("close",()=>{requests--;});
    void (async () => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path.startsWith("/api/") && !localOrigin(req)) {
        json(res, 403, { error: "Requests must come from this loopback review interface" });
        return;
      }
      if (path === "/api/generators") {
        if (req.method !== "POST" || req.headers.origin !== "http://" + req.headers.host ||
            req.headers["x-testlattice"] !== "workspace") {
          json(res, 403, { error: "Use the local Generators workspace." });
          return;
        }
        try {
          const input = await readJSON(req, MAX_DATASET_BYTES) as Record<string, unknown>;
          if (!input || typeof input !== "object" || Array.isArray(input)) throw new DatasetError("Check the generator fields.", 400);
          const offset = typeof input.offset === "number" && Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0;
          const limit = 100;
          switch (input.operation) {
            case "quick-context":
              json(res,200,await serializePersistence(() => quickText.prefill(input.quick)));
              return;
            case "preview": {
              if (input.quick !== undefined) {
                const { generated,provenance,digest } = await serializePersistence(() => quickText.materialize(input.quick,input.config));
                json(res,200,{...generated,resolution:provenance.resolution,digest});
                return;
              }
              const result = generateText(input.config);
              if (Buffer.byteLength(JSON.stringify(result)) > MAX_DATASET_BYTES) {
                throw new DatasetError("The preview exceeds 8 MiB. Reduce the case count or value limits.", 413);
              }
              json(res, 200, result);
              return;
            }
            case "save":
              json(res, 200, await datasets.save(input.dataset));
              return;
            case "quick-save":
              json(res,200,await serializePersistence(() => quickText.save(input.quick,input.config,input.selection)));
              return;
            case "validate": {
              const revision = await datasets.save(input.dataset,true);
              json(res, 200, { count:revision.rows.length, duplicates:revision.rows.filter(row => row.duplicate).length });
              return;
            }
            case "list":
              json(res, 200, await datasets.list(typeof input.query === "string" ? input.query.slice(0, 120) : "", offset, limit));
              return;
            case "revisions":
              json(res, 200, await datasets.listRevisions(datasetIdSchema.parse(input.id), offset, limit));
              return;
            case "open": {
              const { rows, generated, ...revision } = await datasets.read(datasetIdSchema.parse(input.id), datasetRevisionSchema.parse(input.revision));
              const { config, omitted, hash } = generated;
              const pageSize = 500;
              // The standalone editor needs the original value when reopening an edited row.
              const originals = input.includeOriginals === true
                ? new Map(generated.cases.map(({caseId,value,tags}) => [caseId,{value,tags}]))
                : undefined;
              const pageRows = rows.slice(offset,offset+pageSize).map(row => {
                const original = row.origin === "edited" && row.caseId ? originals?.get(row.caseId) : undefined;
                return original ? {...row,original} : row;
              });
              json(res, 200, {
                ...(!offset && { ...revision, generated:{config,omitted,hash} }),
                rows:pageRows, nextOffset:rows.length > offset+pageSize ? offset+pageSize : null,
              });
              return;
            }
            case "export":
              if (!Array.isArray(input.values) || input.values.length > 5_000 ||
                  (input.format !== "json" && input.format !== "csv" && input.format !== "txt")) {
                throw new DatasetError("Choose a supported format and at most 5,000 values.", 400);
              }
              try { json(res, 200, textExport(input.values, input.format)); }
              catch (error) {
                throw new DatasetError(error instanceof Error && error.constructor === Error ?
                  error.message : "Check the dataset values.", 400);
              }
              return;
            default:
              throw new DatasetError("Choose a generator operation.", 400);
          }
        } catch (error) {
          const errors = error && typeof error === "object" && "issues" in error && Array.isArray(error.issues) ? error.issues : [];
          const problem = errors[0];
          const known = error instanceof DatasetError || error instanceof DiscoveryElementStoreError || error instanceof TestSuiteStoreError;
          json(res, known ? error.status : error instanceof TextMetadataError || problem ? 400 : 500, {
            error: known || error instanceof TextMetadataError ? error.message :
              problem ? [problem.path.join("."), problem.message].filter(Boolean).join(" · ") :
              "The generator could not complete this operation. Check workspace storage and the data size.",
          });
        }
        return;
      }
      if (["/api-testing","/api-testing.js","/api-testing.css","/api/workbench"].includes(path)) {
        if (!localOrigin(req)) {json(res,403,{error:"Local access only."});return;}
        if (path === "/api/workbench") {
          if (req.method !== "POST" || req.headers.origin !== "http://"+req.headers.host ||
              req.headers["x-testlattice"] !== "workspace") {
            json(res,403,{error:"Use the local API workspace."});return;
          }
          try {
            const {workbench} = await import("./api/workbench.js");
            portal ??= workbench(outputDir);
            const body = await readJSON(req,2*1024*1024);
            const start=performance.now();
            const result = await portal.handle(body);
            res.setHeader("Server-Timing","workbench;dur="+(performance.now()-start).toFixed(2));
            json(res,200,result ?? {});
          } catch (e) {
            const message = e instanceof Error && e.constructor === Error && !("code" in e) ?
              e.message.slice(0,300) : "Check the submitted fields and saved revision.";
            json(res,400,{error:message});
          }
          return;
        }
        if (req.method !== "GET") {json(res,405,{});return;}
        const ext = path.endsWith(".js") ? "js" : path.endsWith(".css") ? "css" : "html";
        let data = await readFile(new URL("../demo/api-testing."+ext,import.meta.url),"utf8");
        // Use the same local template as the UI modules. Keep the API page's strict CSP.
        if (ext === "html") {
          const shell = html.split("<!-- application shell -->")[1].split("<!-- end application shell -->")[0]
            .replace('data-view="instructions" aria-current="page"', 'data-view="instructions"')
            .replace("onclick=\"location.assign('/api-testing')\"", 'aria-current="page"');
          data = data.replace("<!-- shared shell -->",()=>shell);
        } else if (ext === "css") {
          const shared = html.split("/* application styles */")[1].split("/* end application styles */")[0];
          data = "@scope (:root) to (#api-content) {\n"+shared.replaceAll(":root",":scope")+"\n}\n"+data;
        }
        res.writeHead(200,{"Content-Type":(ext==="js"?"text/javascript":"text/"+ext)+"; charset=utf-8",
          "Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
          "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
        res.end(data);
        return;
      }
      if (req.method === "GET" && path === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'",
        });
        res.end(renderedHtml);
        return;
      }
      if (req.method === "GET" && path === "/health") {
        json(res, 200, { ok: true });
        return;
      }
      const tracePath=/^\/api\/generation-memory\/([a-f0-9-]{36})$/.exec(path);
      if (!experimentalMemory && (tracePath || path === "/api/application-memory" ||
        path === "/api/learning/approve" || path === "/api/learning/quarantine")) {
        json(res, 503, { error: "Experimental application memory is paused." });
        return;
      }
      if (!advancedDiscovery && advancedDiscoveryRoutes.has(path)) {
        json(res, 503, { error: "Advanced discovery is paused." });
        return;
      }
      if(req.method==="GET"&&tracePath){
        try{
          const trace=await readGenerationMemoryTrace(savedDir,tracePath[1]);
          if(!trace){json(res,404,{error:"Generation memory trace not found"});return;}
          json(res,200,trace);
        }catch{json(res,500,{error:"Generation memory trace unavailable"});}
        return;
      }
      if (req.method === "GET" && path === "/api/ai-usage") {
        try {
          const all=await usageStore.list();
          const query=new URL(req.url??"/","http://127.0.0.1").searchParams;
          const days=Number(query.get("days")??7);
          if (![1,7,30,0].includes(days)) { json(res,400,{error:"Invalid usage date range"}); return; }
          const now=Date.now();
          const records=all.filter(row=>!days || Date.parse(row.startedAt)>=now-days*86400000);
          const minute=all.filter(row=>Date.parse(row.startedAt)>=now-60000);
          const ids=new Set(records.map(row=>row.operationId));
          const results=(await usageStore.results()).filter(row=>ids.has(row.operationId));
          if (query.get("export")==="1") {
            res.writeHead(200,{"Content-Type":"application/json; charset=utf-8","Content-Disposition":"attachment; filename=ai-experiment-results.json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});
            res.end(JSON.stringify({schemaVersion:1,records,results},null,2));
          } else json(res,200,{records:records.slice(-200).reverse(),results,summary:summarizeUsage(records),minute:summarizeUsage(minute),totalRecords:records.length});
        } catch { json(res,500,{error:"AI usage history unavailable"}); }
        return;
      }
      if (req.method === "GET" && path === "/api/history") {
        const query = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
        const siteUrl = query.get("siteUrl") ?? "";
        const scope = query.get("suite") ?? "";
        const page = Number(query.get("page") ?? 1);
        const verdict = query.get("verdict") ?? "";
        const search = query.get("search") ?? "";
        if (!Number.isSafeInteger(page) || page < 1 || page > 100_000 ||
            siteUrl.length > 2048 || scope.length > 2300 || search.length > 200 || !["", "passed", "failed", "cancelled","unavailable"].includes(verdict)) {
          json(res, 400, { error: "Invalid history page or website filter" });
          return;
        }
        json(res, 200, await historySnapshot(siteUrl, page, verdict, search, scope));
        return;
      }
      if (req.method === "GET" && path === "/api/history/trends") {
        const query = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
        const scope = query.get("suite") ?? "";
        const catalogue = await historySuites();
        const valid = catalogue.filters.some(filter => filter.key === scope);
        // Trends count retained individual runs. Keep all retained members
        // of a matching batch together, even after a revision or reassignment.
        const batches=new Set([...suites.values()].filter(s=>s.state==="finished" &&
          batchInScope(s,scope,catalogue.byTest,valid)).map(s=>s.id));
        const source = scope ? [...jobs.values()].filter(job => {
          if (!valid) return false;
          if (job.suiteId && suites.has(job.suiteId)) return batches.has(job.suiteId);
          return scope.startsWith("current:") ? catalogue.byTest.get(job.fileId)===scope :
            job.testSuite && asRunKey(job.testSuite)===scope;
        }) : jobs.values();
        const trends = scope.length <= 2300 && runTrends(source, query);
        if (!trends) json(res, 400, { error: "Invalid trends date range, time zone or suite filter" });
        else json(res, 200, { ...trends, suiteFilters: catalogue.filters });
        return;
      }
      const suitePath = /^\/api\/suites\/([a-f0-9-]{36})(?:\/(report\.json))?$/.exec(path);
      if (req.method === "GET" && suitePath) {
        const suite = suites.get(suitePath[1]);
        if (!suite || !RUN_ID.test(suitePath[1])) {
          json(res, 404, { error: "Test suite run not found" });
        } else if (suitePath[2] && suite.state !== "finished") {
          json(res, 409, { error: "Test suite is still running" });
        } else {
          const snapshot = suiteSnapshot(suite);
          json(res, 200, !suitePath[2] && suite.state === "finished" ? {
            ...snapshot, shareableTestNames: suite.entries.map(entry => shareReportText(entry.title) ?? null),
          } : snapshot);
        }
        return;
      }
      if (req.method === "GET" && path === "/api/application-memory") {
        try {
          const query = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
          const site = query.get("baseURL");
          if (!site) throw new Error("Application URL is required");
          const memory = await getApplicationMemory(savedDir, site);
          json(res, 200, {
            siteOrigin: websiteOrigin(site),
            suggestions: [],
            legacyPrerequisiteWithheld: !!memory?.observations.authenticationBeforeShopping,
          });
        } catch {
          json(res, 400, { error: "Invalid application URL or memory request" });
        }
        return;
      }
      if (req.method === "GET" && path === "/api/drafts") {
        try { json(res, 200, await listDraftsWithDiagnostics(savedDir)); }
        catch { json(res, 500, { error: "Could not list working drafts" }); }
        return;
      }
      const workingDraftPath = /^\/api\/drafts\/(draft-[a-f0-9-]{36}\.json)$/.exec(path);
      if (req.method === "GET" && workingDraftPath) {
        try {
          json(res, 200, { id: workingDraftPath[1],
            draft: await readDraft(savedDir, workingDraftPath[1]) });
        } catch {
          json(res, 404, { error: "Working draft not found or invalid" });
        }
        return;
      }
      if (req.method === "GET" && path === "/api/test-suites/targets") {
        const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
        const suiteId = params.get("suiteId"), url = params.get("url");
        if (!suiteId || !url || params.size !== 2) {
          json(res, 400, { error: "Choose a named suite and page." });
          return;
        }
        try {
          const result = await serializePersistence(() => suiteTargets(suiteId,url));
          json(res, 200, result);
        } catch (error) {
          const known = error instanceof TestSuiteStoreError || error instanceof DiscoveryElementStoreError;
          json(res, known ? error.status : 500, { error: "Could not load the saved targets. Check the suite and page." });
        }
        return;
      }
      if (req.method === "GET" && path === "/api/test-suites/pages") {
        const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
        if (params.size > 1 || (params.size && !params.get("suiteId"))) {
          json(res, 400, { error: "Supply one named suite ID or omit it for all pages." });
          return;
        }
        try {
          const membership = await serializePersistence(async () =>
            testSuites.pageMembership(await discoveryUrlGroups.readCatalogue(), params.get("suiteId")));
          json(res, 200, membership);
        } catch (error) {
          const known = error instanceof TestSuiteStoreError || error instanceof DiscoveryElementStoreError;
          json(res, known ? error.status : 500, { error: known ? error.message : "Could not read suite pages." });
        }
        return;
      }
      if (req.method === "GET" && path === "/api/test-suites") {
        try {
          const snapshot = await serializePersistence(async () => {
            const catalogue = await discoveryUrlGroups.readCatalogue();
            const {groups} = catalogue;
            const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
            // Browsing uses the membership projection. Startup and group writes still repair legacy links.
            if (params.get("browse") !== "1") await testSuites.reconcileGroups(groups);
            const includePages = params.get("includePages") === "1";
            const membership = includePages ? await testSuites.pageMembership(catalogue, null) : undefined;
            const visualDrafts = params.get("includeVisual")==="1" ? await visual.listDrafts().catch(()=>null) : undefined;
            return {...await testSuites.list(), visualDrafts, ...(membership && {membership}), ...(groups.length && {pageGroups: groups.map(({id,name,pages}) => ({id,name,urls:pages.map(page => page.url)}))})};
          });
          json(res, 200, snapshot);
        }
        catch (error) {
          json(res, 500, { error: error instanceof TestSuiteStoreError ? error.message : "Could not list test suites." });
        }
        return;
      }
      if (req.method === "GET" && path === "/api/tests") {
        try {
          const tests = await listApproved(true);
          const catalogue = await testSuites.list(tests);
          const counts = new Map<string, number>();
          for (const test of tests) {
            const key = test.siteUrl ?? "";
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          const sites = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
            .map(([siteUrl, scripts]) => ({ siteUrl: siteUrl || null, scripts }));
          json(res, 200, { tests, sites, suites: catalogue.suites, suiteRevision: catalogue.revision });
        } catch {
          json(res, 500, { error: "Could not list approved test scripts" });
        }
        return;
      }
      const traceabilityPath = /^\/api\/tests\/(reviewed-\d{13}-[a-f0-9]{8}\.json)\/traceability$/.exec(path);
      if (req.method === "GET" && traceabilityPath) {
        try {
          const definition = await readSaved(traceabilityPath[1]);
          json(res, 200, buildTraceabilityReport(definition));
        } catch {
          json(res, 404, { error: "Saved test not found or invalid" });
        }
        return;
      }
      const exportPath = /^\/api\/tests\/(reviewed-\d{13}-[a-f0-9]{8}\.json)\/export\.ts$/.exec(path);
      if (req.method === "GET" && exportPath) {
        try {
          const query = new URL(req.url ?? "/", "http://127.0.0.1");
          const base = validatedBaseURL(query.searchParams.get("baseURL"));
          const rawTimeout = query.searchParams.get("timeoutMs");
          const timeoutMs = rawTimeout === null ? 5000 : Number(rawTimeout);
          const definition = await readSaved(exportPath[1]);
          const source = generatePlaywrightSpec(definition, { baseURL: base.href, timeoutMs });
          const filename = exportPath[1].replace(/\.json$/, ".spec.ts");
          res.writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": "attachment; filename=\"" + filename + "\"",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(source);
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Export unavailable" });
        }
        return;
      }
      const layoutPath=/^\/api\/tests\/(reviewed-\d{13}-[a-f0-9]{8}\.json)\/layout$/.exec(path);
      if(req.method==="GET" && layoutPath) {
        try {
          const head=layoutPath[1];
          await readApproved(head);
          const file=new URL(req.url!,"http://localhost").searchParams.get("prior") || head;
          if(file!==head) await readPrevious(savedDir,head,file);
          json(res,200,{layout:await loadLayout(savedDir,file)});
        } catch {json(res,409,{error:"Check the saved revision and layout."});}
        return;
      }
      const revisionPath = /^\/api\/tests\/(reviewed-\d{13}-[a-f0-9]{8}\.json)\/revisions\/(reviewed-\d{13}-[a-f0-9]{8}\.json)$/.exec(path);
      if (req.method === "GET" && revisionPath) {
        try {
          await readSaved(revisionPath[1]);
          const definition = await readPrevious(savedDir,revisionPath[1],revisionPath[2]);
          checkEditorContent(definition);
          json(res,200,{id:revisionPath[2],definition});
        } catch { json(res,404,{error:"Historical revision unavailable."}); }
        return;
      }
      const savedTestPath = /^\/api\/tests\/(reviewed-\d{13}-[a-f0-9]{8}\.json)$/.exec(path);
      if (req.method === "GET" && savedTestPath) {
        try {
          const { definition, flowSource, graphical } = await readApproved(savedTestPath[1]);
          if(graphical) throw Error("Open in builder.");
          if (new URL(req.url ?? "/","http://127.0.0.1").searchParams.has("canvas")) {
            try { checkEditorContent(definition,flowSource); }
            catch { json(res,409,{error:"Possible credentials. Keep this test in Standard editor."}); return; }
          }
          const revisions = [...(await previousFiles(savedDir,savedTestPath[1])).keys()];
          json(res, 200, { id: savedTestPath[1], definition, flowSource, ...(revisions.length && {revisions}) });
        } catch (error) {
          json(res, 404, { error: error instanceof Error && error.message.startsWith("The saved-flow test") ? error.message : "Saved test not found" });
        }
        return;
      }
      const resultPath = /^\/api\/runs\/([a-f0-9-]{36})(?:\/(graph|report\.json|failure\.png|trace\.zip|export\.html))?$/.exec(path);
      if (req.method === "GET" && resultPath) {
        const id = resultPath[1];
        if (!RUN_ID.test(id) || !jobs.has(id)) {
          json(res, 404, { error: "Run not found" });
          return;
        }
        const job = jobs.get(id)!;
        const artifact = resultPath[2];
        if(artifact==="graph") {
          try {json(res,200,await graphResult(job));}
          catch {json(res,409,{error:"Historical revision or evidence unavailable."});}
          return;
        }
        if (!artifact) {
          json(res, 200, await snapshot(job));
          return;
        }
        if (!job.report || job.state !== "finished" ||
            (artifact === "failure.png" && job.report.artifacts.screenshot !== "failure.png") ||
            (artifact === "trace.zip" && job.report.artifacts.trace !== "trace.zip")) {
          json(res, 404, { error: "Artifact not available" });
          return;
        }
        if (artifact === "report.json") {
          json(res, 200, job.report);
          return;
        }
        if (artifact === "export.html") {
          const query = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
          if ([...query].some(([key, value]) =>
            (key !== "names" && key !== "failureDetails") || value !== "1" || query.getAll(key).length !== 1)) {
            json(res, 400, { error: "Invalid HTML report options" });
            return;
          }
          const report = job.report;
          const names = query.has("names");
          const includeFailure = query.has("failureDetails");
          const failed = names || includeFailure ? firstFailure(report) : undefined;
          const details = (names || includeFailure) && !report.cancelled && report.status !== "cancelled" && report.status !== "passed"
            ? failureShareDetails(report, diagnoseRun(report)) : undefined;
          const document = renderRunReportHtml(report, id, job.startedAt, {
            includeIterationValues: includeFailure,includeIterationNames: names,
            title: names ? (details ? details.testName : shareReportText(report.title)) : undefined,
            stepNames: names ? report.steps.map(step => step && portableStepNameKinds.has(step.actionKind ?? "")
              ? (step === failed ? details?.stepDescription : shareReportText(step.description)) : undefined) : undefined,
            failure: includeFailure && details ? {
              index: failed ? report.steps.indexOf(failed) : -1,
              expected: details.expected, observed: details.observed, diagnostic: details.diagnostic,
              scope: details.scope, exactMatches: details.exactMatches,
            } : undefined,
          });
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": runReportContentPolicy + "; frame-ancestors 'none'",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
          });
          res.end(document);
          return;
        }
        try {
          const bytes = await readFile(join(job.outputDir, artifact));
          res.writeHead(200, {
            "Content-Type": artifact.endsWith(".png") ? "image/png" : "application/zip",
            "Content-Disposition": artifact.endsWith(".zip")
              ? "attachment; filename=trace.zip" : "inline; filename=failure.png",
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Cache-Control": "no-store",
          });
          res.end(bytes);
        } catch {
          json(res, 404, { error: "Artifact file is unavailable" });
        }
        return;
      }
      const credentialAction = /^\/api\/discovery-credentials\/(status|save|remove)$/.exec(path)?.[1] as "status" | "save" | "remove" | undefined;
      const authAction = /^\/api\/discovery-auth\/(prepare|run|retain|list|quarantine|suggest)$/.exec(path)?.[1] as keyof typeof authOperations | undefined;
      const elementAction = /^\/api\/discovery-elements\/(scan|beginReview|releaseReview|preview|history|recall|save|rename|remove|classify|reviewClick|reviewEvidence|reviewTarget)$/.exec(path)?.[1];
      const urlGroupAction = /^\/api\/discovery-url-groups\/(list|save|remove|page|queue|scan|scanDraft|proposeShared|saveShared)$/.exec(path)?.[1] as
        keyof Omit<typeof discoveryUrlGroups,"releaseDraft"|"retirePages"|"readCatalogue"> | undefined;
      const transferAction=/^\/api\/transfer\/(list|select|export|preview|import|imported|review)$/.exec(path)?.[1] as keyof Omit<typeof transfer,"recover"> | undefined;
      const componentAction = /^\/api\/components\/(library|list|change|bind|reuse|reviewPrefix|verify|draft|inspect)$/.exec(path)?.[1];
      const manualFlowAction = /^\/api\/manual-discovery-flows\/(recall|save|remove|verify|observe|refine|discover|saveDiscovered)$/.exec(path)?.[1] as
        "recall" | "save" | "remove" | "verify" | "observe" | "refine" | "discover" | "saveDiscovered" | undefined;
      const accountAction = /^\/api\/manual-discovery-accounts\/(environments|list|create|rename|replace|remove)$/.exec(path)?.[1] as keyof typeof manualAccounts | undefined;
      const flowTestAction = /^\/api\/saved-flow-tests\/(choices|suite-choices|draft|approve|inspect)$/.exec(path)?.[1];
      const twoPageAction = /^\/api\/discovery-two-page\/(capture|saveElements|verify|refine|discover|saveDiscovered|draft|recallDraft|saveDraft|removeDraft)$/.exec(path)?.[1];
      const verifyAction=/^\/api\/verification\/(plan|start|list|cancel|clear)$/.exec(path)?.[1];
      const visualAction = /^\/api\/visual-drafts\/(save|open|restore|delete|validate|approve|steps|destination|move)$/.exec(path)?.[1];
      if (req.method !== "POST" || (!verifyAction && !layoutPath && !visualAction && !transferAction && !componentAction && !credentialAction && !authAction && !elementAction && !urlGroupAction && !manualFlowAction && !accountAction && !flowTestAction && !twoPageAction && !advancedDiscoveryRoutes.has(path) && !["/api/discovery-flows/read", "/api/discovery-flows/save", "/api/generate", "/api/regenerate-steps", "/api/save", "/api/drafts/save", "/api/drafts/delete", "/api/run", "/api/run/cancel", "/api/suites", "/api/test-suites", "/api/test-suites/lifecycle", "/api/preflight", "/api/delete-test", "/api/delete-site", "/api/assign-site", "/api/history/delete-all", "/api/repair", "/api/repair-target", "/api/repair-target-preview", "/api/repair-submit", "/api/repair-assertion", "/api/repair-assertion-target", "/api/search-assertion-dom", "/api/search-elements", "/api/ai-usage/assessment", "/api/estimate-tokens", "/api/learning/approve", "/api/learning/quarantine"].includes(path))) {
        json(res, 404, { error: "Not found" });
        return;
      }
      if (!localOrigin(req)) {
        json(res, 403, { error: "Requests must originate from this local review interface" });
        return;
      }
      if ((!manualCredentialDiscovery && (accountAction || elementAction === "classify" || elementAction === "reviewEvidence")) ||
          (!elementTargetReview && elementAction === "reviewTarget")) {
        json(res, 404, { error: "Not found" });
        return;
      }
      let body: unknown;
      try {
        body = await readJSON(req,verifyAction || visualAction ? 2*1024*1024 : transferAction==="preview" || transferAction==="select" || transferAction==="import" ? 16*1024*1024 : MAX_BODY_BYTES);
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (verifyAction) {
        res.setHeader("Cache-Control","no-store");
        try {
          const result=await serializePersistence(()=>verification.handle(verifyAction,body));
          json(res,verifyAction==="start"?202:200,result);
        } catch(error) {
          json(res,409,{error:error instanceof VisualIssue ? error.message :
            "Incomplete or blocked scope. Check the working steps, navigation, credentials and current source revisions."});
        }
        return;
      }
      if(layoutPath) {
        try {
          const file=layoutPath[1];
          await serializePersistence(async()=>saveLayout(savedDir,file,body,await readSaved(file)));
          json(res,200,{saved:true});
        } catch {json(res,409,{error:"Save the current test revision before saving its layout."});}
        return;
      }
      if (visualAction) {
        try {
          const response = await serializePersistence(async () => {
            if (activeDeletion) throw new VisualIssue("Finish deletion first.");
            if (visualAction!=="destination") return visual.handle(visualAction,body);
            if(activeRun || activePreflight) throw new VisualIssue("Finish the current run before reviewing this destination.");
            activePreflight=true;
            try { return await visual.handle(visualAction,body); }
            finally { activePreflight=false; }
          });
          json(res,200,response);
        } catch (error) {
          json(res,error instanceof VisualIssue ? 409 : 400,{issues:error instanceof VisualIssue ? error.issues : undefined,
            error:error instanceof VisualIssue ? error.message :
            "Unable to complete the operation. Check suite membership, saved sources and workspace storage."});
        }
        return;
      }
      if (path === "/api/test-suites" || path === "/api/test-suites/lifecycle") {
        try {
          const snapshot = await serializePersistence(async () => {
            if (activeDeletion) throw new TestSuiteStoreError(409, "Finish the active deletion before changing suite membership.");
            if (body && typeof body === "object" && "action" in body && body.action === "delete" &&
                "suiteId" in body && typeof body.suiteId === "string" && (await visual.list(body.suiteId)).length)
              throw new TestSuiteStoreError(409,"This suite contains graphical drafts or revisions. Keep the suite to retain access.");
            if (path.endsWith("/lifecycle")) return suiteLifecycle(body);
            if (body && typeof body === "object" && "action" in body && body.action === "delete" && "suiteId" in body &&
                (await components.library()).some(f => f.suiteId === body.suiteId))
              throw new TestSuiteStoreError(409,"Review the suite deletion impact first.");
            return testSuites.change(body);
          });
          json(res, 200, snapshot);
        }
        catch (error) {
          json(res, error instanceof TestSuiteStoreError ? error.status : 500, {
            error: error instanceof TestSuiteStoreError ? error.message : "Could not update test suites.",
          });
        }
        return;
      }
      if (!authenticationDiscoveryEnabled && (credentialAction || authAction || path === "/api/discovery-flows/read" || path === "/api/discovery-flows/save")) {
        json(res, 503, { error: "Authentication discovery is paused." });
        return;
      }
      if (urlGroupAction) {
        try {
          const operation = () => urlGroupAction === "scan"
            ? discoveryUrlGroups.scan(body, () => res.destroyed)
            : discoveryUrlGroups[urlGroupAction](body);
          if (urlGroupAction === "save" || urlGroupAction === "remove") {
            const result = await serializePersistence(async () => {
              if (urlGroupAction === "remove") throw new DiscoveryElementStoreError(409,"Detach suite pages to retain saved observations.");
              await checkSuiteContext(body);
              if (body && typeof body === "object" && "designate" in body) {
                const selected = "initialSuiteId" in body ? body.initialSuiteId : "expectedSuiteId" in body ? body.expectedSuiteId : null;
                const data = await testSuites.read();
                const links = data.groupAssignments?.filter(a => a.suiteId === selected) ?? [];
                if (!selected || !("expectedSuiteRevision" in body) || links.some(a => a.designated) ||
                    ("groupId" in body && (links.length !== 1 || links[0].groupId !== body.groupId)))
                  throw new DiscoveryElementStoreError(409,"Refresh the active suite before adding pages.");
              }
              if (urlGroupAction === "save" && body && typeof body === "object" && "newSuiteName" in body) {
                if ("groupId" in body || "initialSuiteId" in body) throw new DiscoveryElementStoreError(400, "Choose a new suite or existing suite pages.");
                const first = "pages" in body && Array.isArray(body.pages) && body.pages[0]?.url;
                await testSuites.checkNewSuiteName(body.newSuiteName, first);
              }
              if (urlGroupAction === "save" && body && typeof body === "object" && "initialSuiteId" in body) {
                const selected = (await testSuites.list()).suites.find(s => s.kind === "named" && s.id === body.initialSuiteId);
                const first = "pages" in body && Array.isArray(body.pages) && body.pages[0]?.url;
                if (!selected || !first || "groupId" in body)
                  throw new DiscoveryElementStoreError(400, "Choose an active suite and a valid page URL.");
              }
              // Hidden retained pages must survive an older editor submitting the visible page list.
              if (body && typeof body === "object" && "groupId" in body && "pages" in body && Array.isArray(body.pages)) {
                const id = body.groupId;
                const link = (await testSuites.read()).groupAssignments?.find(a => a.groupId === id);
                if (link?.excluded?.length) {
                  const previous = (await discoveryUrlGroups.readCatalogue()).groups.find(g => g.id === id);
                  const visible = body.pages;
                  if (visible.some(p => link.excluded?.includes(p?.url)))
                    throw new DiscoveryElementStoreError(409,"Use Restore page to reattach the selected observation.");
                  for (const p of previous?.pages ?? []) if (link.excluded.includes(p.url))
                    visible.push({url:p.url, label:p.label, startingPage:p.startingPage});
                }
              }
              return discoveryUrlGroups.save(body);
            });
            json(res, 200, result);
          } else if (urlGroupAction === "saveShared") {
            json(res, 200, await serializePersistence(async () => { await checkSuiteContext(body); return operation(); }));
          } else {
            if (urlGroupAction === "scan" || urlGroupAction === "queue") await serializePersistence(() => checkSuiteContext(body));
            json(res, 200, await operation());
          }
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError || error instanceof TestSuiteStoreError) json(res, error.status, { error: error.message });
          else json(res, 500, { error: "Suite pages are unavailable." });
        }
        return;
      }
      if (elementAction === "beginReview" || elementAction === "releaseReview") {
        try {
          if (elementAction === "beginReview") json(res, 200, discoveryElements.beginReview());
          else {
            // Order closure with the final group write and live publication, never with the browser visit.
            const result = await serializePersistence(async () => {
              const released = discoveryElements.releaseReview(body);
              const { reviewId } = body as { reviewId: string };
              discoveryUrlGroups.releaseDraft(reviewId);
              previews.close(reviewId);
              return released;
            });
            json(res, 200, result);
          }
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError) json(res, error.status, { error: error.message });
          else json(res, 500, { error: "The Elements review is unavailable." });
        }
        return;
      }
      if (elementAction === "preview") {
        const crop = previews.read(body, discoveryElements.hasReview);
        if (!crop) json(res, 404, { error: "This preview is unavailable." });
        else if ("reason" in crop) json(res, 410, { reason: crop.reason });
        else {
          const { image, context, region } = crop;
          res.writeHead(200, { "Content-Type": "image/png", "Content-Length": image.length,
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
            "X-Preview-Context": JSON.stringify(context), "X-Preview-Region": JSON.stringify(region) });
          res.end(image);
        }
        return;
      }
      if (elementAction === "scan") {
        const { url: value, reviewId, capturePreview } = (body as { url?: unknown; reviewId?: unknown; capturePreview?: unknown } | null) ?? {};
        if (typeof value !== "string" || value.length > discoveryLimits.urlChars ||
            reviewId !== undefined && typeof reviewId !== "string") {
          json(res, 400, { error: "Enter a valid HTTP or HTTPS page URL." });
          return;
        }
        try {
          validatedBaseURL(value);
        } catch {
          json(res, 400, { error: "Enter a valid HTTP or HTTPS page URL." });
          return;
        }
        try {
          const pending = await prepareDiscoveryScan(value, reviewId, capturePreview === true);
          if (!res.destroyed) json(res, 200, await pending.publish());
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError) { json(res, error.status, { error: error.message }); return; }
          json(res, 502, { error: "The browser could not scan this page." });
        }
        return;
      }
      if (elementAction === "history") {
        try { json(res, 200, { urls: await discoveryScanHistory.list() }); }
        catch { json(res, 500, { error: "Previously scanned pages could not be read. The history file was left in place." }); }
        return;
      }
      if (elementAction) {
        try {
          const action = elementAction as "recall" | "save" | "rename" | "remove" | "classify" | "reviewClick" | "reviewEvidence" | "reviewTarget";
          const result = action === "remove" || action === "classify" || action === "reviewEvidence"
            ? await discoveryElements[action](body, manualFlows.dependents)
            : await discoveryElements[action](body);
          json(res, 200, result);
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError) json(res, error.status, { error: error.message, category: error.category });
          else json(res, 500, { error: "Saved elements are unavailable." });
        }
        return;
      }
      if (transferAction) {
        const importing=transferAction==="import";
        if(importing && (requests>1 || activeRun || activeDeletion || flowVerificationRunning || transferring)) {
          json(res,409,{error:"Finish active workspace operations, then confirm import again."});return;
        }
        if(importing)transferring=true;
        try {json(res,200,importing ? await serializePersistence(() => transfer.import(body)) : await transfer[transferAction](body));}
        catch(error){json(res,error instanceof DiscoveryElementStoreError?error.status:400,{error:error instanceof DiscoveryElementStoreError?error.message:"Invalid or unreadable transfer data."});}
        finally{if(importing)transferring=false;}
        return;
      }
      if (componentAction) {
        try {
          if (componentAction === "library") json(res,200,await components.library());
          else if (componentAction === "list" || componentAction === "change" || componentAction === "bind" || componentAction === "reuse")
            json(res,200,await serializePersistence<unknown>(() => components[componentAction](body)));
          else if (componentAction === "reviewPrefix") {
            // An immediately reopened popup may reach us while Playwright is
            // still disposing the cancelled browser. Only wait for teardown.
            if (closingReplay) await closingReplay;
            if (req.destroyed && res.destroyed) return;
            if (flowVerificationRunning) throw new DiscoveryElementStoreError(409,"Another replay is still running.");
            flowVerificationRunning = true;
            const controller = new AbortController();
            let finished!:()=>void;
            const closed = new Promise<void>(resolve=>{ finished=resolve; });
            const cancel = () => { closingReplay=closed; controller.abort(); };
            res.once("close",cancel);
            try {
              const result = await components.reviewPrefix(body,controller.signal);
              if (!controller.signal.aborted) json(res,200,result);
            } finally {
              res.off("close",cancel);
              flowVerificationRunning=false;
              closingReplay=undefined;
              finished();
            }
          }
          else if (componentAction === "inspect") {
            const { flow, continuation } = await components.resolve(body, true);
            json(res, 200, savedFlowTestView({ title: flow.title, testId: flow.flowId, flow,
              ...(continuation.length && { journey: { schemaVersion: 2 as const, pages: continuation } }) }));
          }
          else if (componentAction === "draft") {
            const { testName, ...selection } = (body ?? {}) as Record<string, unknown>;
            const {flow,groupId,suiteId}=await components.resolve(selection);
            const catalogue = await testSuites.list([]);
            const owner = suiteId ?? catalogue.groupAssignments?.find(link => link.groupId === groupId)?.suiteId;
            const target = catalogue.suites.some(s => s.id === owner) ? owner : undefined;
            const title = testName === undefined ? flow.title : testName;
            if (typeof title !== "string") throw new DiscoveryElementStoreError(400, "Enter a test name.");
            json(res,200,await savedFlowTests.draftComposition(title,async () => {
              const {flow,continuation}=await components.resolve(selection,true);
              return {flow,...(continuation.length && {journey:{schemaVersion:2 as const,pages:continuation}})};
            },target ? {id:target,expectedRevision:catalogue.revision} : undefined));
          } else {
            if (flowVerificationRunning) throw new DiscoveryElementStoreError(409,"A flow verification is already running.");
            flowVerificationRunning=true;
            try {
              const {flow,continuation,paths}=await components.resolve(body);
              const checked=await verifyManualDiscoveryFlow(flow,suppliedBrowser,{},continuation);
              components.noteVerification([flow,...continuation],checked.status==="passed");
              json(res,200,{...checked,paths});
            } finally { flowVerificationRunning=false; }
          }
        } catch(error) {
          json(res,error instanceof DiscoveryElementStoreError ? error.status : 400,{error:error instanceof DiscoveryElementStoreError ? error.message : "Invalid suite flow definition."});
        }
        return;
      }
      if (manualFlowAction) {
        try {
          if (manualFlowAction === "verify" || manualFlowAction === "observe" || manualFlowAction === "refine" || manualFlowAction === "discover") {
            if (flowVerificationRunning) throw new DiscoveryElementStoreError(409, "A flow verification is already running.");
            flowVerificationRunning = true;
            try {
              if (manualFlowAction === "observe") {
                const { flow, afterStepId } = await manualFlows.prepareObservation(body);
                json(res, 200, await verifyManualDiscoveryFlow(flow, suppliedBrowser, { afterStepId }));
              } else if (manualFlowAction === "refine" || manualFlowAction === "discover") {
                const controller = new AbortController();
                const cancel = () => controller.abort();
                res.once("close", cancel);
                try {
                  if (manualFlowAction === "refine") {
                    const observation = flowPreviewInput(body);
                    const { flow, stepId } = await manualFlows.prepareRefinement(observation.payload);
                    const result = await verifyManualDiscoveryFlow(flow, suppliedBrowser, { refineStepId: stepId, signal: controller.signal, areaPreview: observation.capture });
                    if (!controller.signal.aborted) json(res, 200, refinementEvidence(result, observation));
                  } else {
                    const observation = flowPreviewInput(body);
                    const { flow, catalog, workingPrefix, windowMs } = await manualFlows.prepareElementObservation(observation.payload);
                    const result = await discoverManualFlowElements(flow, catalog, windowMs, suppliedBrowser, controller.signal, [], observation.capture,
                      observation.collectLinks, async url => (await discoveryElements.recall({ url })).elements, reviewedPage);
                    if (controller.signal.aborted) return;
                    if (result.status === "failed") json(res, 200, result);
                    else {
                      await manualFlows.prepareElementObservation(observation.payload);
                      if (controller.signal.aborted) return;
                      const candidates = result.elements.filter(element => element.canSave || element.canReviewTarget || element.canSavePosition || element.canRefreshOptions)
                        .map(({ canSave, changes, savedAs, changedFrom, canReviewTarget, canSavePosition, canRefreshOptions, ...element }) => element);
                      const { observedScope, observedAddress, ...review } = result;
                      const destination = await discoveryElements.recall({ url: observedScope });
                      const scan = discoveryElements.registerScan(observedScope, { ...review, elements: candidates }, workingPrefix);
                      json(res, 200, { ...review, ...scan, url: observedScope, sourceUrl: flow.url,
                        observedUrl: canonicalDiscoveryPageURL(observedAddress) ?? observedScope,
                        reachedRevision: destination.revision, stepId: flow.steps.at(-1)?.step.id,
                        ...observation.evidence(flow.url, result.elements) });
                    }
                  }
                } finally { res.off("close", cancel); }
              } else json(res, 200, await manualFlows.verify(body,
                snapshot => verifyManualDiscoveryFlow(snapshot, suppliedBrowser),
                (snapshot, _account, credentials) => runManualCredentialFlow(snapshot, credentials),
              ));
            } finally { flowVerificationRunning = false; }
          } else if (manualFlowAction==="recall") {
            const result=await manualFlows.recall(body);
            const { bindings, pageCompositions, suiteFlows } = await components.pageInventory(result.url, true);
            json(res,200,{...result, ...(bindings.length && {componentBindings:bindings}),
              ...(suiteFlows.length && {suiteFlows}), ...(pageCompositions.length && {pageCompositions})});
          } else {
            if ((manualFlowAction==="save" || manualFlowAction==="remove") && body && typeof body==="object" && "url" in body &&
                typeof body.url==="string" && "id" in body && (await components.pageBindings(body.url)).some(f=>f.sourceId===body.id))
              throw new DiscoveryElementStoreError(409,"This reusable flow is a composition. Reopen it in Flows to edit its current revision.");
            json(res,200,await serializePersistence<unknown>(() => manualFlows[manualFlowAction](body)));
          }
        }
        catch (error) {
          if (error instanceof DiscoveryElementStoreError) json(res, error.status, { error: error.message, category: error.category });
          else if (error instanceof DiscoveryFlowStorageError) json(res, error.status, { error: error.message });
          else if (error instanceof DiscoveryCredentialVaultError) json(res, 409, { error: error.message });
          else json(res, 500, { error: manualFlowAction === "discover" ? "Could not discover elements after this step." :
            manualFlowAction === "verify" || manualFlowAction === "observe" || manualFlowAction === "refine" ? "Flow verification is unavailable." : "Saved flows are unavailable." });
        }
        return;
      }
      if (flowTestAction) {
        try {
          if (flowTestAction === "suite-choices") {
            const suiteId = body && typeof body === "object" && "suiteId" in body && body.suiteId;
            if (typeof suiteId !== "string") throw new DiscoveryElementStoreError(400,"Choose a suite.");
            json(res,200,{...await visualChoices(suiteId),visual:await visual.list(suiteId)});
          } else if (flowTestAction === "choices" || flowTestAction === "draft" || flowTestAction === "inspect") {
            json(res, 200, await savedFlowTests[flowTestAction](body));
          } else {
            const approved = await serializePersistence(async () => {
              if (activeDeletion) throw new DiscoveryElementStoreError(409, "Cannot save a test while deleting a website suite.");
              const { suiteChoice, ...approval } = (body ?? {}) as Record<string, unknown>;
              const candidate = await savedFlowTests.forApproval(approval);
              const sourceUrl = candidate.flow.url;
              const placement = await testSuites.prepareApproval(suiteChoice === undefined ? savedFlowTests.defaultSuite(candidate.testId) : suiteChoice, sourceUrl);
              await assertUniqueName(candidate.title, sourceUrl);
              const stored = await writeNewApproved(sourceUrl, fileId => savedFlowTests.seal({ ...candidate, fileId }));
              try { await placement?.assign(stored.id); }
              catch (error) {
                await unlink(stored.file);
                throw error;
              }
              savedFlowTests.forget(candidate.testId);
              return { ...stored, sourceUrl, siteUrl: websiteOrigin(sourceUrl) };
            });
            json(res, 200, approved);
          }
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError) json(res, error.status, { error: error.message });
          else if (error instanceof TestSuiteStoreError) json(res, error.status, { error: error.message });
          else if (error instanceof TestNameConflict) json(res, 409, { error: error.message });
          else json(res, 500, { error: "Could not read or save the saved-flow test." });
        }
        return;
      }
      if (twoPageAction) {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        try {
          if (twoPageAction === "saveElements" || twoPageAction === "saveDiscovered" || twoPageAction === "recallDraft" || twoPageAction === "saveDraft" || twoPageAction === "removeDraft")
            json(res, 200, await twoPage[twoPageAction](body));
          else if (twoPageAction === "draft") json(res, 200, await savedFlowTests.draftJourney(body));
          else {
            if (flowVerificationRunning) throw new DiscoveryElementStoreError(409, "A flow verification is already running.");
            flowVerificationRunning = true;
            res.once("close", cancel);
            try {
              const result = twoPageAction === "capture" || twoPageAction === "discover" ? await (async () => {
                const observation = flowPreviewInput(body);
                const result = twoPageAction === "discover"
                  ? await twoPage.discover(observation.payload, controller.signal, observation.capture, observation.collectLinks)
                  : await twoPage.capture(observation.payload, controller.signal, observation.capture);
                const data = observation.payload as { destination?: unknown } | undefined;
                return { ...result, ...observation.evidence(typeof data?.destination === "string" && !controller.signal.aborted
                  ? canonicalDiscoveryPageURL(data.destination) : undefined, result.elements) };
              })() : twoPageAction === "refine" ? await (async () => {
                const observation = flowPreviewInput(body);
                const result = await twoPage.refine(observation.payload, controller.signal, observation.capture);
                return refinementEvidence(result, observation);
              })() : await (async () => {
                const { flow, destination, continuation, title } = await twoPage.resolve(body);
                return runMappedManualFlow(flow, { id: destination.flowId, title, version: 1 },
                  suppliedBrowser, undefined, { signal: controller.signal }, continuation);
              })();
              if (!controller.signal.aborted) json(res, 200, result);
            } finally { flowVerificationRunning = false; }
          }
        } catch (error) {
          if (!controller.signal.aborted) json(res, error instanceof DiscoveryElementStoreError ? error.status : 500,
            error instanceof DiscoveryElementStoreError ? { error: error.message, category: error.category }
              : { error: "The two-page preview could not complete." });
        } finally { res.off("close", cancel); }
        return;
      }
      if (accountAction || credentialAction || authAction) {
        try {
          json(res, 200, credentialAction ? await discoveryCredentials(credentialAction, body) : accountAction ? await manualAccounts[accountAction](body) : await authOperations[authAction!](body));
        } catch (error) {
          if (error instanceof DiscoveryFlowStorageError) json(res, error.status, { error: error.message });
          else if (error instanceof DiscoveryCredentialVaultError) {
            const status = { invalid: 400, conflict: 409, unconfigured: 503, unavailable: 503 }[error.code];
            json(res, status, { error: error.message, code: error.code });
          } else json(res, 500, { error: "Authentication discovery unavailable" });
        }
        return;
      }
      if (path === "/api/discovery-flows/read" || path === "/api/discovery-flows/save") {
        try {
          const result = path.endsWith("/read")
            ? await readDiscoveryFlowWorkspace(savedDir, body)
            : await saveDiscoveryFlowWorkspace(savedDir, body);
          json(res, 200, result);
        } catch (error) {
          if (error instanceof DiscoveryFlowStorageError)
            json(res, error.status, {error: error.message});
          else json(res, 500, {error: "Discovery flow storage unavailable"});
        }
        return;
      }
      if(path==="/api/learning/quarantine"){
        const input=body as {runId?:unknown;stepId?:unknown}|null;
        if(typeof input?.runId!=="string"||!RUN_ID.test(input.runId)||typeof input.stepId!=="string"){
          json(res,400,{error:"Select a passed step from a completed run"});return;
        }
        if(activeLearning){json(res,409,{error:"Another memory operation is in progress"});return;}
        const job=jobs.get(input.runId);
        if(job?.state!=="finished"||!job.baseURL||!job.report||!job.report.steps.some(s=>s.id===input.stepId&&s.status==="passed")){
          json(res,404,{error:"Passed execution step not found"});return;
        }
        activeLearning=true;
        try{
          await quarantineExecutionStep(savedDir,job.baseURL,job.id,input.stepId);
          json(res,200,{ok:true});
        }catch{json(res,500,{error:"Could not persist quarantine; no success is assumed"});}
        finally{activeLearning=false;}
        return;
      }
      if(path==="/api/learning/approve"){
        const input=body as {runId?:unknown;stepIds?:unknown}|null;
        if(typeof input?.runId!=="string"||!RUN_ID.test(input.runId)||!Array.isArray(input.stepIds)||
           !input.stepIds.length||input.stepIds.length>128||input.stepIds.some(id=>typeof id!=="string")){
          json(res,400,{error:"Select eligible steps from a completed run"});return;
        }
        if(activeLearning){json(res,409,{error:"Another learning approval is in progress"});return;}
        const job=jobs.get(input.runId);
        activeLearning=true;
        try{
          const candidates=job?await learningSummary(job):[];
          const pending=job?.learning;
          if(!job?.baseURL||!pending||job.state!=="finished"){
            json(res,404,{error:"Learning evidence is no longer available; rerun the test"});return;
          }
          const ids=[...new Set(input.stepIds as string[])];
          if(ids.some(id=>!candidates.some(candidate=>candidate.stepId===id))){
            json(res,400,{error:"Only passed steps with captured evidence can be learned"});return;
          }
          if(candidates.some(c=>ids.includes(c.stepId)&&(c.status==="conflict"||c.status==="unavailable"||c.status==="quarantined"))){
            json(res,409,{error:"Conflicting, quarantined or unavailable evidence cannot be retained; review memory first"});return;
          }
          for(const id of ids){
            if(pending.approved.has(id))continue;
            const control=pending.controls.get(id),transition=pending.transitions.get(id);
            const controlStatus=control?await classifyControlObservation(savedDir,job.baseURL,control):null;
            const transitionStatus=transition?await classifyTransitionObservation(savedDir,job.baseURL,transition):null;
            if([controlStatus,transitionStatus].some(s=>s==="conflict"||s==="unavailable")){
              json(res,409,{error:"Evidence changed during approval; refresh results. Earlier selections may have been retained."});return;
            }
            const approval=makeExecutionApproval(job.id,job.report!,id);
            if(control){
              if(controlStatus!=="known"&&!await retainApprovedControls(savedDir,job.baseURL,[control],approval))throw new Error("Control evidence could not be retained");
              pending.controls.delete(id);
            }
            if(transition){
              if(transitionStatus!=="known"&&!await retainApprovedTransitions(savedDir,job.baseURL,[transition],approval))throw new Error("Transition evidence could not be retained");
              pending.transitions.delete(id);
            }
            pending.approved.add(id);
          }
          json(res,200,{ok:true,retainedStepIds:ids});
        }catch{
          json(res,500,{error:"Could not retain all selected evidence; some evidence may have been saved"});
        }finally{activeLearning=false;}
        return;
      }
      if (path === "/api/ai-usage/assessment") {
        const data=body as {operationId?: unknown; assessment?: unknown}|null;
        const id=data?.operationId;
        const assessment=data?.assessment;
        if (typeof id!=="string" || !RUN_ID.test(id) || (assessment!=="correct" && assessment!=="incorrect" && assessment!=="unreviewed")) {
          json(res,400,{error:"Invalid operation assessment"}); return;
        }
        try {
          if (!(await usageStore.list()).some(row=>row.operationId===id)) {json(res,404,{error:"Operation not found"});return;}
          await usageStore.recordResult({operationId:id,assessment});
          json(res,200,{ok:true});
        } catch {json(res,500,{error:"Could not persist assessment"});}
        return;
      }
      if (path === "/api/drafts/save") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a working draft");
          }
          const data = body as Record<string, unknown>;
          if (typeof data.testName !== "string" || !data.testName.trim() ||
              data.testName.trim().length > 200) {
            throw new Error("Enter a test name (1–200 characters) before saving a draft");
          }
          const base = validatedBaseURL(data.baseURL);
          const definition = parseTestDefinition({
            ...(data.definition as Record<string, unknown>), title: data.testName.trim(),
          });
          verifyNavigations(definition, base);
          const existingId = data.id;
          if (existingId !== undefined && typeof existingId !== "string") {
            throw new Error("Invalid working draft ID");
          }
          const existing = existingId ? await readDraft(savedDir, existingId) : null;
          // Both the original instructions and the approved source identity are
          // immutable once this draft is created; human edits affect only working instructions.
          const proposed = draftSchema.parse({
            draftVersion: 1, definition, baseURL: base.href,
            sourceInstructions: existing
              ? existing.sourceInstructions : data.sourceInstructions,
            workingInstructions: data.workingInstructions,
            approvedStepIds: data.approvedStepIds,
            sourceApprovedId: existing
              ? existing.sourceApprovedId : data.sourceApprovedId,
            suiteChoice: data.suiteChoice === null ? undefined : data.suiteChoice ?? existing?.suiteChoice,
            updatedAt: new Date().toISOString(),
          });
          const stored = await serializePersistence(async () => {
            if (proposed.sourceApprovedId) await readSaved(proposed.sourceApprovedId);
            await assertUniqueName(definition.title, base.href, proposed.sourceApprovedId, existingId as string | undefined);
            return saveDraft(savedDir, proposed, existingId as string | undefined);
          });
          // Verify that the draft is not just writable/readable, but also
          // discoverable by the same list endpoint the UI uses after reload.
          const listing = await listDraftsWithDiagnostics(savedDir);
          if (!listing.drafts.some(item => item.id === stored.id)) {
            throw new Error("Draft file saved but could not be indexed. The draft is not ready to resume; inspect the drafts folder before saving again.");
          }
          json(res, 200, {
            id: stored.id, listed: true,
            file: relative(process.cwd(), join(savedDir, "drafts", stored.id)),
            message: "Working draft saved and verified in the draft list. This is not a runnable test.",
          });
        } catch (error) {
          json(res, error instanceof TestNameConflict ? 409 : 400, { error: error instanceof Error ? error.message : "Invalid working draft" });
        }
        return;
      }
      if (path === "/api/drafts/delete") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected draft ID");
          const data = body as Record<string, unknown>;
          if (data.confirmed !== true || typeof data.id !== "string") {
            throw new Error("Explicit confirmation and valid draft ID are required");
          }
          await serializePersistence(() => deleteDraft(savedDir, data.id as string));
          json(res, 200, { deletedId: data.id });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Cannot delete draft" });
        }
        return;
      }
      if (path === "/api/history/delete-all") {
        if (activeRun || activePreflight || activeDeletion ||
            [...jobs.values()].some((job) => job.state === "running")) {
          json(res, 409, { error: "Finish the active test or preflight before clearing history" });
          return;
        }
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            (body as Record<string, unknown>).confirmed !== true ||
            (body as Record<string, unknown>).confirmationText !== "DELETE ALL HISTORY") {
          json(res, 400, { error: "Explicit confirmation to delete all execution history is required" });
          return;
        }
        activeDeletion = true;
        try {
          // Only delete known generated UUID directories. Never delete
          // saved test scripts or unrelated items in the results folder.
          let directories: Dirent[];
          try { directories = await readdir(resultsDir, { withFileTypes: true }); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            directories = [];
          }
          for (const entry of directories) {
            if (!entry.isDirectory()) continue;
            if (RUN_ID.test(entry.name)) {
              await rm(join(resultsDir, entry.name), { recursive: true, force: true });
            } else if (entry.name === "suites") {
              const suiteDir = join(resultsDir, "suites");
              const suiteEntries = await readdir(suiteDir, { withFileTypes: true });
              for (const child of suiteEntries) {
                if (child.isDirectory() && RUN_ID.test(child.name)) {
                  await rm(join(suiteDir, child.name), { recursive: true, force: true });
                }
              }
              await rmdir(suiteDir).catch(() => {});
            }
          }
          jobs.clear();
          suites.clear();
          json(res, 200, {
            deleted: true,
            message: "All local execution history, screenshots and traces deleted. Saved test scripts are unchanged.",
          });
        } catch {
          json(res, 500, { error: "Could not finish clearing history; check local file permissions" });
        } finally {
          activeDeletion = false;
        }
        return;
      }
      if (path === "/api/delete-test" || path === "/api/delete-site" || path === "/api/assign-site") {
        if (activeRun || activePreflight || activeDeletion) {
          json(res, 409, { error: "Cannot delete saved scripts or suites while a browser operation or deletion is active" });
          return;
        }
        activeDeletion = true;
        try {
          if (!body || typeof body !== "object") throw new Error("Expected deletion details");
          const input = body as Record<string, unknown>;
          if (input.confirmed !== true) {
            throw new Error("Explicit deletion confirmation is required");
          }
          if (path === "/api/assign-site") {
            // Explicit migration only: never guess the originating URL for a
            // legacy file from its title or AI-written browser steps.
            if (typeof input.id !== "string" || !SAVED_NAME.test(input.id)) {
              throw new Error("Invalid legacy test script ID");
            }
            const legacyId = input.id;
            const file = await findSavedFile(savedDir, legacyId);
            const definition = await readSaved(legacyId);
            if (dirname(file) !== savedDir || definition.sourceUrl) {
              throw new Error("Only an unassigned legacy script can be assigned this way");
            }
            const base = validatedBaseURL(input.baseURL);
            verifyNavigations(definition, base);
            await serializePersistence(async () => {
            await assertUniqueName(definition.title, base.href, legacyId);
            const targetFolder = websiteDirectory(savedDir, base.href);
            const target = join(targetFolder, legacyId);
            const approved = parseTestDefinition({ ...definition, sourceUrl: base.href });
            await mkdir(targetFolder, { recursive: true });
            await writeFile(target, JSON.stringify(approved, null, 2) + "\n", { flag: "wx" });
            try {
              await unlink(file);
            } catch (error) {
              await unlink(target).catch(() => {});
              throw error;
            }
            json(res, 200, {
              assignedId: legacyId, siteUrl: websiteOrigin(base.href),
              message: "Existing test script assigned to the selected website suite.",
            });
            });
          } else if (path === "/api/delete-test") {
            if (typeof input.id !== "string" || !SAVED_NAME.test(input.id)) {
              throw new Error("Invalid test script ID");
            }
            const file = await findSavedFile(savedDir, input.id);
            if (JSON.parse(await readFile(file,"utf8"))?.kind === "visual-approved") throw Error("Graphical revisions are immutable.");
            if ((await previousFiles(savedDir,input.id)).size) throw Error("This test has archived revisions.");
            await unlink(file);
            if (dirname(file) !== savedDir) await rmdir(dirname(file)).catch(() => {});
            json(res, 200, {
              deletedId: input.id, scriptsDeleted: 1,
              message: "Approved test script deleted. Historical run reports are retained.",
            });
          } else {
            if (typeof input.siteUrl !== "string" ||
                input.siteUrl !== websiteOrigin(input.siteUrl)) {
              throw new Error("Select a valid website test suite URL");
            }
            const siteUrl = input.siteUrl;
            await serializePersistence(async () => {
              const folder = websiteDirectory(savedDir, siteUrl);
              const matching = (await listSavedFiles(savedDir))
                .filter((entry) => dirname(entry.path) === folder);
              if (!matching.length) throw new Error("Website suite is empty or does not exist");
              // Never recursively remove arbitrary contents from a directory:
              // only remove approved JSON filenames belonging to this website.
              for (const entry of matching) {
                const { definition,graphical } = await readApprovedFile(entry.path, entry.id);
                if (graphical || (await previousFiles(savedDir,entry.id)).size) throw Error("This site contains immutable revisions.");
                if (!definition.sourceUrl ||
                    websiteOrigin(definition.sourceUrl) !== siteUrl) {
                  throw new Error("Website suite contains scripts with mismatched metadata");
                }
              }
              // Immutable files cannot be deleted even by changing suite
              // membership. Report that restriction before a movable membership.
              const snapshot = await testSuites.list();
              if (snapshot.suites.some(suite => suite.kind === "named" && suite.tests.some(t => t.siteUrl === siteUrl))) {
                throw new TestSuiteStoreError(409, "This website has approved tests in named suites. Manage their membership in Test Management.");
              }
              for (const entry of matching) await unlink(entry.path);
              await rmdir(folder).catch(() => {});
              json(res, 200, {
                deletedSiteUrl: siteUrl, scriptsDeleted: matching.length,
                message: "Website suite and its approved test scripts deleted; historical reports retained.",
              });
            });
          }
        } catch (error) {
          json(res, error instanceof TestSuiteStoreError ? error.status : error instanceof TestNameConflict ? 409 : 400,
            { error: error instanceof Error ? error.message : "Deletion failed" });
        } finally {
          activeDeletion = false;
        }
        return;
      }
      if (path === "/api/guided-discovery/start" || path === "/api/guided-discovery/capture" || path === "/api/guided-discovery/attest" || path === "/api/guided-discovery/close") {
        const input=body as {baseURL?:unknown;sessionId?:unknown;fromCapture?:unknown;toCapture?:unknown;controlName?:unknown;reviewNames?:unknown;recordClicks?:unknown;confirmRecorded?:unknown}|null;
        if(path==="/api/guided-discovery/close"){
          if(typeof input?.sessionId!=="string"||!RUN_ID.test(input.sessionId)){json(res,400,{error:"Invalid guided session ID."});return;}
          const closed=await guidedDiscovery.close(input.sessionId);
          json(res,200,{closed});return;
        }
        if(activeRun||activePreflight||activeDeletion){
          json(res,409,{error:"Finish the active browser operation first."});return;
        }
        if(path==="/api/guided-discovery/start"&&guidedDiscovery.isOpen()){
          json(res,409,{error:"Close the existing guided discovery session first."});return;
        }
        let base:URL|undefined;
        try{
          if(path==="/api/guided-discovery/start")base=validatedBaseURL(input?.baseURL);
          else if(typeof input?.sessionId!=="string"||!RUN_ID.test(input.sessionId))throw Error("Invalid guided session ID.");
        }catch{json(res,400,{error:"Enter a valid application URL or guided session ID."});return;}
        activePreflight=true;
        try{
          const result=base?await guidedDiscovery.start(base.href,input?.recordClicks===true):path==="/api/guided-discovery/attest"?
            await guidedDiscovery.attest(input!.sessionId as string,input!.fromCapture,input!.toCapture,input!.controlName,input?.confirmRecorded===true):
            await guidedDiscovery.capture(input!.sessionId as string,input?.reviewNames===true);
          json(res,200,result);
        }catch(error){
          json(res,422,{error:error instanceof Error?error.message:"Guided discovery could not complete."});
        }finally{activePreflight=false;}
        return;
      }
      if (path === "/api/discovery-knowledge/name" || path === "/api/discovery-knowledge/names") {
        if(activeRun||activePreflight||activeDeletion){
          json(res,409,{error:"Finish the active application operation before changing knowledge."});return;
        }
        let base:URL;
        try{base=validatedBaseURL((body as {baseURL?:unknown}|null)?.baseURL);}
        catch{json(res,400,{error:"Enter a valid application URL."});return;}
        activePreflight=true;
        try{json(res,200,await (path.endsWith("/names")?updateDiscoveryNames: updateDiscoveryName)(savedDir,base.href,body));}
        catch(error){json(res,422,{error:error instanceof Error?error.message:"Could not update the approved control name."});}
        finally{activePreflight=false;}
        return;
      }
      if (path === "/api/discovery-knowledge") {
        let base:URL;
        try{base=validatedBaseURL((body as {baseURL?:unknown}|null)?.baseURL);}
        catch{json(res,400,{error:"Enter a valid application URL."});return;}
        try{json(res,200,await readDiscoveryKnowledge(savedDir,base.href));}
        catch{json(res,422,{error:"Could not read the stored application knowledge."});}
        return;
      }
      if (path === "/api/discover-pages") {
        if (activeRun || activePreflight || activeDeletion) {
          json(res,409,{error:"Finish the active browser operation before discovering pages."});return;
        }
        let base: URL;
        const input=body as {baseURL?:unknown;additionalURLs?:unknown;reviewNames?:unknown}|null;
        try {
          base=validatedBaseURL(input?.baseURL);
          discoveryPageURLs(base.href,input?.additionalURLs);
        }catch(error){
          json(res,400,{error:error instanceof Error?error.message:"Invalid discovery page list."});return;
        }
        activePreflight=true;
        try{
          const pages=await discoverApplicationPages(savedDir,base.href,input?.additionalURLs,suppliedBrowser,input?.reviewNames===true);
          json(res,200,{pages});
        }catch{
          json(res,422,{error:"Application page discovery could not start or complete."});
        }finally{activePreflight=false;}
        return;
      }
      if (path === "/api/discover-application") {
        if (activeRun || activePreflight || activeDeletion) {
          json(res,409,{error:"Finish the active browser operation before discovering an application."});return;
        }
        let base: URL;
        try { base=validatedBaseURL((body as {baseURL?:unknown}|null)?.baseURL); }
        catch { json(res,400,{error:"Enter a valid HTTP(S) application URL without credentials."});return; }
        activePreflight=true;
        try {
          const discovery=await discoverApplication(base.href,suppliedBrowser);
          const saved=discovery.requestedPageFingerprint===discovery.pageFingerprint && (discovery.status==="observed"||discovery.status==="partial");
          if(saved)await saveApplicationDiscovery(savedDir,discovery);
          json(res,200,{discovery,saved});
        }catch{
          json(res,422,{error:"Application discovery could not complete or save its observation."});
        }finally{activePreflight=false;}
        return;
      }
      if (path === "/api/preflight") {
        if (activeRun || activePreflight || activeDeletion) {
          json(res, 409, { error: "Browser busy. Finish the current test or selector check first." });
          return;
        }
        let definition: TestDefinition;
        let base: URL;
        try {
          if (!body || typeof body !== "object") throw new Error("Expected a request object");
          const input = body as Record<string, unknown>;
          base = validatedBaseURL(input.baseURL);
          definition = parseTestDefinition(input.definition);
          verifyNavigations(definition, base);
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid preflight request" });
          return;
        }
        activePreflight = true;
        try {
          json(res, 200, await preflightSelectors(definition, base.href, suppliedBrowser));
        } catch (error) {
          json(res, 422, { error: error instanceof Error ? error.message : "Selector check failed" });
        } finally {
          activePreflight = false;
        }
        return;
      }
      if (path === "/api/repair") {
        try {
          if (!body || typeof body !== "object") throw new Error("Expected a request object");
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) {
            throw new Error("Valid completed run ID is required");
          }
          if (typeof input.candidateIndex !== "number" ||
              !Number.isInteger(input.candidateIndex) || input.candidateIndex < 0) {
            throw new Error("Choose one of the displayed candidate elements");
          }
          const job = jobs.get(input.runId);
          if (!job || job.state !== "finished" || !job.report ||
              job.report.status !== "execution-error") {
            throw new Error("No completed ambiguous execution is available for repair");
          }
          const failed = job.report.steps.find((step) =>
            step.status === "execution-error" && !!step.ambiguity,
          );
          const ambiguity = failed?.ambiguity;
          if (!failed || !ambiguity || ambiguity.total > ambiguity.candidates.length) {
            throw new Error("No complete set of candidate choices is available for this run");
          }
          const selected = ambiguity.candidates[input.candidateIndex as number];
          if (!selected || !selected.name.trim()) {
            throw new Error("This candidate has no meaningful name; edit the locator manually");
          }
          const identical = ambiguity.candidates.filter((candidate) =>
            candidate.name === selected.name && candidate.role === selected.role);
          const isDuplicate = identical.length > 1;
          if (isDuplicate && (
              !Number.isInteger(selected.nth) || selected.nth! < 0 ||
              selected.matchCount !== identical.length ||
              identical.some((candidate) =>
                !Number.isInteger(candidate.nth) ||
                candidate.matchCount !== identical.length) ||
              new Set(identical.map((candidate) => candidate.nth)).size !== identical.length
          )) {
            throw new Error("Identical elements could not be matched reliably by position. Edit the locator manually.");
          }
          const definition = await readSaved(job.fileId);
          const step = definition.steps.find((step) => step.id === failed.id);
          if (!step || step.action.kind === "navigate" ||
              step.action.kind === "assert-url" || step.action.kind === "assert-count" ||
              step.action.target.by !== "intent" ||
              step.action.target.value !== ambiguity.intent ||
              step.action.target.role !== ambiguity.role) {
            throw new Error("The saved test changed since this execution; rerun it before repairing");
          }
          const candidateRole = selected.role;
          const groundedRole = candidateRole === "button" || candidateRole === "textbox" ||
            candidateRole === "checkbox" || candidateRole === "radio" ||
            candidateRole === "combobox" || candidateRole === "heading" ||
            candidateRole === "status" || candidateRole === "listitem"
            ? candidateRole : undefined;
          const selectedRole = ambiguity.role || groundedRole;
          if (isDuplicate) {
            if (!groundedRole || selected.nth === undefined) {
              throw new Error("Cannot repair identical elements without a verified role and position");
            }
            // The chosen ordinal was grounded in the failed run's real DOM.
            // An exact role/name locator is deterministic at replay time.
            step.action.target = {
              by: "role", role: groundedRole, name: selected.name, nth: selected.nth,
            };
          } else {
            step.action.target = {
              by: "intent",
              value: selected.name,
              ...(selectedRole ? { role: selectedRole } : {}),
            };
          }
          const repaired = parseTestDefinition(definition);
          const { id, file, replacedId } = await saveApproved(repaired, job.fileId);
          json(res, 201, {
            id, file, replacedId, repairedStepId: failed.id,
            previousIntent: ambiguity.intent,
            approvedIntent: selected.name,
            message: "Corrected test saved and failed version removed from the list; no test has been executed.",
          });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid repair request" });
        }
        return;
      }
      if (path === "/api/repair-submit") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a confirmed repair request");
          }
          const input = body as Record<string, unknown>;
          if (input.confirmed !== true ||
              typeof input.runId !== "string" || !RUN_ID.test(input.runId) ||
              typeof input.stepId !== "string" || !input.stepId.trim()) {
            throw new Error("Choose a blocked search step and confirm Enter submission");
          }
          const job = jobs.get(input.runId);
          const failed = job?.report?.steps.find((step) =>
            step.id === input.stepId && step.status === "execution-error" &&
            step.actionKind === "click" && step.blockedClick?.submitWithEnter);
          const suggestion = failed?.blockedClick?.submitWithEnter;
          if (!job || job.state !== "finished" || !failed || !suggestion) {
            throw new Error("No verified intercepted submit button and search input are available");
          }
          const definition = await readSaved(job.fileId);
          const source = definition.steps.find((step) => step.id === suggestion.sourceStepId);
          const blocked = definition.steps.find((step) => step.id === failed.id);
          if (!blocked || blocked.action.kind !== "click" ||
              blocked.action.target.by !== "role" ||
              !/search/i.test(blocked.action.target.name ?? "") ||
              !source || source.action.kind !== "fill" ||
              JSON.stringify(source.action.target) !== JSON.stringify(suggestion.target)) {
            throw new Error("The saved script no longer matches verified search form evidence");
          }
          // A human explicitly approves changing the action, not just its
          // selector. Requirements and subsequent assertions remain intact.
          blocked.action = { kind: "press", target: suggestion.target, key: "Enter" };
          const corrected = parseTestDefinition(definition);
          const { id, replacedId } = await saveApproved(corrected, job.fileId);
          json(res, 201, {
            id, replacedId, repairedStepId: blocked.id,
            approvedAction: blocked.action,
            message: "Confirmed Enter submission saved; test expectations were not modified.",
          });
        } catch (error) {
          json(res, 400, {
            error: error instanceof Error ? error.message : "Invalid Enter submission repair",
          });
        }
        return;
      }
      if (path === "/api/repair-target" || path === "/api/repair-target-preview") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a repair request object");
          }
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) {
            throw new Error("Valid completed run ID is required");
          }
          if (typeof input.stepId !== "string" || !input.stepId.trim()) {
            throw new Error("Failed step ID is required");
          }
          if (typeof input.candidateIndex !== "number" ||
              !Number.isInteger(input.candidateIndex) || input.candidateIndex < 0) {
            throw new Error("Choose one of the displayed elements");
          }
          const job = jobs.get(input.runId);
          if (!job || job.state !== "finished" || job.report?.status !== "execution-error") {
            throw new Error("No completed locator failure exists for this run");
          }
          const failed = job.report.steps.find((step) =>
            step.id === input.stepId && step.status === "execution-error" &&
            !!step.locatorAlternatives,
          );
          const evidence = failed?.locatorAlternatives;
          if (!failed || !evidence || !evidence.candidates.length ||
              evidence.total !== evidence.candidates.length) {
            throw new Error("A complete set of live DOM alternatives is not available");
          }
          const chosen = evidence.candidates[input.candidateIndex];
          if (!chosen || (!chosen.target && !chosen.name.trim())) {
            throw new Error("Choose a verified element from the failed run");
          }
          const identical = evidence.candidates.filter((candidate) =>
            !candidate.target && candidate.name === chosen.name && candidate.role === chosen.role);
          const isDuplicate = !chosen.target && identical.length > 1;
          if (isDuplicate && (
              !Number.isInteger(chosen.nth) || chosen.nth! < 0 ||
              chosen.matchCount !== identical.length ||
              identical.some((candidate) =>
                !Number.isInteger(candidate.nth) ||
                candidate.matchCount !== identical.length) ||
              new Set(identical.map((candidate) => candidate.nth)).size !== identical.length
          )) {
            throw new Error("Identical buttons were not verified in exact order; edit the target manually");
          }
          const definition = await readSaved(job.fileId);
          const step = definition.steps.find((entry) => entry.id === failed.id);
          if (!step || (step.action.kind !== "click" && step.action.kind !== "fill" && step.action.kind !== "press") ||
              JSON.stringify(step.action.target) !== JSON.stringify(evidence.attempted)) {
            throw new Error("The saved test no longer matches this run; rerun before repairing");
          }
          const role = chosen.role;
          if (step.action.kind === "click" && role !== "button" && role !== "checkbox" && role !== "radio" && role !== "link" && !(role === "clickable" && chosen.target) ||
              step.action.kind === "fill" && role !== "textbox" ||
              step.action.kind === "press" && !["textbox", "button", "checkbox", "radio", "link", "combobox"].includes(role)) {
            throw new Error("The selected element cannot perform this action");
          }
          const previousTarget = step.action.target;
          // Explicit targets come only from the server-owned failure evidence,
          // never from the repair request. Existing role repairs remain supported.
          let approvedTarget: typeof previousTarget;
          if (chosen.target) {
            approvedTarget = chosen.target;
          } else {
            if (role !== "button" && role !== "checkbox" && role !== "textbox") {
              throw new Error("Unsupported element role");
            }
            approvedTarget = isDuplicate
              ? { by: "role", role, name: chosen.name, nth: chosen.nth }
              : { by: "role", role, name: chosen.name };
          }
          // Only exact same-action locators later in the failed test are eligible.
          // Never propagate an indexed/ambiguous choice or cross navigation boundaries.
          const failedIndex = definition.steps.indexOf(step);
          const matches = [step];
          if (!chosen.target && !isDuplicate && !("nth" in previousTarget) && (chosen.matchCount === undefined || chosen.matchCount === 1)) {
            for (const entry of definition.steps.slice(failedIndex + 1)) {
              if (entry.action.kind === "navigate") break;
              if (entry.action.kind === step.action.kind &&
                  JSON.stringify(entry.action.target) === JSON.stringify(previousTarget)) matches.push(entry);
            }
          }
          const affected = matches.map(entry => ({id:entry.id, position:definition.steps.indexOf(entry)+1, description:entry.description}));
          if (path === "/api/repair-target-preview") {
            json(res, 200, {affected, previousTarget, approvedTarget});
            return;
          }
          const all = input.scope === "all";
          if (input.scope !== undefined && input.scope !== "single" && !all) {
            throw new Error("Invalid repair scope");
          }
          if (all && (matches.length < 2 || !Array.isArray(input.confirmedStepIds) ||
              JSON.stringify(input.confirmedStepIds) !== JSON.stringify(matches.map(entry=>entry.id)))) {
            throw new Error("Matching steps changed or were not explicitly confirmed; review the repair again");
          }
          const selectedSteps = all ? matches : [step];
          for (const entry of selectedSteps) {
            if (entry.action.kind === "click" || entry.action.kind === "fill" || entry.action.kind === "press") entry.action.target = approvedTarget;
          }
          const corrected = parseTestDefinition(definition);
          const { id, replacedId } = await saveApproved(corrected, job.fileId);
          json(res, 201, {
            id, replacedId, repairedStepId: step.id,
            previousTarget, approvedTarget: step.action.target, repairedStepIds: selectedSteps.map(entry=>entry.id),
            message: "Corrected locator saved and failed test replaced; assertions remain unchanged. Execution has not started.",
          });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid locator repair" });
        }
        return;
      }
      if (path === "/api/search-elements") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected an element search request");
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId) ||
              typeof input.stepId !== "string" || !input.stepId.trim() ||
              typeof input.query !== "string" || !input.query.trim() || input.query.trim().length > 180) {
            throw new Error("Valid run and failed step IDs and a 1–180 character search query are required");
          }
          pruneElementEvidence();
          const job = jobs.get(input.runId);
          const failed = job?.report?.steps.find(step => step.id === input.stepId &&
            (step.status === "execution-error" || step.status === "assertion-failed") &&
            step.elementSearchAvailable === true);
          const entries = job?.elementSearchIndex?.entries.get(input.stepId);
          if (!job || job.state !== "finished" || !failed || !entries ||
              (job.report?.status !== "execution-error" && job.report?.status !== "assertion-failed")) {
            throw new Error("No retained element evidence for this failed step. Edit the locator manually or run the test again.");
          }
          json(res, 200, { candidates: searchCapturedElements(entries, input.query),
            source: "captured-failure-state",
            message: "Search uses retained failure-time DOM evidence. No browser actions are replayed." });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid element search" });
        }
        return;
      }
      if (path === "/api/search-assertion-dom") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a DOM search request");
          }
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId) ||
              typeof input.stepId !== "string" || !input.stepId.trim()) {
            throw new Error("Valid run and failed step IDs are required");
          }
          if (typeof input.query !== "string" || !input.query.trim() ||
              input.query.trim().length > 180) {
            throw new Error("DOM search text must be 1–180 characters");
          }
          const job = jobs.get(input.runId);
          if (!job || job.state !== "finished" ||
              (job.report?.status !== "execution-error" &&
               job.report?.status !== "assertion-failed")) {
            throw new Error("Search requires a completed failing run");
          }
          const failed = job.report.steps.find((step) =>
            step.id === input.stepId && step.assertionSearchAvailable === true &&
            (step.status === "execution-error" || step.status === "assertion-failed"),
          );
          const entries = job.assertionSearchIndex?.get(input.stepId);
          if (!failed || !entries) {
            throw new Error("No searchable DOM evidence exists for this failed assertion");
          }
          const definition = await readSaved(job.fileId);
          const step = definition.steps.find((entry) => entry.id === failed.id);
          if (!step || (step.action.kind !== "assert-text" &&
              step.action.kind !== "assert-visible") ||
              (step.action.kind === "assert-text" && step.action.scope === "search-results") ||
              (failed.status === "assertion-failed" &&
               (step.action.kind !== "assert-text" ||
                failed.expected !== step.action.expected))) {
            throw new Error("The saved assertion no longer matches the failed run");
          }
          const alternatives = searchCapturedAssertionText(
            entries, step.action.target, input.query,
          );
          alternatives.searchToken = randomUUID();
          failed.assertionAlternatives = alternatives;
          json(res, 200, { alternatives,
            message: "Search uses visible DOM evidence captured at the failure, without replaying actions." });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid DOM search" });
        }
        return;
      }
      if (path === "/api/repair-assertion-target") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a repair request object");
          }
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) {
            throw new Error("Valid completed run ID is required");
          }
          if (typeof input.stepId !== "string" || !input.stepId.trim()) {
            throw new Error("Failed assertion step ID is required");
          }
          if (typeof input.candidateIndex !== "number" ||
              !Number.isInteger(input.candidateIndex) || input.candidateIndex < 0) {
            throw new Error("Choose one of the displayed DOM matches");
          }
          const job = jobs.get(input.runId);
          if (!job || job.state !== "finished" ||
              (job.report?.status !== "execution-error" &&
               job.report?.status !== "assertion-failed")) {
            throw new Error("No completed failed assertion target is available");
          }
          const failed = job.report.steps.find((step) =>
            step.id === input.stepId &&
            (step.status === "execution-error" || step.status === "assertion-failed") &&
            !!step.assertionAlternatives,
          );
          const evidence = failed?.assertionAlternatives;
          if (!failed || !evidence || !evidence.candidates.length ||
              evidence.total !== evidence.candidates.length) {
            throw new Error("A complete set of verified live DOM matches is required");
          }
          if (evidence.searched &&
              (typeof input.searchToken !== "string" ||
               input.searchToken !== evidence.searchToken)) {
            throw new Error("DOM search results have changed; search again before approving");
          }
          const selected = evidence.candidates[input.candidateIndex];
          if (!selected || !selected.target) {
            throw new Error("Choose a verified element from the failed run");
          }
          if (evidence.candidates.some((candidate, index) =>
            index !== input.candidateIndex &&
            JSON.stringify(candidate.target) === JSON.stringify(selected.target))) {
            throw new Error("This candidate cannot be uniquely identified");
          }
          const definition = await readSaved(job.fileId);
          const step = definition.steps.find((entry) => entry.id === failed.id);
          if (!step || (step.action.kind !== "assert-visible" && step.action.kind !== "assert-text") ||
              (step.action.kind === "assert-text" && step.action.scope === "search-results") ||
              JSON.stringify(step.action.target) !== JSON.stringify(evidence.attempted) ||
              (failed.status === "assertion-failed" &&
                (step.action.kind !== "assert-text" ||
                 step.action.expected !== failed.expected ||
                 !failed.observed || failed.observed === failed.expected ||
                 (!evidence.searched &&
                  evidence.query !== failed.expected.replace(/\s+/g, " ").trim())))) {
            throw new Error("Saved assertion differs from the failing run; rerun before repairing");
          }
          const mode = input.mode ?? "target";
          if (mode !== "target" && mode !== "expectation" && mode !== "both") {
            throw new Error("Choose a valid assertion repair mode");
          }
          const target = selected.target;
          const sameTarget = JSON.stringify(target) === JSON.stringify(step.action.target);
          if (mode === "expectation" && !sameTarget) {
            throw new Error("Expectation-only repair requires the existing assertion target; choose both to change the locator");
          }
          if (mode === "target" && sameTarget) {
            throw new Error("Selected element uses the existing locator. No locator change is possible; review the expected text or comparison mode instead.");
          }
          if (target.by !== "text" && target.by !== "role") {
            throw new Error("Only verified role and visible-text locators are accepted");
          }
          if (target.by === "role" && !target.name ||
              target.by === "text" && !target.value.trim()) {
            throw new Error("Assertion target must uniquely identify a named element");
          }
          const previousTarget = step.action.target;
          const previousExpected = step.action.kind === "assert-text" ? step.action.expected : undefined;
          if (mode !== "target") {
            if (step.action.kind !== "assert-text" || step.action.scope === "search-results" ||
                input.confirmed !== true || typeof input.expected !== "string" ||
                input.expected.length > 10_000 ||
                (input.match !== "exact" && input.match !== "contains")) {
              throw new Error("Explicitly confirm a valid expected text and comparison for this failed text assertion");
            }
            if (input.match === "contains" && requiresExactText(definition, step)) {
              throw new Error("The original instructions explicitly require exact text. Preserve equality or revise the requirement through the full editor.");
            }
            if (failed.status === "execution-error") {
              const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
              const phrase = normalize(step.action.expected);
              const rendered = normalize(selected.text ?? "");
              if (mode !== "both" || sameTarget || input.expected !== step.action.expected ||
                  (step.action.match ?? "exact") !== "exact" || input.match !== "contains" ||
                  failed.expected !== step.action.expected || failed.textMatch !== "exact" ||
                  !phrase || rendered === phrase || !rendered.includes(phrase)) {
                throw new Error("Locator-failure comparison repair requires a verified partial text match, unchanged expectation and explicit confirmation");
              }
            }
            if (input.expected === step.action.expected &&
                input.match === (step.action.match ?? "exact")) {
              throw new Error("Expected text and comparison mode are unchanged");
            }
            if (failed.textMatch !== undefined && (step.action.match ?? "exact") !== failed.textMatch) {
              throw new Error("Saved comparison mode differs from the failed run; rerun before repairing");
            }
            step.action.expected = input.expected;
            step.action.match = input.match;
            step.action.provenance = "human-confirmed";
          }
          if (mode !== "expectation") step.action.target = target;
          const corrected = parseTestDefinition(definition);
          const { id, replacedId } = await saveApproved(corrected, job.fileId);
          json(res, 201, {
            id, replacedId, repairedStepId: step.id,
            previousTarget, approvedTarget: step.action.target, previousExpected,
            message: mode === "target" ? "Assertion target corrected from reviewed DOM evidence; expected results unchanged. No run started." : "Explicitly reviewed assertion correction saved. No run started.",
          });
        } catch (error) {
          json(res, 400, {
            error: error instanceof Error ? error.message : "Invalid assertion locator repair",
          });
        }
        return;
      }
      if (path === "/api/repair-assertion") {
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected a request object");
          }
          const input = body as Record<string, unknown>;
          if (typeof input.runId !== "string" || !RUN_ID.test(input.runId)) {
            throw new Error("Valid completed run ID is required");
          }
          if (typeof input.stepId !== "string" || !input.stepId.trim()) {
            throw new Error("Failed assertion step ID is required");
          }
          if (typeof input.expected !== "string" || input.expected.length > 10_000) {
            throw new Error("New expected text must contain at most 10,000 characters");
          }
          if (input.confirmed !== true) {
            throw new Error("Tester must explicitly confirm the new expectation against requirements");
          }
          const job = jobs.get(input.runId);
          if (!job || job.state !== "finished" || job.report?.status !== "assertion-failed") {
            throw new Error("This run has no completed text assertion failure to review");
          }
          const failed = job.report.steps.find((step) =>
            step.id === input.stepId && step.status === "assertion-failed" &&
            typeof step.expected === "string" && typeof step.observed === "string",
          );
          if (!failed) {
            throw new Error("Requested step is not a failed text assertion with an observed value");
          }
          const definition = await readSaved(job.fileId);
          const step = definition.steps.find((entry) => entry.id === failed.id);
          if (!step || step.action.kind !== "assert-text" ||
              step.action.expected !== failed.expected) {
            throw new Error("Saved assertion differs from the failed run; rerun before reviewing");
          }
          if (input.match !== undefined && input.match !== "exact" && input.match !== "contains") {
            throw new Error("Text comparison must be Exact or Contains");
          }
          if (step.action.scope === "search-results" || failed.observedIsDiagnostic) {
            throw new Error("Scoped assertion diagnostics are not observed application text. Review the requirement in the full editor without broadening its scope.");
          }
          const newMatch = input.match ?? (step.action.match ?? "exact");
          if (newMatch === "contains" && requiresExactText(definition, step)) {
            throw new Error("The original instructions require exact text; preserve equality.");
          }
          if (input.expected === step.action.expected &&
              newMatch === (step.action.match ?? "exact")) {
            throw new Error("Expected text and comparison mode are unchanged");
          }
          // The page's observed value is evidence, never an automatically
          // accepted oracle. Only explicit human confirmation can change it.
          const previousExpected = step.action.expected;
          const previousMatch = step.action.match ?? "exact";
          step.action.expected = input.expected;
          step.action.match = newMatch;
          step.action.provenance = "human-confirmed";
          const reviewed = parseTestDefinition(definition);
          const { id, file, replacedId } = await saveApproved(reviewed, job.fileId);
          json(res, 201, {
            id, file, replacedId, revisedStepId: failed.id,
            previousExpected, newExpected: input.expected,
            previousMatch, newMatch, observed: failed.observed,
            message: "Human-confirmed correction saved; failed test removed. No run started.",
          });
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : "Invalid assertion review" });
        }
        return;
      }
      if (path === "/api/suites") {
        let definitions: Array<{ fileId: string; saved: Awaited<ReturnType<typeof readApproved>>; base: URL }>;
        let base: URL;
        let testSuite: SuiteIdentity | undefined;
        let timeoutMs: number;
        try {
          if (!body || typeof body !== "object") throw new Error("Expected a request object");
          const input = body as Record<string, unknown>;
          if (!Array.isArray(input.ids) || input.ids.length < 1 ||
              input.ids.length > MAX_SUITE_CASES ||
              !input.ids.every((id) => typeof id === "string" && SAVED_NAME.test(id)) ||
              new Set(input.ids).size !== input.ids.length) {
            throw new Error("Choose 1–" + MAX_SUITE_CASES + " unique approved saved tests");
          }
          timeoutMs = input.timeoutMs === undefined ? 5000 : Number(input.timeoutMs);
          if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
            throw new Error("Timeout must be between 100 and 60000 ms");
          }
          const ids = input.ids as string[];
          const catalogue = await testSuites.list();
          const group = catalogue.suites.find(suite => suite.id === input.testSuiteId);
          if (input.testSuiteId === undefined && catalogue.suites.some(suite => suite.kind === "named" &&
              suite.tests.some(test => ids.includes(test.id))))
            throw new TestSuiteStoreError(409, "Select the named suite before running its members.");
          if (input.testSuiteId !== undefined &&
              (!group || !ids.every(id => group.tests.some(test => test.id === id)))) {
            throw new TestSuiteStoreError(409, "Suite membership changed. Refresh Run Tests and select the current members.");
          }
          testSuite = suiteIdentity(group);
          // Capture and validate every approved member before the first action.
          definitions = [];
          for (const fileId of ids) {
            const saved = await readApproved(fileId);
            if (saved.graphical) {
              if(!group || group.id!==saved.graphical.graph.suiteId) throw Error("Select the approved suite.");
              if(saved.graphical.iterations) throw Error("Run dataset iterations individually from the approved test.");
              prepareExecution(saved.graphical);
            }
            if (!group && saved.flowTest) throw new Error("Choose the current suite to batch-run saved-flow tests.");
            const start = validatedBaseURL(group && saved.definition.sourceUrl ? saved.definition.sourceUrl : input.baseURL);
            if (group?.kind === "named" && saved.definition.sourceUrl !== start.href)
              throw new Error("Named-suite tests must run at their exact approved application URL.");
            if ((group?.kind === "default" && group.origin && start.origin !== group.origin) ||
                (!group && saved.definition.sourceUrl && websiteOrigin(saved.definition.sourceUrl) !== start.origin)) {
              throw new Error("All scripts in one website suite must match the selected URL origin");
            }
            if (saved.flowTest && saved.flowTest.flow.url !== start.href)
              throw new Error("This saved-flow test must run at its exact saved application URL.");
            verifyNavigations(saved.definition, start);
            definitions.push({ fileId, saved, base: start });
          }
          base = definitions[0].base;
        } catch (error) {
          json(res, error instanceof TestSuiteStoreError ? error.status : 400, { error: error instanceof Error ? error.message : "Invalid suite request" });
          return;
        }
        if (activeRun || activePreflight || activeDeletion) {
          json(res, 409, { error: "A test or selector preflight is already running. Finish it before starting another." });
          return;
        }
        const id = randomUUID();
        const suite: SuiteJob = {
          id, state: "running", startedAt: new Date().toISOString(),
          baseURL: base.href, testSuite,
          entries: definitions.map(({ fileId, saved, base }) => ({
            fileId, title: saved.definition.title, version: saved.definition.version, baseURL: base.href, state: "queued",
          })),
        };
        suites.set(id, suite);
        while (suites.size > MAX_SUITE_HISTORY) {
          const oldest = suites.keys().next().value;
          if (!oldest || oldest === id) break;
          suites.delete(oldest);
        }
        activeRun = id; // Shared execution lock with single tests and preflight.
        json(res, 202, suiteSnapshot(suite));
        void (async () => {
          try {
            for (const [index, { fileId, saved, base }] of definitions.entries()) {
              const entry = suite.entries[index];
              entry.state = "running";
              const run = registerRun(fileId, id, base.href, testSuite, saved.definition.version);
              entry.runId = run.id;
              try {
                const report = await executeSavedCase(run, saved, base, timeoutMs);
                run.report = report;
                // Evidence remains transient until explicitly retained from results.
                await persistRun(run, "finished").catch(() => {
                  // A full disk should not change the already produced verdict.
                });
                run.state = "finished";
                entry.verdict = report.status;
                entry.durationMs = report.durationMs;
                entry.state = "finished";
              } catch {
                run.error = "Unexpected runner error. Check local server logs.";
                await persistRun(run, "error").catch(() => {});
                run.state = "error";
                entry.error = run.error;
                entry.state = "error";
              }
              // Deliberately continue after assertion failures / execution errors.
            }
          } finally {
            suite.state = "finished";
            suite.finishedAt = new Date().toISOString();
            try {
              const suiteDir = join(resultsDir, "suites", id);
              await mkdir(suiteDir, { recursive: true });
              await writeFile(join(suiteDir, "report.json"),
                JSON.stringify(suiteSnapshot(suite), null, 2) + "\n");
            } catch {
              // An artifact-write issue must not erase completed in-memory results.
            } finally {
              // Keep the execution lock until the suite's last report write
              // has finished. Delete All History cannot race that write.
              if (activeRun === id) activeRun = null;
            }
          }
        })().catch(() => {
          // An unexpected orchestration error should not hold the execution lock.
          suite.state = "finished";
          suite.finishedAt = new Date().toISOString();
          if (activeRun === id) activeRun = null;
        });
        return;
      }
      if (path === "/api/run/cancel") {
        const id=(body as {id?:string})?.id;
        const job=id && jobs.get(id);
        if (!job || id!==activeRun || !job.controller || job.controller.signal.aborted ||
            job.report && job.report.iterationGroup?.completion !== "running" || job.state!=="running") {
          json(res,409,{error:"This individual run is no longer active."}); return;
        }
        job.controller.abort();
        json(res,202,{requested:true}); return;
      }
      if (path === "/api/run") {
        let fileId: string;
        let saved: Awaited<ReturnType<typeof readApproved>>;
        let testSuite: SuiteIdentity | undefined;
        let base: URL;
        let timeoutMs: number;
        try {
          if (!body || typeof body !== "object") throw new Error("Expected a request object");
          const input = body as Record<string, unknown>;
          if (typeof input.id !== "string") throw new Error("Approved test ID is required");
          fileId = input.id;
          base = validatedBaseURL(input.baseURL);
          timeoutMs = input.timeoutMs === undefined ? 5000 : Number(input.timeoutMs);
          if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
            throw new Error("Timeout must be between 100 and 60000 ms");
          }
          const head=input.revisionHead;
          if(head!==undefined) {
            if(typeof head!=="string" || !SAVED_NAME.test(head) || input.approvedRevision!==fileId)
              throw Error("Select the exact archived file.");
            await readSaved(head);
            const archived=await readPrevious(savedDir,head,fileId);
            checkEditorContent(archived);
            if(archived.sourceUrl!==base.href) throw Error("Use the exact approved address.");
            saved={definition:archived,graphical:undefined,flowSource:undefined,flowTest:null};
          } else saved = await readApproved(fileId);
          const catalogue = await testSuites.list();
          const group = catalogue.suites.find(suite => suite.tests.some(test => test.id === (head ?? fileId)) ||
            (saved.graphical && input.approvedRevision===fileId && suite.id===saved.graphical.graph.suiteId));
          if(saved.graphical) {
            if (!group || group.id!==input.testSuiteId || group.id!==saved.graphical.graph.suiteId ||
                base.href!==saved.graphical.definition.sourceUrl) throw Error("Select the exact approved suite and page.");
            if (saved.graphical.iterations) {
              for (const row of resolveIterations(saved.graphical.graph,saved.graphical,saved.graphical.iterations))
                resolveInstructions(row);
            } else prepareExecution(saved.graphical);
          }
          if (input.testSuiteId !== undefined && group?.id !== input.testSuiteId)
            throw new TestSuiteStoreError(409, "Suite membership changed. Refresh Run Tests and select the test again.");
          testSuite = suiteIdentity(group);
          if (group?.kind === "named" && saved.definition.sourceUrl !== base.href)
            throw new Error("Named-suite tests must run at their exact approved application URL.");
          if (saved.flowTest && saved.flowTest.flow.url !== base.href)
            throw new Error("This saved-flow test must run at its exact saved application URL.");
          verifyNavigations(saved.definition, base);
        } catch (error) {
          json(res, error instanceof TestSuiteStoreError ? error.status : 400, { error: error instanceof Error ? error.message : "Invalid test request" });
          return;
        }
        if (activeRun || activePreflight) {
          json(res, 409, { error: "A test or selector preflight is already running. Finish it before starting another." });
          return;
        }
        const job = registerRun(fileId, undefined, base.href, testSuite, saved.definition.version);
        const id = job.id;
        activeRun = id;
        // Execute only when explicitly requested, using the *saved* approved test.
        // Runs are serialized to avoid opening several Chromiums on old laptops.
        const execution = executeSavedCase(job, saved, base, timeoutMs);
        void execution.then(async (report) => {
          job.report = report;
          // Evidence remains transient until explicitly retained from results.
          await persistRun(job, "finished").catch(() => {job.error="Run finished but history could not be saved.";});
          job.state = "finished";
        }).catch(async () => {
          job.error = "Unexpected runner error. Review local server logs.";
          await persistRun(job, "error").catch(() => {});
          job.state = "error";
        }).finally(() => { if (activeRun === id) activeRun = null; });
        json(res, 202, await snapshot(job));
        return;
      }
      if (path === "/api/regenerate-steps") {
        if (!incrementalReinterpretationEnabled) {
          json(res, 503, { error: "AI reinterpretation is temporarily disabled while execution fidelity is being improved. Use manual step editing." });
          return;
        }
        const tracked=trackAI("reinterpret");
        if (activeRun || activePreflight || activeDeletion) {
          json(res, 409, { error: "Finish the active browser operation before regenerating steps" });
          return;
        }
        activePreflight = true;
        try {
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw new Error("Expected incremental regeneration details");
          }
          const data = body as Record<string, unknown>;
          if (data.provider !== "groq") {
            throw new Error("Incremental AI regeneration requires the GroqCloud provider");
          }
          const base = validatedBaseURL(data.baseURL);
          const definition = parseTestDefinition(data.definition);
          verifyNavigations(definition, base);
          if (typeof data.stepId !== "string" || typeof data.instructions !== "string" ||
              !Array.isArray(data.approvedStepIds) ||
              !data.approvedStepIds.every(id => typeof id === "string")) {
            throw new Error("Select a step, provide new instructions, and include approval state");
          }
          const proposal = await generateIncrementalProposal({
            definition, baseURL: base.href,
            stepId: data.stepId,
            mode: data.mode as "step" | "from",
            instructions: data.instructions,
            approvedStepIds: data.approvedStepIds as string[],
            model: process.env.GROQ_MODEL ?? "openai/gpt-oss-20b",
            retryMalformedOutput: true,
            observeResponse: tracked.observeResponse,
          }, tracked.provider, suppliedBrowser);
          json(res, 200, {
            ...proposal,
            aiUsage: await tracked.snapshot("accepted"),
            needsReview: true,
            message: "Incremental AI proposal ready. Nothing has been saved or approved.",
          });
        } catch (error) {
          if (error instanceof GroqProviderError) {
            json(res, 502, {
              source: error.source, providerStatus: error.httpStatus,
              aiUsage: await tracked.snapshot("rejected"),
              category: error.category, error: error.message,
            });
          } else {
            json(res, 422, {
              aiUsage: await tracked.snapshot("rejected"),
              error: error instanceof Error ? error.message : "Incremental regeneration failed",
            });
          }
        } finally {
          activePreflight = false;
        }
        return;
      }
      if (path === "/api/generate" || path === "/api/estimate-tokens") {
        const dryRun=path === "/api/estimate-tokens";
        let input: ReturnType<typeof requestDetails>;
        try {
          input = requestDetails(body);
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : String(error) });
          return;
        }
        const tracked=trackAI("generate");
        let estimate: ReturnType<typeof estimateModelTokens> | undefined;
        const stop = new Error("Token estimate complete");
        const provider: ModelProvider = dryRun ? async request=>{
          estimate=estimateModelTokens(request);
          throw stop;
        } : input.provider === "groq" ? tracked.provider : fixtureProvider();
        const model = input.provider === "groq" ? process.env.GROQ_MODEL ?? "openai/gpt-oss-20b" : "deterministic-fixture";
        try {
          // Legacy heuristic lacks human approval and reliable provenance.
          // Keep old files intact but never send their suggestions to a model.
          const suggestions:MemorySuggestion[]=[];
          const memoryRequested = (body as Record<string, unknown>)?.useApplicationMemory !== false;
          const useMemory = experimentalMemory && input.provider === "groq" && memoryRequested;
          const controlMemory = useMemory
            ? await getControlMemoryContext(savedDir, input.baseURL, input.requirements) : {hints:[],trace:[]};
          let controlHints=controlMemory.hints;
          let authenticationPrerequisite = authenticationDiscoveryEnabled && memoryRequested
            ? await discoveryAuth.offer(input.baseURL, input.requirements) : undefined;
          const stateMemory = useMemory
            ? await getReconciledDiscoveryHints(savedDir, input.baseURL, input.requirements, advancedDiscovery)
            : { hints: [], executionCount: 0,trace:[] };
          let discoveryHints = stateMemory.hints;
          let executionCount=stateMemory.executionCount,withheldMemoryHintCount=0;
          let trace=experimentalMemory ? makeGenerationMemoryTrace(tracked.operationId,input.baseURL,useMemory,[
            ...controlMemory.trace,...stateMemory.trace
          ]) : undefined;
          let traceAttempted=false,traceStored=false;
          const tracedProvider:ModelProvider=async request=>{
            if(trace && !dryRun && input.provider==="groq" && !traceAttempted){
              traceAttempted=true;
              try{await saveGenerationMemoryTrace(savedDir,trace);traceStored=true;}catch{/* Local trace failure is visible but does not change generation. */}
            }
            return provider(request);
          };
          const result = await generateDraft({
            baseURL: input.baseURL, requirements: input.requirements, model,
            retryMalformedOutput: !dryRun && input.provider === "groq",
            observeResponse: input.provider === "groq" ? tracked.observeResponse : undefined,
            prepareMemory:experimentalMemory ? snapshot=>{
              const selected=filterInitialMemoryHints(snapshot,input.baseURL,input.requirements,controlMemory,stateMemory);
              controlHints=selected.control.hints;discoveryHints=selected.state.hints;
              executionCount=selected.state.trace.filter(e=>e.kind==="execution-transition").length;
              withheldMemoryHintCount=selected.withheld;
              if(authenticationPrerequisite&&!supportsDiscoveryAuthEntry(snapshot,input.baseURL,authenticationPrerequisite.steps)){
                authenticationPrerequisite=undefined;
                withheldMemoryHintCount++;
              }
              const authenticationHint = authenticationPrerequisite && useMemory
                ? "The explicit sign-in instruction matches a tester-approved historical Discovery verification. Treat it as a separately reviewable prerequisite. Preserve the sign-in requirement and all subsequent steps. Do not invent credentials, copy discovery actions, or change any expectation based on historical verification."
                : undefined;
              const authenticationTrace = authenticationHint && authenticationPrerequisite
                ? [memoryTraceEntry("prerequisite", authenticationHint, [memoryTraceSource(authenticationPrerequisite.memoryId)])] : [];
              trace=makeGenerationMemoryTrace(tracked.operationId,input.baseURL,useMemory,[...selected.control.trace,...selected.state.trace,...authenticationTrace]);
              return {controlHints,discoveryHints,prerequisiteHints:authenticationHint?[authenticationHint]:[]};
            } : undefined,
            instructionCoverage: input.provider === "groq",
            // Acknowledge warnings only after inspecting the actual draft.
          }, tracedProvider, suppliedBrowser);
          json(res, 200, {
            definition: result.definition, needsReview: true, provider: input.provider,
            aiUsage: input.provider==="groq" ? await tracked.snapshot("accepted") : undefined,
            generationAttempts: result.generationAttempts,
            memorySuggestions: suggestions,
            authenticationPrerequisite,
            controlMemoryHintCount: controlHints.length,
            discoveryMemoryHintCount: discoveryHints.length,
            executionTransitionHintCount: executionCount,
            withheldMemoryHintCount,
            memoryProvenance: trace && input.provider==="groq" ? {operationId:trace.operationId,stored:traceStored,entries:trace.entries} : undefined,
            diagnostics: {
              provider: input.provider,
              model,
              attempts: result.generationAttempts,
              snapshot: result.snapshot,
              // Credential placeholders are executable-script blockers, not
              // advisory test-design warnings. The editor renders them in a
              // prominent, live-updating blocking panel.
              blockingCredentialSteps: unresolvedCredentialSteps(result.definition),
              warnings: draftQualityWarnings(
                input.requirements, result.definition, result.snapshot),
            },
            message: input.provider === "fixture"
              ? "Fixture is a prewritten demonstration, not AI-generated."
              : result.generationAttempts > 1
                ? "The first AI draft was invalid. A second model call corrected its JSON schema. Review every step and assertion before approving."
                : "AI-generated draft. Verify each step and inferred assertion before approving.",
          });
        } catch (error) {
          if (dryRun && error === stop && estimate) {
            json(res,200,{...estimate,model,providerRequests:0,completionEstimate:null,reasoningEstimate:null});
          } else if (error instanceof InspectionAccessError) {
            json(res, 502, {
              source: error.source,
              category: error.category,
              siteStatus: error.siteStatus,
              blockedCrossOriginRequests: error.blockedCrossOriginRequests,
              allowedCrossOriginRequests: error.allowedCrossOriginRequests,
              pageErrors: error.pageErrors,
              error: error.message,
            });
          } else if (error instanceof GroqProviderError) {
            // Upstream 400 is NOT invalid local user input: distinguish origins.
            json(res, 502, {
              source: error.source,
              providerStatus: error.httpStatus,
              category: error.category,
              providerCode: error.providerCode,
              providerType: error.providerType,
              providerParam: error.providerParam,
              error: error.message,
              requirementsCharacters: input.requirements.length,
              aiUsage: input.provider==="groq" ? await tracked.snapshot("rejected") : undefined,
            });
          } else if (error instanceof GroqTransportError) {
            json(res, 502, {
              source: error.source,
              category: error.category,
              error: error.message,
              requirementsCharacters: input.requirements.length,
              aiUsage: input.provider==="groq" ? await tracked.snapshot("rejected") : undefined,
            });
          } else if (error instanceof GeneratedDraftValidationError) {
            json(res, 422, {
              source: error.source,
              category: error.category,
              attempts: error.attempts,
              problems: error.problems,
              error: error.message,
              requirementsCharacters: input.requirements.length,
              aiUsage: input.provider==="groq" ? await tracked.snapshot("rejected") : undefined,
            });
          } else {
            json(res, 422, {
              source: "generator",
              error: error instanceof Error ? error.message : "Generation failed",
              requirementsCharacters: input.requirements.length,
              aiUsage: input.provider==="groq" ? await tracked.snapshot("rejected") : undefined,
            });
          }
        }
        return;
      }
      try {
        const data = body as { definition?: unknown; baseURL?: unknown; replaceId?: unknown; draftId?: unknown; suiteChoice?: unknown } | null;
        const base = validatedBaseURL(data?.baseURL);
        const rawName = (data as Record<string, unknown> | null)?.testName;
        if (typeof rawName !== "string" || !rawName.trim() || rawName.trim().length > 200) {
          throw new Error("Enter a test name (1–200 characters) before saving");
        }
        // The human-entered name is authoritative; never accept the AI's proposed title at save.
        const replacement = data?.replaceId === undefined ? null :
          await readSaved(data.replaceId as string);
        const submitted = (data?.definition as Record<string, unknown> | undefined) ?? {};
        const definition = parseTestDefinition({
          ...submitted, title: rawName.trim(),
          sourceInstructions: replacement?.sourceInstructions ??
            (typeof submitted.sourceInstructions === "string" ? submitted.sourceInstructions : undefined),
          workingInstructions: typeof submitted.workingInstructions === "string"
            ? submitted.workingInstructions : replacement?.workingInstructions,
        });
        verifyNavigations(definition, base);
        if (data?.replaceId !== undefined &&
          (typeof data.replaceId !== "string" || !SAVED_NAME.test(data.replaceId))) {
          throw new Error("Invalid saved test to replace");
        }
        if (data?.draftId !== undefined && typeof data.draftId !== "string") throw new Error("Invalid working draft ID");
        const { id, file, replacedId, version } = await saveApproved(
          definition, data?.replaceId as string | undefined, base, data?.draftId as string | undefined,
          data?.suiteChoice === null ? null : suiteChoiceSchema.optional().parse(data?.suiteChoice),
        );
        json(res, 200, {
          id, file, replacedId, version,
          sourceUrl: base.href,
          siteUrl: websiteOrigin(base.href),
          message: replacedId
            ? "Amended test saved; previous version removed. No test has been executed."
            : "Saved approved test definition; no test has been executed.",
        });
      } catch (error) {
        json(res, error instanceof TestSuiteStoreError ? error.status : error instanceof TestNameConflict ? 409 : 400,
          { error: error instanceof Error ? error.message : String(error) });
      }
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { error: "Internal review server error" });
      else res.end();
    });
  });
  reviewServer.on("close",()=>{void guidedDiscovery.close();});
  reviewServer.once("close", () => previews.clear());
  reviewServer.once("close",verification.close);
  reviewServer.once("close",()=>portal?.close());
  return reviewServer;
}

async function main(): Promise<void> {
  if (existsSync(".env")) loadEnvFile(".env");
  const server = await createReviewServer();
  server.listen(3100, "127.0.0.1", () => {
    console.log("Test review UI: http://127.0.0.1:3100");
    console.log("Local-only interface; no browser AI credentials required.");
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => server.close());
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
