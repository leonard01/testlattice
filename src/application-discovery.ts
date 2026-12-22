import { safeTransitionAddress } from "./browser-request-policy.js";
import { canonicalDiscoveryPageURL, discoveryPageURLLimit, matchesDiscoveryDocument } from "./discovery-page-address.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type ElementHandle, type Page } from "playwright";
import { captureVisibleFlowText } from "./discovery-visible-text.js";
import { ensureAllowedNavigation } from "./inspect.js";
import { browserRequestDecision } from "./browser-request-policy.js";
import { observeWithPreview, type PreviewCapture, type PreviewGeometry, type PreviewStatus } from "./discovery-element-previews.js";
import { discoveryDemoAttachment, flowNativeValueInputs, flowTextInputTypes, isDiscoveryDemoAttachmentPage, sameDocumentFragmentPattern, sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import type { TextFieldFacts } from "./text-field-facts.js";
import { buttonPositionGroup, buttonPositionGroupId, buttonPositionLabel, buttonPositionLimit, type SavedButtonPosition } from "./discovery-button-position.js";

import { maxDiscoveryPageOptions, maxDiscoverySelectOptions, type DiscoverySelectOptions } from "./discovery-select-options.js";

export const discoveryLimits = { nodes: 2000, controls: 200, navigationMs: 10000, pages: 5, urlChars: discoveryPageURLLimit } as const;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const initialControlWaitMs = 1500;
const initialControlSelector = "button,input:not([type=hidden]),select,textarea,a[href],area[href],summary,[contenteditable]:not([contenteditable=false]),[role~=button],[role~=link],[role~=checkbox],[role~=radio],[role~=combobox],[role~=textbox]";

export const discoveryElementActions = {
  button: ["Click"], link: ["Click"], textbox: ["Enter text", "Clear text"],
  checkbox: ["Check", "Uncheck"], radio: ["Select"], dropdown: ["Select option"],
  file: ["Upload file"], slider: ["Set value"], date: ["Select date"], time: ["Set time"],
  number: ["Set value"], option: ["Click"], color: ["Select color"], disclosure: ["Expand", "Collapse"], switch: ["Toggle"],
} satisfies Record<string, string[]>;
type ElementType = keyof typeof discoveryElementActions;
type ElementDescription = {
  text: string;
  source: "Field label" | "Accessible name" | "Nearby text" | "Visible text" | "Placeholder" | "Title" | "Alternative text" | "Element ID" | "Element name";
  context?: string;
  ambiguous?: true;
};
type ElementObservation = {
  type: ElementType;
  visible: boolean;
  disabled: boolean;
  readOnly: boolean;
  flowTextEntry?: true;
  textFieldFacts?: TextFieldFacts;
  flowNativeFormControl?: boolean;
  selectOptions?: Omit<DiscoverySelectOptions, "observedAt">;
  /** Scan evidence for Click authoring. Never grants execution permission. */
  flowClickEligibility?: "supported" | "fragment" | "navigation" | "identity";
  linkDestination?: string;
  sameDocumentLink?: string;
  sameDocumentLinkFingerprint?: string;
  nativeGetAction?: string;
  nativeGetActionFingerprint?: string;
  linkDestinationFingerprint?: string;
  crossOriginLink?: true;
  sharedMaterial?: string;
  sharedIdentity?: string;
  flowFieldEvidence?: "text" | "username" | "password" | "blocked";
  flowUsernameInput?: true;
  flowFieldFingerprint?: string;
  identityFingerprint?: string;
  positionCandidate?: SavedButtonPosition;
  description?: ElementDescription;
  locator: { strategy: "css"; selector: string; matches: 1 };
};

/** Transient interactive controls from a single rendering. A new scan creates new IDs. */
export async function scanPageElements(url: string, browser?: Browser, capture?: PreviewCapture, collectLinks = false, suggestText = false) {
  const observations: ElementObservation[] = [];
  const links: SuggestedPage[] | undefined = collectLinks ? [] : undefined;
  const prominent: string[] | undefined = suggestText ? [] : undefined;
  const report = await discoverApplication(url, browser, undefined, observations, capture, links, prominent);
  return { ...presentElementScan(observations, report, report.pageFingerprint === report.requestedPageFingerprint),
    ...(prominent && { prominent }), ...(links && { suggestedPages: links }) };
}

function presentElementScan(observations: ElementObservation[],
  report: Pick<ApplicationDiscovery, "status" | "limitations" | "observedAt">, requestedPageMatched: boolean) {
  const counts = new Map<ElementType, number>();
  const keys = observations.map(({ type, description }) => description && JSON.stringify([type, description.text, description.context]));
  const descriptions = new Map<string, number>();
  for (const key of keys) if (key) descriptions.set(key, (descriptions.get(key) ?? 0) + 1);
  const elements = observations.map(({ selectOptions, ...observation }, index) => {
    const number = (counts.get(observation.type) ?? 0) + 1;
    counts.set(observation.type, number);
    const key = keys[index];
    if (key && observation.description && (descriptions.get(key) ?? 0) > 1) observation.description.ambiguous = true;
    if (observation.flowClickEligibility === "supported" && !observation.identityFingerprint && !observation.positionCandidate)
      observation.flowClickEligibility = "identity";
    const blocked = observation.flowClickEligibility && observation.flowClickEligibility !== "supported";
    return { ...observation, id: randomUUID(), name: observation.type + number, actions: blocked ? [] : discoveryElementActions[observation.type],
      ...(selectOptions && { selectOptions: { ...selectOptions, observedAt: report.observedAt } }) };
  });
  return { status: report.status, elements, limitations: report.limitations, observedAt: report.observedAt, requestedPageMatched };
}

/** Transient, explicitly requested review material. Never part of a saved report. */
export interface DiscoveryNameCandidate {controlIndex:number;name:string;kind:string}
export interface DiscoveryNameReview {stateId:string;stateFingerprint:string;candidates:DiscoveryNameCandidate[]}
export function discoveryNameReview(report:ApplicationDiscovery,candidates:DiscoveryNameCandidate[]):DiscoveryNameReview|undefined{
 if(!report.stateFingerprint||!candidates.length)return undefined;
 return {stateId:report.source==="guided-dom-observation"?report.pageFingerprint+"-guided-"+report.stateFingerprint:report.pageFingerprint,
  stateFingerprint:report.stateFingerprint,candidates};
}
const candidateKinds=new Set(["button","link","checkbox","radio","combobox","select","textbox","input","textarea","heading","searchbox","tab","switch","summary","menuitem"]);
function candidateName(name:string){
 return name.length<=80&&name.split(/\s+/).length<=8&&/^[\p{L}][\p{L}\p{N} _'-]*(?:[?!:])?$/u.test(name);
}
export interface DiscoveredControl {
  /** Position in this observation, NOT a stable locator or cross-state identity. */
  index: number;
  tag: string;
  kind: string;
  inputType?: string;
  visible: boolean;
  disabled: boolean;
  editable: boolean;
  container?: string;
  /** Local observation fingerprint; names and option values are never persisted. */
  nameFingerprint?: string;
  optionCount?: number;
  link?: { scope: "same-origin" | "external" | "unsupported"; destinationFingerprint?: string };
}
export interface ApplicationDiscovery {
  schemaVersion: 1;
  source: "read-only-dom-observation" | "guided-dom-observation" | "execution-dom-observation";
  /** Structural observation identity, not a proof of semantic state equality. */
  stateFingerprint?: string;
  siteOrigin: string;
  /** Exact requested entry, distinct from an observed redirect destination. */
  requestedPageFingerprint: string;
  pageFingerprint: string;
  observedAt: string;
  status: "observed" | "partial" | "blocked" | "unavailable";
  documentStatus: number | null;
  controls: DiscoveredControl[];
  scannedNodes: number;
  frameCount: number;
  openShadowRootCount: number;
  blockedRequests: number;
  pageErrors: number;
  limitations: string[];
}

/**
 * Explicitly requested single-page inventory. Does not call a model, execute
 * a test, follow links, fill fields, submit forms or replay existing scripts.
 * GET/HEAD are not a guarantee of side-effect-free application behavior.
 * Like the existing browser policy, this is not a network sandbox.
 */
export async function discoverApplication(baseURL: string, suppliedBrowser?: Browser, reviewCandidates?:DiscoveryNameCandidate[], elements?: ElementObservation[], capture?: PreviewCapture, links?: SuggestedPage[], prominent?: string[]): Promise<ApplicationDiscovery> {
  const entry = ensureAllowedNavigation(baseURL, new URL(baseURL));
  const report: ApplicationDiscovery = {
    schemaVersion:1,source:"read-only-dom-observation",siteOrigin:entry.origin,
    requestedPageFingerprint:hash(entry.href),pageFingerprint:hash(entry.href),observedAt:new Date().toISOString(),
    status:"unavailable",documentStatus:null,controls:[],scannedNodes:0,
    frameCount:0,openShadowRootCount:0,blockedRequests:0,pageErrors:0,
    limitations:elements?[]:["Single initial page/state only; links are inventoried, not followed.",
      "Names and destinations are fingerprints; no raw field values, page text or DOM are retained.",
      "Control kinds are DOM-derived candidates, not verified accessible roles or executable locators."],
  };
  const browser = suppliedBrowser ?? await chromium.launch();
  try {
    const context = await browser.newContext({serviceWorkers:"block",acceptDownloads:false});
    try {
      await context.route("**/*", route=>{
        const request=route.request();
        if(!["GET","HEAD"].includes(request.method().toUpperCase()) ||
            browserRequestDecision(request,entry.origin)==="blocked"){
          report.blockedRequests++;
          return route.abort("blockedbyclient");
        }
        return route.fallback();
      });
      // Do not allow a page to send application commands via WebSockets.
      await context.routeWebSocket("**/*",socket=>{report.blockedRequests++;socket.close();});
      const page=await context.newPage();
      page.on("pageerror",()=>{report.pageErrors++;});
      const deadline = performance.now() + discoveryLimits.navigationMs;
      const response = await page.goto(entry.href, {
        waitUntil: elements ? "commit" : "domcontentloaded", timeout: discoveryLimits.navigationMs,
      });
      let incompleteDocument = false;
      if (elements) {
        try {
          await page.waitForLoadState("domcontentloaded", { timeout: Math.max(1, deadline - performance.now()) });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "TimeoutError" ||
              !await page.locator(initialControlSelector).evaluateAll(controls =>
                controls.some(control => control.checkVisibility({visibilityProperty:true}) &&
                  control.getBoundingClientRect().width > 0 && control.getBoundingClientRect().height > 0))) throw error;
          incompleteDocument = true;
        }
      }
      report.documentStatus=response?.status()??null;
      if(new URL(page.url()).origin!==entry.origin){
        report.status="blocked";report.limitations.push("Navigation left the approved origin.");return report;
      }
      if(report.documentStatus!==null&&report.documentStatus>=400){
        report.status="blocked";report.limitations.push("The document returned an HTTP error; no controls were learned.");return report;
      }
      // Page-load handlers may replace a static table with interactive controls.
      // Observe after those handlers when possible, without requiring network idle.
      if (elements && !incompleteDocument && await page.locator("script[src]").count()) {
        try {
          await page.waitForLoadState("load", { timeout: 1500 });
          await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        }
      }
      report.pageFingerprint=hash(page.url());
      const redirected=report.pageFingerprint!==report.requestedPageFingerprint;
      if(redirected)report.limitations.push("The requested URL resolved to a different URL; the requested page was not directly observed.");
      await inventoryPage(page,report,page.url(),reviewCandidates,elements,!!elements,redirected || incompleteDocument || !!entry.search ? undefined : capture, redirected ? undefined : links);
      if (incompleteDocument) {
        capture?.onStatus?.({reason: "unstable"});
        if (report.status === "observed") report.status = "partial";
        report.limitations.push("The page was still loading. Discovery scanned the rendered controls; previews were skipped.");
      }
      if (prominent && !redirected && page.url() === entry.href) {
        const text = await captureVisibleFlowText(page, {authoring:true});
        if (page.url() === entry.href) prominent.push(...(text.prominent ?? []).slice(0,20));
      }
      return report;
    } catch {
      report.limitations.push("Navigation or DOM inspection did not complete; no controls were learned.");
      report.controls=[];elements?.splice(0);report.status="unavailable";return report;
    } finally {await context.close();}
  } finally {if(!suppliedBrowser)await browser.close();}
}

const flowIdentityFingerprint = (url: string, evidence: string) => hash(JSON.stringify(["saved-control/v1", url, evidence]));

/** Shared read-only DOM inspection for the original scan and the pinned live target. */
async function inspectDiscoveryDocument(page: Page, elementScan: boolean, pinnedTarget?: ElementHandle, preview = false) {
      return page.evaluate(async ({nodes,controls,elementScan,pinnedTarget,preview,flowTextInputTypes,sensitiveFlowAutocomplete,flowNativeValueInputs,demoFileInputId,
        buttonPositionGroup, groupIdPattern, labelPattern, buttonPositionLimit, maxDiscoveryPageOptions, maxDiscoverySelectOptions, sameDocumentFragmentPattern})=>{
        const knownRoles=new Set(["button","link","checkbox","radio","combobox","listbox","option","textbox","searchbox","slider","spinbutton","switch","tab","tabpanel","menu","menuitem","tree","treeitem","grid","gridcell","row","list","listitem","article","group","dialog","alertdialog","status","alert","tooltip","heading","progressbar","navigation","region","img","table"]);
        const selector="button,input:not([type=hidden]),select,textarea,a[href],area[href],summary,details,[role],[contenteditable]:not([contenteditable=false]),[tabindex],h1,h2,h3,h4,h5,h6,output,progress,meter";
        const types=new Set(["button","checkbox","color","date","datetime-local","email","file","image","month","number","password","radio","range","reset","search","submit","tel","text","time","url","week"]);
        const elementRoles = new Map<string, ElementType>([
          ["button", "button"], ["link", "link"], ["textbox", "textbox"], ["searchbox", "textbox"],
          ["checkbox", "checkbox"], ["radio", "radio"], ["combobox", "dropdown"], ["slider", "slider"],
          ["spinbutton", "number"], ["switch", "switch"],
        ]);
        function classifyElement(node: HTMLElement, tag: string, role: string): ElementType | undefined {
          if (role === "option") return (tag === "li" || tag === "div") &&
            node.parentElement?.getAttribute("role") === "listbox" ? "option" : undefined;
          if (node instanceof HTMLInputElement) {
            const type = node.type;
            if (["button", "submit", "reset", "image"].includes(type)) return "button";
            if (["text", "email", "password", "search", "tel", "url"].includes(type)) return "textbox";
            if (["date", "datetime-local", "month", "week"].includes(type)) return "date";
            if (type === "range") return "slider";
            if (type === "checkbox" && role === "switch") return "switch";
            if (type === "checkbox" || type === "radio" || type === "number" || type === "file" || type === "color" || type === "time") return type;
            return undefined;
          }
          if (tag === "textarea") return "textbox";
          if (tag === "select") return "dropdown";
          if (tag === "button") return "button";
          if (node.matches("a[href],area[href]")) return elementRoles.get(role) ?? "link";
          if (tag === "summary" && node.parentElement?.matches("details")) return "disclosure";
          if (node.hasAttribute("contenteditable") && node.isContentEditable) return "textbox";
          return elementRoles.get(role);
        }
        function tablePager(node: HTMLElement) {
          if (!(node instanceof HTMLButtonElement)) return;
          const table = node.getAttribute("aria-controls") ?? "", label = node.getAttribute("aria-label") ?? "";
          if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(table) || !/^(First|Previous|Next|Last)$/.test(label)) return;
          const tables = document.querySelectorAll("#" + table);
          if (tables.length !== 1 || !(tables[0] instanceof HTMLTableElement)) return;
          const selector = 'button[aria-controls="' + table + '"][aria-label="' + label + '"]';
          const matches = document.querySelectorAll(selector);
          if (matches.length === 1 && matches[0] === node) return selector;
        }
        function structuralLocator(node: HTMLElement): ElementObservation["locator"] | undefined {
          const pager = tablePager(node);
          if (pager) return { strategy: "css", selector: pager, matches: 1 };
          const segments: string[] = [];
          for (let current: Element | null = node; current; current = current.parentElement) {
            if (segments.length >= 32) return undefined;
            const name: string = current.localName;
            const byType = /^[a-z][a-z0-9-]*$/.test(name);
            let index = 1;
            for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
              if (!byType || sibling.localName === name) index++;
            }
            segments.push(!current.parentElement ? "html" : byType ? `${name}:nth-of-type(${index})` : `:nth-child(${index})`);
          }
          const selector = segments.reverse().join(" > ");
          if (selector.length > 1024) return undefined;
          const matches = document.querySelectorAll(selector);
          return matches.length === 1 && matches[0] === node ? { strategy: "css", selector, matches: 1 } : undefined;
        }
        function allowsFlowTextEntry(node: HTMLElement): boolean {
          const autocomplete = (node.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
          if (autocomplete.some(token => new RegExp(sensitiveFlowAutocomplete).test(token))) return false;
          if (node instanceof HTMLInputElement) return flowTextInputTypes.includes(node.type);
          return node instanceof HTMLTextAreaElement || (node.hasAttribute("contenteditable") && node.isContentEditable);
        }
        function fieldEvidence(node: HTMLElement): ElementObservation["flowFieldEvidence"] {
          if (!(node instanceof HTMLInputElement)) {
            return allowsFlowTextEntry(node) ? "text" : "blocked";
          }
          const tokens = (node.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
          const sensitive = new RegExp(sensitiveFlowAutocomplete);
          const purposes = tokens.filter(token => sensitive.test(token));
          if (purposes.some(token => !["username", "current-password", "new-password"].includes(token))) return "blocked";
          if (node.type === "password") return purposes.includes("username") ? "blocked" : "password";
          if (!flowTextInputTypes.includes(node.type)) return "blocked";
          if (purposes.some(token => token !== "username")) return "blocked";
          return purposes.length ? "username" : "text";
        }
        const clip=(s:string|null|undefined)=> (s??"").trim().replace(/\s+/g," ").slice(0,180);
        const sensitiveDescription = /\b(?:secret|token|otp|cvv|ssn|private|api[\s_-]*key|(?:credit|debit)[\s_-]*card|(?:one[\s_-]*time|verification|security)[\s_-]*code|social[\s_-]*security)\b/i;
        const passwordTerm = /\bpass(?:word|code|phrase)\b/i;
        const loginPrompt = /^(?:(?:enter|type|your|account|confirm|current|new|work|registered|sign[- ]in) )*(?:user[ -]?name|user id|e-?mail(?: address)?|login(?: id)?|password|passphrase)(?: or e-?mail(?: address)?)?(?: \((?:required|optional)\))?\s*[:*]?$/i;
        const sensitiveAutocomplete = new RegExp(sensitiveFlowAutocomplete);
        const excludedCaption = [
          "input,select,textarea,output,[contenteditable]",
          "[role~=textbox],[role~=searchbox],[role~=combobox],[role~=listbox],[role~=option],[role~=spinbutton],[role~=slider]",
          "[role~=status],[aria-live],script,style,template,[aria-hidden=true],[data-sensitive],[data-private]",
        ].join(",");
        const contextContainer = "section,article,fieldset,form,li,tr,[role=group],[role=region],[role=row],[role=listitem]";
        const itemContainer = "li,tr,[role=group],[role=row],[role=listitem]";

        function displayText(raw: string | null | undefined, loginCaption = false) {
          if (!raw || raw.length > 512 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(raw)) return;
          const text = raw.replace(/\s+/g, " ").trim();
          if (!text || sensitiveDescription.test(text) || (!loginCaption && passwordTerm.test(text)) ||
              (loginCaption && /[:=]\s*\S/.test(text.replace(/\s*\((?:required|optional)\)$/i, ""))) ||
              /https?:\/\/|[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}|\b\d{6,}\b|(?:\d[ -]?){9}|\b[A-Za-z0-9_-]{32,}\b/i.test(text)) return;
          const characters = Array.from(text);
          return characters.length > 120 ? characters.slice(0, 119).join("").trimEnd() + "…" : text;
        }

        let remainingOptionBudget = maxDiscoveryPageOptions;
        function observeSelectOptions(select: HTMLSelectElement): ElementObservation["selectOptions"] {
          const privateControl = (node: Element) => !!node.closest("[data-private],[data-sensitive]") ||
            (node.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitiveAutocomplete.test(token)) ||
            (node instanceof HTMLInputElement && node.type === "password");
          const form = select.form ?? select.closest("form");
          if (privateControl(select) || form && (form.elements.length > controls ||
              Array.from(form.elements).some(privateControl)) ||
              [select.id, select.name, select.getAttribute("aria-label"), rawLabel(select)].some(text =>
                text && (sensitiveDescription.test(text) || passwordTerm.test(text) || loginPrompt.test(text)))) return;
          const count = select.options.length;
          const inspectCount = Math.min(count, remainingOptionBudget);
          remainingOptionBudget -= inspectCount;
          const counts = new Map<string, number>();
          const entries: NonNullable<ElementObservation["selectOptions"]>["entries"] = [];
          for (let index = 0; index < inspectCount; index++) {
            const option = select.options[index];
            const label = option.label;
            if (label.length > 120 || displayText(label) !== label) continue;
            counts.set(label, (counts.get(label) ?? 0) + 1);
            if (!privateControl(option) && entries.length < maxDiscoverySelectOptions) entries.push({
              label, disabled: option.matches(":disabled"), hidden: !!option.closest("[hidden]"),
              selected: option.selected, ambiguous: false,
            });
          }
          for (const entry of entries) entry.ambiguous = inspectCount !== count || counts.get(entry.label)! > 1;
          return { count, entries, partial: count !== entries.length };
        }

        function captionVisible(element: Element) {
          const style = getComputedStyle(element);
          return style.display !== "none" && !["hidden", "collapse"].includes(style.visibility);
        }

        function observedCaption(element: Element | null, loginCaption = false) {
          if (!element || element.closest(excludedCaption) || !element.getClientRects().length || !captionVisible(element)) return;
          let text = "", visited = 0;
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode(child) {
              if (++visited > 40) return NodeFilter.FILTER_ACCEPT;
              if (!(child instanceof Element)) return NodeFilter.FILTER_ACCEPT;
              if (child.matches(excludedCaption) || !captionVisible(child)) return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_SKIP;
            },
          });
          for (let child = walker.nextNode(); child; child = walker.nextNode()) {
            if (visited > 40 || !(child instanceof Text) || text.length + child.length > 512) return;
            text += child.data;
          }
          return displayText(text, loginCaption);
        }

        function accessibleDescription(element: Element, loginCaption = false) {
          const references = element.getAttribute("aria-labelledby");
          if (references && references.length <= 256) {
            const labels = references.trim().split(/\s+/).slice(0, 4)
              .map(id => observedCaption(document.getElementById(id), loginCaption)).filter(Boolean);
            const label = displayText(labels.join(" "), loginCaption);
            if (label) return label;
          }
          if (!loginCaption) return displayText(element.getAttribute("aria-label"));
        }

        function nearbyLoginCaption(element: HTMLElement) {
          if (!element.parentElement || element.parentElement.closest(excludedCaption) || !captionVisible(element.parentElement)) return;
          let sibling = element.previousSibling;
          for (let offset = 0; sibling && offset < 4; offset++, sibling = sibling.previousSibling) {
            if (sibling.nodeType === Node.COMMENT_NODE) continue;
            let caption: string | undefined;
            if (sibling instanceof Text) {
              if (sibling.length > 512) return;
              if (!sibling.data.trim()) continue;
              caption = displayText(sibling.data, true);
            } else if (sibling instanceof Element && !sibling.childElementCount && sibling.matches("span,p,label,strong,b,small") &&
                !sibling.matches(selector) && !(sibling instanceof HTMLLabelElement && sibling.control && sibling.control !== element)) {
              caption = observedCaption(sibling, true);
            }
            return caption && loginPrompt.test(caption) ? caption : undefined;
          }
        }

        function descriptionContext(element: Element, loginCaption = false) {
          let parent = element.parentElement;
          for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
            if (!parent.matches(contextContainer) || !captionVisible(parent)) continue;
            const label = accessibleDescription(parent, loginCaption);
            if (label) return label;
            for (let i = 0; i < Math.min(parent.children.length, 12); i++) {
              const child = parent.children[i];
              if (!child.matches("legend,h1,h2,h3,h4,h5,h6,th[scope=row]")) continue;
              const caption = observedCaption(child, loginCaption);
              if (caption) return caption;
            }
            if (!loginCaption && parent.matches(itemContainer)) {
              // Use a single plain caption from the same item. Ignore other
              // controls and cells surrounding them, including the target.
              const captions = new Set<string>();
              for (let i = 0; i < Math.min(parent.childNodes.length, 16); i++) {
                const child = parent.childNodes[i];
                const caption = child instanceof Text ? displayText(child.data) :
                  child instanceof Element && child !== element && !child.childElementCount &&
                    child.matches("span,td,p") && !child.matches(selector) ? observedCaption(child) : undefined;
                if (caption) captions.add(caption);
              }
              if (captions.size === 1) return [...captions][0];
            }
          }
        }

        function repeatedLinkContext(link: HTMLAnchorElement) {
          for (let parent = link.parentElement, depth = 0; parent && depth < 5; parent = parent.parentElement, depth++) {
            if (parent.matches("body,main,header,footer,nav,form,[role=navigation]")) return;
            const links = parent.querySelectorAll("a[href]");
            if (links.length !== 1 || links[0] !== link) return;
            const paragraphs = parent.querySelectorAll("p");
            if (paragraphs.length > 4) return;
            const captions = new Set(Array.from(paragraphs, paragraph => observedCaption(paragraph)).filter(Boolean));
            if (captions.size === 1) return [...captions][0];
            if (captions.size > 1) return;
          }
        }

        function adjacentSelectCaption(element: HTMLElement) {
          if (!(element instanceof HTMLSelectElement) || element.multiple || element.size > 1 ||
              element.closest("[data-sensitive],[data-private],[aria-hidden=true]")) return;
          const parent = element.parentElement;
          if (!parent?.matches("div,span,p") || parent.childElementCount !== 1 ||
              parent.childNodes.length > 8 || !captionVisible(parent)) return;
          // Use only the direct caption of a single native select. Option text
          // and other controls cannot provide identity for this dropdown.
          const text = Array.from(parent.childNodes).filter(node => node instanceof Text)
            .map(node => node.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
          if (text.length <= 80 && displayText(text) === text) return text || undefined;
        }

        function tabSelectCaption(element: HTMLElement) {
          if (!(element instanceof HTMLSelectElement) || element.multiple || element.size > 1 ||
              element.closest("[data-sensitive],[data-private],[aria-hidden=true]")) return;
          let panel = element.parentElement;
          for (let depth = 0; panel && depth < 3; depth++, panel = panel.parentElement) {
            const reference = panel.getAttribute("aria-labelledby");
            if (!reference || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(reference) || !captionVisible(panel)) continue;
            const fields = panel.querySelectorAll("select,[role=combobox]");
            if (fields.length !== 1 || fields[0] !== element) return;
            const tabs = panel.parentElement?.parentElement;
            if (!tabs) return;
            const escaped = CSS.escape(reference);
            const panels = tabs.querySelectorAll('[aria-labelledby="' + escaped + '"]');
            const tabNodes = tabs.querySelectorAll('[role=tab][aria-controls="' + escaped + '"]');
            if (panels.length !== 1 || panels[0] !== panel || !tabNodes.length || tabNodes.length > 4) return;
            const visibleTabs = [...tabNodes].filter(tab => tab.getClientRects().length && captionVisible(tab));
            if (visibleTabs.length !== 1) return;
            const caption = observedCaption(visibleTabs[0]);
            if (caption) return { reference, caption };
          }
        }

        function sectionSelectCaption(element: HTMLElement) {
          if (!(element instanceof HTMLSelectElement) || element.multiple || element.size > 1 ||
              element.closest("[data-sensitive],[data-private],[aria-hidden=true]")) return;
          let section = element.parentElement;
          for (let depth = 0; section && depth < 3; depth++, section = section.parentElement) {
            if (!section.matches("div,section,article,fieldset")) continue;
            const headings = [...section.children].filter(child => child.matches("h1,h2,h3,h4,h5,h6,legend"));
            if (!headings.length) continue;
            if (headings.length !== 1 || !captionVisible(section) ||
                !(headings[0].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
            // A local heading can qualify one native field. Repeated fields or
            // another function in the wrapper require separate identity evidence.
            const controls = section.querySelectorAll("input,textarea,select,button,[role=combobox]");
            if (controls.length !== 1 || controls[0] !== element) return;
            return observedCaption(headings[0]);
          }
        }

        function observedDescription(element: HTMLElement, type: ElementType, purpose?: ElementObservation["flowFieldEvidence"]): ElementDescription | undefined {
          if (element.closest("[data-sensitive],[data-private],[aria-hidden=true]") || element.matches("input[type=hidden]")) return;
          const name = element.getAttribute("name") ?? "";
          const loginCaption = purpose === "username" || purpose === "password" ||
            purpose === "text" && /^user[-_]?name$/i.test(name);
          if (!loginCaption && (element.matches("input[type=password]") ||
              (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitiveAutocomplete.test(token)))) return;
          const sensitiveIdentifier = (value: string) => {
            const text = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
            return sensitiveDescription.test(text) || (!loginCaption && passwordTerm.test(text));
          };
          if (sensitiveIdentifier(element.id) || sensitiveIdentifier(name)) return;
          const labels = (element as HTMLInputElement).labels;
          const fieldLabel = labels && displayText(Array.from({ length: Math.min(labels.length, 4) },
            (_, index) => observedCaption(labels[index], loginCaption)).filter(Boolean).join(" "), loginCaption);
          const choices: [ElementDescription["source"], string | undefined | null][] = [
            ["Field label", fieldLabel],
            ["Accessible name", accessibleDescription(element, loginCaption)],
          ];
          if (loginCaption) {
            choices.push(["Nearby text", nearbyLoginCaption(element)]);
          } else {
            const stableIdentifier = (value: string) => /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value) ? displayText(value) : undefined;
            const nativeButton = element instanceof HTMLInputElement && ["button", "submit", "reset"].includes(element.type);
            const textLabelledCheckbox = type === "checkbox" && !(element instanceof HTMLInputElement) && element.matches("[role~=checkbox]");
            // These non-editable input types render the authored value as a caption.
            const visibleText = type === "option" ? customOptionCaption(element) : nativeButton ? displayText(element.getAttribute("value")) :
              (["button", "link", "disclosure"].includes(type) || textLabelledCheckbox) && !element.isContentEditable ? observedCaption(element) : undefined;
            choices.push(
              ["Visible text", visibleText],
              ["Placeholder", displayText(element.getAttribute("placeholder"))],
              ["Title", displayText(element.getAttribute("title"))],
              ["Alternative text", displayText(element.getAttribute("alt"))],
              ["Element ID", stableIdentifier(element.id)],
              ["Nearby text", type === "radio" && element instanceof HTMLInputElement &&
                  element.nextElementSibling instanceof HTMLLabelElement && !element.nextElementSibling.control &&
                  !element.nextElementSibling.htmlFor
                ? observedCaption(element.nextElementSibling)
                : type === "dropdown" ? adjacentSelectCaption(element) ?? tabSelectCaption(element)?.caption ?? sectionSelectCaption(element) : undefined],
              ["Element name", stableIdentifier(name)],
            );
          }
          const selected = choices.find(([, text]) => text);
          if (!selected?.[1]) return;
          const [source, text] = selected;
          const context = descriptionContext(element, loginCaption);
          return { text, source, ...(context && context !== text ? { context } : {}) };
        }

        function identityText(element: Element | null) {
          const omitted = "input,select,textarea,output,[contenteditable],script,style";
          if (!element || element.matches(omitted)) return "";
          const copy = element.cloneNode(true) as Element;
          copy.querySelectorAll(omitted).forEach(node => node.remove());
          return copy.textContent ?? "";
        }
        const rawLabel=(el:HTMLElement, forIdentity = false)=>{
          const referenced=(el.getAttribute("aria-labelledby")??"").split(/\s+/).slice(0,8).map(id=>{
            const reference = document.getElementById(id);
            return forIdentity ? identityText(reference) : reference?.textContent ?? "";
          }).join(" ");
          const associated=Array.from((el as HTMLInputElement).labels??[]).slice(0,4).map(l=>{
            const copy=l.cloneNode(true) as HTMLElement;
            copy.querySelectorAll("input,select,textarea,button,output").forEach(n=>n.remove());
            return forIdentity ? identityText(copy) : copy.textContent??"";
          }).join(" ");
          return referenced||el.getAttribute("aria-label")||associated||el.getAttribute("placeholder")||
            (el.matches("button,a[href],summary,h1,h2,h3,h4,h5,h6")?(forIdentity ? identityText(el) : el.textContent):"")||"";
        };
        function customOptionCaption(node: Element) {
          if (node.closest("[data-private],[data-sensitive],[contenteditable]") ||
              node.querySelector("input,textarea,select,button,a[href],[contenteditable],[data-private],[data-sensitive]")) return;
          return displayText(node.getAttribute("aria-label") ?? node.textContent);
        }
        function customOptionEvidence(node: HTMLElement) {
          const listbox = node.parentElement;
          if (!listbox || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(listbox.id) ||
              listbox.childElementCount > 64) return;
          const lists: NodeListOf<Element> = document.querySelectorAll("#" + CSS.escape(listbox.id));
          if (lists.length !== 1 || lists[0] !== listbox) return;
          const caption = customOptionCaption(node);
          if (!caption) return;
          const sameCaption = Array.from(listbox.children).filter(child =>
            child.getAttribute("role") === "option" && customOptionCaption(child) === caption);
          if (sameCaption.length !== 1 || sameCaption[0] !== node) return;
          return JSON.stringify(["listbox-option", listbox.localName, listbox.id, node.localName, caption]);
        }

        function nativeDateTimeControl(node: HTMLElement) {
          return node instanceof HTMLInputElement && (node.type === "date" || node.type === "time");
        }

        function sameDocumentLink(node: HTMLElement) {
          if (!(node instanceof HTMLAnchorElement) || node.hasAttribute("download")) return;
          const href = node.getAttribute("href");
          const target = node.target || document.querySelector("base[target]")?.getAttribute("target");
          const source = new URL(location.href);
          if (!href || !new RegExp(sameDocumentFragmentPattern).test(href) || source.search ||
              target && target.toLowerCase() !== "_self") return;
          source.hash = "";
          if (node.href === source.href + href) return node.href;
        }

        function iconLinkIdentity(node: HTMLElement) {
          if (node.closest("[data-private],[data-sensitive],[contenteditable]") || node.childElementCount !== 1) return;
          const icon = node.firstElementChild;
          if (!icon?.matches("svg") || icon.childElementCount !== 1 || !icon.firstElementChild?.matches("path")) return;
          const box = icon.getAttribute("viewBox") ?? "";
          const shape = icon.firstElementChild.getAttribute("d") ?? "";
          if (!/^[0-9. -]{1,64}$/.test(box) || !/^[Mm][AaCcHhLlMmQqSsTtVvZz0-9.,+eE -]{1,1024}$/.test(shape)) return;
          return [box, shape];
        }

        function identityMaterials(node: HTMLElement): string[] {
          const input = node instanceof HTMLInputElement;
          const inputType = input || node instanceof HTMLButtonElement ? node.type : "";
          const role = (node.getAttribute("role") ?? "").split(/\s+/)[0];
          const type = classifyElement(node, node.localName, role);
          if (!type || role.length > 64 || inputType === "password" || (node.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/)
            .some(token => new RegExp(sensitiveFlowAutocomplete).test(token))) return [];
          if (type === "option") {
            const evidence = customOptionEvidence(node);
            return evidence ? [evidence] : [];
          }
          const caption = !node.isContentEditable && (type === "button" || type === "link" || type === "disclosure") ? identityText(node) : "";
          // A native radio's configured option key and an input button's caption are authored attributes.
          // Exclude editable values, selected state and other properties that can change during a flow.
          const fixedValue = input && ["radio", "button", "submit", "reset"].includes(inputType) ? node.getAttribute("value") : "";
          const label = rawLabel(node, true);
          const hints = ["id", "data-testid", "data-test", "data-qa", "name", "alt"].map(key => node.getAttribute(key))
            .concat(label, caption, fixedValue)
            .map(value => (value ?? "").replace(/\s+/g, " ").trim());
          if (!hints.some(Boolean) && role === "checkbox" && !input && !node.isContentEditable &&
              ["false", "true"].includes(node.getAttribute("aria-checked") ?? "")) {
            const text = identityText(node).replace(/\s+/g, " ").trim();
            if (text && observedCaption(node) === text && displayText(text) === text) hints.push(text);
          }
          if (hints.some(value => value.length > 512)) return [];
          const material = [node.localName, type, inputType, role, hints];
          const identities = hints.some(Boolean) ? [JSON.stringify(material)] : [];
          if (!identities.length && sameDocumentLink(node)) {
            const icon = iconLinkIdentity(node);
            if (icon) identities.push(JSON.stringify(["same-document-icon-link", material, icon]));
          }
          const pager = tablePager(node);
          if (pager) identities.unshift(JSON.stringify(["table-pagination", pager, material]));
          // Native date/time controls can have a generated ID for their associated label.
          // Keep the original identity for older saved controls and require both the label
          // and a unique explicit test hook for the identity that excludes this ID.
          if (nativeDateTimeControl(node) && label.trim()) {
            const testHook = uniqueStableAttribute(node, ["data-testid", "data-test", "data-qa"]);
            if (testHook) identities.unshift(JSON.stringify(["native-date-time-test-hook",
              node.localName, type, inputType, role, testHook, hints.slice(1)]));
          }
          if (!identities.length && type === "dropdown") {
            const adjacent = adjacentSelectCaption(node);
            if (adjacent) identities.push(JSON.stringify(["adjacent-select-caption", material, adjacent]));
            else {
              const tab = tabSelectCaption(node);
              const section = tab ? undefined : sectionSelectCaption(node);
              if (tab) identities.push(JSON.stringify(["tab-select-caption", material, tab.reference, tab.caption]));
              else if (section) identities.push(JSON.stringify(["section-select-caption", material, section]));
            }
          }
          if (type === "link" && node instanceof HTMLAnchorElement && node.hasAttribute("href") &&
              URL.canParse(node.href) && !node.hasAttribute("download")) {
            const destination = new URL(node.href);
            if (["http:", "https:"].includes(destination.protocol) && destination.origin === location.origin &&
                !destination.username && !destination.password && !destination.search && !destination.hash &&
                destination.href.length <= 2048) identities.push(JSON.stringify(["link-destination", material, destination.pathname]));
          }
          return identities;
        }
        function uniqueStableAttribute(node: HTMLElement, attributes = ["id", "data-testid", "data-test", "data-qa"]) {
          if (node.closest("[data-private],[data-sensitive]")) return;
          for (const attribute of attributes) {
            const value = node.getAttribute(attribute) ?? "";
            if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value)) continue;
            const escaped = CSS.escape(value);
            const matches = document.querySelectorAll(attribute === "id" ? "#" + escaped : "[" + attribute + "=" + escaped + "]");
            if (matches.length === 1 && matches[0] === node) return [attribute, value];
          }
        }
        function nativeActivationEvidence(node: HTMLElement): string | undefined {
          if (!(node instanceof HTMLButtonElement) || node.form || node.hasAttribute("form") ||
              node.closest("form,[data-private],[data-sensitive],[contenteditable]") || node.type === "reset" ||
              (node.getAttribute("role") && node.getAttribute("role") !== "button")) return;
          const stable = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
          if (!stable.test(node.id)) return;
          const ids = document.querySelectorAll("#" + CSS.escape(node.id));
          if (ids.length !== 1 || ids[0] !== node) return;
          for (const attribute of ["data-testid", "data-test", "data-qa"]) {
            const value: string = node.getAttribute(attribute) ?? "";
            if (!stable.test(value)) continue;
            const matches: NodeListOf<Element> = document.querySelectorAll("[" + attribute + "=" + CSS.escape(value) + "]");
            if (matches.length === 1 && matches[0] === node) {
              const contract = [node.type, node.getAttribute("role"), node.getAttribute("name"),
                node.getAttribute("value"), node.getAttribute("aria-controls")];
              if (contract.some(item => item && item.length > 128)) return;
              return JSON.stringify(["native-button-activation", node.id, attribute, value, contract]);
            }
          }
        }
        function sharedControlMaterial(node: HTMLElement, type: ElementType, description: ElementDescription | undefined) {
          const container = node.closest("header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]");
          if (!container || !description || !["link", "button"].includes(type) || loginPrompt.test(description.text)) return;
          const stable = uniqueStableAttribute(node, ["data-testid", "data-test", "data-qa", "id"]);
          if (!stable) return;
          let destination: string | undefined;
          if (type === "link") {
            if (!(node instanceof HTMLAnchorElement) || !URL.canParse(node.href) || node.hasAttribute("download") ||
                node.target && node.target !== "_self") return;
            const url = new URL(node.href);
            if (url.origin !== location.origin || url.search || url.hash || url.username || url.password ||
                url.pathname.length > 1024 || /(?:^|\/)(?:sign-in|signin|login|logout|account|checkout)(?:\/|$)/i.test(url.pathname)) return;
            destination = url.pathname;
          } else if (!(node instanceof HTMLButtonElement) || node.form || node.type !== "button") return;
          return JSON.stringify([stable, type, container.getAttribute("role") || container.localName,
            description.text, description.context, destination]);
        }

        if (pinnedTarget) {
          if (!(pinnedTarget instanceof HTMLElement) || !pinnedTarget.isConnected)
            return { kind: "identity" as const, url: location.href };
          const keys = identityMaterials(pinnedTarget);
          if (!keys.length) return { kind: "identity" as const, url: location.href };
          if (pinnedTarget.getAttribute("role") === "option")
            return { kind: "identity" as const, url: location.href, evidence: keys };
          const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
          const matches = new Map(keys.map(key => [key, 0]));
          let node: Node | null = walker.currentNode, count = 0, foundTarget = false;
          while (node && count++ < nodes) {
            if (node === pinnedTarget) foundTarget = true;
            if (node instanceof HTMLElement && node.localName === pinnedTarget.localName && node.matches(selector)) {
              for (const key of identityMaterials(node)) {
                const previous = matches.get(key);
                if (previous !== undefined) matches.set(key, previous + 1);
              }
            }
            node = walker.nextNode();
          }
          // tablePager checks the table and its named button across the entire document.
          const evidence = !node && foundTarget ? keys.filter(key => matches.get(key) === 1) :
            (uniqueStableAttribute(pinnedTarget) || tablePager(pinnedTarget)) ? keys.slice(0, nativeDateTimeControl(pinnedTarget) ? 2 : 1) : [];
          const activation = nativeActivationEvidence(pinnedTarget);
          if (activation) evidence.push(activation);
          return { kind: "identity" as const, url: location.href, evidence, activation };
        }
        const out:Array<{tag:string;kind:string;inputType?:string;visible:boolean;disabled:boolean;editable:boolean;container?:string;name:string;optionCount?:number;href?:string}>=[];
        const elementResults = new Map<ElementObservation, { node: HTMLElement; identities: string[] }>();
        const hiddenElements: ElementObservation[] = [];
        const navigationElements: ElementObservation[] = [];
        const identityCounts = new Map<string, number>();
        const buttonNodes: { node: HTMLButtonElement; observation: ElementObservation; identity?: string }[] = [];
        const linkNodes: { node: HTMLAnchorElement; observation: ElementObservation }[] = [];
        const fingerprintInputs: { observation: ElementObservation; data: string }[] = [];
        let count=0,frames=0,shadows=0,actionAnchors=0,overflow=false,locatorLimited=false;
        const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_ELEMENT);
        let node:Node|null=walker.currentNode;
        while(node&&count<nodes){
          count++;
          if(node instanceof HTMLElement){
            if(node.matches("iframe,frame"))frames++;
            if(node.shadowRoot)shadows++;
            if (elementScan && node.matches("a:not([href]):not([role])") && node.getClientRects().length && captionVisible(node) &&
                ((node.hasAttribute("tabindex") && node.tabIndex >= 0) || node.hasAttribute("onclick") || getComputedStyle(node).cursor === "pointer")) actionAnchors++;
            if(node.matches(selector)){
              const tag=node.tagName.toLowerCase();
              const rawRole=(node.getAttribute("role")??"").split(/\s+/)[0];
              if (elementScan) {
                const type = classifyElement(node, tag, rawRole);
                if (type && (type !== "option" || node.getClientRects().length && captionVisible(node) &&
                    !node.closest("[hidden],[aria-hidden=true]"))) {
                  const identities = identityMaterials(node);
                  for (const identity of identities) identityCounts.set(identity, (identityCounts.get(identity) ?? 0) + 1);
                  const visible = node.getClientRects().length > 0 && !["hidden", "collapse"].includes(getComputedStyle(node).visibility);
                  const capacityReached = elementResults.size >= controls;
                  if (capacityReached) overflow = true;
                  const inNavigation = !!node.closest("nav,header,footer,[role=navigation]");
                  const replaceable = visible && capacityReached
                    ? hiddenElements.length ? hiddenElements : !inNavigation && navigationElements.length ? navigationElements : undefined
                    : undefined;
                  if (!capacityReached || replaceable) {
                    const locator = structuralLocator(node);
                    if (!locator) locatorLimited = true;
                    else {
                      const purpose = type === "textbox" ? fieldEvidence(node) : undefined;
                      const description = visible ? observedDescription(node, type, purpose) : undefined;
                      const sharedMaterial = description ? sharedControlMaterial(node, type, description) : undefined;
                      const observation: ElementObservation = { type, locator,
                        ...(sharedMaterial && { sharedMaterial }),
                        ...(type === "textbox" && allowsFlowTextEntry(node) ? { flowTextEntry: true } : {}),
                        ...(purpose && { flowFieldEvidence: purpose }),
                        ...(description && { description }),
                        visible,
                        disabled: node.matches(":disabled") || !!node.closest('[aria-disabled="true"],[inert]'),
                        readOnly: node.matches('[aria-readonly="true"],input[readonly],textarea[readonly]'),
                      };
                      const textField = node instanceof HTMLTextAreaElement ||
                        node instanceof HTMLInputElement && ["text","search"].includes(node.type) ? node : undefined;
                      if (purpose === "text" && observation.visible && !observation.disabled && !observation.readOnly &&
                          textField && !textField.form?.querySelector('input[type="password"]') &&
                          !/password|passcode|user.?name|secret|token|one.time|credit.card|cc-|login|email|otp/i.test(
                            ["id","name","autocomplete","aria-label","placeholder"].map(key => textField.getAttribute(key)).join(" ") +
                            Array.from(textField.labels ?? [], label => label.textContent ?? "").join(" "))) {
                        const pattern = textField instanceof HTMLInputElement ? textField.getAttribute("pattern") : null;
                        const portable = pattern !== null && pattern.length <= 1024 &&
                          Array.from(pattern).every(point => point.length === 2 || !/[\ud800-\udfff]/.test(point));
                        observation.textFieldFacts = {
                          version: 1, source: "dom", kind: textField instanceof HTMLTextAreaElement ? "textarea" : textField.type as "text" | "search",
                          unit: "utf16", required: textField.required,
                          ...(textField.minLength >= 0 && { min: textField.minLength }),
                          ...(textField.maxLength >= 0 && { max: textField.maxLength }),
                          ...(pattern !== null && (portable ? { pattern } : { patternUnavailable: true })),
                        };
                      }
                      if (type === "link" || type === "button") {
                        observation.flowClickEligibility = "supported";
                        if (node.matches("a[href],area[href]")) {
                          const link = node as HTMLAnchorElement | HTMLAreaElement;
                          const frame = link.target || document.querySelector("base[target]")?.getAttribute("target");
                          const target = URL.canParse(link.href) ? new URL(link.href) : undefined;
                          if (!target || !["http:", "https:"].includes(target.protocol) ||
                              target.username || target.password || link.hasAttribute("download") || frame && frame.toLowerCase() !== "_self") observation.flowClickEligibility = "navigation";
                          else if (target.href.includes("#")) {
                            const sameDocument = sameDocumentLink(node);
                            if (sameDocument) observation.sameDocumentLink = sameDocument;
                            else observation.flowClickEligibility = "fragment";
                          }
                        }
                      }
                      if (type === "link" && node instanceof HTMLAnchorElement && node.hasAttribute("href") &&
                          !node.hasAttribute("download") && (!(node.target || document.querySelector("base[target]")?.getAttribute("target")) || (node.target || document.querySelector("base[target]")?.getAttribute("target"))?.toLowerCase() === "_self") && URL.canParse(node.href)) {
                        const target = new URL(node.href);
                        if (!target.username && !target.password && !target.href.includes("#") && target.href.length <= 2048)
                          observation.linkDestination = target.href;
                      }
                      if (type === "button" && (node instanceof HTMLButtonElement || node instanceof HTMLInputElement) &&
                          node.type === "submit" && node.form) {
                        const form = node.form;
                        const address = node.hasAttribute("formaction") ? node.formAction : form.action;
                        const action = URL.canParse(address) ? new URL(address) : undefined;
                        const method = node.hasAttribute("formmethod") ? node.formMethod : form.method;
                        const target = node.getAttribute("formtarget") || form.getAttribute("target") ||
                          document.querySelector("base[target]")?.getAttribute("target");
                        if (method === "get" && (!target || target.toLowerCase() === "_self") &&
                            action?.origin === location.origin && action.pathname !== location.pathname &&
                            !action.username && !action.password && !/[?#]/.test(action.href) && action.href.length <= 2048)
                          observation.nativeGetAction = action.href;
                      }
                      if (type === "dropdown") {
                        observation.flowNativeFormControl = node instanceof HTMLSelectElement && !node.multiple && node.size <= 1;
                        if (observation.flowNativeFormControl && node instanceof HTMLSelectElement)
                          observation.selectOptions = observeSelectOptions(node);
                      }
                      if (type === "radio" || type === "number") observation.flowNativeFormControl = node instanceof HTMLInputElement && node.type === type;
                      if (type === "slider" || type === "date" || type === "time" || type === "color")
                        observation.flowNativeFormControl = node instanceof HTMLInputElement && node.type === flowNativeValueInputs[type];
                      if (type === "switch") observation.flowNativeFormControl = node instanceof HTMLInputElement && node.type === "checkbox";
                      if (type === "disclosure") observation.flowNativeFormControl = node.parentElement instanceof HTMLDetailsElement &&
                        node.parentElement.querySelector(":scope > summary") === node;
                      if (type === "file") observation.flowNativeFormControl = !!demoFileInputId && node instanceof HTMLInputElement &&
                        node.id === demoFileInputId && !node.multiple;
                      if (replaceable) elementResults.delete(replaceable.pop()!);
                      elementResults.set(observation, { node, identities });
                      if (!visible) hiddenElements.push(observation);
                      else if (inNavigation) navigationElements.push(observation);
                      if (type === "button" && node instanceof HTMLButtonElement) buttonNodes.push({ node, observation, identity: identities[0] });
                      if (type === "link" && !description?.context && description && identities.length > 1 && node instanceof HTMLAnchorElement)
                        linkNodes.push({ node, observation });
                      if (purpose && purpose !== "blocked" && node instanceof HTMLInputElement) {
                        const { form, name, id, type } = node;
                        if (form && name && Array.from(form.elements).filter(item => item.getAttribute("name") === name).length === 1)
                          fingerprintInputs.push({ observation, data: JSON.stringify([type, id, name,
                            form.id, form.action, form.method, form.enctype, form.target]) });
                      }
                    }
                  }
                }
                node=walker.nextNode();continue;
              }
              if(out.length>=controls){overflow=true;node=walker.nextNode();continue;}
              const type=node instanceof HTMLInputElement&&types.has(node.type)?node.type:undefined;
              const kind=knownRoles.has(rawRole)?rawRole:tag==="input"?
                (type==="checkbox"||type==="radio"?type:type==="range"?"slider":type==="number"?"spinbutton":
                type&&["button","submit","reset","image"].includes(type)?"button":"input"):
                tag==="a"||tag==="area"?"link":tag==="select"?"select":/^h[1-6]$/.test(tag)?"heading":
                node.isContentEditable?"editable":rawRole?"other-role":tag;
              const scope=node.parentElement?.closest("form,fieldset,li,article,tr,section,nav,dialog,[role=group],[role=row],[role=listitem]");
              const style=getComputedStyle(node);
              out.push({tag,kind,...(type?{inputType:type}:{}),
                visible:node.getClientRects().length>0&&!["hidden","collapse"].includes(style.visibility),
                disabled:node.matches(":disabled,[aria-disabled=true]"),
                editable:node.isContentEditable||node.matches("textarea:not([readonly]):not(:disabled),input:not([readonly]):not(:disabled):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=file]):not([type=range]):not([type=color])"),
                ...(scope?{container:scope.tagName.toLowerCase()}:{}),
                name:clip(rawLabel(node)),
                ...(node instanceof HTMLSelectElement?{optionCount:node.options.length}:{}),
                ...(node instanceof HTMLAnchorElement||node instanceof HTMLAreaElement?{href:node.href}:{})});
            }
          }
          node=walker.nextNode();
        }
        if (!node) for (const { node: link, observation } of linkNodes) {
          const identities = elementResults.get(observation)?.identities;
          if (!identities || identityCounts.get(identities[0]) === 1 || identityCounts.get(identities[1]) !== 1) continue;
          const context = repeatedLinkContext(link);
          if (context && context !== observation.description?.text && observation.description) observation.description.context = context;
        }
        if (globalThis.crypto?.subtle) await Promise.all(fingerprintInputs.map(async ({ observation, data }) => {
          const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
          observation.flowFieldFingerprint = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
          if (observation.flowFieldEvidence === "text") observation.flowUsernameInput = true;
        }));
        if (elementScan && !node && !overflow && !locatorLimited && !frames && !shadows) {
          const groupId = new RegExp(groupIdPattern), labelPatternRe = new RegExp(labelPattern, "u");
          const groupCounts = new Map<string, number>();
          for (const group of document.querySelectorAll("[id]"))
            groupCounts.set(group.id, (groupCounts.get(group.id) ?? 0) + 1);
          for (const { node: button, observation, identity } of buttonNodes) {
            if (identity && identityCounts.get(identity) === 1 || !observation.visible || observation.disabled || button.form) continue;
            const text = button.textContent?.replace(/\s+/g, " ").trim() ?? "";
            if (!labelPatternRe.test(text) || observation.description?.text !== text || displayText(text) !== text) continue;
            for (let group = button.parentElement; group; group = group.parentElement) {
              if (!group.matches(buttonPositionGroup) || !groupId.test(group.id) || groupCounts.get(group.id) !== 1) continue;
              const matches = Array.from(group.querySelectorAll("button")).filter(item => item.textContent?.replace(/\s+/g, " ").trim() === text);
              if (matches.length < 2) continue;
              if (matches.length > buttonPositionLimit) break;
              const position = matches.indexOf(button) + 1;
              if (position) observation.positionCandidate = { groupId: group.id, groupTag: group.localName as SavedButtonPosition["groupTag"],
                label: text, position, count: matches.length };
              break;
            }
          }
        }
        const previewTargets: PreviewGeometry = [];
        if (preview) {
          for (const [element, { node }] of elementResults) {
            const { x, y, width, height } = node.getBoundingClientRect();
            previewTargets.push({ selector: element.locator.selector, bounds: { x, y, width, height } });
          }
        }
        return {kind:"inventory" as const,url:location.href,controls:out,count,frames,shadows,truncated:!!node||overflow,previewTargets,
          elementResults: Array.from(elementResults.keys()), locatorLimited, actionAnchors,
          identityEvidence: Array.from(elementResults, ([observation, { node: control, identities }]) => {
            // A reviewed, initially disabled native button can be enabled and relabelled by an earlier step.
            const activation = observation.disabled && nativeActivationEvidence(control);
            if (activation) return activation;
            if (observation.type === "option") return identities[0];
            return !node ? identities.find(key => identityCounts.get(key) === 1) :
              identities.length && (uniqueStableAttribute(control) || tablePager(control)) ? identities[0] : undefined;
          }) };
      },{nodes:discoveryLimits.nodes,controls:discoveryLimits.controls,elementScan,pinnedTarget,preview,flowTextInputTypes,sensitiveFlowAutocomplete,flowNativeValueInputs,
        demoFileInputId:isDiscoveryDemoAttachmentPage(page.url()) ? discoveryDemoAttachment.inputId : undefined,
        buttonPositionGroup, groupIdPattern: buttonPositionGroupId.source, labelPattern: buttonPositionLabel.source, buttonPositionLimit,
        maxDiscoveryPageOptions, maxDiscoverySelectOptions, sameDocumentFragmentPattern});
}

