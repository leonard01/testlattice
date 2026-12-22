import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { canonicalDiscoveryPageURL, DiscoveryElementStoreError, savedDiscoveryElementSchema, type createDiscoveryElementStore, type SavedDiscoveryElement } from "./discovery-element-store.js";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { withDiscoveryWorkspace } from "./discovery-flow-storage.js";
import type { DiscoveryCredentials } from "./discovery-credential-vault.js";
import { createManualDiscoveryCredentialStore } from "./manual-discovery-credentials.js";
import { discoveryPathSchema, type DiscoveryAccount } from "./discovery-flow.js";
import { savedTextRegion } from "./discovery-text-region.js";
import { isFlowNativeValueType, maxDiscoveryAuthoredSteps as maxSteps } from "./discovery-flow-control-policy.js";

const maxFlows = 100;
const maxStoreBytes = 3 * 1024 * 1024;
const uuid = z.string().uuid();
const name = z.string().min(1).max(120).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value));
const revision = z.number().int().nonnegative().safe();
const stepIdentity = z.object({ id: uuid, elementId: uuid });
const flowTiming = z.number().refine(value => [1000, 3000, 5000, 10_000, 15_000].includes(value)).optional();
const interactionIdentity = stepIdentity.extend({
  timeoutMs: flowTiming,
  waitForNextMs: flowTiming,
  targetSourceUrl: z.string().refine(url => canonicalDiscoveryPageURL(url) === url).optional(),
});
// A graphical dataset template receives its input from sealed rows at execution.
export const datasetFillTemplateSchema = interactionIdentity.extend({action: z.literal("fill"), value: z.literal("")}).strict();
const interactionValue = z.string().max(500).refine(value => !!value.trim());
const numberValue = z.string().max(500).regex(/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/)
  .refine(value => Number.isFinite(Number(value)));
const interactionStep = z.discriminatedUnion("action", [
  interactionIdentity.extend({ action: z.enum(["fill", "select-option"]), value: interactionValue }).strict(),
  interactionIdentity.extend({ action: z.enum(["enter-number", "set-slider"]), value: numberValue }).strict(),
  interactionIdentity.extend({ action: z.literal("set-date"), value: z.string().date() }).strict(),
  interactionIdentity.extend({ action: z.literal("set-time"), value: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }).strict(),
  interactionIdentity.extend({ action: z.literal("set-color"), value: z.string().regex(/^#[0-9a-f]{6}$/i) }).strict(),
  interactionIdentity.extend({ action: z.enum(["click", "clear", "check", "uncheck", "select-radio", "turn-on", "turn-off", "expand", "collapse", "attach-demo-file"]) }).strict(),
]);
const textCheckLabel = "Verify new visible text";
const textCheck = z.object({ id: uuid, action: z.literal("assert-new-text"), afterStepId: uuid, value: interactionValue }).strict();
const findTextLabel = "Find text";
const findText = z.object({
  id: uuid, action: z.literal("find-text"), value: z.string().trim().max(500),
  region: savedTextRegion.optional(), target: z.literal("heading").optional(),
}).strict().refine(step => !step.region || !step.target);
const step = z.union([interactionStep, textCheck, findText]);
export { step as authoredStepSchema, collection as manualCollectionSchema };
export type OrdinaryStep = z.infer<typeof step>;
function orderedSteps(steps: OrdinaryStep[]) {
  return new Set(steps.map(step => step.id)).size === steps.length && steps.every((step, index) =>
    step.action !== "assert-new-text" || (steps[index - 1]?.id === step.afterStepId && "elementId" in steps[index - 1]));
}
export const twoPageSteps = z.array(step).max(maxSteps).refine(orderedSteps);
const steps = twoPageSteps.refine(items => items.length > 0 && items.every(item => !("targetSourceUrl" in item) || !item.targetSourceUrl));
const account = z.object({ environmentId: uuid, accountId: uuid }).strict();
const login = z.object({
  submitPath: discoveryPathSchema, outcomePath: discoveryPathSchema,
  role: z.enum(["heading", "status"]), name,
}).strict();
const credentialStep = stepIdentity.extend({ action: z.enum(["username", "password", "submit"]) }).strict();
const credentialSteps = z.array(credentialStep).min(1).max(3).refine(items =>
  new Set(items.map(item => item.id)).size === items.length && new Set(items.map(item => item.action)).size === items.length);
const ordinaryFlow = z.object({ id: uuid, name, steps }).strict();
const credentialFlow = ordinaryFlow.extend({ steps: credentialSteps, account, login: login.optional() }).refine(value => {
  const actions = value.steps.map(item => item.action).join(",");
  return value.login ? actions === "username,password,submit" : /^(username(?:,password)?|password)$/.test(actions);
});
const flow = z.union([ordinaryFlow, credentialFlow]);
const collection = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]), url: z.string(), revision: revision.min(1), flows: z.array(flow).max(maxFlows),
}).strict().refine(({ flows }) => new Set(flows.map(item => item.id)).size === flows.length &&
  new Set(flows.map(item => item.name.toLowerCase())).size === flows.length)
  .refine(value => value.schemaVersion === 2 || value.flows.every(item => !("account" in item)));
