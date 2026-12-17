import { safeTransitionAddress } from "./browser-request-policy.js";
import { createHash } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "playwright";
import { z } from "zod";
import { canonicalDiscoveryPageURL, DiscoveryElementStoreError, type createDiscoveryElementStore } from "./discovery-element-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import type { PreviewCapture } from "./discovery-element-previews.js";
import { discoverDestinationElements, discoverManualFlowElements, runMappedManualFlow, verifyManualDiscoveryFlow } from "./manual-discovery-flow-verification.js";
import { resolvedJourneyPageSchema, resolvedManualFlowSchema, twoPageSteps, type createManualDiscoveryFlowStore, type ResolvedManualFlow } from "./manual-discovery-flow-store.js";
import { maxDiscoveryAuthoredSteps } from "./discovery-flow-control-policy.js";

const url = z.string().refine(value => canonicalDiscoveryPageURL(value) === value);
const revision = z.number().int().nonnegative().safe();
const entry = z.object({ url, id: z.string().uuid(), expectedRevision: revision.min(1), expectedElementRevision: revision }).strict();
const segmentAddress = z.object({ destination: url, destinationRevision: revision, draftId: z.string().uuid() }).strict();
const observationWindow = z.number().int().min(1000).max(15000).multipleOf(1000);
const precedingSegment = segmentAddress.extend({ steps: twoPageSteps, windowMs: observationWindow.optional() });
const prefix = segmentAddress.extend({ entry, preceding: z.array(precedingSegment).max(maxDiscoveryAuthoredSteps - 1).optional() });
const captureInput = prefix.extend({ confirmed: z.literal(true), windowMs: observationWindow, scan: z.literal(false).optional() });
const saveInput = z.object({ prefix, scanId: z.string().uuid(), selected: z.unknown(), confirmed: z.literal(true) }).strict();
export const twoPageSelection = prefix.extend({
  title: z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)),
  steps: twoPageSteps,
});
const destinationPrefix = twoPageSelection.extend({ stepId: z.string().uuid() });
const workingDestination = destinationPrefix.extend({ confirmed: z.literal(true) });
const discoverInput = workingDestination.extend({ windowMs: captureInput.shape.windowMs });
const saveDiscoveredInput = z.object({ observation: destinationPrefix, scanId: z.string().uuid(), selected: z.unknown(), confirmNew: z.literal(true), reachedRevision: revision.optional() }).strict();
type DestinationSteps = z.infer<typeof twoPageSelection>;
export const journeySnapshot = z.discriminatedUnion("schemaVersion", [
  z.object({ schemaVersion: z.literal(1), flow: resolvedManualFlowSchema }).strict(),
  z.object({ schemaVersion: z.literal(2), pages: z.array(resolvedJourneyPageSchema).min(1).max(maxDiscoveryAuthoredSteps) }).strict(),
]);

export function journeyPages(snapshot?: z.infer<typeof journeySnapshot>): ResolvedManualFlow[] {
  if (!snapshot) return [];
  return snapshot.schemaVersion === 1 ? [snapshot.flow] : snapshot.pages;
}
const recallDraftInput = entry.pick({ url: true, id: true });
const journeyDraft = twoPageSelection.extend({
  needsReview: z.boolean().optional(),
  reviewedSegments: z.array(z.string().uuid()).max(maxDiscoveryAuthoredSteps).optional(),
  suspended: z.boolean().optional(),
  windowMs: observationWindow.optional(),
});
const savedDraft = z.object({ schemaVersion: z.literal(1), revision: revision.min(1), draft: journeyDraft }).strict();

export { savedDraft as journeyDraftFileSchema };
function correctPages(from: string, to: string) {
  return from !== to && safeTransitionAddress(from, to);
}

function reviewedClick(flow: ResolvedManualFlow) {
  const last = flow.steps.at(-1);
  return !!last && "element" in last && last.step.action === "click" &&
    ["button", "link"].includes(last.element.type) && !!last.element.identityFingerprint;
}

function validJourneySequence(source: ResolvedManualFlow, continuation: readonly ResolvedManualFlow[]) {
  const pages = [source, ...continuation];
  const steps = pages.flatMap(page => page.steps);
  return continuation.length > 0 &&
    continuation.every((page, index) => correctPages(pages[index].url, page.url) && reviewedClick(pages[index])) &&
    steps.length <= maxDiscoveryAuthoredSteps && new Set(steps.map(({ step }) => step.id)).size === steps.length &&
    steps.every(item => !("element" in item) || !!item.element.identityFingerprint);
}