export async function readPinnedDiscoveryIdentity(page: Page, target: ElementHandle, url: string, expectedFingerprint?: string, identityUrl = url, activationOnly = false) {
  const observed = await inspectDiscoveryDocument(page, false, target);
  if (observed.kind === "identity" && observed.url === url && page.url() === url && observed.evidence) {
    const evidence = activationOnly ? observed.activation ? [observed.activation] : [] : observed.evidence;
    const fingerprints = evidence.map(value => flowIdentityFingerprint(identityUrl, value));
    return expectedFingerprint ? fingerprints.find(fingerprint => fingerprint === expectedFingerprint) : fingerprints[0];
  }
}

type DocumentInventory = Extract<Awaited<ReturnType<typeof inspectDiscoveryDocument>>, { kind: "inventory" }>;

type SuggestedPage = { url: string; label?: string };
function observedLinks(snapshot: DocumentInventory, documentURL = snapshot.url): SuggestedPage[] {
  const destinations = new Map<string, SuggestedPage>();
  for (const link of snapshot.elementResults) {
    const url = link.linkDestination;
    if (!url || canonicalDiscoveryPageURL(url) !== url || new URL(url).origin !== new URL(documentURL).origin || url === documentURL || !link.visible || link.disabled || destinations.has(url)) continue;
    const label = link.description?.text.slice(0, 120).trim();
    destinations.set(url, { url, ...(label && { label }) });
  }
  return [...destinations.values()];
}