const recallInput = z.object({ url: z.string() }).strict();
const writeInput = recallInput.extend({ expectedRevision: revision });
const saveInput = writeInput.extend({ id: uuid.optional(), name: z.string().trim().pipe(name), steps });
const saveCredentialInput = saveInput.extend({ steps: credentialSteps, account, login: login.optional() });
const removeInput = writeInput.extend({ id: uuid, confirmed: z.literal(true) });
const verifyInput = writeInput.extend({ id: uuid, expectedElementRevision: revision });
const refineInput = verifyInput.partial({ id: true }).extend({ stepId: uuid, steps });
const discoverInput = refineInput.extend({ confirmed: z.literal(true),
  windowMs: z.number().int().min(1000).max(15_000).multipleOf(1000).default(1000) });
const saveDiscoveredInput = z.object({ observation: refineInput, scanId: uuid, selected: z.unknown(), confirmNew: z.literal(true),
  reachedRevision: revision.optional() }).strict();
type WorkingPrefix = z.infer<typeof refineInput>;

function elementObservationKey(prefix: WorkingPrefix, url: string) {
  return createHash("sha256").update(JSON.stringify({ ...prefix, url })).digest("hex");
}
type Collection = z.infer<typeof collection>;
type Flow = z.infer<typeof flow>;
type Action = z.infer<typeof step>["action"] | z.infer<typeof credentialStep>["action"];
type ActionOption = { id: Action; label: string; needsValue: boolean };
const click: ActionOption[] = [{ id: "click", label: "Click", needsValue: false }];
const textEntry: ActionOption[] = [
  { id: "fill", label: "Enter text", needsValue: true }, { id: "clear", label: "Clear text", needsValue: false },
];
const checkbox: ActionOption[] = [
  { id: "check", label: "Check", needsValue: false }, { id: "uncheck", label: "Uncheck", needsValue: false },
];
const nativeFormActions: Partial<Record<SavedDiscoveryElement["type"], ActionOption[]>> = {
  dropdown: [{ id: "select-option", label: "Select option", needsValue: true }],
  radio: [{ id: "select-radio", label: "Select radio button", needsValue: false }],
  number: [{ id: "enter-number", label: "Enter number", needsValue: true }],
  slider: [{ id: "set-slider", label: "Set slider value", needsValue: true }],
  date: [{ id: "set-date", label: "Set date", needsValue: true }],
  time: [{ id: "set-time", label: "Set time", needsValue: true }],
  color: [{ id: "set-color", label: "Set colour", needsValue: true }],
  disclosure: [{ id: "expand", label: "Expand", needsValue: false }, { id: "collapse", label: "Collapse", needsValue: false }],
  switch: [{ id: "turn-on", label: "Turn on", needsValue: false }, { id: "turn-off", label: "Turn off", needsValue: false }],
  file: [{ id: "attach-demo-file", label: "Attach demo file", needsValue: false }],
};

