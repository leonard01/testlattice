import { chromium, type Browser } from "playwright";
import { installBrowserRequestPolicy } from "./browser-request-policy.js";

/** Bounded, untrusted application context supplied to a test-design model. */
export interface PageSnapshot {
  url: string;
  title: string;
  headings: string[];
  controls: Array<{
    kind: string;
    name: string;
    type?: string;
    placeholder?: string;
    label?: string;
    /** Initial text of a live region, not its accessible name. */
    currentText?: string;
    /** Visible link text is distinct from its accessible name. */
    visibleText?: string;
    options?: Array<{ label: string; value?: string; disabled?: boolean }>;
    container?: { role: "listitem" | "article" | "row" | "group"; texts: string[] };
    hidden?: boolean;
    disabled?: boolean;
  }>;
  statusText: string[];
  sampleText: string[];
  /** Initial navigation/inspection evidence; no full DOM or cross-origin URLs. */
  inspection?: {
    mainDocumentStatus: number | null;
    blockedCrossOriginRequests: number;
    allowedCrossOriginRequests: number;
    /** Local diagnostics: request types only, no cross-origin URLs. */
    blockedRequestKinds?: Record<string, number>;
    pageErrors: number;
    /** Local diagnostic only; never pass exception messages to a hosted model. */
    pageErrorSummaries?: string[];
  };
}

export function ensureAllowedNavigation(destination: string, base: URL): URL {
  // For this tool, a bare "/" in a test script means "open the configured
  // application entry", not necessarily the website domain root. This is
  // important for apps hosted at /todomvc/#/, /app/, etc. All other paths,
  // hashes and absolute URLs retain normal URL-resolution semantics.
  const url = destination === "/" ? new URL(base.href) : new URL(destination, base);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username || base.password ||
    !["http:", "https:"].includes(url.protocol) ||
    url.origin !== base.origin ||
    url.username || url.password
  ) {
    throw new Error("URL must remain on the configured HTTP(S) application origin");
  }
  return url;
}

/**
 * Bounded, privacy-filtered first-line error summary. Never expose stacks,
 * resource URLs, tokens or long application-controlled messages.
 */
export function summarizePageError(error: Error): string {
  const type = /^[A-Za-z][A-Za-z0-9]*Error$/.test(error.name) ? error.name : "JavaScript error";
  const safe = (error.message ?? "").split(/\r?\n/, 1)[0]
    .replace(/https?:\/\/[^\s\u0022\u0027<>]+/gi, "[URL redacted]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email redacted]")
    .replace(/\b(password|token|secret|api[_ -]?key|authorization)\s*[:=]\s*(?:\u0022[^\u0022]*\u0022|\u0027[^\u0027]*\u0027|[^\s,;]+)/gi, "$1=[redacted]")
    .replace(/\b[A-Za-z0-9_-]{30,}\b/g, "[opaque value redacted]")
    .replace(/\s+/g, " ").trim().slice(0, 160);
  return safe ? type + ": " + safe : type;
}