function elementInventory(snapshot: DocumentInventory, url: string) {
  return snapshot.elementResults.map(({ sharedMaterial, linkDestination, sameDocumentLink, nativeGetAction, ...element }, index) => {
    const evidence = snapshot.identityEvidence[index];
    const href = linkDestination && safeTransitionAddress(url, linkDestination) && canonicalDiscoveryPageURL(linkDestination);
    if (linkDestination && !href) element.flowClickEligibility = "navigation";
    return evidence ? { ...element, ...(href && {linkDestinationFingerprint:hash(href),
        ...(new URL(href).origin !== new URL(url).origin && {crossOriginLink:true as const})}),
      ...(sameDocumentLink && { sameDocumentLinkFingerprint: hash(sameDocumentLink) }),
      ...(nativeGetAction && { nativeGetActionFingerprint: hash(nativeGetAction),
        ...(canonicalDiscoveryPageURL(nativeGetAction) && { nativeGetAction }) }),
      identityFingerprint: flowIdentityFingerprint(url, evidence),
      ...(sharedMaterial && !sameDocumentLink && !nativeGetAction && { sharedIdentity: hash(sharedMaterial) }) } : element;
  });
}

function inventoryLimitations(snapshot: DocumentInventory) {
  const limitations: string[] = [];
  if (snapshot.truncated) limitations.push("Inventory limit reached; additional elements may exist.");
  if (snapshot.locatorLimited) limitations.push("Some controls exceeded the locator bounds.");
  if (snapshot.frames) limitations.push("Child frames are not traversed.");
  if (snapshot.shadows) limitations.push("Open shadow roots are detected but not traversed; closed roots are not observable.");
  if (snapshot.actionAnchors === 1) limitations.push("1 visible action-like link without a destination or supported role was skipped.");
  else if (snapshot.actionAnchors > 1) limitations.push(`${snapshot.actionAnchors} visible action-like links without a destination or supported role were skipped.`);
  return limitations;
}

