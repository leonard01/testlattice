import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { discoveryElementActions, discoveryLimits, type scanPageElements } from "./application-discovery.js";
import { canonicalDiscoveryPageURL } from "./discovery-page-address.js";
export { canonicalDiscoveryPageURL } from "./discovery-page-address.js";
import { savedButtonPosition } from "./discovery-button-position.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { isFlowNativeValueType } from "./discovery-flow-control-policy.js";

import { selectOptionsSchema } from "./discovery-select-options.js";
import { textFieldFactsSchema } from "./text-field-facts.js";

const maxStoredElements = 2000;
const maxStoreBytes = 3 * 1024 * 1024;
const scanLifetime = 15 * 60_000;
const maxScans = 20;
const maxElementReviews = 20;
const urlError = "Use an HTTP or HTTPS page URL without sign-in information, sensitive query values, or a fragment to save or recall elements.";
const uuid = z.string().uuid();
const revision = z.number().int().nonnegative().safe();
const name = z.string().min(1).max(120).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value));
const types = Object.keys(discoveryElementActions) as [keyof typeof discoveryElementActions, ...(keyof typeof discoveryElementActions)[]];
const savedElement = z.object({
  id: uuid, name, type: z.enum(types), visible: z.boolean(), disabled: z.boolean(), readOnly: z.boolean(),
  flowClickEligibility: z.enum(["supported", "fragment", "navigation", "identity"]).optional(),
  nativeGetActionFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sameDocumentLinkFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  linkDestinationFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  crossOriginLink: z.literal(true).optional(),
  flowTextEntry: z.literal(true).optional(),
  textFieldFacts: textFieldFactsSchema.optional(),
  flowNativeFormControl: z.boolean().optional(),
  selectOptions: selectOptionsSchema.optional(),
  flowFieldEvidence: z.enum(["text", "username", "password", "blocked"]).optional(),
  flowUsernameInput: z.literal(true).optional(),
  flowFieldFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  identityFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  positionTarget: savedButtonPosition.optional(),
  sharedFrom: z.object({ groupId: uuid, sourceUrl: z.string().max(discoveryLimits.urlChars)
    .refine(value => canonicalDiscoveryPageURL(value) === value), elementId: uuid, sourceRevision:revision.min(1).optional() }).strict().optional(),
  credentialField: z.literal("username").optional(),
  locator: z.object({ strategy: z.literal("css"), matches: z.literal(1), selector: z.string().max(1024)
    .regex(/^(?:html(?: > (?:[a-z][a-z0-9-]*:nth-of-type|:nth-child)\([1-9][0-9]*\))+|button\[aria-controls="[A-Za-z][A-Za-z0-9_-]{0,47}"\]\[aria-label="(?:First|Previous|Next|Last)"\])$/) }).strict(),
  actions: z.array(z.string()).max(2), observedAt: z.string().datetime(),
}).strict().refine(element => {
  if (element.flowClickEligibility && element.type !== "link" && element.type !== "button") return false;
  if (element.nativeGetActionFingerprint && (element.type !== "button" ||
      element.flowClickEligibility !== "supported" || !element.identityFingerprint || element.sharedFrom)) return false;
  if (element.sameDocumentLinkFingerprint && (element.flowClickEligibility !== "supported" ||
      !element.identityFingerprint || element.linkDestinationFingerprint || element.sharedFrom)) return false;
  const actions = element.flowClickEligibility && element.flowClickEligibility !== "supported" ? [] : discoveryElementActions[element.type];
  return (!(element.flowTextEntry || element.flowFieldEvidence) || element.type === "textbox") &&
    (!element.textFieldFacts || element.type === "textbox" && !!element.flowTextEntry) &&
    (!element.sharedFrom || !!element.identityFingerprint && ["button", "link"].includes(element.type)) &&
    (!element.selectOptions || element.type === "dropdown" && element.flowNativeFormControl === true) &&
    (!element.positionTarget || element.type === "button" && !element.identityFingerprint) &&
    (element.flowNativeFormControl === undefined || ["dropdown", "radio", "number", "switch", "disclosure", "file"].includes(element.type) || isFlowNativeValueType(element.type)) &&
    (!element.flowFieldEvidence || !!element.flowTextEntry === (element.flowFieldEvidence === "text")) &&
    (!element.flowFieldFingerprint || ["text", "username", "password"].includes(element.flowFieldEvidence ?? "")) &&
    (!element.flowUsernameInput || (element.flowFieldFingerprint && element.flowFieldEvidence === "text")) &&
    (!element.credentialField || element.flowUsernameInput === true) &&
    actions.length === element.actions.length && actions.every((action, index) => action === element.actions[index]);
});
export { savedElement as savedDiscoveryElementSchema };
const collection = z.object({ schemaVersion: z.literal(1), url: z.string(), revision: revision.min(1),
  elements: z.array(savedElement).max(maxStoredElements) }).strict().refine(saved =>
  new Set(saved.elements.map(element => element.id)).size === saved.elements.length &&
  new Set(saved.elements.map(element => JSON.stringify(element.positionTarget ?? [element.locator.selector, element.identityFingerprint]))).size === saved.elements.length);
