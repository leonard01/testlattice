import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { PreviewAvailability } from "./discovery-element-previews.js";
import { discoveryElementActions, discoveryLimits, type scanPageElements } from "./application-discovery.js";
import { canonicalDiscoveryPageURL, DiscoveryElementStoreError, type createDiscoveryElementStore } from "./discovery-element-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";

import { selectOptionsSchema } from "./discovery-select-options.js";

const groupLimit = 12;
const pageLimit = discoveryLimits.pages;
const fileLimit = 8 * 1024 * 1024;
const revision = z.number().int().nonnegative().safe();
const id = z.string().uuid();
const label = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const url = z.string().max(discoveryLimits.urlChars).refine(value => canonicalDiscoveryPageURL(value) === value);
const pageInput = z.object({ url, label: label.optional() }).strict();
const groupPages = z.array(pageInput).min(1).max(pageLimit).refine(pages =>
  new Set(pages.map(page => page.url)).size === pages.length &&
  pages.every(page => new URL(page.url).origin === new URL(pages[0].url).origin));
const reviewScope = z.object({ reviewId: id.optional() });
const edits = reviewScope.extend({ groupId: id.optional(), expectedRevision: revision, name: label, pages: groupPages }).strict();
const removal = reviewScope.extend({ groupId: id, expectedRevision: revision, confirmed: z.literal(true) }).strict();
const pageSelection = reviewScope.extend({ groupId: id, url }).strict();
const pageScan = pageSelection.extend({ capturePreview: z.boolean().optional() });
const maxSharedProposals = 20;
const shareInput = pageSelection.extend({ expectedRevision: revision, sourceRevision: revision, confirmed: z.literal(true),
  selected: z.array(z.object({ url, sourceId: id, observedId: id, expectedRevision: revision }).strict()).min(1).max(maxSharedProposals),
}).strict();
const displayElement = z.object({
  id, name: label, type: z.enum(Object.keys(discoveryElementActions) as [keyof typeof discoveryElementActions]),
  visible: z.boolean(), disabled: z.boolean(), readOnly: z.boolean(),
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
}).strict();
const storedPage = pageInput.extend({ observation: observation.optional() });
const group = z.object({ id, name: label, pages: z.array(storedPage).min(1).max(pageLimit) }).strict()
  .refine(value => groupPages.safeParse(value.pages.map(({ url, label }) => ({ url, label }))).success);
const catalog = z.object({ schemaVersion: z.literal(1), revision, groups: z.array(group).max(groupLimit) }).strict()
  .refine(value => new Set(value.groups.map(group => group.id)).size === value.groups.length);
type GroupCatalog = z.infer<typeof catalog>;
type Report = Awaited<ReturnType<typeof scanPageElements>> & { scanId?: string; url?: string; saveUnavailable?: string; historyWarning?: string;
  preview?: { id: string; elementIds: string[] }; previewStatus?: PreviewAvailability };