/** Observe a live, already restricted flow page without navigation or interaction. */
export async function scanLivePageElements(page: Page, expectedURL: string, capture?: PreviewCapture,
  collectLinks = false, reviewedURL = expectedURL) {
  const reviewedPage = new URL(reviewedURL);
  const query = !!reviewedPage.search;
  if (query && reviewedPage.hash) throw Error("Page changed during discovery.");
  if (!matchesDiscoveryDocument(expectedURL, reviewedURL)) throw Error("Page changed during discovery.");
  const snapshot = await inspectInitialPage(page, reviewedURL, true, query ? undefined : capture);
  if (snapshot.kind !== "inventory" || snapshot.url !== reviewedURL || page.url() !== reviewedURL)
    throw Error("Page changed during discovery.");
  const limitations = inventoryLimitations(snapshot);
  return { ...(collectLinks && {suggestedPages: observedLinks(snapshot, expectedURL)}), ...presentElementScan(elementInventory(snapshot, expectedURL), {
    status: limitations.length ? "partial" : "observed", limitations, observedAt: new Date().toISOString(),
  }, true) };
}

async function waitForPreviewLayout(page: Page, settling = false) {
  await page.evaluate(async settling => {
    const pending = Array.from(document.images).filter(image => {
      if (image.complete) return false;
      const rect = image.getBoundingClientRect();
      return rect.top < innerHeight && rect.bottom >= 0 && rect.left < innerWidth && rect.right >= 0;
    }).slice(0, 16);
    if (!pending.length && !settling) return;
    await Promise.race([
      Promise.allSettled(pending.map(image => image.decode())),
      new Promise<void>(resolve => setTimeout(resolve, 500)),
    ]);
    await Promise.race([
      new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      new Promise<void>(resolve => setTimeout(resolve, 100)),
    ]);
  }, settling).catch(() => {});
}