function actionsFor(element: SavedDiscoveryElement): ActionOption[] {
  // Scan-time state is historical. An earlier authored step can enable or
  // unlock a control. The restricted runner still checks live eligibility
  // immediately before each action; never bypass the text-entry type guard.
  if (element.flowClickEligibility && element.flowClickEligibility !== "supported") return [];
  if (element.type === "button" || element.type === "link" || element.type === "option") return click;
  if (element.type === "checkbox") return checkbox;
  if (element.type === "textbox" && element.flowTextEntry && !element.credentialField) return textEntry;
  if (element.type === "file" && element.flowNativeFormControl !== true) return [];
  return element.flowNativeFormControl !== false ? nativeFormActions[element.type] ?? [] : [];
}

function fieldPurpose(element: SavedDiscoveryElement) {
  return element.credentialField ?? element.flowFieldEvidence;
}
function credentialActionsFor(element: SavedDiscoveryElement): ActionOption[] {
  if (element.type === "button") return [{ id: "submit", label: "Submit sign-in form", needsValue: false }];
  if (!element.flowFieldFingerprint) return [];
  const purpose = fieldPurpose(element);
  if (purpose === "username") return [{ id: purpose, label: "Enter username", needsValue: false }];
  if (purpose === "password") return [{ id: purpose, label: "Enter password", needsValue: false }];
  return [];
}

function legacyLinkNeedsReview(element: SavedDiscoveryElement) {
  return element.type === "link" && !element.flowClickEligibility && !element.linkDestinationFingerprint;
}

function availabilityNote(element: SavedDiscoveryElement) {
  if (legacyLinkNeedsReview(element)) return "Rescan and review this link to establish Click eligibility.";
  if (element.flowClickEligibility === "fragment") return "This link has no reviewed same-document Click. Rescan and review its eligibility in Elements.";
  if (element.flowClickEligibility === "navigation") return "Click requires a reviewed same-origin destination in the current tab.";
  if (element.flowClickEligibility === "identity") return "Click requires a unique reviewed target identity.";
  if (element.type === "file" && element.flowNativeFormControl !== true) return "Only the bundled fixture's single-file input supports demo attachment";
  if (element.flowNativeFormControl === false) return "Requires a supported native form control";
  if (!actionsFor(element).length) return element.type === "textbox"
    ? "Supported non-sensitive text entry not established"
    : "Interaction not supported yet";
  let stateNote;
  if (element.disabled) stateNote = "Disabled when scanned; must be enabled during execution";
  else if (element.readOnly && (element.type === "textbox" || element.type === "number" || isFlowNativeValueType(element.type)))
    stateNote = "Read-only when scanned; must be editable during execution";
  else if (!element.visible) stateNote = "Hidden when scanned; must be visible during execution";
  const identityNote = element.identityFingerprint || element.positionTarget ? undefined : "Review the target identity in Elements before execution";
  return [stateNote, identityNote].filter(Boolean).join(". ") || undefined;
}

const componentPath=z.array(z.string().max(160)).min(1).max(51).optional();
export const resolvedJourneyPageSchema = z.object({
  url: z.string().refine(url => canonicalDiscoveryPageURL(url) === url),
  flowId: uuid, title: name, flowRevision: revision.min(1), elementRevision: revision,
  steps: z.array(z.union([z.object({
    componentPath, step: interactionStep, element: savedDiscoveryElementSchema, actionLabel: z.string(),
  }).strict().refine(({ step, element, actionLabel }) => step.elementId === element.id &&
    actionsFor(element).some(action => action.id === step.action && action.label === actionLabel)),
  z.object({ componentPath, step: textCheck, actionLabel: z.literal(textCheckLabel) }).strict(),
  z.object({ componentPath, step: findText, actionLabel: z.literal(findTextLabel) }).strict(),
  ])).max(maxSteps),
}).strict().refine(({ url, elementRevision, steps: items }) =>
  orderedSteps(items.map(item => item.step)) && items.every(item => {
    if (!("element" in item)) return true;
    const source = item.step.targetSourceUrl;
    return source ? source !== url && new URL(source).origin === new URL(url).origin &&
      !!item.element.identityFingerprint && !item.element.positionTarget : elementRevision > 0;
  }));
export const resolvedManualFlowSchema = resolvedJourneyPageSchema.refine(({ steps }) =>
  steps.length > 0 && steps.every(item => !("element" in item) || !item.step.targetSourceUrl));
export type ResolvedManualFlow = z.infer<typeof resolvedManualFlowSchema>;