// External anchors have no implicit terminal navigation. Check the actual
// approved pair even when the ordinary editor has no journey draft.
export function requireExternalBoundaries(pages: readonly ResolvedManualFlow[]) {
  for (const [i, page] of pages.entries()) {
    for (const [j, item] of page.steps.entries()) {
      if (!("element" in item) || !item.element.crossOriginLink) continue;
      const next = pages[i+1];
      if (!next || j !== page.steps.length-1 ||
          createHash("sha256").update(next.url).digest("hex") !== item.element.linkDestinationFingerprint)
        throw new DiscoveryElementStoreError(400, "Configure transition to the exact linked website before running or approving this flow.");
    }
  }
}

export function validJourneySnapshot(source: ResolvedManualFlow, continuation: readonly ResolvedManualFlow[]) {
  return validJourneySequence(source, continuation) &&
    [source, ...continuation].every(page => page.steps.every(({ step }) => step.action !== "find-text" || !!step.value));
}

export function createTwoPageDiscovery(root: string, flows: ReturnType<typeof createManualDiscoveryFlowStore>,
  elements: ReturnType<typeof createDiscoveryElementStore>, browser?: Browser,
  reviewedPage?: (source: string, reached: string) => Promise<boolean>) {
  type Prefix = z.infer<typeof prefix>;
  const key = ({ entry, destination, destinationRevision, draftId, preceding }: Prefix) =>
    createHash("sha256").update(JSON.stringify({ entry, destination, destinationRevision, draftId, preceding })).digest("hex");
  const rescanKey = (observation: z.infer<typeof destinationPrefix>) =>
    createHash("sha256").update("page-b-rescan\0" + JSON.stringify(observation)).digest("hex");
  const stale = () => new DiscoveryElementStoreError(409, "Saved pages or elements changed. Reload the preview before trying again.", "discovery-snapshot-stale");
  const path = (source: z.infer<typeof recallDraftInput>) => join(root, "discovery-two-page",
    createHash("sha256").update(JSON.stringify([source.url, source.id])).digest("hex") + ".json");

  async function readDraft(source: z.infer<typeof recallDraftInput>) {
    const file = path(source);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > 256 * 1024) throw Error("Invalid draft file.");
      const saved = savedDraft.parse(JSON.parse(await readFile(file, "utf8")));
      if (saved.draft.entry.url !== source.url || saved.draft.entry.id !== source.id) throw Error("Invalid draft source.");
      return saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: 0, draft: null };
      throw new DiscoveryElementStoreError(500, "The saved journey draft could not be read. It was left in place.");
    }
  }

  function checkPages(value: Prefix) {
    const pages = [value.entry.url, ...(value.preceding ?? []).map(segment => segment.destination), value.destination];
    const segments = [...(value.preceding ?? []), value];
    if (new Set(segments.map(segment => segment.draftId)).size !== segments.length ||
        pages.slice(1).some((page, index) => !correctPages(pages[index], page)))
      throw new DiscoveryElementStoreError(400, "Choose a URL different from the preceding page on the same origin or an authorised suite website, without sign-in information, sensitive query values, or a fragment.");
  }

  async function authorise(addresses: string[]) {
    for (const [i, to] of addresses.entries()) {
      if (!i) continue;
      const from = addresses[i - 1];
      if (new URL(from).origin !== new URL(to).origin &&
          (!safeTransitionAddress(from,to) || !await reviewedPage?.(from,to)))
        throw new DiscoveryElementStoreError(400, "Add both exact URLs to the same active suite before reviewing a different website.");
    }
  }

  function checkSource(value: Prefix, source: ResolvedManualFlow) {
    checkPages(value);
    if (!reviewedClick(source))
      throw new DiscoveryElementStoreError(400, "Page A must end with a click on a reviewed link or button.");
    if (source.steps.some(item => "element" in item ? !item.element.identityFingerprint :
      item.step.action === "find-text" && !item.step.value))
      throw new DiscoveryElementStoreError(400, "Review each Page A target and enter all expected text before replay.");
    return source;
  }
  async function withSource<T>(value: Prefix, apply: (source: ResolvedManualFlow) => Promise<T>) {
    try {
      return await flows.withOrdinarySnapshot(value.entry, source => apply(checkSource(value, source)));
    } catch (error) {
      if (error instanceof DiscoveryElementStoreError && error.category === "discovery-entry-stale") {
        throw new DiscoveryElementStoreError(409,
          "Saved flows or controls for Page A changed. Reload Page A to check the current entry steps. Your Page B steps are still here.",
          error.category);
      }
      throw error;
    }
  }
  function sourceFor(value: Prefix) {
    return withSource(value, async source => source);
  }

  async function catalogFor(value: Prefix) {
    const preceding = value.preceding ?? [];
    await authorise([value.entry.url,...preceding.map(p=>p.destination),value.destination]);
    const catalogs = await Promise.all([...preceding, value].map(async segment => {
      const catalog = await elements.recall({ url: segment.destination });
      if (catalog.revision !== segment.destinationRevision) throw stale();
      return catalog;
    }));
    return catalogs.at(-1)!;
  }

  async function preparePreceding(value: Prefix, source: ResolvedManualFlow, name = source.title) {
    const continuation = await Promise.all((value.preceding ?? []).map(page => flows.prepareDestination({
      url: page.destination, id: page.draftId, name, expectedElementRevision: page.destinationRevision, steps: page.steps,
    })));
    if (continuation.length && (!validJourneySnapshot(source, continuation) || !reviewedClick(continuation.at(-1)!)))
      throw new DiscoveryElementStoreError(400, "Review every preceding page, including its final click and expected text.");
    return continuation;
  }

  async function prepareSegments(value: DestinationSteps) {
    const flow = await sourceFor(value);
    const preceding = await preparePreceding(value, flow, value.title);
    const destination = await flows.prepareDestination({
      url: value.destination, id: value.draftId, name: value.title,
      expectedElementRevision: value.destinationRevision, steps: value.steps,
    });
    await sourceFor(value);
    await catalogFor(value);
    return { flow, destination, continuation: [...preceding, destination], title: value.title };
  }

  async function saveObserved(value: Prefix, scanId: string, selected: unknown, confirmNew: boolean, workingPrefix: string) {
    const validate = async (source: ResolvedManualFlow) => {
      await preparePreceding(value, source);
      await catalogFor(value);
    };
    const save = (checkFlow: () => Promise<void>) => elements.save({
      url: value.destination, scanId, expectedRevision: value.destinationRevision, selected, confirmNew,
    }, { workingPrefix, checkFlow });

    // The returning visit writes the entry catalog itself. Check the entry inside that one lock.
    if (value.destination === value.entry.url) return save(async () => {
      await validate(checkSource(value, await flows.readOrdinarySnapshot(value.entry)));
    });
    return withSource(value, async source => {
      await validate(source);
      return save(async () => {});
    });
  }

  function captureCandidates(destination:string, workingPrefix:string,
      {report, observed, saved}:Awaited<ReturnType<typeof discoverDestinationElements>>, recordArrival = false) {
      if (!observed || report.status !== "passed") return {report,elements:[]};
      const catalog = {elements:saved};
      const candidates = observed.stable ? observed.elements.flatMap(candidate => {
        if (!candidate.identityFingerprint || candidate.flowNativeFormControl === false ||
            candidate.type === "textbox" && !candidate.flowTextEntry) return [];
        const overlaps = catalog.elements.filter(saved => saved.locator.selector === candidate.locator.selector ||
          saved.identityFingerprint === candidate.identityFingerprint);
        if (!overlaps.length) return [candidate];
        const saved = overlaps.find(item => item.type === "dropdown" && item.locator.selector === candidate.locator.selector &&
          item.identityFingerprint === candidate.identityFingerprint);
        return saved && candidate.selectOptions
          ? [{ ...candidate, refreshOptionsFor: saved.name }]
          : [];
      }) : [];
      const scan = elements.registerScan(destination, { ...observed, elements: candidates.map(candidate => {
        if (!("refreshOptionsFor" in candidate)) return candidate;
        const { refreshOptionsFor: _refreshOptionsFor, ...element } = candidate;
        return element;
      }) }, workingPrefix, undefined, recordArrival);
      return { report, ...scan, elements: candidates, captureStatus: observed.status, observedAt: observed.observedAt };
  }

  return {
    authorise,
    async probePrefix(pages:ResolvedManualFlow[], signal:AbortSignal) {
      const [flow,...rest] = pages;
      if (!reviewedClick(pages.at(-1)!))
        throw new DiscoveryElementStoreError(400,"End the prefix with a reviewed click.");
      // Without an expected target the normal runner can only report an
      // existing permitted arrival or a sanitized blocked attempt.
      const report = await runMappedManualFlow(flow,{id:flow.flowId,title:flow.title,version:1},browser,undefined,{signal},rest);
      return {report};
    },
    async observePrefix(pages:ResolvedManualFlow[], destination:string, workingPrefix:string, windowMs:number, signal:AbortSignal) {
      const [flow,...rest] = pages;
      if (!reviewedClick(pages.at(-1)!) || !correctPages(pages.at(-1)!.url,destination))
        throw new DiscoveryElementStoreError(400,"End the prefix with a reviewed click and choose another page.");
      const catalog = await elements.recall({url:destination});
      const result = await discoverDestinationElements(flow,destination,catalog.elements,windowMs,browser,signal,rest);
      signal.throwIfAborted();
      return captureCandidates(destination,workingPrefix,result,true);
    },
    async finishPrefix(destination:string, workingPrefix:string, scanId:string, expectedRevision:number,
        selected:unknown, checkFlow:()=>Promise<void>) {
      if (elements.observedScanPage(scanId,workingPrefix) !== destination) throw stale();
      if (selected) await elements.save({url:destination,scanId,expectedRevision,selected,confirmNew:true},{workingPrefix,checkFlow});
    },
    async recallDraft(input: unknown) {
      const parsed = recallDraftInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Choose the source flow of the saved journey draft.");
      return readDraft(parsed.data);
    },
    async removeDraft(input: unknown) {
      const parsed = entry.extend({ expectedDraftRevision: revision.min(1) }).safeParse(input);
      if (!parsed.success) throw stale();
      const { expectedDraftRevision, ...selection } = parsed.data;
      return flows.withOrdinarySnapshot(selection, async () => {
        const current = await readDraft(selection);
        if (current.revision !== expectedDraftRevision) throw stale();
        await unlink(path(selection));
        return { revision: 0 };
      });
    },
    async saveDraft(input: unknown) {
      const parsed = journeyDraft.extend({ expectedDraftRevision: revision }).safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Enter a test name and configure the Page B steps before saving the draft.");
      const { expectedDraftRevision, ...draft } = parsed.data;
      return flows.withOrdinarySnapshot(draft.entry, async source => {
        checkPages(draft);
        const actionCount = (draft.preceding ?? []).reduce((count, segment) => count + segment.steps.length,
          source.steps.length + draft.steps.length);
        if (actionCount > maxDiscoveryAuthoredSteps)
          throw new DiscoveryElementStoreError(400, "Use at most 50 steps across the flow.");
        if (draft.reviewedSegments) {
          const ids = [...(draft.preceding ?? []), draft].map(page => page.draftId);
          const prefixReviewed = draft.reviewedSegments.every((id, index) => id === ids[index]);
          if (!prefixReviewed || !draft.needsReview && draft.reviewedSegments.length !== ids.length)
            throw new DiscoveryElementStoreError(400, "Review the pages in order before saving the flow.");
        }
        if (!draft.needsReview && !draft.suspended) {
          checkSource(draft, source);
          await preparePreceding(draft, source, draft.title);
        }
        await catalogFor(draft);
        const current = await readDraft(draft.entry);
        const rootDraftId = (value: Prefix) => value.preceding?.[0]?.draftId ?? value.draftId;
        if (current.revision !== expectedDraftRevision || (current.draft && rootDraftId(current.draft) !== rootDraftId(draft)))
          throw new DiscoveryElementStoreError(409, "The saved journey draft changed. Reopen the preview to review it.");
        const next = { schemaVersion: 1, revision: current.revision + 1, draft };
        await replaceDiscoveryJSON(path(draft.entry), JSON.stringify(next) + "\n");
        return { revision: next.revision };
      });
    },
    async resolve(input: unknown) {
      const parsed = twoPageSelection.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Enter a test name and complete any destination steps you added.");
      const segments = await prepareSegments(parsed.data);
      if (!validJourneySnapshot(segments.flow, segments.continuation))
        throw new DiscoveryElementStoreError(400, "Use reviewed switches, complete any Find text expectations, and use at most 50 steps across the flow.");
      return segments;
    },
    async refine(input: unknown, signal?: AbortSignal, areaPreview?: PreviewCapture) {
      const parsed = workingDestination.safeParse(input);
      const selected = parsed.data?.steps.at(-1);
      if (!parsed.success || selected?.id !== parsed.data.stepId || selected.action !== "find-text" ||
          parsed.data.steps.slice(0, -1).some(step => step.action === "find-text" && !step.value)) {
        throw new DiscoveryElementStoreError(400, "Complete the preceding Page B steps and confirm the text observation.");
      }
      const value = parsed.data;
      const { flow, continuation } = await prepareSegments(value);
      if (!validJourneySequence(flow, continuation))
        throw new DiscoveryElementStoreError(400, "Review the targets and keep the prefix within 50 steps.");
      const result = await verifyManualDiscoveryFlow(flow, browser, { refineStepId: value.stepId, signal, areaPreview }, continuation);
      signal?.throwIfAborted();
      await sourceFor(value);
      await catalogFor(value);
      return result;
    },
    async discover(input: unknown, signal?: AbortSignal, preview?: PreviewCapture, collectLinks = false) {
      const parsed = discoverInput.safeParse(input);
      if (!parsed.success || parsed.data.steps.at(-1)?.id !== parsed.data.stepId ||
          parsed.data.steps.some(step => step.action === "find-text" && !step.value)) {
        throw new DiscoveryElementStoreError(400, "Complete and confirm the preceding steps before rescanning Page B.");
      }
      const { confirmed: _confirmed, windowMs, ...observation } = parsed.data;
      const { flow, destination, continuation } = await prepareSegments(observation);
      if (!validJourneySequence(flow, continuation))
        throw new DiscoveryElementStoreError(400, "Review the targets and keep the prefix within 50 steps.");
      const catalog = await catalogFor(observation);
      const result = await discoverManualFlowElements(flow, catalog.elements, windowMs, browser, signal, continuation, preview, collectLinks,
        async url => (await elements.recall({ url })).elements, reviewedPage);
      signal?.throwIfAborted();
      if (result.status === "failed") return result;
      await sourceFor(observation);
      await catalogFor(observation);
      signal?.throwIfAborted();
      const candidates = result.elements.filter(element => element.canSave || element.canReviewTarget || element.canRefreshOptions)
        .map(({ canSave, changes, savedAs, changedFrom, canReviewTarget, canSavePosition, canRefreshOptions, positionCandidate, ...element }) => element);
      const { observedScope, observedAddress, ...review } = result;
      const reached = await elements.recall({ url: observedScope });
      const scan = elements.registerScan(observedScope, { ...review, elements: candidates }, rescanKey(observation));
      return { ...review, ...scan, url: observedScope, sourceUrl: destination.url,
        observedUrl: canonicalDiscoveryPageURL(observedAddress) ?? observedScope,
        reachedRevision: reached.revision, stepId: observation.stepId };
    },
    async saveDiscovered(input: unknown) {
      const parsed = saveDiscoveredInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Select, name and confirm the Page B controls to save.");
      const { observation, scanId, selected, confirmNew, reachedRevision } = parsed.data;
      const workingPrefix = rescanKey(observation);
      const reached = elements.observedScanPage(scanId, workingPrefix);
      if (!reached || new URL(reached).origin !== new URL(observation.destination).origin) throw stale();
      const saved = reached === observation.destination
        ? await saveObserved(observation, scanId, selected, confirmNew, workingPrefix)
        : await elements.save({ url: reached, scanId, selected, confirmNew, expectedRevision: reachedRevision }, {
          workingPrefix, checkFlow: async () => {
            const source = checkSource(observation, await flows.readOrdinarySnapshot(observation.entry));
            await preparePreceding(observation, source);
            await catalogFor(observation);
          },
        });
      return { ...await flows.recall({ url: reached }), savedElementRevision: saved.revision };
    },
    async capture(input: unknown, signal?: AbortSignal, preview?: PreviewCapture) {
      const parsed = captureInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Review and confirm the Page A replay and destination scan.");
      const value = parsed.data;
      const source = await sourceFor(value);
      const preceding = await preparePreceding(value, source);
      const catalog = await catalogFor(value);
      if (value.scan === false) {
        const identity = { id: source.flowId, title: source.title, version: Math.max(1, source.flowRevision) };
        const report = await runMappedManualFlow(source, identity, browser, undefined, { signal, transitionTo: value.destination }, preceding);
        signal?.throwIfAborted();
        await sourceFor(value);
        await catalogFor(value);
        return { report, elements: [] };
      }
      const { report, observed } = await discoverDestinationElements(source, value.destination, catalog.elements, value.windowMs, browser, signal, preceding, preview);
      if (!observed || report.status !== "passed") return { report, elements: [] };
      signal?.throwIfAborted();
      await sourceFor(value);
      await catalogFor(value);
      signal?.throwIfAborted();
      return captureCandidates(value.destination, key(value), {report, observed, saved:catalog.elements});
    },
    async saveElements(input: unknown) {
      const parsed = saveInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Select, name and confirm the Page B controls to save.");
      const { prefix: value, selected, scanId } = parsed.data;
      return saveObserved(value, scanId, selected, true, key(value));
    },
  };
}