async function inspectInitialPage(page: Page, url: string, elementScan: boolean, capture?: PreviewCapture) {
  const observe = () => inspectDiscoveryDocument(page, elementScan, undefined, !!capture);
  if (!capture) return observe();
  const geometry = (snapshot: Awaited<ReturnType<typeof observe>>) =>
    snapshot.kind === "inventory" ? snapshot.previewTargets : undefined;
  await waitForPreviewLayout(page);
  let status: PreviewStatus | undefined;
  const firstCapture: PreviewCapture = Object.assign((frame: Parameters<PreviewCapture>[0]) => capture(frame),
    { onStatus: (result: PreviewStatus) => { status = result; } });
  const snapshot = await observeWithPreview(page, url, observe, geometry, firstCapture, true);
  if (status?.detail !== "mask-moved" || page.url() !== url) {
    if (status) capture.onStatus?.(status);
    return snapshot;
  }
  // The first image was discarded. Reobserve once so the new masks, targets
  // and saved element inventory all describe the same settled layout.
  await waitForPreviewLayout(page, true);
  // An extended screenshot can itself trigger responsive reflow. Keep the
  // normal viewport on the existing last attempt, with every guard active.
  return observeWithPreview(page, url, observe, geometry, capture, false);
}

/** Shared bounded structural inventory; no DOM interaction or model call. */
async function inventoryPage(page:Page,report:ApplicationDiscovery,expectedURL:string,reviewCandidates?:DiscoveryNameCandidate[], elements?: ElementObservation[], waitForInitialControls = false, capture?: PreviewCapture, links?: SuggestedPage[]):Promise<void>{
      let snapshot=await inspectInitialPage(page, expectedURL, elements!==undefined, capture);
      if (waitForInitialControls && snapshot.kind === "inventory" && snapshot.url === expectedURL && !snapshot.truncated &&
          !snapshot.actionAnchors && !snapshot.elementResults.some(element => element.visible)) {
        try {
          await page.waitForFunction(({ selector, url }) => location.href === url &&
            Array.from(document.querySelectorAll(selector)).some(node => node.getClientRects().length &&
              !["hidden", "collapse"].includes(getComputedStyle(node).visibility)),
          { selector: initialControlSelector, url: expectedURL }, { timeout: initialControlWaitMs });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        }
        snapshot = await inspectInitialPage(page, expectedURL, true, capture);
      }
      if(snapshot.kind!=="inventory")throw Error("Page inventory unavailable.");
      if(snapshot.url!==expectedURL||page.url()!==expectedURL)throw Error("Page changed during discovery.");
      report.scannedNodes=snapshot.count;report.frameCount=snapshot.frames;report.openShadowRootCount=snapshot.shadows;
      if (links) links.push(...observedLinks(snapshot));
      if (elements) elements.push(...elementInventory(snapshot, expectedURL));
      report.controls=snapshot.controls.map(({name,href,...control},index)=>{
        let link:DiscoveredControl["link"];
        if(href){
          try{
            const url=new URL(href);
            link=!["http:","https:"].includes(url.protocol)||url.username||url.password?{scope:"unsupported"}:
              url.origin===report.siteOrigin?{scope:"same-origin",destinationFingerprint:hash(url.href)}:{scope:"external"};
          }catch{link={scope:"unsupported"};}
        }
        return {index,...control,...(name?{nameFingerprint:hash(report.siteOrigin+"\0"+name)}:{}),...(link?{link}:{})};
      });
      if(reviewCandidates){
        for(const [index,c] of snapshot.controls.entries()){
          if(!c.visible||c.disabled||c.inputType==="password"||!candidateKinds.has(c.kind)||!candidateName(c.name))continue;
          // Omit obvious sensitive field labels; labels may still contain private
          // data, so review requires explicit opt-in and approval.
          if(/password|secret|token|credit card|social security|passcode/i.test(c.name))continue;
          if(snapshot.controls.filter(other=>other.visible&&other.name===c.name).length!==1)continue;
          reviewCandidates.push({controlIndex:index,name:c.name,kind:c.kind});
        }
      }
      report.limitations.push(...inventoryLimitations(snapshot));
      if(report.blockedRequests)report.limitations.push("Some browser requests were blocked by the discovery policy.");
      if(report.pageErrors)report.limitations.push("Page JavaScript errors were observed.");
      report.stateFingerprint=hash(JSON.stringify(report.controls));
      report.status=report.requestedPageFingerprint!==report.pageFingerprint||snapshot.truncated||snapshot.locatorLimited||snapshot.frames||snapshot.shadows||snapshot.actionAnchors||report.blockedRequests||report.pageErrors?"partial":"observed";

}

