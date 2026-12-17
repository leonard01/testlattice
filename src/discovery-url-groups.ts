import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PreviewAvailability } from "./discovery-element-previews.js";
import { discoveryElementActions, discoveryLimits, type scanPageElements } from "./application-discovery.js";
import { canonicalDiscoveryPageURL, DiscoveryElementStoreError, type createDiscoveryElementStore } from "./discovery-element-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";

import { suiteNameSchema } from "./test-suite-store.js";
import { selectOptionsSchema } from "./discovery-select-options.js";

export const groupCatalogueByteLimit = 8 * 1024 * 1024;
const revision = z.number().int().nonnegative().safe();
const id = z.string().uuid();
const label = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const url = z.string().max(discoveryLimits.urlChars).refine(value => canonicalDiscoveryPageURL(value) === value);
const pageInput = z.object({ url, label: label.optional(), startingPage: z.literal(false).optional() }).strict();
const groupPages = z.array(pageInput).min(1).refine(pages => new Set(pages.map(page => page.url)).size === pages.length);
const mixedOrigins = (pages:{url:string}[]) => pages.some(page => new URL(page.url).origin !== new URL(pages[0].url).origin);
const reviewScope = z.object({ reviewId: id.optional() });
const suiteContext = { expectedSuiteRevision: revision.optional(), expectedSuiteId: id.optional() };
const edits = reviewScope.extend({ ...suiteContext, groupId: id.optional(), expectedRevision: revision, name: label, designate:z.literal(true).optional(), newSuiteName: suiteNameSchema.optional(), pages: groupPages, draftScanId: id.optional(), firstPageScan: z.boolean().optional(), initialSuiteId: id.optional(), capturePreview: z.boolean().optional() }).strict();
const removal = reviewScope.extend({ groupId: id, expectedRevision: revision, confirmed: z.literal(true) }).strict();
const pageSelection = reviewScope.extend({ groupId: id, url }).strict();
const pageScan = pageSelection.extend({ ...suiteContext, capturePreview: z.boolean().optional() });
const maxSharedProposals = 20;
const shareInput = pageSelection.extend({ ...suiteContext, expectedRevision: revision, sourceRevision: revision, confirmed: z.literal(true),
  selected: z.array(z.object({ url, sourceId: id, observedId: id, expectedRevision: revision }).strict()).min(1).max(maxSharedProposals),
}).strict();
const displayElement = z.object({
  id, name: label, type: z.enum(Object.keys(discoveryElementActions) as [keyof typeof discoveryElementActions]),
  visible: z.boolean(), disabled: z.boolean(), readOnly: z.boolean(),
  flowClickEligibility: z.enum(["supported", "fragment", "navigation", "identity"]).optional(),
  nativeGetActionFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  linkDestinationFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  crossOriginLink: z.literal(true).optional(),
  sameDocumentLinkFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  flowTextEntry: z.literal(true).optional(), flowNativeFormControl: z.boolean().optional(),
  selectOptions: selectOptionsSchema.optional(),
  identityFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sharedIdentity: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  locator: z.object({ strategy: z.literal("css"), selector: z.string().max(1024), matches: z.literal(1) }).strict(),
  actions: z.array(z.string().max(40)).max(2),
  description: z.object({ text: z.string().max(240), source: z.string().max(40), context: z.string().max(240).optional(), ambiguous: z.literal(true).optional() }).strict().optional(),
});
const observation = z.object({
  key: id,
  status: z.enum(["observed", "partial", "blocked", "unavailable"]),
  observedAt: z.string().datetime(), requestedPageMatched: z.boolean(),
  limitations: z.array(z.string().max(400)).max(30),
  elements: z.array(displayElement).max(discoveryLimits.controls),
  savedCount: revision,
  suggestedPages: z.array(z.object({url, label: z.string().max(120).optional()})).max(discoveryLimits.controls).optional(),
}).strict();
const storedPage = pageInput.extend({ observation: observation.optional() });
const group = z.object({ id, name: label, initialSuiteName: suiteNameSchema.optional(), initialSuiteId: id.optional(), pages: z.array(storedPage).min(1) }).strict()
  .refine(value => groupPages.safeParse(value.pages.map(({ url, label }) => ({ url, label }))).success);