function resolveSteps<T extends { id: string; elementId: string; action: Action }>(items: T[], elements: SavedDiscoveryElement[],
  choices = actionsFor) {
  const byId = new Map(elements.map(element => [element.id, element]));
  return items.map(item => {
    const element = byId.get(item.elementId);
    if (!element) throw new DiscoveryElementStoreError(409, "A step refers to an element that is no longer saved for this page.", "discovery-target-missing");
    const action = choices(element).find(action => action.id === item.action);
    if (!action) throw new DiscoveryElementStoreError(400, "A step uses an interaction that is unavailable for its saved element.");
    const { selectOptions: _observedOptions, sharedFrom: _sharedBinding, ...target } = element;
    return { step: item, element: target, actionLabel: action.label };
  });
}

export function resolveOrdinarySteps(steps: OrdinaryStep[], elements: SavedDiscoveryElement[],
  sourceCatalogs: ReadonlyMap<string, SavedDiscoveryElement[]> = new Map()): ResolvedManualFlow["steps"] {
  return steps.map(step => {
    if (step.action === "find-text") return { step, actionLabel: findTextLabel };
    if (step.action === "assert-new-text") return { step, actionLabel: textCheckLabel };
    const source = step.targetSourceUrl;
    const [resolved] = resolveSteps([step], source ? sourceCatalogs.get(source) ?? [] : elements);
    if (source && (!resolved.element.identityFingerprint || resolved.element.positionTarget))
      throw new DiscoveryElementStoreError(400, "Choose a control with a verified identity before reusing it on another page.");
    return resolved;
  });
}

function pageURL(address: string): string {
  const url = canonicalDiscoveryPageURL(address);
  if (!url) throw new DiscoveryElementStoreError(400, "Use an HTTP or HTTPS flow page URL without sign-in information, sensitive query parameters, or a fragment.");
  return url;
}

export function componentTargetIdentity(element:SavedDiscoveryElement) {
  return createHash("sha256").update(JSON.stringify([element.id,element.type,element.locator,element.identityFingerprint,element.positionTarget])).digest("hex");
}