export function createDiscoveryUrlGroups(root: string, scanPage: (url: string, reviewId?: string, capturePreview?: boolean) => Promise<Report>,
  elements: ReturnType<typeof createDiscoveryElementStore>) {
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
  let writing = false;
  let scanning = false;
  const invalid = (message: string) => new DiscoveryElementStoreError(400, message);
  const conflict = () => new DiscoveryElementStoreError(409, "URL groups changed or a group scan is running. Refresh the groups and try again.");

  async function read(): Promise<GroupCatalog> {
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > fileLimit) throw Error();
      return catalog.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, revision: 0, groups: [] };
      throw new DiscoveryElementStoreError(500, "URL groups could not be read. The stored file was left in place.");
    }
  }

  async function write(value: GroupCatalog) {
    const data = JSON.stringify(catalog.parse(value)) + "\n";
    if (Buffer.byteLength(data) > fileLimit) throw conflict();
    await replaceDiscoveryJSON(file, data);
  }

  function listing(value: GroupCatalog, reviewId?: string) {
    return { revision: value.revision, groups: value.groups.map(group => ({
      id: group.id, name: group.name, pages: group.pages.map(({ url, label, observation }) => {
        const current = currentReport(group.id, { url, label, observation }, reviewId);
        const displayed = current?.report ?? observation;
        return { url, label, ...(displayed && { status: displayed.status, observedAt: displayed.observedAt,
          foundCount: displayed.elements.length, savedCount: current?.savedCount ?? observation?.savedCount ?? 0, canSave: !!current }) };
      }),
    })) };
  }

  function findPage(state: GroupCatalog, input: z.infer<typeof pageSelection>) {
    const page = state.groups.find(group => group.id === input.groupId)?.pages.find(page => page.url === input.url);
    if (!page) throw invalid("Choose a page from this URL group.");
    return page;
  }

  async function change(input: unknown, operation: "save" | "remove") {
    if (scanning || writing) throw conflict();
    writing = true;
    try {
      const state = await read();
      const parsed = (operation === "save" ? edits : removal).safeParse(input);
      if (!parsed.success) throw invalid("Enter a name and up to five distinct HTTP or HTTPS page URLs on one origin.");
      if (state.revision !== parsed.data.expectedRevision) throw conflict();
      const wanted = parsed.data.groupId;
      const previous = state.groups.find(group => group.id === wanted);
      if (wanted && !previous) throw conflict();
      if ("pages" in parsed.data) {
        const { name, pages } = parsed.data;
        if ((!previous && state.groups.length >= groupLimit) ||
            state.groups.some(group => group !== previous && group.name.toLowerCase() === name.toLowerCase()))
          throw invalid("Choose a distinct group name and keep no more than 12 URL groups.");
        const next = { id: wanted ?? randomUUID(), name, pages: pages.map(page => ({
          ...page, observation: previous?.pages.find(prior => prior.url === page.url)?.observation,
        })) };
        if (previous) state.groups[state.groups.indexOf(previous)] = next;
        else state.groups.push(next);
      } else state.groups = state.groups.filter(group => group !== previous);
      state.revision++;
      await write(state);
      if (previous) {
        const retained = new Set(state.groups.find(item => item.id === previous.id)?.pages.map(page => page.url));
        for (const [key, { groupId, report, reviewId }] of live) {
          if (groupId !== previous.id || !report.url || retained.has(report.url)) continue;
          live.delete(key);
          if (reviewId && report.scanId && canUseScan(report.url, report.scanId, reviewId)) {
            elements.forgetReviewPage(reviewId, report.url);
          }
        }
      }
      return listing(state, parsed.data.reviewId);
    } finally { writing = false; }
  }

  async function page(input: unknown) {
    const parsed = pageSelection.safeParse(input);
    if (!parsed.success) throw invalid("Choose a page from this URL group.");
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
    const targets = await Promise.all(selectedGroup.pages.filter(page => page.url !== source.url).map(async page => {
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

  return {
    async proposeShared(input: unknown) {
      const parsed = pageSelection.safeParse(input);
      if (!parsed.success) throw invalid("Choose a source page from this URL group.");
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
                new Map(items.map(item => [item.observedId, { groupId: selection.groupId, sourceUrl: selection.url, elementId: item.sourceId }])));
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
    save: (input: unknown) => change(input, "save"),
    remove: (input: unknown) => change(input, "remove"),
    page,
    async scan(input: unknown) {
      const parsed = pageScan.safeParse(input);
      if (!parsed.success) throw invalid("Choose a page from this URL group.");
      if (scanning || writing) throw conflict();
      scanning = true;
      try {
        const state = await read();
        const page = findPage(state, parsed.data);
        const { groupId, reviewId } = parsed.data;
        const result = await scanPage(page.url, reviewId, parsed.data.capturePreview);
        const lastKey = page.observation?.key;
        const stored = observation.parse({ key: randomUUID(), status: result.status, observedAt: result.observedAt,
          requestedPageMatched: result.requestedPageMatched, elements: result.elements,
          limitations: result.limitations.slice(0, 30), savedCount: await elements.recall({ url: page.url }).then(result => result.elements.length).catch(() => 0) });
        page.observation = stored;
        await write(state);
        if (lastKey) live.delete(lastKey);
        for (const [key, { report, reviewId }] of live)
          if (!report.url || !report.scanId || !canUseScan(report.url, report.scanId, reviewId)) live.delete(key);
        const key = liveKey(groupId, page.url, reviewId, stored.key);
        if (key && result.scanId) live.set(key, { groupId, report: result, reviewId, savedCount: stored.savedCount });
        return { report: result, catalogue: listing(state, reviewId) };
      } finally { scanning = false; }
    },
  };
}