const catalog = z.object({ schemaVersion: z.union([z.literal(1),z.literal(2)]), revision, groups: z.array(group) }).strict()
  .refine(value => value.schemaVersion === 2 || !value.groups.some(g => mixedOrigins(g.pages)))
  .refine(value => new Set(value.groups.map(group => group.id)).size === value.groups.length);
export { catalog as urlGroupCatalogueSchema };

export function groupNameKey(name: string, page: string) {
  return JSON.stringify([new URL(page).origin, name.normalize("NFC").toLowerCase()]);
}
export type GroupCatalog = z.infer<typeof catalog>;
type Report = Awaited<ReturnType<typeof scanPageElements>> & { scanId?: string; url?: string; saveUnavailable?: string; historyWarning?: string;
  preview?: { id: string; elementIds: string[] }; previewStatus?: PreviewAvailability };

type PreparedScan = { report: Report; publish: () => Promise<Report> };
function observed(report: Pick<Report, "status" | "requestedPageMatched">) {
  return report.requestedPageMatched && (report.status === "observed" || report.status === "partial");
}

export function createDiscoveryUrlGroups(root: string, scanPage: (url: string, reviewId?: string, capturePreview?: boolean) => Promise<PreparedScan>,
  elements: ReturnType<typeof createDiscoveryElementStore>,
  withSuiteContext: <T>(request: z.infer<typeof pageScan>, persist: () => Promise<T>) => Promise<T> = (_, persist) => persist(),
  publishMembership?: (state:GroupCatalog, designate?:string) => Promise<void>,
  forgetPreview?: (reviewId:string,url:string) => void) {
  const canUseScan = elements.canUseScan;
  const file = join(root, "discovery-url-groups.json");
  const live = new Map<string, { groupId: string; report: Report; reviewId?: string; savedCount: number }>();
  const liveKey = (groupId: string, address: string, reviewId?: string, observationKey?: string) =>
    reviewId ? reviewId + "|" + groupId + "|" + address : observationKey;
  function currentReport(groupId: string, page: z.infer<typeof storedPage>, reviewId?: string) {
    const key = liveKey(groupId, page.url, reviewId, page.observation?.key);
    const current = key && live.get(key);
    if (current && current.report.scanId && canUseScan(page.url, current.report.scanId, reviewId)) return current;
  }
  const draftInput = z.object({url, reviewId: id, capturePreview: z.boolean().optional()}).strict();
  const draftReports = new Map<string, {id: string; report: Report}>();
  function observationFor(report: Report, savedCount: number) {
    return observation.parse({key:randomUUID(), status:report.status, observedAt:report.observedAt,
      requestedPageMatched:report.requestedPageMatched, elements:report.elements, savedCount,
      limitations:report.limitations.slice(0,30), suggestedPages:report.suggestedPages});
  }
  type ScanRequest = z.infer<typeof pageScan>;
  type Job = { state: "Queued" | "Scanning" | "Failed"; error?: string };
  const jobKey = (groupId: string, url: string) => groupId + "|" + url;
  const jobs = new Map<string, Job>();
  let scanTail: Promise<unknown> = Promise.resolve();
  // Browser visits are serialized separately from short catalogue transactions.
  let writeTail: Promise<unknown> = Promise.resolve();
  function transaction<T>(fn: () => Promise<T>) {
    const result = writeTail.then(fn);
    writeTail = result.catch(() => {});
    return result;
  }
  let writing = false;
  let scanning = false;
  const invalid = (message: string) => new DiscoveryElementStoreError(400, message);
  const conflict = () => new DiscoveryElementStoreError(409, "Suite pages changed or a scan is running. Refresh the suite and try again.");

  async function read(): Promise<GroupCatalog> {
    try {
      const info = await lstat(file);
      if (!info.isFile()) throw Error();
      if (info.size > groupCatalogueByteLimit) throw new DiscoveryElementStoreError(500, "The saved page catalogue exceeds its 8 MiB storage limit. The file was left in place.");
      return catalog.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if (error instanceof DiscoveryElementStoreError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, revision: 0, groups: [] };
      throw new DiscoveryElementStoreError(500, "Suite pages could not be read. The stored file was left in place.");
    }
  }

  async function write(value: GroupCatalog) {
    const data = JSON.stringify(catalog.parse(value)) + "\n";
    if (Buffer.byteLength(data) > groupCatalogueByteLimit) throw new DiscoveryElementStoreError(409, "This change exceeds the page catalogue’s 8 MiB storage limit.");
    await replaceDiscoveryJSON(file, data);
  }

  function listing(value: GroupCatalog, reviewId?: string) {
    return { revision: value.revision, groups: value.groups.map(group => ({
      id: group.id, name: group.name, initialSuiteId: group.initialSuiteId, initialSuiteName:group.initialSuiteName, pages: group.pages.map(({ url, label, startingPage, observation }) => {
        const current = currentReport(group.id, { url, label, observation }, reviewId);
        const displayed = current?.report ?? observation;
        const job = jobs.get(jobKey(group.id, url));
        const suggestions = observation?.suggestedPages?.filter(candidate => !group.pages.some(member => member.url === candidate.url));
        return { url, label, startingPage, ...(job && {scanState:job.state, scanError:job.error}),
          ...(suggestions && {suggestedPages:suggestions}),
          ...(observation && (!observation.requestedPageMatched || ["unavailable","blocked"].includes(observation.status)) && {scanError:observation.limitations[0] ?? "The requested page was not observed."}),
          ...(displayed && { status: displayed.status, matched: displayed.requestedPageMatched, observedAt: displayed.observedAt,
          foundCount: displayed.elements.length, savedCount: current?.savedCount ?? observation?.savedCount ?? 0, canSave: !!current }) };
      }),
    })) };
  }

  function findPage(state: GroupCatalog, input: z.infer<typeof pageSelection>) {
    const page = state.groups.find(group => group.id === input.groupId)?.pages.find(page => page.url === input.url);
    if (!page) throw invalid("Choose a page from this suite.");
    return page;
  }

  async function change(input: unknown, operation: "save" | "remove") {
    if (writing) throw conflict();
    writing = true;
    try {
      const state = await read();
      const parsed = (operation === "save" ? edits : removal).safeParse(input);
      if (!parsed.success) throw invalid("Enter a name and distinct HTTP or HTTPS page URLs.");
      if (state.revision !== parsed.data.expectedRevision) throw conflict();
      const wanted = parsed.data.groupId;
      const previous = state.groups.find(group => group.id === wanted);
      if (wanted && !previous) throw conflict();
      let savedGroupId: string | undefined;
      let adopted: { report: Report; reviewId: string; savedCount: number } | undefined;
      if ("pages" in parsed.data) {
        const { name, pages } = parsed.data;
        if (mixedOrigins(pages)) {
          if (!parsed.data.newSuiteName && !parsed.data.initialSuiteId && !parsed.data.expectedSuiteId)
            throw invalid("Choose the destination suite before adding pages from multiple websites.");
          state.schemaVersion = 2;
        }
        if (previous?.pages.some(old => !pages.some(p => p.url === old.url)))
          throw conflict();
        const existingNames = new Set(state.groups.filter(g => g !== previous).map(g => groupNameKey(g.name,g.pages[0].url)));
        let groupName = name;
        for (let n = 2; existingNames.has(groupNameKey(groupName,pages[0].url)); n++) {
          if (previous || (!parsed.data.newSuiteName && !parsed.data.initialSuiteId))
            throw invalid("A page source with that name already exists on this website.");
          const suffix = " (" + n + ")";
          groupName = name.slice(0,120-suffix.length) + suffix;
        }
        savedGroupId = wanted ?? randomUUID();
        const next = { id:savedGroupId, name:groupName, initialSuiteId:previous?.initialSuiteId ?? parsed.data.initialSuiteId,
          initialSuiteName:previous?.initialSuiteName ?? parsed.data.newSuiteName, pages: pages.map(page => ({
          ...page, observation: previous?.pages.find(prior => prior.url === page.url)?.observation,
        })) };
        if (parsed.data.draftScanId) {
          const { reviewId, draftScanId } = parsed.data;
          const draft = reviewId ? draftReports.get(reviewId) : undefined;
          const report = draft?.report;
          const first = next.pages[0];
          if (previous || !reviewId || !report || draft?.id !== draftScanId || report.url !== first.url ||
              (report.scanId && !canUseScan(first.url, report.scanId, reviewId))) throw invalid("The first page scan expired. Scan Page 1 again.");
          const savedCount = (await elements.recall({url:first.url})).elements.length;
          first.observation = observationFor(report, savedCount);
          adopted = { report, reviewId, savedCount };
        }
        if (previous) state.groups[state.groups.indexOf(previous)] = next;
        else state.groups.push(next);
      } else state.groups = state.groups.filter(group => group !== previous);
      state.revision++;
      if (publishMembership) await publishMembership(state, "designate" in parsed.data && parsed.data.designate ? savedGroupId : undefined);
      else await write(state);
      if (adopted && savedGroupId) {
        draftReports.delete(adopted.reviewId);
        if (adopted.report.scanId) live.set(liveKey(savedGroupId, adopted.report.url!, adopted.reviewId)!, {groupId:savedGroupId, ...adopted});
      }
      if (previous) {
        const retained = new Set(state.groups.find(item => item.id === previous.id)?.pages.map(page => page.url));
        for (const old of previous.pages) if (!retained.has(old.url)) jobs.delete(jobKey(previous.id, old.url));
        for (const [key, { groupId, report, reviewId }] of live) {
          if (groupId !== previous.id || !report.url || retained.has(report.url)) continue;
          live.delete(key);
          if (reviewId && report.scanId && canUseScan(report.url, report.scanId, reviewId)) {
            elements.forgetReviewPage(reviewId, report.url);
          }
        }
      }
      if ("pages" in parsed.data && parsed.data.firstPageScan && !adopted && !previous && parsed.data.pages.length === 1) {
        const created = state.groups.at(-1)!;
        enqueue({ groupId:created.id, expectedSuiteId:created.initialSuiteId, url:created.pages[0].url, reviewId:parsed.data.reviewId, capturePreview:parsed.data.capturePreview });
      }
      return {...listing(state, parsed.data.reviewId), savedGroupId};
    } finally { writing = false; }
  }

  async function page(input: unknown) {
    const parsed = pageSelection.safeParse(input);
    if (!parsed.success) throw invalid("Choose a page from this suite.");
    const { groupId, reviewId } = parsed.data;
    const page = findPage(await read(), parsed.data);
    const report = currentReport(groupId, page, reviewId)?.report;
    if (report) return { report };
    const current = page.observation;
    if (!current) return { report: null };
    if (current.status === "observed" || current.status === "partial")
      return { report: { ...current, saveUnavailable: current.elements.length
        ? "This observation is read-only. Rescan this page to save newly reviewed controls." : undefined } };
    return { report: current };
  }

  async function sharedProposals(state: GroupCatalog, source: z.infer<typeof pageSelection>) {
    const sourcePage = findPage(state, source);
    const selectedGroup = state.groups.find(group => group.id === source.groupId)!;
    const saved = await elements.recall({ url: source.url });
    const usable = (candidate: z.infer<typeof displayElement>) => !!candidate.sharedIdentity &&
      !!candidate.identityFingerprint && candidate.visible && !candidate.disabled && !candidate.description?.ambiguous;
    const sourceReport = currentReport(source.groupId, sourcePage, source.reviewId)?.report;
    const sourceCandidates = (sourceReport ?? (!source.reviewId ? sourcePage.observation : undefined))?.elements.filter(usable) ?? [];
    const targets = await Promise.all(selectedGroup.pages.filter(page => page.url !== source.url && new URL(page.url).origin === new URL(source.url).origin).map(async page => {
      const current = currentReport(source.groupId, page, source.reviewId)?.report;
      if (!current?.scanId) return [];
      const destination = await elements.recall({ url: page.url });
      return saved.elements.flatMap(element => {
        if (element.sharedFrom || !element.identityFingerprint) return [];
        const matchingSource = sourceCandidates.filter(candidate => candidate.type === element.type &&
          candidate.locator.selector === element.locator.selector && candidate.identityFingerprint === element.identityFingerprint);
        if (matchingSource.length !== 1) return [];
        const matches = current.elements.filter(candidate => usable(candidate) &&
          candidate.sharedIdentity === matchingSource[0].sharedIdentity && candidate.type === element.type);
        if (matches.length !== 1 || destination.elements.some(saved => saved.locator.selector === matches[0].locator.selector ||
            saved.identityFingerprint === matches[0].identityFingerprint || saved.name.toLowerCase() === element.name.toLowerCase())) return [];
        const [match] = matches;
        return [{ url: page.url, name: element.name, type: element.type, sourceId: element.id, observedId: match.id,
          caption: match.description?.text, expectedRevision: destination.revision, scanId: current.scanId }];
      });
    }));
    return { revision: state.revision, sourceRevision: saved.revision, proposals: targets.flat().slice(0, maxSharedProposals) };
  }

  function enqueue(request: ScanRequest) {
    const job = jobs.get(jobKey(request.groupId, request.url));
    if (!job || job.state === "Failed") void startJob(request).catch(() => {});
  }

  function startJob(request: ScanRequest, disconnected?: () => boolean) {
    const { groupId, url, reviewId } = request;
    const key = jobKey(groupId, url);
    const job: Job = {state:"Queued"};
    jobs.set(key, job);
    function checkJob() {
      if (jobs.get(key) !== job) throw conflict();
      if (disconnected?.() || (reviewId !== undefined && !elements.hasReview(reviewId)))
        throw new DiscoveryElementStoreError(409, "The scan was interrupted or its review closed. Scan again.");
    }
    const result = scanTail.then(async () => {
      scanning = true;
      job.state = "Scanning";
      try {
        // A waiting job can lose its owner before its turn. Never hold the lock during a visit.
        await withSuiteContext(request, async () => checkJob());
        const pending = await scanPage(url, reviewId, request.capturePreview);
        const savedCount = await elements.recall({url}).then(data => data.elements.length).catch(() => 0);
        return await withSuiteContext(request, () => transaction(async () => {
          const state = await read();
          checkJob();
          const page = findPage(state, request);
          if (page.observation && observed(page.observation) && !observed(pending.report))
            throw new DiscoveryElementStoreError(409, "Rescan failed. The previous observation was kept. " +
              (pending.report.limitations[0] ?? "The requested page was not observed."));
          const prior = page.observation?.key;
          page.observation = observationFor(pending.report, savedCount);
          await write(state);
          const report = await pending.publish();
          if (prior) live.delete(prior);
          for (const [id, entry] of live)
            if (!entry.report.url || !entry.report.scanId || !canUseScan(entry.report.url, entry.report.scanId, entry.reviewId)) live.delete(id);
          const scanKey = liveKey(groupId, url, reviewId, page.observation.key);
          if (scanKey && report.scanId) live.set(scanKey,{groupId,report,reviewId,savedCount});
          jobs.delete(key);
          return {report, catalogue:listing(state,reviewId)};
        }));
      } catch (error) {
        job.state = "Failed";
        job.error = error instanceof Error ? error.message : "Could not scan this page.";
        throw error;
      } finally { scanning = false; }
    });
    scanTail = result.catch(() => {});
    return result;
  }

  return {
    readCatalogue: read,
    retirePages(groupId:string, addresses:string[]) {
      for (const url of addresses) jobs.delete(jobKey(groupId,url));
      for (const [key, entry] of live) {
        const {report,reviewId} = entry;
        if (entry.groupId !== groupId || !report.url || !addresses.includes(report.url)) continue;
        live.delete(key);
        if (report.scanId && canUseScan(report.url,report.scanId,reviewId)) {
          elements.forgetScan(report.scanId);
          if (reviewId) forgetPreview?.(reviewId,report.url);
        }
      }
    },
    releaseDraft(reviewId: string) { draftReports.delete(reviewId); },
    async scanDraft(input: unknown) {
      const parsed = draftInput.safeParse(input);
      if (!parsed.success || !elements.hasReview(parsed.data.reviewId)) throw invalid("Choose a valid first page and open review.");
      const {url, reviewId, capturePreview} = parsed.data;
      const pending = await scanPage(url, reviewId, capturePreview);
      if (!elements.hasReview(reviewId) || !observed(pending.report))
        throw invalid(pending.report.limitations[0] || "The first page could not be scanned.");
      const report = await pending.publish();
      if (!elements.hasReview(reviewId) || (report.elements.length && (!report.scanId || !canUseScan(url, report.scanId, reviewId))))
        throw invalid(report.saveUnavailable || report.limitations[0] || "The first page could not be scanned.");
      const draftScanId = randomUUID();
      draftReports.set(reviewId, {id:draftScanId, report:{...report,url}});
      return { draftScanId, suggestedPages:report.suggestedPages ?? [] };
    },
    async proposeShared(input: unknown) {
      const parsed = pageSelection.safeParse(input);
      if (!parsed.success) throw invalid("Choose a source page in this suite.");
      const { proposals, ...state } = await sharedProposals(await read(), parsed.data);
      return { ...state, proposals: proposals.map(({ scanId, ...proposal }) => proposal) };
    },

    async saveShared(input: unknown) {
      const parsed = shareInput.safeParse(input);
      if (!parsed.success) throw invalid("Select and confirm the proposed bindings to save.");
      if (scanning || writing) throw conflict();
      writing = true;
      try {
        const selection = parsed.data;
        return await elements.withPageWrite(selection.url, async () => {
          const state = await read();
          const current = await sharedProposals(state, selection);
          const keys = new Set(selection.selected.map(item => item.url + "|" + item.observedId));
          if (current.revision !== selection.expectedRevision || current.sourceRevision !== selection.sourceRevision ||
              keys.size !== selection.selected.length) throw conflict();
          const confirmed = selection.selected.map(item => current.proposals.find(proposal => proposal.url === item.url &&
            proposal.sourceId === item.sourceId && proposal.observedId === item.observedId && proposal.expectedRevision === item.expectedRevision));
          if (confirmed.some(item => !item)) throw conflict();
          const byPage = new Map<string, NonNullable<typeof confirmed[number]>[]>();
          for (const proposal of confirmed) {
            const list = byPage.get(proposal!.url) ?? [];
            list.push(proposal!);
            byPage.set(proposal!.url, list);
          }
          const outcomes = [];
          for (const [url, items] of byPage) {
            try {
              const saved = await elements.save({ url, scanId: items[0].scanId, expectedRevision: items[0].expectedRevision,
                confirmNew: true, selected: items.map(item => ({ id: item.observedId, name: item.name })) }, undefined,
                new Map(items.map(item => [item.observedId, { groupId: selection.groupId, sourceUrl: selection.url, elementId: item.sourceId, sourceRevision: selection.sourceRevision }])));
              outcomes.push({ url, saved: items.length, totalSaved: saved.elements.length });
            } catch (error) {
              outcomes.push({ url, saved: 0, error: error instanceof DiscoveryElementStoreError ? error.message : "Could not save these bindings." });
            }
          }
          return { outcomes };
        });
      } finally { writing = false; }
    },

    list: async (input?: unknown) => {
      const parsed = reviewScope.strict().safeParse(input ?? {});
      if (!parsed.success) throw invalid("Choose a valid Elements review.");
      return listing(await read(), parsed.data.reviewId);
    },
    save: (input: unknown) => transaction(() => change(input, "save")),
    remove: (input: unknown) => transaction(() => change(input, "remove")),
    page,
    async queue(input: unknown) {
      const parsed = pageScan.safeParse(input);
      if (!parsed.success) throw invalid("Choose a page from this suite.");
      const request = parsed.data;
      const state = await read();
      findPage(state, request);
      enqueue(request);
      return listing(state, request.reviewId);
    },
    async scan(input: unknown, disconnected?: () => boolean) {
      const parsed = pageScan.safeParse(input);
      if (!parsed.success) throw invalid("Choose a page from this suite.");
      findPage(await read(), parsed.data);
      const key = jobKey(parsed.data.groupId, parsed.data.url);
      if (jobs.has(key) && jobs.get(key)?.state !== "Failed") throw conflict();
      return startJob(parsed.data, disconnected);
    },
  };
}
