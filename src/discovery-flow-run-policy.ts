import { errors, type BrowserContext, type ElementHandle, type Locator, type Page, type Route } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { readPinnedDiscoveryIdentity } from "./application-discovery.js";
import { discoveryDemoAttachment, flowNativeValueInputs, flowTextInputTypes, isDiscoveryDemoAttachmentPage, sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import type { SavedDiscoveryElement } from "./discovery-element-store.js";
import type { TestAction } from "./domain.js";

export const flowRunMessage = {
  setup: "Could not open the saved page. Check that it is available.",
  navigation: "The flow tried to leave or reload the saved page.",
  sameSiteNavigation: "This link leads to another page on the same site. Discovery flows stay on the saved page in v0.3. Same-site page navigation is planned for v0.4.",
  missing: "The saved target was not found. Check it in Elements.",
  ambiguous: "The saved target matched more than one element.",
  changed: "The target has changed or cannot be used for this interaction.",
  identityMissing: "The saved target has no verified identity. Scan the page, save the reviewed control as a new target, and reselect it in the flow. Create and approve a new test from the updated flow.",
  identityChanged: "The saved target identity could not be confirmed. Scan the page, review the intended control, and reselect it in the flow. Create and approve a new test from the updated flow.",
  missingOption: "No option matches the saved label.",
  ambiguousOption: "More than one option matches the saved label.",
  unavailableOption: "The option matching the saved label is disabled or hidden.",
  invalidNumber: "The number is invalid for this input. Check its minimum, maximum and step.",
  invalidControlValue: "The value is invalid for this control. Check its format, limits and step.",
  demoAttachmentScope: "Demo file attachment is available only on the local prototype fixture.",
  newTextMissing: "The expected text did not show a new visible occurrence after the action.",
  visibleTextMissing: "The expected text was not visible at this step.",
  visibleHeadingMissing: "The expected text did not match any visible heading at this step.",
  textRegionMissing: "The saved text area was not found or visible at this step.",
  textRegionAmbiguous: "More than one area matched the saved text area.",
  textCaptureLimit: "The page exceeded the visible text capture limit. The text check could not be verified.",
  elementCapture: "The page could not be scanned within the observation limit.",
  timeout: "The interaction did not finish within the step timeout.",
  action: "The interaction could not complete. Check that the target is available and unobstructed.",
} as const;

export class DiscoveryRunFailure extends Error {
  constructor(readonly reason: keyof typeof flowRunMessage, message: string = flowRunMessage[reason]) { super(message); }
}

type UnavailableTarget = "missing" | "hidden" | "disabled" | "read-only";

export function discoveryStepTimeout(timeoutMs: number, state?: UnavailableTarget) {
  const seconds = timeoutMs / 1000;
  const duration = `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  const subject = state === "missing" ? "The saved target was not found" : state ? `The saved target was still ${state}` : "The interaction did not finish";
  return new DiscoveryRunFailure("timeout", `${subject} after ${duration}.`);
}

export type FlowTarget = Pick<SavedDiscoveryElement, "type" | "identityFingerprint"> & { timeoutMs?: number };
type FlowTargetWait = { deadline: number; timeoutMs: number; checkPage: () => Promise<void>; signal?: AbortSignal };

export async function restrictFlowPage(context: BrowserContext, page: Page, url: string, timeout: number) {
  let initialRequest = true;
  let blocked = false;
  let initialDocument = Promise.resolve();
  async function deliverInitialDocument(route: Route) {
    // Playwright may route only the first hop. Inspect the first response
    // without following redirects, including redirects on the approved origin.
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout }).catch(() => undefined);
    if (!response) return route.abort("failed");
    try {
      if (response.status() >= 300 && response.status() < 400 && response.headers().location) {
        blocked = true;
        return await route.abort("blockedbyclient");
      }
      await route.fulfill({ response });
    } finally {
      // An externally closed browser already releases the response.
      await response.dispose().catch(() => {});
    }
  }
  context.on("page", unexpected => {
    blocked = true;
    void unexpected.close().catch(() => {});
  });
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame() && frame.url() !== url) blocked = true;
  });
  page.on("download", () => { blocked = true; });
  await context.route("**/*", async route => {
    const request = route.request();
    if (!request.isNavigationRequest() && request.resourceType() !== "document") return route.fallback();
    let mainDocument = false;
    try {
      const frame = request.frame();
      if (frame.page() === page && frame.parentFrame()) return route.abort("blockedbyclient");
      mainDocument = frame === page.mainFrame();
    } catch { /* New windows may request a document before their frame exists. */ }
    if (!mainDocument || !initialRequest || request.url() !== url || request.method() !== "GET") {
      blocked = true;
      return route.abort("blockedbyclient");
    }
    initialRequest = false;
    initialDocument = deliverInitialDocument(route);
    await initialDocument;
  });
  return {
    blocked: () => blocked,
    // The document can finish navigating before its intercepted response is released.
    async settle() { await initialDocument.catch(() => {}); },
    async check() {
      // A browser round trip surfaces same-document history/hash changes.
      if (blocked || await page.evaluate(() => location.href) !== url || blocked)
        throw new DiscoveryRunFailure("navigation");
    },
  };
}

/** Pin one verified handle before the interaction can wait for actionability. */
export async function pinFlowTarget(locator: Locator, target: FlowTarget,
  kind: TestAction["kind"], url: string, attachmentWaitMs = 0, wait?: FlowTargetWait) {
  const { type, identityFingerprint } = target;
  if (type === "file" && !isDiscoveryDemoAttachmentPage(url)) throw new DiscoveryRunFailure("demoAttachmentScope");

  async function uniqueTarget() {
    const handles = await locator.elementHandles();
    if (handles.length > 1) {
      await Promise.all(handles.map(handle => handle.dispose()));
      throw new DiscoveryRunFailure("ambiguous");
    }
    return handles[0];
  }

  async function unavailable(handle: ElementHandle): Promise<Exclude<UnavailableTarget, "missing"> | undefined> {
    const eligible = await handle.evaluate((node, { type, kind, url, flowTextInputTypes, sensitiveFlowAutocomplete, flowNativeValueInputs, demoFileInputId }) => {
      if (!(node instanceof HTMLElement) || !node.isConnected || node.ownerDocument !== document) return "identityChanged" as const;
      const sensitive = new RegExp(sensitiveFlowAutocomplete);
      const sensitiveAutocomplete = (element: Element) =>
        (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitive.test(token));
      const control = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ||
        node instanceof HTMLButtonElement || node instanceof HTMLSelectElement;
      const form = control ? node.form ?? node.closest("form") : node.closest("form");
      if (form && Array.from(form.elements).some(element =>
        (element instanceof HTMLInputElement && element.type === "password") || sensitiveAutocomplete(element))) return false;
      const role = (node.getAttribute("role") ?? "").split(/\s+/)[0];
      if (type === "file") return kind === "click" && node instanceof HTMLInputElement && node.type === "file" &&
        node.id === demoFileInputId && !node.multiple && !sensitiveAutocomplete(node);
      if (type === "disclosure") return (kind === "check" || kind === "uncheck") && node.localName === "summary" &&
        node.parentElement instanceof HTMLDetailsElement && node.parentElement.querySelector(":scope > summary") === node;
      if (type === "switch") return (kind === "check" || kind === "uncheck") && node instanceof HTMLInputElement &&
        node.type === "checkbox" && role === "switch" && !node.indeterminate && !sensitiveAutocomplete(node);
      if (type === "dropdown") return kind === "select-option" && node instanceof HTMLSelectElement &&
        !node.multiple && node.size <= 1 && !sensitiveAutocomplete(node);
      if (type === "radio") return kind === "check" && node instanceof HTMLInputElement &&
        node.type === "radio" && !sensitiveAutocomplete(node);
      if (type === "number") return kind === "fill" && node instanceof HTMLInputElement && node.type === "number" &&
        !sensitiveAutocomplete(node);
      if (type === "slider" || type === "date" || type === "time" || type === "color")
        return kind === "fill" && node instanceof HTMLInputElement && node.type === flowNativeValueInputs[type] &&
          !sensitiveAutocomplete(node);
      if (type === "textbox") {
        if (sensitiveAutocomplete(node)) return false;
        if (node instanceof HTMLInputElement) return flowTextInputTypes.includes(node.type);
        return node instanceof HTMLTextAreaElement || (node.hasAttribute("contenteditable") && node.isContentEditable);
      }
      if (node instanceof HTMLInputElement) return type === "checkbox" ? node.type === "checkbox"
        : type === "button" && ["button", "submit", "reset", "image"].includes(node.type);
      if (node instanceof HTMLButtonElement) return type === "button";
      if (node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement || node.isContentEditable) return false;
      if (node.matches("a[href],area[href]")) {
        const link = node as HTMLAnchorElement | HTMLAreaElement;
        if (type !== (role === "button" ? "button" : "link") ||
            (link.target && link.target.toLowerCase() !== "_self") || link.hasAttribute("download")) return false;
        if (link.href === url) return true;

        const effectiveTarget = link.target || document.querySelector("base[target]")?.getAttribute("target");
        if (kind !== "click" || (effectiveTarget && effectiveTarget.toLowerCase() !== "_self") || !URL.canParse(link.href)) return false;
        const source = new URL(url), destination = new URL(link.href);
        if (destination.origin === source.origin && destination.protocol === source.protocol &&
            destination.pathname !== source.pathname && !destination.username && !destination.password) return "sameSiteNavigation" as const;
        return false;
      }
      return (type === "button" && role === "button") ||
        (type === "link" && role === "link") || (type === "checkbox" && role === "checkbox");
    }, { type, kind, url, flowTextInputTypes, sensitiveFlowAutocomplete, flowNativeValueInputs, demoFileInputId: discoveryDemoAttachment.inputId });
    if (eligible === "identityChanged") throw new DiscoveryRunFailure(wait ? eligible : "changed");
    if (!eligible) throw new DiscoveryRunFailure("changed");
    const state = await handle.evaluate((node, action) => {
      if (!(node instanceof HTMLElement)) return;
      if (node.matches(":disabled") || node.closest('[aria-disabled="true"],[inert]')) return "disabled" as const;
      if (action === "fill" && node.matches('[aria-readonly="true"],input[readonly],textarea[readonly]')) return "read-only" as const;
    }, kind) ?? (!await handle.isVisible() ? "hidden" : !await handle.isEnabled() ? "disabled" : undefined);
    if (state && !wait) throw new DiscoveryRunFailure("changed");
    if (!identityFingerprint) throw new DiscoveryRunFailure("identityMissing");
    if (await readPinnedDiscoveryIdentity(locator.page(), handle, url) !== identityFingerprint)
      throw new DiscoveryRunFailure("identityChanged");
    if (eligible === "sameSiteNavigation") throw new DiscoveryRunFailure(eligible);
    return state;
  }

  let pinned: ElementHandle | undefined;
  try {
    if (!wait) {
      pinned = await uniqueTarget();
      if (!pinned && attachmentWaitMs > 0) {
        // Preserve the default attachment-only wait after a prior action.
        try { await locator.first().waitFor({ state: "attached", timeout: attachmentWaitMs }); }
        catch (error) {
          if (error instanceof errors.TimeoutError) throw new DiscoveryRunFailure("missing");
          throw error;
        }
        pinned = await uniqueTarget();
      }
      if (!pinned) throw new DiscoveryRunFailure("missing");
      await unavailable(pinned);
      return pinned;
    }

    if (!identityFingerprint) throw new DiscoveryRunFailure("identityMissing");
    while (true) {
      wait.signal?.throwIfAborted();
      await wait.checkPage();
      const found = await uniqueTarget();
      if (!pinned) pinned = found;
      else {
        // Once present, keep the verified handle even if another element takes its position.
        if (!found) throw new DiscoveryRunFailure("identityChanged");
        try {
          if (!await pinned.evaluate((node, match) => node === match, found)) throw new DiscoveryRunFailure("identityChanged");
        } finally { await found.dispose(); }
      }
      const state = pinned ? await unavailable(pinned) : "missing";
      const remaining = wait.deadline - performance.now();
      if (remaining <= 0) throw discoveryStepTimeout(wait.timeoutMs, state);
      if (pinned && !state) return pinned;
      await delay(Math.min(100, remaining), undefined, { signal: wait.signal });
    }
  } catch (error) {
    await pinned?.dispose();
    throw error;
  }
}

export async function selectFlowOption(target: ElementHandle, label: string, remainingTimeout?: () => number) {
  const match = await target.evaluateHandle((node, label) => {
    if (!(node instanceof HTMLSelectElement)) return "changed" as const;
    const options = Array.from(node.options).filter(option => option.label === label);
    if (!options.length) return "missingOption" as const;
    if (options.length > 1) return "ambiguousOption" as const;
    const [option] = options;
    if (option.matches(":disabled") || option.closest("[hidden]")) return "unavailableOption" as const;
    return option;
  }, label);
  try {
    const option = match.asElement();
    if (!option) {
      const reason = await match.jsonValue();
      throw new DiscoveryRunFailure(typeof reason === "string" ? reason : "changed");
    }
    await target.selectOption(option, { timeout: remainingTimeout?.() });
  } finally { await match.dispose(); }
}

export async function validateFlowNumber(target: ElementHandle, value: string) {
  const valid = await target.evaluate((node, value) => {
    if (!(node instanceof HTMLInputElement) || node.type !== "number") return false;
    // Test the live native constraints without changing the real control or firing events.
    const probe = node.cloneNode() as HTMLInputElement;
    probe.value = value;
    return probe.value !== "" && probe.validity.valid;
  }, value);
  if (!valid) throw new DiscoveryRunFailure("invalidNumber");
}

export async function fillNativeFlowValue(target: ElementHandle, type: keyof typeof flowNativeValueInputs, value: string, remainingTimeout?: () => number) {
  const nativeType = flowNativeValueInputs[type];
  const input = await target.evaluate((node, { nativeType, value }) => {
    if (!(node instanceof HTMLInputElement) || node.type !== nativeType) return null;
    const probe = node.cloneNode() as HTMLInputElement;
    probe.value = value;
    const exact = nativeType === "range" ? probe.valueAsNumber === Number(value) : probe.value === value.toLowerCase();
    return exact && probe.validity.valid ? probe.value : null;
  }, { nativeType, value });
  if (input === null) throw new DiscoveryRunFailure("invalidControlValue");
  await target.fill(input, { timeout: remainingTimeout?.() });
  if (await target.inputValue() !== input) throw new DiscoveryRunFailure("changed");
}

export async function setFlowDisclosure(target: ElementHandle, open: boolean, remainingTimeout?: () => number) {
  const currentState = () => target.evaluate(node => {
    const details = node.parentElement;
    return node.isConnected && details instanceof HTMLDetailsElement && details.querySelector(":scope > summary") === node
      ? details.open : null;
  });
  const current = await currentState();
  if (current === null) throw new DiscoveryRunFailure("changed");
  if (current === open) return;
  await target.click({ timeout: remainingTimeout?.() });
  if (await currentState() !== open) throw new DiscoveryRunFailure("action");
}

export async function attachFlowDemoFile(target: ElementHandle, remainingTimeout?: () => number) {
  const { fileName, content } = discoveryDemoAttachment;
  await target.setInputFiles({ name: fileName, mimeType: "text/plain", buffer: Buffer.from(content, "utf8") }, { timeout: remainingTimeout?.() });
  const attached = await target.evaluate((node, name) => node instanceof HTMLInputElement &&
    node.files?.length === 1 && node.files[0].name === name, fileName);
  if (!attached) throw new DiscoveryRunFailure("action");
}
