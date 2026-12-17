import { createHash, randomUUID } from "node:crypto";
import { safeTransitionAddress } from "./browser-request-policy.js";
import { errors, request as http, type BrowserContext, type ElementHandle, type JSHandle, type Locator, type Page, type Route } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { readPinnedDiscoveryIdentity } from "./application-discovery.js";
import type { SavedButtonPosition } from "./discovery-button-position.js";
import { discoveryDemoAttachment, flowNativeValueInputs, flowTextInputTypes, isDiscoveryDemoAttachmentPage, sameDocumentFragmentPattern, sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import { canonicalDiscoveryPageURL, type SavedDiscoveryElement } from "./discovery-element-store.js";
import type { FlowWindowEvent, TestAction } from "./domain.js";

export const flowRunMessage = {
  navigationReview: "This saved submit button has no reviewed navigation. Rescan its source page and review the existing button’s Click eligibility, then save and approve a new revision.",
  setup: "Could not open the saved page. Check that it is available.",
  navigation: "The flow tried to leave or reload the saved page.",
  fragmentNavigation: "The click attempted a different navigation from the reviewed same-document link.",
  transition: "The click did not reach the reviewed destination. Check the expected page and the saved control.",
  sameSiteNavigation: "This link opens a different page on the same site. End this page with the click, then add Switch page and review the destination URL.",
  missing: "The saved target was not found. Check it in Elements.",
  ambiguous: "The saved target matched more than one element.",
  changed: "The target has changed or cannot be used for this interaction.",
  hidden: "The saved target is hidden. If an earlier step reveals it, set Wait for next step on that earlier step.",
  protectedForm: "This control belongs to a form with a password or sensitive field. Discovery verification blocks this interaction.",
  identityMissing: "The saved target has no verified identity. Scan the page, save the reviewed control as a new target, and reselect it in the flow. Create and approve a new test from the updated flow.",
  identityChanged: "The saved target identity could not be confirmed. Scan the page, review the intended control, and reselect it in the flow. Create and approve a new test from the updated flow.",
  positionGroup: "The reviewed group for this button is missing, ambiguous or changed. Rescan and review the position again.",
  positionChanged: "The reviewed button position or its eligibility changed before the click. Rescan and review it again.",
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
  pointerIntercepted: "Another element is covering this target. Dismiss the overlay in an earlier step and check that it closed.",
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

export type FlowTarget = Pick<SavedDiscoveryElement, "type" | "identityFingerprint" | "positionTarget" | "sameDocumentLinkFingerprint" | "nativeGetActionFingerprint" | "linkDestinationFingerprint"> & {
  timeoutMs?: number;
  targetSourceUrl?: string;
};
type FlowTargetWait = { deadline: number; timeoutMs: number; checkPage: () => Promise<void>; signal?: AbortSignal; waitForIdentity?: boolean };

function matchesReviewedLinkEntry(entry: string, destination: string) {
  if (entry === destination) return true;
  const entryURL = new URL(entry), destinationURL = new URL(destination);
  const parent = entryURL.pathname.replace(/\/$/, "");
  return !entryURL.search && !destinationURL.search && !!parent && entryURL.origin === destinationURL.origin && destinationURL.pathname.startsWith(parent + "/");
}

async function reviewedSameDocumentLink(handle: ElementHandle, url: string, fingerprint: string) {
  const destination = await handle.evaluate((node, { url, pattern }) => {
    if (!(node instanceof HTMLAnchorElement) || !node.isConnected || location.href !== url || node.hasAttribute("download")) return;
    const href = node.getAttribute("href");
    const target = node.target || document.querySelector("base[target]")?.getAttribute("target");
    const source = new URL(url);
    if (!href || !new RegExp(pattern).test(href) || source.search || target && target.toLowerCase() !== "_self") return;
    source.hash = "";
    if (node.href === source.href + href) return node.href;
  }, { url, pattern: sameDocumentFragmentPattern });
  if (!destination || createHash("sha256").update(destination).digest("hex") !== fingerprint)
    throw new DiscoveryRunFailure("identityChanged");
  return destination;
}

const nativeFormEncoding = "application/x-www-form-urlencoded";
const nativeFormLimit = 16_384;

type AuthoredInput = { form: HTMLFormElement; name: string; value: string };
type AuthoredInputs = JSHandle<WeakMap<HTMLInputElement | HTMLTextAreaElement, AuthoredInput>>;
type ReviewedDocumentRequest = { method: "GET" | "POST"; url: string; fingerprint?: string; destination?: string };

async function nativeFormRequest(handle: ElementHandle, url: string, scope: string,
  destination: string | undefined, authoredInputs?: AuthoredInputs, getActionFingerprint?: string): Promise<ReviewedDocumentRequest | undefined> {
  const request = await handle.evaluate((node, { url, scope, destination, encoding, limit, sensitiveAutocomplete, authoredInputs, reviewedGet }) => {
    if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement) ||
        node.type !== "submit" || !node.isConnected || node.matches(":disabled") || location.href !== url) return;
    const form = node.form;
    const privateSelector = "[data-sensitive],[data-private]";
    if (!form || form.closest(privateSelector) || node.closest(privateSelector)) return;
    if (reviewedGet && Array.from(form.querySelectorAll("input")).some(field => field.type === "image")) return;
    const action = node.hasAttribute("formaction") ? node.formAction : form.action;
    const method = node.hasAttribute("formmethod") ? node.formMethod : form.method;
    const enctype = node.hasAttribute("formenctype") ? node.formEnctype : form.enctype;
    const target = node.getAttribute("formtarget") || form.getAttribute("target") ||
      document.querySelector("base[target]")?.getAttribute("target");
    if ((method !== "get" && method !== "post") || enctype !== encoding ||
        (target && target.toLowerCase() !== "_self") || document.characterSet !== "UTF-8") return;
    const actionURL = new URL(action), scopeURL = new URL(scope);
    if (actionURL.origin !== scopeURL.origin || actionURL.username || actionURL.password ||
        actionURL.search || actionURL.hash) return;
    if (method === "get") {
      if (!reviewedGet && actionURL.href !== scopeURL.origin + scopeURL.pathname) return;
    } else if (reviewedGet || action !== (destination ?? url)) return;
    const extended = method === "get" || !!destination;

    const formFields = Array.from(form.elements);
    if (formFields.length > 100 || !formFields.includes(node)) return;
    const sensitive = new RegExp(sensitiveAutocomplete);
    const fields = new URLSearchParams();
    // Read the supported successful controls without constructing FormData,
    // which would fire a second formdata event before the actual browser submit.
    for (const field of formFields) {
      if (field.closest(privateSelector) || (field.getAttribute("autocomplete") ?? "").toLowerCase()
        .split(/\s+/).some(token => sensitive.test(token))) return;
      if (field instanceof HTMLInputElement && ["password", "file"].includes(field.type)) return;
      if (field.matches(":disabled")) continue;
      const name = field.getAttribute("name");
      if (!name) continue;
      if (extended && /password|passwd|secret|token|authenticat|credential|credit.?card|api.?key/i.test(name)) return;
      if (field !== node && (field instanceof HTMLButtonElement ||
          field instanceof HTMLInputElement && ["button", "reset", "submit"].includes(field.type))) continue;
      if (field instanceof HTMLInputElement && ["checkbox", "radio"].includes(field.type) && !field.checked) continue;
      if (field instanceof HTMLSelectElement) {
        if (field.multiple || field.selectedOptions.length !== 1 || field.selectedOptions[0].matches(":disabled")) return;
      } else if (field instanceof HTMLTextAreaElement) {
        const authored = authoredInputs?.get(field);
        if (!authored || authored.form !== form || authored.name !== name ||
            authored.value !== field.value || field.wrap === "hard") return;
      } else if (field !== node && field instanceof HTMLInputElement) {
        if (field.type === "hidden" && extended) return;
        if (["hidden", "checkbox", "radio"].includes(field.type)) {
          // Exact same-page POST retains its existing hidden-field support.
        } else if (!extended) return;
        else if (!["number", "range", "date", "time", "datetime-local", "month", "week", "color"].includes(field.type)) {
          if (!["text", "search", "email", "tel", "url"].includes(field.type)) return;
          const authored = authoredInputs?.get(field);
          if (field.value && (!authored || authored.form !== form || authored.name !== name ||
              authored.value !== field.value)) return;
        }
      } else if (field !== node) return;
      const textarea = field instanceof HTMLTextAreaElement;
      if (!(textarea || field instanceof HTMLInputElement || field instanceof HTMLButtonElement ||
          field instanceof HTMLSelectElement)) return;
      // Native URL-encoded submission converts textarea line endings to CRLF.
      const value = textarea ? field.value.replace(/\r\n|\r|\n/g, "\r\n") : field.value;
      if (/[\r\n\u0000]/.test(name) || (textarea ? value.includes("\u0000") : /[\r\n\u0000]/.test(value)) ||
          name.length + value.length > limit) return;
      fields.append(name, value);
    }
    const encoded = fields.toString();
    if (encoded.length > limit) return;
    if (method === "get") {
      const targetPage = actionURL.href;
      actionURL.search = encoded;
      return { method: "GET" as const, url: actionURL.href, destination: targetPage };
    }
    return { method: "POST" as const, url: actionURL.href, body: encoded };
  }, { url, scope, destination, encoding: nativeFormEncoding, limit: nativeFormLimit,
    sensitiveAutocomplete: sensitiveFlowAutocomplete, authoredInputs, reviewedGet: !!getActionFingerprint });
  if (!request) return;
  if (request.method === "GET") {
    if (getActionFingerprint && createHash("sha256").update(request.destination).digest("hex") !== getActionFingerprint) return;
    if (destination && (new URL(destination).search ? destination !== request.url : destination !== request.destination))
      throw new DiscoveryRunFailure("transition");
    return request;
  }
  return { method: request.method, url: request.url, fingerprint: createHash("sha256").update(request.body).digest("hex") };
}