/** Explicit capture of the current human-guided state. The operator, not the
 * agent, navigates and authenticates. Never collect browser storage or values.
 */
export async function captureGuidedDiscovery(page:Page,approvedOrigin:string,documentStatus:number|null,reviewCandidates?:DiscoveryNameCandidate[]):Promise<ApplicationDiscovery>{
  const url=page.url();
  const destination=ensureAllowedNavigation(url,new URL(approvedOrigin));
  const fingerprint=hash(destination.href);
  const report:ApplicationDiscovery={
    schemaVersion:1,source:"guided-dom-observation",siteOrigin:destination.origin,
    requestedPageFingerprint:fingerprint,pageFingerprint:fingerprint,observedAt:new Date().toISOString(),
    status:"unavailable",documentStatus,controls:[],scannedNodes:0,frameCount:0,openShadowRootCount:0,
    blockedRequests:0,pageErrors:0,
    limitations:["Human-guided current state only; authentication status is not independently verified.",
      "Names and destinations are fingerprints; no entered values, browser storage or raw DOM are retained.",
      "Structural fingerprints are not proof that application states are equivalent.",
      "Control kinds are DOM-derived candidates, not verified executable locators."],
  };
  if(documentStatus!==null&&documentStatus>=400){
    report.status="blocked";report.limitations.push("The document returned an HTTP error; no controls were learned.");return report;
  }
  try{
    await inventoryPage(page,report,url,reviewCandidates);
    if(documentStatus===null){
      report.status="partial";report.limitations.push("No matching document response was observed for this state.");
    }
  }catch{
    report.status="unavailable";report.controls=[];
    report.limitations.push("The current page changed or could not be inspected; no controls were learned.");
  }
  return report;
}

