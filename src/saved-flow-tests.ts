import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { link, lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DiscoveryElementStoreError } from "./discovery-element-store.js";
import { manualTextTargetName, mapManualFlow } from "./manual-discovery-flow-verification.js";
import { resolvedManualFlowSchema, type createManualDiscoveryFlowStore } from "./manual-discovery-flow-store.js";
import { SAVED_NAME } from "./site-storage.js";
import { requireExternalBoundaries, journeyPages, journeySnapshot, validJourneySnapshot, type createTwoPageDiscovery } from "./two-page-discovery.js";

const mode = "saved-flow-test";
const testName = z.string().trim().min(1).max(200).refine(name => !/[\u0000-\u001f\u007f]/u.test(name));
const revision = z.number().int().nonnegative().safe();
const draftInput = z.object({
  url: z.string(), id: z.string().uuid(), expectedRevision: revision.min(1), expectedElementRevision: revision, testName,
  expectedJourneyRevision: revision.optional(),
}).strict();
const approveInput = z.object({
  draftId: z.string().uuid(), testName, approvedStepIds: z.array(z.string()).min(2).max(51),
}).strict();
const hasUnknownText = (steps: { step: { action: string; value?: string } }[]) =>
  steps.some(({ step }) => step.action === "find-text" && !step.value);