export async function restrictFlowPage(context: BrowserContext, page: Page, url: string, startupTimeout: number) {
  // Chromium can commit a prefetched document without delivering its request to
  // Playwright's route. Keep inline speculative loads out of this runner so a
  // reviewed click still has to pass the ordinary document request checks.
  await page.addInitScript(() => {
    const selector = 'script[type="speculationrules" i]';
    const removeRules = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(selector)) node.remove();
      else for (const rule of node.querySelectorAll(selector)) rule.remove();
    };
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes") removeRules(record.target);
        else for (const added of record.addedNodes) removeRules(added);
      }
    });
    observer.observe(window.document, { childList: true, subtree: true, attributes: true, attributeFilter: ["type"] });
  });
  let initialRequest = true;
  let blocked = false;
  let attemptedUrl: string | undefined;
  function recordAttempt(address: string, base = url) {
    if (!URL.canParse(address, base)) return;
    const attempted = new URL(address, base);
    if (attempted.origin === new URL(url).origin && !attempted.username && !attempted.password && !/[?#]/.test(attempted.href))
      attemptedUrl = attempted.href;
  }
  let activeURL = url;
  let resourceOrigin = new URL(url).origin;
  let scopeURL = url;
  let document = Promise.resolve();
  type DocumentDelivery = { requested: boolean; committed: boolean; ok: boolean; remaining: () => number; onTimeout?: () => void };
  type Transition = DocumentDelivery & {
    url: string; entry: string; redirectVerified: boolean; followingRedirect: boolean; redirectRequested: boolean;
    exactAnchor: boolean; routedInPlace: boolean;
  };
  let transition: Transition | undefined;
  let fragmentClick: { url: string; frameId: string; arrived: boolean } | undefined;
  type NativeAction = DocumentDelivery & ReviewedDocumentRequest & { nonce: string; triggered: boolean; timedOut: boolean };
  let nativeAction: NativeAction | undefined;
  let actionBinding: string | undefined;
  let authoredInputs: AuthoredInputs | undefined;
  const startingPage = new URL(url);
  const displayUrl = startingPage.origin + startingPage.pathname;
  const startupTimeoutMessage = `Could not open the saved page ${displayUrl} within ${startupTimeout / 1000} seconds. Execution stopped before step 1.`;
  let documentError: string | undefined;
  async function deliverDocument(route: Route, limit: number, reviewed?: DocumentDelivery) {
    // An exact reviewed GET is the only document request that may cross sites.
    // Use a fresh client without browser cookies, Referer or authorisation headers.
    if (reviewed && new URL(route.request().url()).origin !== new URL(activeURL).origin) {
      if (reviewed !== transition || route.request().url() !== transition.url ||
          !safeTransitionAddress(scopeURL,transition.url)) throw new DiscoveryRunFailure("transition");
      const client = await http.newContext();
      try {
        await context.clearCookies();
        const response = await client.get(transition.url,{maxRedirects:0,maxRetries:0,timeout:limit});
        if (!response.ok()) {
          blocked = true;
          documentError = "The reviewed website did not return the exact document. Redirects between websites are blocked.";
          return await route.abort("blockedbyclient");
        }
        reviewed.ok = true;
        await route.fulfill({response});
      } catch {
        blocked = true;
        await route.abort("failed").catch(()=>{});
      } finally { await client.dispose(); }
      return;
    }
    // Only opening the saved page or following its reviewed native link is a repeatable read.
    const deadline = performance.now() + limit;
    const mayRetry = (attempt: number) => attempt === 0 && !blocked && !page.isClosed() && performance.now() < deadline &&
      route.request().method() === "GET" && (!reviewed || (reviewed === transition && transition?.exactAnchor));
    let response;
    for (let attempt = 0; ; attempt++) {
      const remaining = Math.ceil(deadline - performance.now());
      try {
        if (remaining <= 0) throw new errors.TimeoutError("Document deadline expired");
        response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: remaining });
      } catch (error) {
        if (mayRetry(attempt) && /ECONNRESET|socket hang up/i.test(String(error).split("\n", 1)[0])) continue;
        if (error instanceof errors.TimeoutError || /Timeout \d+ms exceeded/.test(String(error))) {
          reviewed?.onTimeout?.();
          documentError = reviewed ? "The reviewed destination did not respond within the step timeout."
            : startupTimeoutMessage;
        } else {
          documentError = reviewed ? "The reviewed destination could not be loaded because the document request failed."
            : "Could not open the saved page because the document request failed before step 1.";
        }
        return route.abort("failed");
      }
      const retryGateway = [502, 504].includes(response.status()) && response.headers()["retry-after"] === undefined && mayRetry(attempt);
      if (!retryGateway) break;
      await response.dispose();
    }
    try {
      if (response.status() >= 400) {
        documentError = reviewed ? `The reviewed destination returned HTTP ${response.status()}.`
          : `Could not open the saved page ${displayUrl}. HTTP ${response.status()} was returned before step 1.`;
      }
      if ((reviewed && !response.ok()) || (response.status() >= 300 && response.status() < 400 && response.headers().location)) {
        const location = response.headers().location;
        if (location && response.status() >= 300 && response.status() < 400) recordAttempt(location, route.request().url());
        blocked = true;
        return await route.abort("blockedbyclient");
      }
      if (reviewed) reviewed.ok = true;
      await route.fulfill({ response });
    } finally {
      // An externally closed browser already releases the response.
      await response.dispose().catch(() => {});
    }
  }
  async function inspectReviewedRedirect(route: Route, reviewed: Transition) {
    let response;
    try { response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: reviewed.remaining() }); }
    catch { /* An unavailable alias cannot authorize another request. */ }
    if (!response) {
      blocked = true;
      return route.abort("failed");
    }
    try {
      const location = response.headers().location;
      reviewed.redirectVerified = !!location && URL.canParse(location, reviewed.entry) &&
        [301, 302, 303, 307, 308].includes(response.status()) &&
        new URL(location, reviewed.entry).href === reviewed.url;
      if (location && !reviewed.redirectVerified) recordAttempt(location, reviewed.entry);
      blocked ||= !reviewed.redirectVerified;
      // Release the alias without exposing an unchecked redirect chain to Chromium.
      await route.abort(reviewed.redirectVerified ? "aborted" : "blockedbyclient");
    } finally {
      await response.dispose().catch(() => {});
    }
  }

  // Popup reports identify the reviewed page. activeURL may contain submitted GET fields.
  const windowEvents: FlowWindowEvent[] = [];
  const closingWindows = new Set<Promise<void>>();
  let activeClick: string | undefined;
  const openings: FlowWindowEvent[] = [];
  // Chromium supplies the user-gesture bit on the opener's windowOpen event.
  // A page-created event alone cannot identify a triggering step.
  const session = await context.newCDPSession(page).catch(() => undefined);
  if (session) {
    session.on("Page.windowOpen", ({userGesture}) => {
      if (windowEvents.length >= 12) return;
      const event = {sourceUrl:scopeURL, closedByRunner:false, ...(userGesture && activeClick && {stepId:activeClick})};
      openings.push(event);
      windowEvents.push(event);
    });
    session.on("Page.navigatedWithinDocument", ({ frameId, url, navigationType }) => {
      const reviewed = fragmentClick;
      if (!reviewed || frameId !== reviewed.frameId) return;
      if (navigationType === "fragment" && url === reviewed.url && !reviewed.arrived) reviewed.arrived = true;
      else blocked = true;
    });
    await session.send("Page.enable").catch(() => {});
  }
  context.on("page", unexpected => {
    blocked = true;
    const closing = (async () => {
      const opener = await unexpected.opener().catch(() => null);
      const matched = opener === page && openings.length === 1 ? openings.pop() : undefined;
      const event: FlowWindowEvent = matched ?? {closedByRunner:false, ...(opener === page && {sourceUrl:scopeURL})};
      if (!matched && windowEvents.length < 12) windowEvents.push(event);
      const reached = canonicalDiscoveryPageURL(unexpected.url());
      if (reached && reached === unexpected.url() && new URL(reached).origin === startingPage.origin) event.reachedUrl = reached;
      if (!unexpected.isClosed()) await unexpected.close().then(() => { event.closedByRunner = true; }).catch(() => {});
    })();
    closingWindows.add(closing);
    void closing.finally(() => closingWindows.delete(closing));
  });
  page.on("framenavigated", frame => {
    if (frame !== page.mainFrame()) return;
    // The CDP event must independently confirm a native fragment transition.
    if (fragmentClick && frame.url() === fragmentClick.url) return;
    void authoredInputs?.dispose().catch(() => {});
    authoredInputs = undefined;
    const reviewed = transition ?? nativeAction;
    if (reviewed?.requested && !reviewed.committed && frame.url() === reviewed.url) {
      reviewed.committed = true;
      resourceOrigin = new URL(reviewed.url).origin;
    }
    else if (transition?.exactAnchor && !transition.requested && !transition.routedInPlace &&
        frame.url() === transition.url) transition.routedInPlace = true;
    else if (reviewed?.committed || frame.url() !== activeURL) blocked = true;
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
    let reviewed: DocumentDelivery | undefined;
    if (mainDocument && !blocked && request.method() === "GET" && transition) {
      if (!transition.requested && !transition.routedInPlace && request.url() === transition.entry) {
        if (transition.entry !== transition.url) {
          transition.requested = true;
          document = inspectReviewedRedirect(route, transition);
          return document;
        }
        reviewed = transition;
      } else if (transition.followingRedirect && !transition.redirectRequested && request.url() === transition.url) {
        transition.redirectRequested = true;
        reviewed = transition;
      }
    } else if (nativeAction?.triggered && !nativeAction.requested && mainDocument && !blocked &&
        request.method() === nativeAction.method && request.url() === nativeAction.url &&
        request.isNavigationRequest() && request.resourceType() === "document") {
      if (nativeAction.method === "GET") reviewed = nativeAction;
      else {
        const headers = request.headers();
        const body = request.postData() ?? "";
        if (headers.origin === new URL(activeURL).origin &&
            headers["content-type"]?.split(";")[0].trim().toLowerCase() === nativeFormEncoding &&
            Buffer.byteLength(body) <= nativeFormLimit &&
            createHash("sha256").update(body).digest("hex") === nativeAction.fingerprint) reviewed = nativeAction;
      }
    }
    if (reviewed) {
      reviewed.requested = true;
      try { document = deliverDocument(route, reviewed.remaining(), reviewed); }
      catch {
        if (reviewed.onTimeout) {
          reviewed.onTimeout();
          return route.abort("aborted");
        }
        blocked = true;
        return route.abort("timedout");
      }
      return document;
    }
    if (!mainDocument || !initialRequest || request.url() !== url || request.method() !== "GET") {
      if (mainDocument) recordAttempt(request.url());
      blocked = true;
      return route.abort("blockedbyclient");
    }
    initialRequest = false;
    document = deliverDocument(route, startupTimeout);
    await document;
  });
  async function waitForDocumentBody(remaining: () => number) {
    // A commit proves the address and response. Charge parser work before the
    // body exists to the initiating navigation, within its original deadline.
    try {
      const ready = await page.waitForFunction(() => window.document.body !== null, undefined, { timeout: remaining() });
      await ready.dispose();
    } catch (error) {
      if (error instanceof errors.TimeoutError)
        throw new DiscoveryRunFailure("timeout", "The reviewed document body was unavailable within the step timeout.");
      throw error;
    }
  }
  async function check() {
    // A browser round trip surfaces same-document history/hash changes.
    if (blocked || await page.evaluate(() => location.href) !== activeURL || blocked)
      throw new DiscoveryRunFailure("navigation");
  }
  return {
    beginClick(id:string) { activeClick = id; },
    endClick() { activeClick = undefined; },
    async windowEvidence() { await Promise.allSettled(closingWindows); return windowEvents; },
    resourceOrigin: () => resourceOrigin,
    url: () => activeURL,
    scope: () => scopeURL,
    blocked: () => blocked,
    documentError: () => documentError,
    startupTimeoutMessage,
    attemptedUrl: () => attemptedUrl,
    // The document can finish navigating before its intercepted response is released.
    async settle() { await document.catch(() => {}); },
    check,
    async rememberTextFill(handle: ElementHandle, value: string) {
      if (!await handle.evaluate(node => (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) && !!node.form)) return;
      authoredInputs ??= await handle.evaluateHandle(() => new WeakMap<HTMLInputElement | HTMLTextAreaElement, AuthoredInput>());
      await handle.evaluate((node, { inputs, value }) => {
        if ((node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) && node.form && node.isConnected)
          inputs.set(node, { form: node.form, name: node.name, value: value.replace(/\r\n?/g, "\n") });
      }, { inputs: authoredInputs, value });
    },
    async clickSameDocumentLink(handle: ElementHandle, fingerprint: string, click: () => Promise<void>) {
      const destination = await reviewedSameDocumentLink(handle, activeURL, fingerprint);
      await check();
      if (!session) throw new DiscoveryRunFailure("fragmentNavigation");
      const { frameTree } = await session.send("Page.getFrameTree");
      const evidence = await handle.evaluateHandle((node, { source, destination }) => {
        let accepted = false;
        const verify = (event: Event) => {
          if (!event.isTrusted) return;
          const target = node instanceof HTMLAnchorElement
            ? node.target || node.ownerDocument.querySelector("base[target]")?.getAttribute("target") : undefined;
          accepted = node instanceof HTMLAnchorElement && node.isConnected && event.composedPath().includes(node) &&
            location.href === source && node.href === destination && !node.hasAttribute("download") &&
            (!target || target.toLowerCase() === "_self");
          if (!accepted) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        };
        window.addEventListener("click", verify, { capture: true, once: true });
        return { accepted: () => accepted, remove: () => window.removeEventListener("click", verify, true) };
      }, { source: activeURL, destination });
      const reviewed = { url: destination, frameId: frameTree.frame.id, arrived: false };
      fragmentClick = reviewed;
      try {
        await click();
        // Read the live frame on the same session that delivers navigation evidence.
        const { frameTree: observed } = await session.send("Page.getFrameTree");
        const actual = observed.frame.url + (observed.frame.urlFragment ?? "");
        if (blocked || actual !== (reviewed.arrived ? destination : activeURL))
          throw new DiscoveryRunFailure("fragmentNavigation");
        if (!await evidence.evaluate(state => state.accepted())) throw new DiscoveryRunFailure("identityChanged");
        activeURL = actual;
        await check();
      } finally {
        fragmentClick = undefined;
        await evidence.evaluate(state => state.remove()).catch(() => {});
        await evidence.dispose().catch(() => {});
      }
    },
    async clickNativeDocument(handle: ElementHandle, type: "button" | "link", click: (timeoutMs?: number, noWaitAfter?: boolean) => Promise<void>,
      remaining: () => number, stepTimeoutMs: number, destination?: string, getActionFingerprint?: string) {
      const form = type === "button" ?
        await nativeFormRequest(handle, activeURL, scopeURL, destination, authoredInputs, getActionFingerprint) : undefined;
      if (getActionFingerprint && !form) throw new DiscoveryRunFailure("identityChanged");
      if (type === "button" && !form && !getActionFingerprint && await handle.evaluate((node, address) => {
        if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement) || node.type !== "submit" || !node.form) return false;
        const method = node.hasAttribute("formmethod") ? node.formMethod : node.form.method;
        const target = new URL(node.hasAttribute("formaction") ? node.formAction : node.form.action);
        const source = new URL(address);
        return method === "get" && target.origin === source.origin && target.pathname !== source.pathname;
      }, scopeURL)) throw new DiscoveryRunFailure("navigationReview");
      const selfLink = !destination && type === "link" && await handle.evaluate((node, url) =>
        node instanceof HTMLAnchorElement && node.isConnected && node.href === url, activeURL);
      if (!form && !selfLink) return false;
      await check();
      if (!actionBinding) {
        actionBinding = "__samePageAction" + randomUUID().replaceAll("-", "");
        await page.exposeBinding(actionBinding, ({ frame }, nonce: string) => {
          if (frame === page.mainFrame() && nativeAction && nativeAction.nonce === nonce) nativeAction.triggered = true;
        });
      }
      const reviewed: NativeAction = { ...(form ?? { method: "GET", url: activeURL }), nonce: randomUUID(), triggered: false,
        requested: false, committed: false, ok: false, remaining, timedOut: false, onTimeout: () => { reviewed.timedOut = true; } };
      const cleanup = await handle.evaluateHandle((node, { binding, nonce, selfLink, url }) => {
        const grant = (window as unknown as Record<string, (nonce: string) => Promise<void>>)[binding];
        let clicked = false;
        const trackClick = (event: MouseEvent) => {
          clicked = event.isTrusted && event.composedPath().includes(node);
          if (!selfLink || !clicked || event.defaultPrevented || event.button !== 0 ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (!(node instanceof HTMLAnchorElement) || !node.isConnected || node.href !== url || location.href !== url ||
              node.hasAttribute("download") || node.closest("[data-sensitive],[data-private]")) return;
          const target = node.target || node.ownerDocument.querySelector("base[target]")?.getAttribute("target");
          if (!target || target.toLowerCase() === "_self") void grant(nonce).catch(() => {});
        };
        const trackSubmit = (event: SubmitEvent) => {
          if (clicked && event.isTrusted && event.submitter === node) void grant(nonce).catch(() => {});
        };
        // Observe link clicks after target handlers so preventDefault can cancel the grant.
        window.addEventListener("click", trackClick, !selfLink);
        if (!selfLink) window.addEventListener("submit", trackSubmit, true);
        return () => {
          window.removeEventListener("click", trackClick, !selfLink);
          if (!selfLink) window.removeEventListener("submit", trackSubmit, true);
        };
      }, { binding: actionBinding, nonce: reviewed.nonce, selfLink, url: activeURL });
      nativeAction = reviewed;

      const requestArrival = page.waitForEvent("request", {
        predicate: request => request.isNavigationRequest() && request.url() === reviewed.url,
        timeout: Math.min(250, remaining()),
      }).catch(() => undefined);
      try {
        await click(remaining(), true);
        if (!reviewed.requested && !blocked) {
          // The click dispatch and guarded route callback can be delivered on different turns.
          await requestArrival;
          await page.evaluate(() => undefined).catch(() => {});
        }
        if (blocked) throw new DiscoveryRunFailure(destination ? "transition" : "navigation");
        if (!reviewed.requested) {
          if (destination) throw new DiscoveryRunFailure("transition");
          return true;
        }
        await document;
        remaining();
        if (!reviewed.ok || blocked) throw new DiscoveryRunFailure("navigation");
        // A URL wait alone can succeed on the old document because the URL is the same.
        if (!reviewed.committed) await page.waitForEvent("framenavigated", {
          predicate: frame => frame === page.mainFrame() && reviewed.committed,
          timeout: remaining(),
        });
        if (reviewed.method === "GET" && reviewed.url !== activeURL) await waitForDocumentBody(remaining);
        activeURL = reviewed.url;
        scopeURL = destination ?? form?.destination ?? scopeURL;
        await check();
        return true;
      } catch (error) {
        if (reviewed.timedOut) throw discoveryStepTimeout(stepTimeoutMs);
        if (!blocked && reviewed.requested) remaining();
        if (!blocked && error instanceof errors.TimeoutError) throw discoveryStepTimeout(stepTimeoutMs);
        throw error;
      } finally {
        nativeAction = undefined;
        await cleanup.evaluate(stop => stop()).catch(() => {});
        await cleanup.dispose().catch(() => {});
      }
    },
    async follow(destination: string, click: (timeoutMs?: number, noWaitAfter?: boolean) => Promise<void>, remaining: () => number, source = url, entry = destination,
      anchor?: ElementHandle) {
      await check();
      const origin = new URL(source).origin;
      if (scopeURL !== source || canonicalDiscoveryPageURL(destination) !== destination || destination === source ||
          canonicalDiscoveryPageURL(entry) !== entry || entry === source ||
          !safeTransitionAddress(source,destination) || (new URL(destination).origin !== origin && entry !== destination) ||
          !matchesReviewedLinkEntry(entry, destination)) throw new DiscoveryRunFailure("transition");
      // An exact native anchor can also be handled by the site's router.
      // Retain the source document and prove the trusted click on that anchor.
      const clickEvidence = entry === destination && anchor ? await anchor.evaluateHandle((node, { activeURL, destination }) => {
        if (!(node instanceof HTMLAnchorElement) || node.href !== destination) return null;
        let accepted = false;
        const observe = (event: MouseEvent) => {
          if (event.isTrusted && event.button === 0 && event.composedPath().includes(node) &&
              node.isConnected && node.href === destination && location.href === activeURL) accepted = true;
        };
        window.addEventListener("click", observe, true);
        return { accepted: () => accepted, remove: () => window.removeEventListener("click", observe, true) };
      }, { activeURL, destination }) : undefined;
      const exactAnchor = !!await clickEvidence?.evaluate(evidence => evidence !== null);
      const reviewed: Transition = { url: destination, entry, requested: false, committed: false, ok: false, remaining,
        redirectVerified: false, followingRedirect: false, redirectRequested: false, exactAnchor, routedInPlace: false };
      transition = reviewed;
      try {
        if (entry !== destination) {
          await click(remaining());
          await document;
          if (blocked || !reviewed.redirectVerified) throw new DiscoveryRunFailure("transition");
          reviewed.followingRedirect = true;
          // The real click received a redirect to this exact reviewed destination.
          // Issue that GET under the same guard so a second redirect is rejected.
          await page.goto(destination, { referer: source, waitUntil: "commit", timeout: remaining() });
        } else await click(remaining(), true);
        if (blocked) throw new DiscoveryRunFailure("transition");
        await page.waitForURL(url => url.href === destination, { waitUntil: "commit", timeout: remaining() });
        await document;
        remaining();
        const inPlace = reviewed.routedInPlace && !reviewed.requested &&
          await clickEvidence?.evaluate(evidence => evidence?.accepted() === true).catch(() => false);
        if (blocked || page.url() !== destination || (!inPlace && !(reviewed.ok && reviewed.committed)))
          throw new DiscoveryRunFailure("transition");
        if (!inPlace) await waitForDocumentBody(remaining);
        scopeURL = activeURL = destination;
        await check();
      } catch (error) {
        if (error instanceof DiscoveryRunFailure && error.reason === "timeout" || error instanceof errors.TimeoutError)
          throw error;
        throw new DiscoveryRunFailure("transition");
      } finally {
        transition = undefined;
        await clickEvidence?.evaluate(evidence => evidence?.remove()).catch(() => {});
        await clickEvidence?.dispose().catch(() => {});
      }
    },
  };
}