export async function inspectApplication(
  baseURL: string,
  suppliedBrowser?: Browser,
): Promise<PageSnapshot> {
  const destination = ensureAllowedNavigation(baseURL, new URL(baseURL));
  const browser = suppliedBrowser ?? (await chromium.launch());
  const context = await browser.newContext({ serviceWorkers: "block" });
  context.setDefaultNavigationTimeout(10_000);
  const resourceCounts = {
    blockedCrossOriginRequests: 0,
    allowedCrossOriginRequests: 0,
    blockedRequestKinds: {} as Record<string, number>,
  };
  let pageErrors = 0;
  const pageErrorSummaries: string[] = [];
  try {
    await installBrowserRequestPolicy(context, destination.origin, resourceCounts);
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      pageErrors++;
      if (pageErrorSummaries.length < 3) {
        pageErrorSummaries.push(summarizePageError(error));
      }
    });
    const mainDocument = await page.goto(destination.href, { waitUntil: "domcontentloaded" });
    const snapshot = await page.evaluate(() => {
      const clip = (value: string | null | undefined) =>
        (value ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
      const unique = (values: string[], max: number) =>
        [...new Set(values.filter(Boolean))].slice(0, max);
      const associatedLabel = (element: HTMLElement) => clip(
        Array.from((element as HTMLInputElement).labels ?? []).map(label => {
          // Wrapped controls contribute options/content, not the field's label.
          const copy = label.cloneNode(true) as HTMLElement;
          copy.querySelectorAll("input,select,textarea,button,output").forEach(control => control.remove());
          return copy.textContent;
        }).join(" "),
      );
      const accessibleName = (element: HTMLElement) => {
        const referenced = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/)
          .map(id => document.getElementById(id)?.textContent ?? "").join(" ");
        const type = element.getAttribute("type")?.toLowerCase();
        const role = element.getAttribute("role");
        // Status text is mutable content, not a role name. Only explicit
        // labelling can identify the same live region before and after a change.
        if (role === "status" || role === "alert" || element.tagName === "OUTPUT") {
          return clip(referenced.trim() || element.getAttribute("aria-label") || associatedLabel(element));
        }
        // Only button-like input values are visible labels. Never read user-entered
        // input values, password contents, hidden-field values or raw link URLs.
        const buttonValue = element.tagName === "INPUT" && ["button","submit","reset"].includes(type ?? "")
          ? element.getAttribute("value") : undefined;
        return clip(referenced || element.getAttribute("aria-label") || associatedLabel(element) ||
          element.getAttribute("alt") || buttonValue ||
          element.getAttribute("placeholder") || element.textContent);
      };
      const isVisible = (node: HTMLElement) => {
        const style = getComputedStyle(node);
        return node.getClientRects().length > 0 && style.visibility !== "hidden" &&
          style.visibility !== "collapse";
      };
      const containerFor = (node: HTMLElement) => {
        const scope = node.parentElement?.closest('li,article,tr,[role="listitem"],[role="article"],[role="row"],[role="group"]');
        if (!scope) return undefined;
        const role = scope.getAttribute("role") ??
          ({LI:"listitem",ARTICLE:"article",TR:"row"} as const)[scope.tagName as "LI" | "ARTICLE" | "TR"];
        if (role !== "listitem" && role !== "article" && role !== "row" && role !== "group") return undefined;
        // Record possible exact descendant text anchors, not an invented accessible name.
        const texts = unique(Array.from(scope.querySelectorAll("span,h1,h2,h3,h4,h5,h6,p,td,th"))
          .filter(el => !el.contains(node) && isVisible(el as HTMLElement))
          .map(el => clip(el.textContent)), 4).map(t => t.slice(0, 80));
        if (!texts.length) return undefined;
        return { role: role as "listitem" | "article" | "row" | "group", texts };
      };
      const controls = Array.from(document.querySelectorAll(
        'button,input:not([type="hidden"]),textarea,select,a[href],summary,[contenteditable="true"],[role="button"],[role="checkbox"],[role="radio"],[role="combobox"],[role="link"],[role="tab"],[role="switch"],[role="slider"],[role="spinbutton"],[role="menuitem"],[role="option"],[role="treeitem"],[role="status"],[role="alert"],[role="tooltip"],output',
      )).slice(0, 60).map((element) => {
        const node = element as HTMLElement;
        const type = node.getAttribute("type") ?? undefined;
        const placeholder = clip(node.getAttribute("placeholder"));
        const label = associatedLabel(node);
        const kind = node.getAttribute("role") ||
          (node.tagName === "A" ? "link" : node.tagName === "OUTPUT" ? "status" :
          node.tagName === "INPUT"
            ? (type === "checkbox" || type === "radio" ? type : ["button","submit","reset","image"].includes(type ?? "") ? "button" : "textbox")
            : node.tagName.toLowerCase());
        const container = containerFor(node);
        const options = node instanceof HTMLSelectElement
          ? Array.from(node.options).slice(0, 12).map(option => {
              // Exact option values are necessary for generation. Omit oversized
              // or URL-like values instead of clipping them into incorrect values.
              const value = option.value;
              return { label: clip(option.label).slice(0, 80),
                ...(value.length <= 80 && !/https?:\/\//i.test(value) ? { value } : {}),
                ...(option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled) ? { disabled: true } : {}) };
            })
          : undefined;
        return {
          kind, name: accessibleName(node),
          ...(kind === "link" && isVisible(node) ? {visibleText: clip(node.innerText)} : {}),
          ...((kind === "status" || kind === "alert") ? { currentText: clip(node.textContent) } : {}),
          ...(type ? { type } : {}),
          ...(placeholder ? { placeholder } : {}),
          ...(label ? { label } : {}),
          ...(options ? { options } : {}),
          ...(container ? { container } : {}),
          ...(!isVisible(node) ? { hidden: true } : {}),
          ...(node.matches(":disabled,[aria-disabled=true]") ? { disabled: true } : {}),
        };
      });
      return {
        url: location.href,
        title: clip(document.title),
        headings: unique(Array.from(document.querySelectorAll("h1,h2,h3"))
          .map((node) => clip(node.textContent)), 20),
        controls,
        statusText: unique(Array.from(document.querySelectorAll("[role=status],[role=alert]"))
          .map((node) => clip(node.textContent)), 20),
        sampleText: unique(Array.from(document.querySelectorAll("p,li,form label,td,th"))
          .filter(node => isVisible(node as HTMLElement))
          .map((node) => clip(node.textContent)), 30),
      };
    });
    return {
      ...snapshot,
      inspection: {
        mainDocumentStatus: mainDocument?.status() ?? null,
        ...resourceCounts,
        pageErrors,
        pageErrorSummaries,
      },
    };
  } finally {
    await context.close();
    if (!suppliedBrowser) await browser.close();
  }
}