export { collection as elementCollectionSchema };
type Collection = z.infer<typeof collection>;
export type SavedDiscoveryElement = Collection["elements"][number];
type ScanReport = Awaited<ReturnType<typeof scanPageElements>>;
const recallInput = z.object({ url: z.string() }).strict();
const saveInput = recallInput.extend({ scanId: uuid, expectedRevision: revision, confirmNew: z.boolean().optional(),
  selected: z.array(z.object({ id: uuid, name: z.string().trim().pipe(name), reviewChanged: z.literal(true).optional(),
    reviewPosition: z.literal(true).optional(), refreshOptions: z.literal(true).optional() }).strict()
    .refine(item => !item.refreshOptions || !(item.reviewChanged || item.reviewPosition)))
    .min(1).max(discoveryLimits.controls) });
const changeInput = recallInput.extend({ id: uuid, expectedRevision: revision });
const renameInput = changeInput.extend({ name: z.string().trim().pipe(name) });
const deleteInput = changeInput.extend({ confirmed: z.literal(true) });
const classifyInput = changeInput.extend({ classification: z.enum(["standard", "username"]) });
const reviewEvidenceInput = changeInput.extend({ confirmed: z.literal(true), scanId: uuid, observedId: uuid });
const reviewTargetInput = recallInput.extend({
  expectedRevision: revision, scanId: uuid, observedId: uuid, name: z.string().trim().pipe(name), confirmed: z.literal(true),
});
const writes = new Set<string>();

export class DiscoveryElementStoreError extends Error {
  constructor(public readonly status: 400 | 409 | 500, message: string,
    public readonly category?: "discovery-snapshot-stale" | "discovery-entry-stale" | "discovery-target-missing" | "discovery-scan-expired") { super(message); }
}

function checkNewTarget(elements: SavedDiscoveryElement[], observed: ScanReport["elements"][number], targetName: string) {
  const overlapping = elements.filter(element => !element.positionTarget && element.locator.selector === observed.locator.selector);
  if (!overlapping.length)
    throw new DiscoveryElementStoreError(409, "This position no longer overlaps a saved target. Scan the page again.");
  if (overlapping.some(element => element.identityFingerprint === observed.identityFingerprint))
    throw new DiscoveryElementStoreError(409, "This target is already saved. Select it by its saved name in Flows.");
  if (elements.some(element => element.name.toLowerCase() === targetName.toLowerCase()))
    throw new DiscoveryElementStoreError(409, "Give the new target a different name so you can find it in Flows.");
}