export async function setFlowCheckbox(handle: ElementHandle, checked: boolean, remaining?: () => number) {
  const labelHandle = await handle.evaluateHandle((node, checked) => {
    if (!(node instanceof HTMLInputElement) || node.type !== "checkbox" || node.checked === checked ||
        node.matches(":disabled") || node.labels?.length !== 1) return null;
    const label = node.labels[0];
    if (!label.isConnected || label.control !== node || label.closest('[inert],[aria-disabled="true"],[data-sensitive],[data-private]') ||
        label.querySelectorAll('a[href],button,select,textarea,input,[contenteditable],[role=button],[role=link]').length !==
          (label.contains(node) ? 1 : 0)) return null;
    const bounds = node.getBoundingClientRect();
    const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    const coveredByLabel = hit && hit !== node && label.contains(hit);
    return coveredByLabel || getComputedStyle(node).opacity === "0" ? label : null;
  }, checked);
  try {
    const label = labelHandle.asElement();
    if (!label) {
      await handle.setChecked(checked, { timeout: remaining?.() });
      return;
    }
    // A native label activates its associated checkbox with a normal click.
    // Never click both the label and input or report a pass without the new state.
    const guard = await handle.evaluateHandle((node, label) => {
      let blocked = false;
      const verify = (event: Event) => {
        if (!event.isTrusted || !event.composedPath().includes(label)) return;
        if (label instanceof HTMLLabelElement && label.control === node && node.isConnected &&
            !(node as HTMLElement).matches(":disabled") && !label.closest("[inert],[data-sensitive],[data-private]")) return;
        blocked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const events = ["pointerdown", "mousedown", "click"];
      for (const event of events) window.addEventListener(event, verify, true);
      return { blocked: () => blocked, remove: () => events.forEach(event => window.removeEventListener(event, verify, true)) };
    }, label);
    try {
      await label.click({ timeout: remaining?.() });
      if (await guard.evaluate(state => state.blocked()) || !await handle.evaluate((node, checked) =>
        node instanceof HTMLInputElement && node.isConnected && node.checked === checked, checked))
        throw new DiscoveryRunFailure("action");
    } finally {
      await guard.evaluate(state => state.remove()).catch(() => {});
      await guard.dispose().catch(() => {});
    }
  } finally { await labelHandle.dispose().catch(() => {}); }
}

export async function reviewedDiscoveredLink(handle: ElementHandle, current: string, fingerprint?: string) {
  if (!fingerprint) return;
  const href = await handle.evaluate(node => node instanceof HTMLAnchorElement ? node.href : undefined);
  if (!href || canonicalDiscoveryPageURL(href) !== href || new URL(href).origin !== new URL(current).origin ||
      createHash("sha256").update(href).digest("hex") !== fingerprint)
    throw new DiscoveryRunFailure("identityChanged");
  return href === current ? undefined : href;
}

export async function reviewedTransitionEntry(target: ElementHandle | undefined, url: string, destination: string) {
  if (!target) return destination;
  const href = await target.evaluate((node, url) => {
    if (!node.isConnected || location.href !== url) return null;
    return node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement ? node.href : undefined;
  }, url);
  if (href === undefined) return destination;
  if (!href || canonicalDiscoveryPageURL(href) !== href || !safeTransitionAddress(url,href) ||
      !matchesReviewedLinkEntry(href, destination)) {
    throw new DiscoveryRunFailure("transition");
  }
  return href;
}

export async function clickReviewedButtonPosition(page: Page, target: SavedButtonPosition, url: string, remaining: () => number) {
  if (page.url() !== url) throw new DiscoveryRunFailure("positionGroup");
  const groupSelector = `[id="${target.groupId}"]`;
  const group = page.locator(groupSelector);
  if (await group.count() !== 1) throw new DiscoveryRunFailure("positionGroup");
  const choice = await group.evaluateHandle((node, { groupTag, label, position }) => {
    if (node.localName !== groupTag) return { count: -1, button: null };
    const matches = Array.from(node.querySelectorAll("button"))
      .filter(button => button.textContent?.replace(/\s+/g, " ").trim() === label);
    return { count: matches.length, button: matches[position - 1] ?? null };
  }, target);
  const element = await choice.getProperty("button");
  try {
    const count = await choice.evaluate(value => value.count);
    if (count < 0) throw new DiscoveryRunFailure("positionGroup");
    if (count !== target.count) throw new DiscoveryRunFailure("positionChanged",
      `Expected exactly ${target.count} ${target.label} buttons in #${target.groupId}. Found ${count}.`);
    const pinned = element.asElement();
    if (!pinned || !await pinned.isVisible() || !await pinned.isEnabled()) throw new DiscoveryRunFailure("positionChanged");
    // Wait for Playwright actionability on the chosen handle, then guard the actual input events.
    await pinned.click({ trial: true, timeout: remaining() });
    const guard = await pinned.evaluateHandle((button, { groupSelector, contract, url }) => {
      const valid = () => {
        const groups = document.querySelectorAll(groupSelector);
        const group = groups[0];
        if (location.href !== url || groups.length !== 1 || group.localName !== contract.groupTag) return false;
        const matches = Array.from(group.querySelectorAll("button"))
          .filter(item => item.textContent?.replace(/\s+/g, " ").trim() === contract.label);
        return matches.length === contract.count && matches[contract.position - 1] === button &&
          button instanceof HTMLButtonElement && !button.form && button.isConnected &&
          !button.matches(":disabled") && !button.closest('[inert],[aria-disabled="true"],[data-sensitive],[data-private]') &&
          button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      };
      let attempted = false, blocked = !valid();
      const eventTypes = ["pointerdown", "mousedown", "click"];
      const check = (event: Event) => {
        if (!event.isTrusted || attempted) return;
        blocked ||= !valid() || !event.composedPath().includes(button);
        if (blocked) {
          event.preventDefault();
          event.stopImmediatePropagation();
        } else if (event.type === "click") attempted = true;
      };
      for (const type of eventTypes) window.addEventListener(type, check, true);
      return { initiallyBlocked: blocked, accepted: () => attempted && !blocked,
        remove: () => { for (const type of eventTypes) window.removeEventListener(type, check, true); } };
    }, { groupSelector, contract: target, url });
    try {
      if (await guard.evaluate(state => state.initiallyBlocked)) throw new DiscoveryRunFailure("positionChanged");
      await pinned.click({ timeout: remaining() });
      if (!await guard.evaluate(state => state.accepted())) throw new DiscoveryRunFailure("positionChanged");
    } finally {
      await guard.evaluate(state => state.remove()).catch(() => {});
      await guard.dispose();
    }
  } finally {
    await element.dispose();
    await choice.dispose();
  }
}

/** Pin one verified handle before the interaction can wait for actionability. */
export async function pinFlowTarget(locator: Locator, target: FlowTarget,
  kind: TestAction["kind"], url: string, attachmentWaitMs = 0, wait?: FlowTargetWait, destination?: string) {
  const { type, identityFingerprint, targetSourceUrl, sameDocumentLinkFingerprint } = target;
  if (targetSourceUrl && new URL(targetSourceUrl).origin !== new URL(url).origin)
    throw new DiscoveryRunFailure("identityChanged");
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
    const eligible = await handle.evaluate((node, { type, kind, url, destination, sameDocumentLinkFingerprint, flowTextInputTypes, sensitiveFlowAutocomplete, flowNativeValueInputs, demoFileInputId }) => {
      if (!(node instanceof HTMLElement) || !node.isConnected || node.ownerDocument !== document) return "identityChanged" as const;
      const sensitive = new RegExp(sensitiveFlowAutocomplete);
      const sensitiveAutocomplete = (element: Element) =>
        (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitive.test(token));
      const control = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement ||
        node instanceof HTMLButtonElement || node instanceof HTMLSelectElement;
      const form = control ? node.form ?? node.closest("form") : node.closest("form");
      if (form && Array.from(form.elements).some(element =>
        (element instanceof HTMLInputElement && element.type === "password") || sensitiveAutocomplete(element)))
        return "protectedForm" as const;
      const role = (node.getAttribute("role") ?? "").split(/\s+/)[0];
      if (type === "file") return kind === "click" && node instanceof HTMLInputElement && node.type === "file" &&
        node.id === demoFileInputId && !node.multiple && !sensitiveAutocomplete(node);
      if (type === "disclosure") return (kind === "check" || kind === "uncheck") && node.localName === "summary" &&
        node.parentElement instanceof HTMLDetailsElement && node.parentElement.querySelector(":scope > summary") === node;
      if (type === "switch") return (kind === "check" || kind === "uncheck") && node instanceof HTMLInputElement &&
        node.type === "checkbox" && role === "switch" && !node.indeterminate && !sensitiveAutocomplete(node);
      if (type === "option") return kind === "click" && role === "option" &&
        (node.localName === "li" || node.localName === "div") &&
        node.parentElement?.getAttribute("role") === "listbox" && !node.closest('[hidden],[aria-hidden="true"]') &&
        !node.isContentEditable;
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
        const effectiveTarget = link.target || document.querySelector("base[target]")?.getAttribute("target");
        if (destination) {
          if (kind !== "click" || (effectiveTarget && effectiveTarget.toLowerCase() !== "_self") ||
              !URL.canParse(link.href)) return "transition" as const;
          const source = new URL(url), entry = new URL(link.href), expected = new URL(destination);
          const parent = entry.pathname.replace(/\/$/, "");
          const reviewedEntry = entry.href === expected.href || !entry.search && !expected.search && !!parent && expected.pathname.startsWith(parent + "/");
          return reviewedEntry && entry.origin === expected.origin && entry.href !== source.href &&
            !entry.username && !entry.password && !entry.hash ? true : "transition" as const;
        }
        if (sameDocumentLinkFingerprint) return kind === "click" && link instanceof HTMLAnchorElement;
        if (link.href === url) return true;
        if (kind !== "click" || (effectiveTarget && effectiveTarget.toLowerCase() !== "_self") || !URL.canParse(link.href)) return false;
        const source = new URL(url), targetURL = new URL(link.href);
        if (targetURL.origin === source.origin && targetURL.protocol === source.protocol &&
            targetURL.href !== source.href && !targetURL.hash && !targetURL.username && !targetURL.password) return "sameSiteNavigation" as const;
        return false;
      }
      return (type === "button" && role === "button") ||
        (type === "link" && role === "link") || (type === "checkbox" && role === "checkbox");
    }, { type, kind, url, destination, sameDocumentLinkFingerprint, flowTextInputTypes, sensitiveFlowAutocomplete, flowNativeValueInputs, demoFileInputId: discoveryDemoAttachment.inputId });
    if (eligible === "identityChanged") throw new DiscoveryRunFailure(wait ? eligible : "changed");
    if (eligible === "protectedForm") throw new DiscoveryRunFailure(eligible);
    if (!eligible) throw new DiscoveryRunFailure("changed");
    const state = await handle.evaluate((node, action) => {
      if (!(node instanceof HTMLElement)) return;
      if (node.matches(":disabled") || node.closest('[aria-disabled="true"],[inert]')) return "disabled" as const;
      if (action === "fill" && node.matches('[aria-readonly="true"],input[readonly],textarea[readonly]')) return "read-only" as const;
    }, kind) ?? (!await handle.isVisible() ? "hidden" : !await handle.isEnabled() ? "disabled" : undefined);
    if (!identityFingerprint) throw new DiscoveryRunFailure("identityMissing");
    if (await readPinnedDiscoveryIdentity(locator.page(), handle, url, identityFingerprint, targetSourceUrl) !== identityFingerprint)
      throw new DiscoveryRunFailure("identityChanged");
    if (eligible === "transition" || eligible === "sameSiteNavigation" && !target.linkDestinationFingerprint) throw new DiscoveryRunFailure(eligible);
    if (sameDocumentLinkFingerprint) await reviewedSameDocumentLink(handle, url, sameDocumentLinkFingerprint);
    return state;
  }

  let pinned: ElementHandle | undefined;
  try {
    if (!wait) {
      pinned = await uniqueTarget();
      if (!pinned && attachmentWaitMs > 0) {
        // Wait for attachment, then recheck uniqueness before pinning the reviewed control.
        try { await locator.first().waitFor({ state: "attached", timeout: attachmentWaitMs }); }
        catch (error) {
          if (error instanceof errors.TimeoutError) throw new DiscoveryRunFailure("missing");
          throw error;
        }
        pinned = await uniqueTarget();
      }
      if (!pinned) throw new DiscoveryRunFailure("missing");
      let state = await unavailable(pinned);
      // A preceding action can briefly disable or hide the same reviewed button.
      // Recheck the pinned node and identity within the existing post-action allowance.
      if (type === "button" && kind === "click" && state && attachmentWaitMs) {
        const deadline = performance.now() + attachmentWaitMs;
        while (state && performance.now() < deadline) {
          await delay(Math.min(70, Math.max(0, deadline - performance.now())));
          if (locator.page().url() !== url) throw new DiscoveryRunFailure("navigation");
          state = await unavailable(pinned);
        }
      }
      if (state) throw new DiscoveryRunFailure(state === "hidden" ? "hidden" : "changed");
      return pinned;
    }

    if (!identityFingerprint) throw new DiscoveryRunFailure("identityMissing");
    const matchesReviewedActivation = (handle: ElementHandle) => readPinnedDiscoveryIdentity(
      locator.page(), handle, url, identityFingerprint, targetSourceUrl, true,
    ).then(fingerprint => fingerprint === identityFingerprint);
    let verified = false;
    while (true) {
      wait.signal?.throwIfAborted();
      await wait.checkPage();
      const found = await uniqueTarget();
      if (!pinned) pinned = found;
      else {
        // Once present, keep the verified handle even if another element takes its position.
        if (!found) throw new DiscoveryRunFailure("identityChanged");
        let keepReplacement = false;
        try {
          if (!await pinned.evaluate((node, match) => node === match, found)) {
            // A predecessor wait may re-render an initially disabled control with the same reviewed activation identity.
            if (!wait.waitForIdentity || !await matchesReviewedActivation(found))
              throw new DiscoveryRunFailure("identityChanged");
            await pinned.dispose();
            pinned = found;
            keepReplacement = true;
          }
        } finally { if (!keepReplacement) await found.dispose(); }
      }
      let state: UnavailableTarget | undefined = "missing";
      let awaitingIdentity = false;
      if (pinned) {
        try {
          state = await unavailable(pinned);
          verified = true;
        } catch (error) {
          if (!wait.waitForIdentity || !(error instanceof DiscoveryRunFailure) || error.reason !== "identityChanged")
            throw error;
          if (verified) {
            // The node can detach between resolving its locator and checking its state.
            // Keep the strict failure for a live node whose reviewed identity changed.
            if (await pinned.evaluate(node => node.isConnected)) throw error;
            const replacement = await uniqueTarget();
            if (!replacement) throw error;
            let keepReplacement = false;
            try {
              if (!await matchesReviewedActivation(replacement)) throw error;
              await pinned.dispose();
              pinned = replacement;
              keepReplacement = true;
              state = await unavailable(pinned);
            } finally { if (!keepReplacement) await replacement.dispose(); }
          } else {
            // Nothing is actionable until the new, unique fingerprint matches.
            await pinned.dispose();
            pinned = undefined;
            awaitingIdentity = true;
          }
        }
      }
      const remaining = wait.deadline - performance.now();
      if (remaining <= 0) {
        if (awaitingIdentity) throw new DiscoveryRunFailure("identityChanged");
        throw discoveryStepTimeout(wait.timeoutMs, state);
      }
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