export function createManualDiscoveryFlowStore(root: string, elements: ReturnType<typeof createDiscoveryElementStore>,
  credentials = createManualDiscoveryCredentialStore(root), credentialsEnabled = true) {
  const directory = join(resolve(root), "discovery-manual-flows");
  const fileFor = (url: string) => join(directory, createHash("sha256").update(url).digest("hex") + ".json");
  const visibleFlow = (flow: Flow) => credentialsEnabled || !("account" in flow);
  const visibleCollection = (collection: Collection) => ({ ...collection, flows: collection.flows.filter(visibleFlow) });
  function pickerElements(url: string, items: SavedDiscoveryElement[]) {
    const submitters = elements.nativeSubmitters(url);
    return items.map(element => {
      const needsNavigationReview = element.type === "button" && !element.nativeGetActionFingerprint &&
        !!element.identityFingerprint && submitters.has(element.identityFingerprint);
      return {
        id: element.id, name: element.name, type: element.type, actions: needsNavigationReview || legacyLinkNeedsReview(element) ? [] : actionsFor(element), targetIdentity: componentTargetIdentity(element),
        ...(needsNavigationReview && { navigationReview: {url,id:element.id} }),
        ...(element.sharedFrom && {sharedFrom:element.sharedFrom}),
        ...(element.nativeGetActionFingerprint && {nativeGetActionFingerprint:element.nativeGetActionFingerprint}),
        ...(element.linkDestinationFingerprint && { linkDestinationFingerprint: element.linkDestinationFingerprint }),
        ...(element.crossOriginLink && {crossOriginLink:true}),
        ...(element.selectOptions && { selectOptions: element.selectOptions }),
        ...(element.identityFingerprint && !element.positionTarget && { canReuseAcrossPages: true }),
        ...(element.positionTarget && { positionTarget: element.positionTarget }),
        credentialActions: credentialsEnabled ? credentialActionsFor(element) : [], availabilityNote: needsNavigationReview ?
          "Review this saved submit button’s navigation before using Click." : availabilityNote(element),
      };
    });
  }

  async function read(url: string): Promise<Collection> {
    const file = fileFor(url);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > maxStoreBytes) throw Error();
      const saved = collection.parse(JSON.parse(await readFile(file, "utf8")));
      if (saved.url !== url) throw Error();
      return saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, url, revision: 0, flows: [] };
      throw new DiscoveryElementStoreError(500, "Saved flows could not be read. The stored file was left in place.");
    }
  }

  async function update(url: string, expectedRevision: number, change: (flows: Flow[]) => Promise<Flow[]>) {
    return elements.withPageWrite(url, async () => {
      const current = await read(url);
      if (current.revision !== expectedRevision)
        throw new DiscoveryElementStoreError(409, "Saved flows changed. Apply the page again before trying again.");
      const flows = await change(current.flows);
      if (flows.length > maxFlows) throw new DiscoveryElementStoreError(409, "This page has reached the saved flow limit.");
      try {
        const schemaVersion = flows.some(flow => "account" in flow) ? 2 : current.schemaVersion;
        const next = collection.parse({ ...current, schemaVersion, revision: current.revision + 1, flows });
        const json = JSON.stringify(next, null, 2) + "\n";
        if (Buffer.byteLength(json) > maxStoreBytes) throw new DiscoveryElementStoreError(409, "This page has reached the saved flow storage limit.");
        await replaceDiscoveryJSON(fileFor(url), json);
        return visibleCollection(next);
      } catch (error) {
        if (error instanceof DiscoveryElementStoreError) throw error;
        throw new DiscoveryElementStoreError(500, "Could not save changes to the flows. Apply the page again before trying again.");
      }
    });
  }

  function verificationSelection(input: unknown) {
    const parsed = verifyInput.safeParse(input);
    if (!parsed.success) throw new DiscoveryElementStoreError(400, "Select a saved flow and load its saved elements before verifying.");
    const { url: address, id, expectedRevision, expectedElementRevision } = parsed.data;
    return { url: pageURL(address), id, expectedRevision, expectedElementRevision };
  }

  async function withVerificationSnapshot<T>(input: unknown, apply: (snapshot: ResolvedManualFlow | CredentialFlowSnapshot) => Promise<T>) {
    const { url, id, expectedRevision, expectedElementRevision } = verificationSelection(input);
    return elements.withPageWrite(url, async () => apply(await loadSnapshot(url, id, expectedRevision, expectedElementRevision)));
  }

  async function verificationSnapshot(input: unknown) {
    return withVerificationSnapshot(input, async snapshot => snapshot);
  }

  async function loadSnapshot(url: string, id: string, expectedRevision: number, expectedElementRevision: number):
    Promise<ResolvedManualFlow | CredentialFlowSnapshot> {
    const [saved, available] = await Promise.all([read(url), elements.recall({ url })]);
    if (saved.revision !== expectedRevision || available.revision !== expectedElementRevision)
      throw new DiscoveryElementStoreError(409, "Saved flows or elements changed. Apply the page and reselect the flow before verifying again.", "discovery-entry-stale");
    const flow = saved.flows.find(item => item.id === id && visibleFlow(item));
    if (!flow) throw new DiscoveryElementStoreError(409, "This flow is no longer saved for the page.");
    const snapshot = { url, flowId: id, title: flow.name, flowRevision: saved.revision, elementRevision: available.revision };
    return "account" in flow
      ? { ...snapshot, account: flow.account, login: flow.login, steps: resolveSteps(flow.steps, available.elements, credentialActionsFor) }
      : { ...snapshot, steps: resolveOrdinarySteps(flow.steps, available.elements) };
  }

  async function loadWorkingPrefix(prefix: WorkingPrefix) {
    const { url: address, id, expectedRevision, expectedElementRevision, stepId, steps } = prefix;
    const url = pageURL(address);
    return elements.withPageWrite(url, async () => {
      const [saved, available] = await Promise.all([read(url), elements.recall({ url })]);
      if (saved.revision !== expectedRevision || available.revision !== expectedElementRevision)
        throw new DiscoveryElementStoreError(409, "Saved flows or elements changed. Reopen this page before inspecting the flow.", "discovery-snapshot-stale");
      const source = id ? saved.flows.find(item => item.id === id) : undefined;
      if (id && (!source || "account" in source))
        throw new DiscoveryElementStoreError(409, "The ordinary flow is no longer available for inspection.");
      const flow: ResolvedManualFlow = { url, flowId: id ?? stepId, title: source?.name ?? "Working flow observation",
        flowRevision: saved.revision, elementRevision: available.revision, steps: resolveOrdinarySteps(steps, available.elements) };
      return { flow, catalog: available.elements };
    });
  }

  return {
    // Use the same compatibility and navigation checks as the flow picker.
    // Only return fields needed for local drafts, even with credentials enabled.
    async draftTargets(address: string) {
      const url = pageURL(address);
      const saved = await elements.recall({ url });
      const ordinary = saved.elements.filter(item => !item.credentialField &&
        (!item.flowFieldEvidence || item.flowFieldEvidence === "text"));
      const targets = pickerElements(url, ordinary).map((item, index) => ({
        id: item.id, name: item.name, type: item.type, actions: item.actions,
        targetIdentity: item.targetIdentity, availabilityNote: item.availabilityNote,
        canTriggerTransition: !!item.canReuseAcrossPages && !item.crossOriginLink &&
          ["button", "link"].includes(item.type) && item.actions.some(action => action.id === "click"),
        selectOptions: item.selectOptions, selector: ordinary[index].locator.selector,
        textFieldFacts: ordinary[index].identityFingerprint ? ordinary[index].textFieldFacts : undefined,
      }));
      return { url, elementRevision: saved.revision, elements: targets };
    },

    async recall(input: unknown) {
      const { url: address } = recallInput.safeParse(input).data ?? { url: "" };
      const url = pageURL(address);
      return elements.withPageWrite(url, async () => {
        const [saved, available] = await Promise.all([read(url), elements.recall({ url })]);
        return { ...visibleCollection(saved), elementRevision: available.revision, elements: pickerElements(url, available.elements) };
      });
    },

    async save(input: unknown) {
      const credential = saveCredentialInput.safeParse(input);
      if (credential.success) {
        if (!credentialsEnabled) throw new DiscoveryElementStoreError(409, "This flow type is unavailable.");
        const { url: address, expectedRevision, id, name, account, login, steps } = credential.data;
        const url = pageURL(address);
        const next = credentialFlow.safeParse({ id: id ?? randomUUID(), name, account, login, steps });
        if (!next.success) throw new DiscoveryElementStoreError(400, "Use credential entry steps, with username then password before an optional reviewed submission.");
        return withDiscoveryWorkspace(root, { origin: new URL(url).origin, environmentId: account.environmentId }, async workspace => {
          const profile = workspace.accounts.find(item => item.id === account.accountId);
          if (!profile || !(await credentials.status(profile)).configured)
            throw new DiscoveryElementStoreError(409, "Select a configured account for this application and environment.");
          return update(url, expectedRevision, async flows => {
            if (id && !flows.some(item => item.id === id)) throw new DiscoveryElementStoreError(409, "This flow is no longer saved for the page.");
            if (flows.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase()))
              throw new DiscoveryElementStoreError(409, "A flow already has that name on this page.");
            resolveSteps(steps, (await elements.recall({ url })).elements, credentialActionsFor);
            return id ? flows.map(item => item.id === id ? next.data : item) : [...flows, next.data];
          });
        });
      }
      const parsed = saveInput.safeParse(input);
      if (!parsed.success)
        throw new DiscoveryElementStoreError(400, "Give the flow a name and 1 to 50 complete steps. Enter text and Select option require a nonblank value up to 500 characters. Enter number requires a finite number. Legacy text checks must immediately follow their saved action.");
      const { url: address, expectedRevision, id, name, steps } = parsed.data;
      const url = pageURL(address);
      return update(url, expectedRevision, async flows => {
        if (id && !flows.some(item => item.id === id && visibleFlow(item))) throw new DiscoveryElementStoreError(409, "This flow is no longer saved for the page.");
        if (flows.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase()))
          throw new DiscoveryElementStoreError(409, "A flow already has that name on this page.");
        const available = await elements.recall({ url });
        resolveOrdinarySteps(steps, available.elements);
        const next = { id: id ?? randomUUID(), name, steps };
        return id ? flows.map(item => item.id === id ? next : item) : [...flows, next];
      });
    },

    async prepareVerification(input: unknown) {
      const snapshot = await verificationSnapshot(input);
      if ("account" in snapshot) throw new DiscoveryElementStoreError(400, "Credential-backed flows can only be verified in Discovery → Flows.");
      return snapshot;
    },
    async withOrdinarySnapshot<T>(input: unknown, apply: (snapshot: ResolvedManualFlow) => Promise<T>) {
      return withVerificationSnapshot(input, async snapshot => {
        if ("account" in snapshot) throw new DiscoveryElementStoreError(400, "Choose an ordinary flow for the two-page preview.");
        return apply(snapshot);
      });
    },
    // Used inside a catalog save when a return visit and the entry share its write lock.
    async readOrdinarySnapshot(input: unknown) {
      const { url, id, expectedRevision, expectedElementRevision } = verificationSelection(input);
      const snapshot = await loadSnapshot(url, id, expectedRevision, expectedElementRevision);
      if ("account" in snapshot) throw new DiscoveryElementStoreError(400, "Choose an ordinary flow for the two-page preview.");
      return snapshot;
    },
    async prepareDestination(input: { url: string; id: string; name: string; expectedElementRevision: number; steps: OrdinaryStep[] }) {
      const url = pageURL(input.url);
      // A visit is a read of one atomic catalog revision. The caller can already hold the page's write lock.
      const available = await elements.recall({ url });
      if (available.revision !== input.expectedElementRevision)
        throw new DiscoveryElementStoreError(409, "Saved destination elements changed. Reload the destination before continuing.", "discovery-snapshot-stale");
      const sourceUrls = [...new Set(input.steps.flatMap(step => "targetSourceUrl" in step && step.targetSourceUrl ? [step.targetSourceUrl] : []))];
      const sourceCatalogs = new Map(await Promise.all(sourceUrls.map(async source => {
        if (source === url || new URL(source).origin !== new URL(url).origin)
          throw new DiscoveryElementStoreError(400, "Choose a saved element from another page of this application.");
        const catalog = await elements.recall({ url: source });
        return [source, catalog.elements] as const;
      })));
      return resolvedJourneyPageSchema.parse({
        url, flowId: input.id, title: input.name, flowRevision: 1, elementRevision: available.revision,
        steps: resolveOrdinarySteps(input.steps, available.elements, sourceCatalogs),
      });
    },

    async prepareObservation(input: unknown) {
      const parsed = verifyInput.extend({ afterStepId: uuid }).safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Choose an interaction in a saved flow.");
      const { afterStepId, ...selection } = parsed.data;
      const flow = await verificationSnapshot(selection);
      if ("account" in flow) throw new DiscoveryElementStoreError(400, "This flow cannot observe text.");
      const index = flow.steps.findIndex(item => item.step.id === afterStepId && "element" in item);
      if (index < 0) throw new DiscoveryElementStoreError(400, "Choose an interaction in a saved flow.");
      return { flow: { ...flow, steps: flow.steps.slice(0, index + 1) }, afterStepId };
    },

    async prepareRefinement(input: unknown): Promise<{ flow: ResolvedManualFlow; stepId: string }> {
      const parsed = refineInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Complete the preceding steps and choose a Find text assertion to inspect.");
      const { stepId, steps: prefix } = parsed.data;
      const selected = prefix.at(-1);
      if (selected?.action !== "find-text" || selected.id !== stepId ||
          prefix.slice(0, -1).some(step => step.action === "find-text" && !step.value)) {
        throw new DiscoveryElementStoreError(400, "Complete the preceding steps and choose a Find text assertion to inspect.");
      }
      const { flow } = await loadWorkingPrefix(parsed.data);
      return { stepId, flow };
    },

    async prepareElementObservation(input: unknown) {
      const parsed = discoverInput.safeParse(input);
      if (!parsed.success && parsed.error.issues.some(issue => issue.path[0] === "windowMs"))
        throw new DiscoveryElementStoreError(400, "Choose a Rescan observation window from 1 to 15 whole seconds.");
      if (!parsed.success || parsed.data.steps.at(-1)?.id !== parsed.data.stepId ||
          parsed.data.steps.some(step => step.action === "find-text" && !step.value))
        throw new DiscoveryElementStoreError(400, "Complete the steps in the selected prefix before discovering elements.");
      const { confirmed: _confirmed, windowMs, ...prefix } = parsed.data;
      const { flow, catalog } = await loadWorkingPrefix(prefix);
      return { flow, catalog, windowMs, workingPrefix: elementObservationKey(prefix, flow.url) };
    },

    async saveDiscovered(input: unknown) {
      const parsed = saveDiscoveredInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Select, name and confirm the controls to save.");
      const { observation, reachedRevision, ...fields } = parsed.data;
      const source = pageURL(observation.url);
      const workingPrefix = elementObservationKey(observation, source);
      const url = elements.observedScanPage(fields.scanId, workingPrefix);
      if (!url || new URL(url).origin !== new URL(source).origin)
        throw new DiscoveryElementStoreError(409, "The reviewed Rescan expired. Repeat it before saving.", "discovery-scan-expired");
      const expectedRevision = url === source ? observation.expectedElementRevision : reachedRevision;
      async function checkSource() {
        if ((await read(source)).revision !== observation.expectedRevision ||
            (await elements.recall({ url: source })).revision !== observation.expectedElementRevision)
          throw new DiscoveryElementStoreError(409, "Saved flows or controls changed. Run discovery again.", "discovery-snapshot-stale");
      }
      const save = () => elements.save({ ...fields, url, expectedRevision }, {
        workingPrefix,
        checkFlow: async () => {
          await checkSource();
        },
      });
      const saved = await save();
      return { url, elementRevision: saved.revision, elements: pickerElements(url, saved.elements) };
    },

    async verify<T>(input: unknown, ordinary: (snapshot: ResolvedManualFlow) => Promise<T>,
      credential: (snapshot: CredentialFlowSnapshot, account: DiscoveryAccount, values: DiscoveryCredentials) => Promise<T>) {
      const initial = await verificationSnapshot(input);
      if (!("account" in initial)) return ordinary(initial);
      const { origin } = new URL(initial.url);
      return withDiscoveryWorkspace(root, { origin, environmentId: initial.account.environmentId }, async workspace =>
        elements.withPageWrite(initial.url, async () => {
          const snapshot = await loadSnapshot(initial.url, initial.flowId, initial.flowRevision, initial.elementRevision);
          if (!("account" in snapshot) || snapshot.account.accountId !== initial.account.accountId ||
              snapshot.account.environmentId !== initial.account.environmentId)
            throw new DiscoveryElementStoreError(409, "The account binding changed. Reload the saved flow.");
          const profile = workspace.accounts.find(item => item.id === snapshot.account.accountId);
          if (!profile) throw new DiscoveryElementStoreError(409, "The bound account was removed. Select an account and save the flow again.");
          const { version } = await credentials.status(profile);
          if (!version) throw new DiscoveryElementStoreError(409, "Enter credentials for the bound account in Discovery → Credentials, then verify again.");
          return credential(snapshot, profile, await credentials.resolve(profile, version));
        }));
    },

    async remove(input: unknown) {
      const parsed = removeInput.safeParse(input);
      if (!parsed.success) throw new DiscoveryElementStoreError(400, "Confirm deletion of a saved flow.");
      const { url: address, id, expectedRevision } = parsed.data;
      const url = pageURL(address);
      return update(url, expectedRevision, async flows => {
        if (!flows.some(item => item.id === id && visibleFlow(item))) throw new DiscoveryElementStoreError(409, "This flow is no longer saved for the page.");
        return flows.filter(item => item.id !== id);
      });
    },

    async dependents(url: string, elementId: string) {
      const saved = await read(url);
      return saved.flows.filter(item => item.steps.some(item => "elementId" in item && item.elementId === elementId))
        .map(item => visibleFlow(item) ? item.name : "another saved flow");
    },
  };
}

export type CredentialFlowSnapshot = {
  url: string; flowId: string; title: string; flowRevision: number; elementRevision: number;
  account: z.infer<typeof account>; login?: z.infer<typeof login>;
  steps: { step: z.infer<typeof credentialStep>; element: SavedDiscoveryElement; actionLabel: string }[];
};