export function createDiscoveryElementStore(root: string) {
  const directory = join(resolve(root), "discovery-elements");
  const scans = new Map<string, { url: string; expiresAt?: number; report: ScanReport; workingPrefix?: string; reviewId?: string }>();
  const reviews = new Map<string, Map<string, string>>();
  const fileFor = (url: string) => join(directory, createHash("sha256").update(url).digest("hex") + ".json");

  async function read(url: string): Promise<Collection> {
    const file = fileFor(url);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > maxStoreBytes) throw Error();
      const saved = collection.parse(JSON.parse(await readFile(file, "utf8")));
      if (saved.url !== url) throw Error();
      return saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, url, revision: 0, elements: [] };
      throw new DiscoveryElementStoreError(500, "Saved elements could not be read. The stored file was left in place.");
    }
  }

  async function withPageWrite<T>(url: string, operation: () => Promise<T>): Promise<T> {
    const file = fileFor(url);
    if (writes.has(file)) throw new DiscoveryElementStoreError(409, "Another change is in progress for this page. Recall saved items before trying again.");
    writes.add(file);
    try { return await operation(); }
    finally { writes.delete(file); }
  }

  async function update(url: string, expectedRevision: number, change: (elements: Collection["elements"]) => Promise<Collection["elements"]>) {
    return withPageWrite(url, async () => {
      const current = await read(url);
      if (current.revision !== expectedRevision)
        throw new DiscoveryElementStoreError(409, "Saved elements changed. Recall them before trying again.", "discovery-snapshot-stale");
      const elements = await change(current.elements);
      try {
        const next = collection.parse({ ...current, revision: current.revision + 1, elements });
        const json = JSON.stringify(next, null, 2) + "\n";
        if (Buffer.byteLength(json) > maxStoreBytes) throw new DiscoveryElementStoreError(409, "This page has reached the saved element storage limit.");
        await replaceDiscoveryJSON(fileFor(url), json);
        return next;
      } catch (error) {
        if (error instanceof DiscoveryElementStoreError) throw error;
        throw new DiscoveryElementStoreError(500, "Could not save elements. Recall the saved list before trying again.");
      }
    });
  }

  return {
    withPageWrite,
    hasReview: (id: string) => reviews.has(id),
    beginReview() {
      if (reviews.size >= maxElementReviews)
        throw new DiscoveryElementStoreError(409, "Too many Elements reviews are open. Close one before starting a new scan.");
      const reviewId = randomUUID();
      reviews.set(reviewId, new Map());
      return { reviewId };
    },
    releaseReview(input: unknown) {
      const parsed = z.object({ reviewId: uuid }).strict().safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Choose an Elements review to close.");
      for (const id of reviews.get(parsed.data.reviewId)?.values() ?? []) scans.delete(id);
      reviews.delete(parsed.data.reviewId);
      return { released: true };
    },
    forgetScan(id:string) {
      const scan = scans.get(id);
      if (scan?.reviewId && reviews.get(scan.reviewId)?.get(scan.url) === id) reviews.get(scan.reviewId)?.delete(scan.url);
      scans.delete(id);
    },
    forgetReviewPage(reviewId: string, url: string) {
      const review = reviews.get(reviewId);
      const scanId = review?.get(url);
      if (scanId) scans.delete(scanId);
      review?.delete(url);
    },
    registerScan(input: string, report: ScanReport, workingPrefix?: string, reviewId?: string, recordArrival = false) {
      const url = canonicalDiscoveryPageURL(input);
      if (report.status !== "observed" && report.status !== "partial") return {};
      if (!url) return { saveUnavailable: urlError };
      if (!report.requestedPageMatched) return { saveUnavailable: "The page redirected. Scan its final address to save elements for that page." };
      // Arrival is reviewable even when all controls are already saved.
      if (!report.elements.length && !(recordArrival && workingPrefix)) return {};
      const review = reviewId && reviews.get(reviewId);
      if (reviewId !== undefined && !review) return { saveUnavailable: "The Elements review has closed. Scan the page to start a new review." };
      const now = Date.now();
      if (review) {
        const previous = review.get(url);
        if (previous) scans.delete(previous);
        else if (review.size >= discoveryLimits.pages) return { saveUnavailable: "This Elements review has reached its page limit." };
      } else {
        const transient: string[] = [];
        for (const [id, scan] of scans) {
          if (scan.expiresAt === undefined) continue;
          if (scan.expiresAt <= now) scans.delete(id);
          else transient.push(id);
        }
        if (transient.length >= maxScans) scans.delete(transient[0]);
      }
      const scanId = randomUUID();
      // Scan descriptions are display-only and must stay outside every saved record.
      const elements = report.elements.map(({ description, sharedIdentity, nativeGetAction, ...element }) => element);
      scans.set(scanId, { url, report: { ...report, elements },
        ...(review ? { reviewId } : { expiresAt: now + scanLifetime }), workingPrefix });
      if (review) review.set(url, scanId);
      return { scanId, url };
    },

    // A fresh matching scan can show that an older Click lacks reviewed GET evidence.
    // Absence alone cannot distinguish a submitter from an ordinary button.
    nativeSubmitters(url: string) {
      const identities = new Set<string>();
      for (const [id, scan] of scans) {
        if (!this.canUseScan(url,id,scan.reviewId)) continue;
        for (const item of scan.report.elements) {
          if (item.nativeGetActionFingerprint && item.identityFingerprint)
            identities.add(item.identityFingerprint);
        }
      }
      return identities;
    },

    observedScanPage(id: string, workingPrefix: string) {
      const scan = scans.get(id);
      return scan?.workingPrefix === workingPrefix && (scan.expiresAt === undefined || scan.expiresAt > Date.now())
        ? scan.url : undefined;
    },

    canUseScan(url: string, id: string, reviewId?: string) {
      const scan = scans.get(id);
      return !!scan && scan.url === url && scan.reviewId === reviewId && !scan.workingPrefix &&
        (scan.expiresAt === undefined || scan.expiresAt > Date.now());
    },

    async recall(input: unknown) {
      const parsed = recallInput.safeParse(input);
      const url = parsed.success ? canonicalDiscoveryPageURL(parsed.data.url) : undefined;
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      return read(url);
    },

    async save(input: unknown, observation?: { workingPrefix: string; checkFlow: () => Promise<void> },
      sharedBindings?: ReadonlyMap<string, NonNullable<SavedDiscoveryElement["sharedFrom"]>>) {
      const parsed = saveInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Select scanned elements and give each a valid name.");
      const { url: address, scanId, expectedRevision, selected, confirmNew } = parsed.data;
      if (!observation && selected.some(item => item.reviewChanged))
        throw new DiscoveryElementStoreError(400, "Review changed targets from their scan results.");
      const url = canonicalDiscoveryPageURL(address);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      const scan = scans.get(scanId);
      if (!scan || scan.url !== url || (scan.expiresAt !== undefined && scan.expiresAt <= Date.now()) || scan.workingPrefix !== observation?.workingPrefix)
        throw new DiscoveryElementStoreError(409, "Scan this page again before saving elements.", "discovery-scan-expired");

      const selectedById = new Map(selected.map(item => [item.id, item]));
      const additions = scan.report.elements.filter(element => selectedById.has(element.id)).map(({ positionCandidate, ...element }) => {
        const selected = selectedById.get(element.id)!;
        if (observation && positionCandidate && !selected.reviewPosition)
          throw new DiscoveryElementStoreError(400, "Explicitly review the repeated button position before saving it.");
        if (selected.reviewPosition && (!positionCandidate || !observation || scan.report.status !== "observed" || selected.reviewChanged))
          throw new DiscoveryElementStoreError(400, "Review a position from a complete Rescan before saving the repeated button.");
        const sharedFrom = sharedBindings?.get(element.id);
        if (positionCandidate && !selected.reviewPosition && element.flowClickEligibility && !element.identityFingerprint) {
          element.flowClickEligibility = "identity";
          element.actions = [];
        }
        return { ...element, ...(selected.reviewPosition && { positionTarget: positionCandidate! }),
          ...(sharedFrom && { sharedFrom }), name: selected.name, observedAt: scan.report.observedAt };
      });
      if (selectedById.size !== selected.length || additions.length !== selected.length)
        throw new DiscoveryElementStoreError(400, "Some selected elements do not belong to this scan.");

      const next = await update(url, expectedRevision, async elements => {
        await observation?.checkFlow();
        const newElements = additions.filter(element => !selectedById.get(element.id)?.refreshOptions);
        const updates = new Map<string, NonNullable<SavedDiscoveryElement["selectOptions"]>>();
        for (const observed of additions.filter(element => selectedById.get(element.id)?.refreshOptions)) {
          const matches = elements.filter(element => observed.identityFingerprint && element.type === "dropdown" &&
            element.identityFingerprint === observed.identityFingerprint && element.locator.selector === observed.locator.selector);
          if (matches.length !== 1 || !observed.selectOptions || updates.has(matches[0].id))
            throw new DiscoveryElementStoreError(409, "Review the dropdown again before updating its observed options.");
          updates.set(matches[0].id, observed.selectOptions);
        }
        if (observation) {
          const names = new Set(elements.map(element => element.name.toLowerCase()));
          for (const element of newElements) {
            const key = element.name.toLowerCase();
            if (names.has(key)) throw new DiscoveryElementStoreError(409, "Choose a different saved name for each control on this page.");
            names.add(key);
          }
        }
        const positions = new Set(elements.filter(element => !element.positionTarget).map(element => element.locator.selector));
        const reviewedPositions = new Set(elements.flatMap(element => element.positionTarget ? [JSON.stringify(element.positionTarget)] : []));
        for (const element of newElements) {
          if (element.positionTarget) {
            const key = JSON.stringify(element.positionTarget);
            if (reviewedPositions.has(key)) throw new DiscoveryElementStoreError(409, "That button position is already saved for this page.");
            reviewedPositions.add(key);
          } else if (selectedById.get(element.id)?.reviewChanged) {
            checkNewTarget(elements, element, element.name);
          } else if (positions.has(element.locator.selector)) {
            throw new DiscoveryElementStoreError(409, "A selected position overlaps a saved element. Review the saved list and select only new elements.");
          }
        }
        if (elements.length && !confirmNew)
          throw new DiscoveryElementStoreError(409, "Review the selected controls and confirm each is new before saving.");
        if (elements.length + newElements.length > maxStoredElements)
          throw new DiscoveryElementStoreError(409, "This page has reached the saved element limit.");

        return [...elements.map(element => {
          const selectOptions = updates.get(element.id);
          return selectOptions ? { ...element, selectOptions } : element;
        }), ...newElements];
      });
      if (observation) {
        scans.delete(scanId);
      } else if (!scan.reviewId) {
        scan.report.elements = scan.report.elements.filter(element => !selectedById.has(element.id));
        if (!scan.report.elements.length) scans.delete(scanId);
      }
      return next;
    },

    async reviewTarget(input: unknown) {
      const parsed = reviewTargetInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Name the new target and confirm you reviewed the control on the page.");
      const { url: address, expectedRevision, scanId, observedId, name } = parsed.data;
      const url = canonicalDiscoveryPageURL(address);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      const scan = scans.get(scanId);
      const observed = scan?.report.elements.find(element => element.id === observedId);
      if (!scan || scan.workingPrefix || scan.url !== url || (scan.expiresAt !== undefined && scan.expiresAt <= Date.now()) || !observed?.identityFingerprint)
        throw new DiscoveryElementStoreError(409, "Scan the page again and choose a control with a unique identity.");
      // The other observations in this scan may still need individual review.
      return update(url, expectedRevision, async elements => {
        checkNewTarget(elements, observed, name);
        if (elements.length >= maxStoredElements)
          throw new DiscoveryElementStoreError(409, "This page has reached the saved element limit.");
        return [...elements, { ...observed, name, observedAt: scan.report.observedAt }];
      });
    },

    async rename(input: unknown) {
      const parsed = renameInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Enter a valid name for the saved element.");
      const { id, expectedRevision, name } = parsed.data;
      const url = canonicalDiscoveryPageURL(parsed.data.url);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      return update(url, expectedRevision, async elements => {
        if (!elements.some(element => element.id === id)) throw new DiscoveryElementStoreError(409, "This element is no longer saved for the page.");
        return elements.map(element => element.id === id ? { ...element, name } : element);
      });
    },

    async classify(input: unknown, findDependents: (url: string, elementId: string) => Promise<string[]>) {
      const parsed = classifyInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Choose Standard text or Username for an eligible saved input.");
      const { id, classification, expectedRevision } = parsed.data;
      const url = canonicalDiscoveryPageURL(parsed.data.url);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      return update(url, expectedRevision, async elements => {
        const current = elements.find(element => element.id === id);
        if (!current?.flowUsernameInput)
          throw new DiscoveryElementStoreError(409, "This input requires reviewed evidence, or its detected sensitivity is fixed.");
        const dependents = await findDependents(url, id);
        if (dependents.length)
          throw new DiscoveryElementStoreError(409, "Remove this element from these flows before changing its classification: " + dependents.join(", "));
        return elements.map(element => element.id === id
          ? { ...element, credentialField: classification === "username" ? "username" : undefined } : element);
      });
    },

    async reviewClick(input: unknown) {
      const parsed = reviewEvidenceInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Confirm the reviewed link and its saved revision.");
      const { url: address, id, scanId, observedId, expectedRevision } = parsed.data;
      const url = canonicalDiscoveryPageURL(address);
      const scan = scans.get(scanId);
      const observed = scan?.report.elements.find(item => item.id === observedId);
      if (!url || scan?.url !== url || !this.canUseScan(url,scanId,scan.reviewId) ||
          !observed?.identityFingerprint || !observed.flowClickEligibility ||
          observed.type !== "link" && !(observed.type === "button" && observed.nativeGetActionFingerprint))
        throw new DiscoveryElementStoreError(409, "Review a fresh scan of the same control.");
      return update(url,expectedRevision,async elements => {
        const saved = elements.find(item => item.id === id);
        if (!saved || saved.type !== observed.type ||
            (saved.type === "button" ? !!saved.nativeGetActionFingerprint :
              !!saved.flowClickEligibility && !(saved.flowClickEligibility === "fragment" && observed.sameDocumentLinkFingerprint)) ||
            saved.locator.selector !== observed.locator.selector ||
            saved.identityFingerprint !== observed.identityFingerprint)
          throw new DiscoveryElementStoreError(409, "The saved control no longer matches the reviewed identity.");
        return elements.map(item => item.id === id ? {...item, actions:observed.actions,
          flowClickEligibility:observed.flowClickEligibility, linkDestinationFingerprint:observed.linkDestinationFingerprint, crossOriginLink:observed.crossOriginLink,
          sameDocumentLinkFingerprint:observed.sameDocumentLinkFingerprint,
          nativeGetActionFingerprint:observed.nativeGetActionFingerprint,
          observedAt:scan.report.observedAt} : item);
      });
    },

    async reviewEvidence(input: unknown, findDependents: (url: string, elementId: string) => Promise<string[]>) {
      const parsed = reviewEvidenceInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Confirm that the scanned input is the same saved control.");
      const { id, scanId, observedId, expectedRevision } = parsed.data;
      const url = canonicalDiscoveryPageURL(parsed.data.url);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      const scan = scans.get(scanId);
      const observation = scan?.report.elements.find(element => element.id === observedId);
      if (!scan || scan.workingPrefix || scan.url !== url || (scan.expiresAt !== undefined && scan.expiresAt <= Date.now()) || !observation?.flowFieldEvidence)
        throw new DiscoveryElementStoreError(409, "Scan this page again before reviewing the input evidence.");
      return update(url, expectedRevision, async elements => {
        const current = elements.find(element => element.id === id);
        if (!current || current.flowFieldEvidence || current.type !== observation.type ||
            current.locator.selector !== observation.locator.selector)
          throw new DiscoveryElementStoreError(409, "The evidence does not match an older saved input at this position.");
        const dependents = await findDependents(url, id);
        if (dependents.length && current.flowTextEntry && observation.flowFieldEvidence !== "text")
          throw new DiscoveryElementStoreError(409, "Remove this input from its existing flows before changing its sensitivity.");
        return elements.map(element => element.id === id
          ? { ...observation, id, name: current.name, identityFingerprint: current.identityFingerprint, observedAt: scan.report.observedAt } : element);
      });
    },

    async remove(input: unknown, findDependents?: (url: string, elementId: string) => Promise<string[]>) {
      const parsed = deleteInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Confirm deletion of a saved element.");
      const { id, expectedRevision } = parsed.data;
      const url = canonicalDiscoveryPageURL(parsed.data.url);
      if (!url) throw new DiscoveryElementStoreError(400, urlError);
      const next = await update(url, expectedRevision, async elements => {
        if (!elements.some(element => element.id === id)) throw new DiscoveryElementStoreError(409, "This element is no longer saved for the page.");
        const dependents = await findDependents?.(url, id);
        if (dependents?.length)
          throw new DiscoveryElementStoreError(409, "This element is still used by " + dependents.join(", ") +
            ". Reselect the intended target in those flows and save them before deleting this element.");
        return elements.filter(element => element.id !== id);
      });
      for (const [scanId, scan] of scans) if (scan.url === url && !scan.reviewId) scans.delete(scanId);
      return next;
    },
  };
}