/** Reuse the bounded inventory without representing an execution as a
 * human-guided capture. Execution evidence is persisted separately.
 */
export async function captureExecutionDiscovery(page:Page,approvedOrigin:string,documentStatus:number|null):Promise<ApplicationDiscovery>{
 const observation=await captureGuidedDiscovery(page,approvedOrigin,documentStatus);
 return {...observation,source:"execution-dom-observation",limitations:[
  "Current state observed during execution, not a human-attested transition.",
  ...observation.limitations.slice(1)
 ]};
}

/** Latest observation per exact page; no merge into generation memory yet. */
export async function saveApplicationDiscovery(workspace:string,report:ApplicationDiscovery):Promise<string>{
  if(report.source==="execution-dom-observation")throw Error("Execution observations must use the separate execution evidence store.");
  if(!["observed","partial"].includes(report.status))throw new Error("Only completed DOM observations can be saved");
  if(!/^[a-f0-9]{64}$/.test(report.pageFingerprint)||new URL(report.siteOrigin).origin!==report.siteOrigin)throw new Error("Invalid discovery scope");
  const folder=join(workspace,"application-discovery",hash(report.siteOrigin));
  await mkdir(folder,{recursive:true});
  // Separate guided states from ordinary unauthenticated URL observations.
  const state=report.stateFingerprint;
  if(report.source==="guided-dom-observation"&&(!state||!/^[a-f0-9]{64}$/.test(state)))
    throw Error("Guided observation requires a structural fingerprint.");
  const filename=report.source==="guided-dom-observation"?report.pageFingerprint+"-guided-"+state+".json":report.pageFingerprint+".json";
  const path=join(folder,filename),temporary=path+"."+randomUUID()+".tmp";
  try{await writeFile(temporary,JSON.stringify(report,null,2)+"\n",{mode:0o600});await rename(temporary,path);}
  finally{await unlink(temporary).catch(()=>{});}
  return path;
}