const payloadSchema = z.object({
  fileId: z.string().regex(SAVED_NAME), testId: z.string().uuid(), title: testName, flow: resolvedManualFlowSchema,
  journey: journeySnapshot.optional(),
}).strict().refine(({ flow, journey }) => !hasUnknownText(flow.steps) && (!journey || validJourneySnapshot(flow, journeyPages(journey))));
const envelope = z.object({
  kind: z.literal(mode), schemaVersion: z.literal(1), payload: z.unknown(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export { payloadSchema as portableFlowTestSchema };
type Payload = z.infer<typeof payloadSchema>;
type SuiteChoice = {id:string; expectedRevision:number};
type DraftSnapshot = Pick<Payload, "flow" | "journey">;
const draftLifetime = 30 * 60_000;
const maxPending = 50;

export function isSavedFlowTest(value: unknown): boolean {
  return !!value && typeof value === "object" && "kind" in value && value.kind === mode;
}

export function savedFlowTestView({ title, testId, flow, journey }: Omit<Payload, "fileId">) {
  const continuation = journeyPages(journey);
  const destination = continuation.at(-1);
  const { definition } = mapManualFlow(flow, { id: testId, title, version: 1 }, continuation);
  const pages = [flow, ...continuation];
  const steps = pages.flatMap((page, pageIndex) => page.steps.map((item, index) => ({
    item, pageUrl: page.url, destinationUrl: index === page.steps.length - 1 ? pages[pageIndex + 1]?.url : undefined,
  })));
  return {
    definition,
    flowSource: {
      id: flow.flowId, name: flow.title, revision: flow.flowRevision, elementRevision: flow.elementRevision,
      ...(destination && { entryUrl: flow.url, destinationUrl: destination.url, destinationElementRevision: destination.elementRevision }),
      steps: steps.map(({ item, pageUrl, destinationUrl }, index) => ({
        ...(item.componentPath && {componentPath:item.componentPath}),
        ...(destination && { pageUrl }),
        ...(destinationUrl && { destinationUrl }),
        ...("element" in item
        ? { id: item.step.id, elementId: item.element.id, element: item.element.name, action: item.actionLabel,
          ...(item.element.positionTarget && { positionTarget: item.element.positionTarget }),
          ...(item.step.timeoutMs !== undefined && { timeoutMs: item.step.timeoutMs }),
          ...(index + 1 < steps.length && item.step.waitForNextMs !== undefined && { waitForNextMs: item.step.waitForNextMs }) }
        : { id: item.step.id, element: manualTextTargetName(item.step), action: item.actionLabel,
          ...(item.step.action === "find-text" && item.step.region && { region: item.step.region }),
          ...(item.step.action === "assert-new-text" && { afterStepId: item.step.afterStepId }) }),
      })),
    },
  };
}

export function createSavedFlowTests(root: string, flows: ReturnType<typeof createManualDiscoveryFlowStore>,
  journeys?: ReturnType<typeof createTwoPageDiscovery>) {
  const keyPath = join(root, ".saved-flow-test.key");
  const drafts = new Map<string, { suiteChoice?:SuiteChoice; snapshot: DraftSnapshot; refresh: () => Promise<DraftSnapshot>; expires: number }>();

  async function readKey(): Promise<Buffer> {
    const stat = await lstat(keyPath);
    if (!stat.isFile() || stat.size !== 32) throw Error("Invalid saved-flow test integrity key");
    const key = await readFile(keyPath);
    if (key.length !== 32) throw Error("Invalid saved-flow test integrity key");
    return key;
  }

  async function signingKey() {
    try { return await readKey(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await mkdir(root, { recursive: true });
    const temporary = join(root, ".saved-flow-key-" + randomUUID());
    try {
      await writeFile(temporary, randomBytes(32), { mode: 0o600, flag: "wx" });
      // Publish a complete key without replacing a concurrent process's key.
      try { await link(temporary, keyPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      return await readKey();
    } finally { await unlink(temporary).catch(() => {}); }
  }

  const signature = (payload: unknown, key: Buffer) => createHmac("sha256", key)
    .update("saved-flow-test/v1\0").update(JSON.stringify(payload ?? null)).digest();

  function stage(title: string, snapshot: DraftSnapshot, refresh: () => Promise<DraftSnapshot>, suiteChoice?:SuiteChoice) {
    requireExternalBoundaries([snapshot.flow,...journeyPages(snapshot.journey)]);
    const id = randomUUID();
    const now = Date.now();
    for (const [key, draft] of drafts) if (draft.expires <= now) drafts.delete(key);
    if (drafts.size >= maxPending) drafts.delete(drafts.keys().next().value!);
    drafts.set(id, { snapshot, refresh, suiteChoice, expires: now + draftLifetime });
    return { draftId: id, ...(suiteChoice && {suiteChoice}), ...savedFlowTestView({ title, testId: id, ...snapshot }) };
  }

  // Inspection uses the same pinned resolution as a draft without creating
  // an approval token or evicting anyone's pending review.
  async function readSelection(input: unknown) {
    const parsed = draftInput.safeParse(input);
    if (!parsed.success) throw new DiscoveryElementStoreError(400, "Enter a test name and load and select one saved flow for this page.");
    const { testName: title, expectedJourneyRevision, ...selection } = parsed.data;
    const resolve = async (expected = expectedJourneyRevision): Promise<{
      snapshot: DraftSnapshot; journeyRevision: number; observationWindows?: (number | undefined)[];
    }> => {
      const flow = await flows.prepareVerification(selection);
      const saved = await journeys?.recallDraft({ url: flow.url, id: flow.flowId });
      const journeyRevision = saved?.revision ?? 0;
      if (expected !== undefined && journeyRevision !== expected)
        throw new DiscoveryElementStoreError(409, "The saved Switch page configuration changed. Refresh saved flows and select the flow again.");
      const journey = saved?.draft;
      if (journeys && journey && !journey.suspended) {
        if (journey.needsReview || journey.entry.expectedRevision !== flow.flowRevision ||
            journey.entry.expectedElementRevision !== flow.elementRevision)
          throw new DiscoveryElementStoreError(409, "Open the flow in Discovery, review the Switch page destination, then save the flow before generating a test.");
        const { entry, destination, destinationRevision, draftId, title: flowTitle, steps, preceding } = journey;
        const resolved = await journeys.resolve({ entry, destination, destinationRevision, draftId, title: flowTitle, steps, preceding });
        return { snapshot: { flow: resolved.flow, journey: { schemaVersion: 2, pages: resolved.continuation } },
          journeyRevision, observationWindows: [...(preceding ?? []), journey].map(page => page.windowMs) };
      }
      if (hasUnknownText(flow.steps)) throw new DiscoveryElementStoreError(400, "Enter expected text in every Find text step before creating a test.");
      if (flow.steps.some(item => "element" in item && !item.element.identityFingerprint && !item.element.positionTarget))
        throw new DiscoveryElementStoreError(409, "A saved control has no verified identity. Review a new target in Elements, reselect it in the flow, and generate the test again.");
      return { snapshot: { flow }, journeyRevision };
    };
    const { snapshot, journeyRevision, observationWindows } = await resolve();
    return { title, snapshot, journeyRevision, observationWindows, refresh: async () => (await resolve(journeyRevision)).snapshot };
  }

  return {
    // Independent domain from signed saved-flow envelopes. Verification never
    // generates a replacement key when the original workspace is unavailable.
    async sealVisual(purpose:"approval"|"destination"|"run", payload:unknown) {
      return signature(["visual/v1",purpose,payload],await signingKey()).toString("hex");
    },
    async verifyVisual(purpose:"approval"|"destination"|"run", payload:unknown, proof:string) {
      if (!/^[a-f0-9]{64}$/.test(proof)) return false;
      try { return timingSafeEqual(signature(["visual/v1",purpose,payload],await readKey()),Buffer.from(proof,"hex")); }
      catch { return false; }
    },
    async visualSource(input: unknown) {
      const { snapshot, observationWindows } = await readSelection(input);
      const pages = [snapshot.flow, ...journeyPages(snapshot.journey)];
      requireExternalBoundaries(pages);
      return { pages, observationWindows };
    },
    async inspect(input: unknown) {
      const { title, snapshot, observationWindows, journeyRevision } = await readSelection(input);
      requireExternalBoundaries([snapshot.flow, ...journeyPages(snapshot.journey)]);
      return { ...savedFlowTestView({ title, testId: snapshot.flow.flowId, ...snapshot }), observationWindows, journeyRevision };
    },
    async draftComposition(title: string, resolve: () => Promise<DraftSnapshot>, suiteChoice?:SuiteChoice) {
      const snapshot = await resolve();
      if (!testName.safeParse(title).success || hasUnknownText(snapshot.flow.steps) ||
          snapshot.flow.steps.some(item => "element" in item && !item.element.identityFingerprint && !item.element.positionTarget))
        throw new DiscoveryElementStoreError(400, "Review the test name, saved targets and expected text before approval.");
      return stage(title,snapshot,resolve,suiteChoice);
    },
    async choices(input: unknown) {
      const { url, revision, elementRevision, flows: available } = await flows.recall(input);
      const ordinary = available.filter(item => !("account" in item));
      const choices = await Promise.all(ordinary.map(async ({ id, name, steps }) => {
        try {
          const saved = await journeys?.recallDraft({ url, id });
          const journey = saved?.draft;
          const visits = journey && !journey.suspended ? [...(journey.preceding ?? []), journey] : [];
          return { id, name, journeyRevision: saved?.revision ?? 0,
            stepCount: visits.reduce((count, visit) => count + visit.steps.length, steps.length),
            pageCount: visits.length + 1, ...(visits.length && {destinationUrl: journey!.destination}) };
        } catch (error) {
          if (error instanceof DiscoveryElementStoreError && error.status === 500)
            return { id, name, journeyUnavailable: true };
          throw error;
        }
      }));
      return { url, revision, elementRevision, flows: choices,
        ...(ordinary.length !== available.length && { credentialFlowsExcluded: true }) };
    },
    async draft(input: unknown) {
      const { title, snapshot, refresh } = await readSelection(input);
      return stage(title, snapshot, refresh);
    },
    async draftJourney(input: unknown) {
      if (!journeys) throw new DiscoveryElementStoreError(400, "The two-page preview is unavailable.");
      const resolve = async () => {
        const { flow, continuation, title } = await journeys.resolve(input);
        return { title, snapshot: { flow, journey: { schemaVersion: 2 as const, pages: continuation } } };
      };
      const { title, snapshot } = await resolve();
      return stage(title, snapshot, async () => (await resolve()).snapshot);
    },
    async forVerification(id:string) {
      const draft=drafts.get(id);
      if (!draft || draft.expires<=Date.now() || JSON.stringify(await draft.refresh())!==JSON.stringify(draft.snapshot))
        throw new DiscoveryElementStoreError(409,"Refresh the saved-flow draft.");
      return [draft.snapshot.flow,...journeyPages(draft.snapshot.journey)];
    },
    async forApproval(input: unknown) {
      const parsed = approveInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Review and explicitly approve every step of the saved-flow draft.");
      const { draftId, testName: title, approvedStepIds } = parsed.data;
      const draft = drafts.get(draftId);
      if (!draft || draft.expires <= Date.now())
        throw new DiscoveryElementStoreError(409, "This saved-flow draft is no longer available. Generate a fresh draft.");
      const { flow, journey } = draft.snapshot;
      const expected = ["initial-navigation", ...[flow, ...journeyPages(journey)].flatMap(page => page.steps.map(({ step }) => step.id))];
      const approvals = new Set(approvedStepIds);
      if (approvals.size !== expected.length || approvedStepIds.length !== expected.length ||
          expected.some(id => !approvals.has(id)))
        throw new DiscoveryElementStoreError(400, "Review and explicitly approve every step of the saved-flow draft.");
      const changed = () => new DiscoveryElementStoreError(409, "The saved flow or its elements changed. Generate and review a fresh draft.");
      const fresh = await draft.refresh().catch(error => {
        if (error instanceof DiscoveryElementStoreError && error.status === 409) throw changed();
        throw error;
      });
      if (JSON.stringify(fresh) !== JSON.stringify(draft.snapshot)) throw changed();
      return { title, testId: draftId, ...draft.snapshot };
    },
    async seal(input: Payload) {
      const payload = payloadSchema.parse(input);
      return { kind: mode, schemaVersion: 1, payload, signature: signature(payload, await signingKey()).toString("hex") };
    },
    defaultSuite(draftId: string) { return drafts.get(draftId)?.suiteChoice; },
    forget(draftId: string) { drafts.delete(draftId); },
    async read(input: unknown, fileId: string) {
      try {
        const saved = envelope.parse(input);
        if (!timingSafeEqual(signature(saved.payload, await readKey()), Buffer.from(saved.signature, "hex"))) throw Error();
        const payload = payloadSchema.parse(saved.payload);
        if (payload.fileId !== fileId) throw Error();
        return payload;
      } catch { throw new Error("The saved-flow test could not be validated. Create a new test from a saved flow."); }
    },
  };
}