/** Validate the entire user-supplied list before any browser opens.
 * Root-relative paths are literal site paths, including "/" (not the
 * special test-script navigation shorthand). Preserve exact query/hash.
 */
export function discoveryPageURLs(baseURL: string, additionalURLs: unknown): string[] {
  const base=ensureAllowedNavigation(baseURL,new URL(baseURL));
  if(base.href.length>discoveryLimits.urlChars)throw new Error("Application URL is too long.");
  if(!Array.isArray(additionalURLs)||additionalURLs.length>=discoveryLimits.pages)
    throw new Error("Supply at most "+(discoveryLimits.pages-1)+" additional pages.");
  const urls=[base.href];
  for(const [index,raw] of additionalURLs.entries()){
    if(typeof raw!=="string"||!raw.trim()||raw.length>discoveryLimits.urlChars)
      throw new Error("Invalid additional URL at line "+(index+1)+".");
    const value=raw.trim();
    if(!/^https?:\/\//i.test(value)&&!/^\/(?!\/)/.test(value))
      throw new Error("Use a full HTTP(S) URL or root-relative path at line "+(index+1)+".");
    let destination:URL;
    try{
      destination=new URL(value,base);
      ensureAllowedNavigation(destination.href,base);
      if(destination.href.length>discoveryLimits.urlChars)throw Error("length");
    }catch{
      throw new Error("Additional URL at line "+(index+1)+" must remain on the same application origin without credentials.");
    }
    if(!urls.includes(destination.href))urls.push(destination.href);
  }
  return urls;
}

export interface DiscoveryPageResult {
  /** Normalized, deduplicated request position; raw URLs are not returned or stored. */
  index: number;
  discovery?: ApplicationDiscovery;
  saved: boolean;
  redirected: boolean;
  nameReview?:DiscoveryNameReview;
  error?: "inspection-failed" | "persistence-failed";
}

/** Each requested page has a fresh isolated context. One failed page does
 * not prevent discovery of the remaining explicitly supplied pages.
 */
export async function discoverApplicationPages(workspace:string,baseURL:string,additionalURLs:unknown,suppliedBrowser?:Browser,reviewNames=false):Promise<DiscoveryPageResult[]>{
  const urls=discoveryPageURLs(baseURL,additionalURLs);
  const browser=suppliedBrowser??await chromium.launch();
  const results:DiscoveryPageResult[]=[];
  try{
    for(const [index,url] of urls.entries()){
      const row:DiscoveryPageResult={index,saved:false,redirected:false};
      results.push(row);
      const candidates:DiscoveryNameCandidate[]=[];
      try{row.discovery=await discoverApplication(url,browser,reviewNames?candidates:undefined);}
      catch{row.error="inspection-failed";continue;}
      const report=row.discovery;
      row.redirected=report.requestedPageFingerprint!==report.pageFingerprint;
      // Do not silently replace the requested protected/canonical page with
      // an observation of the landing page. The tester can supply it separately.
      if(row.redirected||!["observed","partial"].includes(report.status))continue;
      try{await saveApplicationDiscovery(workspace,report);row.saved=true;
        if(reviewNames)row.nameReview=discoveryNameReview(report,candidates);
      }
      catch{row.error="persistence-failed";}
    }
  }finally{if(!suppliedBrowser)await browser.close();}
  return results;
}
