import { setTimeout as delay } from "node:timers/promises";
import { observeWithPreview, type PreviewCapture, type PreviewGeometry } from "./discovery-element-previews.js";
import type { Page } from "playwright";
import { sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import type { SavedTextRegion, TextRegionLocator } from "./discovery-text-region.js";

type AreaTarget = PreviewGeometry[number] & { key: string };
type Capture = { prominent?: string[]; paragraphs?: string[]; previewTargets?: AreaTarget[]; lines: string[]; truncated: boolean; locations: (SavedTextRegion | null)[];
  areaInventory?: SavedTextRegion[]; areaLists?: SavedTextRegion[][]; areasTruncated?: boolean; areaError?: "missing" | "ambiguous" };
type TextCaptureScope = { region?: TextRegionLocator; includeLocations?: boolean; headingsOnly?: boolean; authoring?: boolean; includeBounds?: boolean; includeParagraphs?: boolean };
export type DiscoveryTextObservation = {
  previewTargets?: AreaTarget[];
  entries: { text: string; count: number; newCount: number; areas?: { region: SavedTextRegion; count: number }[] }[];
  truncated: boolean;
  sampleWindowMs?: number;
  suggestions?: { text: string; changed: boolean }[];
  areas?: SavedTextRegion[];
  areasTruncated?: boolean;
  expectation?: { text: string; before: number; after: number; mode?: "visible" };
};

export async function captureVisibleFlowText(page: Page, scope: TextCaptureScope = {}): Promise<Capture> {
  return page.evaluate(({ sensitiveAutocomplete, region, includeLocations, headingsOnly, authoring, includeBounds, includeParagraphs }) => {
    const excluded = "script,style,noscript,template,input,textarea,select,[role=textbox],[contenteditable]:not([contenteditable=false]),[hidden],[aria-hidden=true]" +
      (authoring ? ",[data-private],[data-sensitive]" : "");
    const sensitive = new RegExp(sensitiveAutocomplete);
    const protectedRoots = new Set<Element>();
    const captionIds = new Set<string>();
    for (const field of document.querySelectorAll("input,select,textarea,[autocomplete]")) {
      if (!(field instanceof HTMLInputElement && field.type === "password") &&
          !(field.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitive.test(token))) continue;
      protectedRoots.add(field);
      if ("form" in field && field.form instanceof HTMLFormElement) protectedRoots.add(field.form);
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement) {
        for (const label of field.labels ?? []) protectedRoots.add(label);
      }
      for (const attr of ["aria-labelledby", "aria-describedby"]) {
        for (const id of (field.getAttribute(attr) ?? "").split(/\s+/)) if (id) captionIds.add(id);
      }
    }
    if (captionIds.size) for (const element of document.querySelectorAll("[id]"))
      if (captionIds.has(element.id)) protectedRoots.add(element);
    // A region name can read a whole subtree through aria-labelledby.
    const containsProtected = new Set<Element>();
    for (const root of protectedRoots)
      for (let el: Element | null = root; el && !containsProtected.has(el); el = el.parentElement) containsProtected.add(el);
    function inProtectedContext(element: Element) {
      for (let el: Element | null = element; el; el = el.parentElement)
        if (protectedRoots.has(el)) return true;
      return false;
    }
    const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
    function kindOf(element: Element): TextRegionLocator["kind"] | undefined {
      if (element.matches("ul,ol,menu,[role=list]")) return "list";
      if (element.matches("[role=status],[role=alert]")) return "status";
      if (element.matches("div,section,article,main,aside,nav,[role=region]")) return "region";
    }
    const wantAreas = !!authoring && !headingsOnly;
    const idNodes = region || includeLocations || wantAreas ? document.querySelectorAll("[id]") : [];
    const labelNodes = includeLocations || wantAreas || region?.by === "label" ? document.querySelectorAll("[aria-label],[aria-labelledby]") : [];
    const canIndex = !wantAreas || idNodes.length + labelNodes.length <= 5000;
    const ids = new Map<string, Element[]>();
    if (canIndex) for (const element of idNodes) {
      const matches = ids.get(element.id) ?? [];
      matches.push(element);
      ids.set(element.id, matches);
    }
    function explicitName(element: Element) {
      const references = (element.getAttribute("aria-labelledby") ?? "").trim().split(/\s+/).filter(Boolean);
      const names = references.map(id => {
        const matches = ids.get(id);
        return matches?.length === 1 && !inProtectedContext(matches[0]) && !containsProtected.has(matches[0])
          ? matches[0].textContent ?? "" : "";
      });
      const referenceName = names.length && names.every(Boolean) ? normalize(names.join(" ")) : "";
      const value = referenceName || normalize(element.getAttribute("aria-label") ?? "");
      return value && value.length <= 120 && !/[\u0000-\u001f\u007f]/u.test(value) ? value : "";
    }
    const labelled = new Map<string, Element[]>();
    if (canIndex) for (const element of labelNodes) {
      const kind = kindOf(element), value = explicitName(element);
      if (!kind || !value) continue;
      const key = JSON.stringify([kind, value]);
      const matches = labelled.get(key) ?? [];
      matches.push(element);
      labelled.set(key, matches);
    }
    function nearestArea(element: Element): SavedTextRegion | null {
      for (let candidate: Element | null = element; candidate && candidate !== document.body; candidate = candidate.parentElement) {
        const kind = kindOf(candidate);
        if (!kind) continue;
        const name = explicitName(candidate);
        if (name && labelled.get(JSON.stringify([kind, name]))?.length === 1)
          return { alias: name, locator: { by: "label", kind, value: name } };
        const id = candidate.id;
        if (/^[A-Za-z][A-Za-z0-9_:-]{0,119}$/.test(id) && ids.get(id)?.length === 1)
          return { alias: name || id, locator: { by: "id", kind, value: id } };
      }
      return null;
    }
    const areaInventory = new Map<Element, SavedTextRegion>();
    let areasTruncated = !canIndex;
    const safelyVisible = (element: Element) => !element.closest(excluded) &&
      !inProtectedContext(element) &&
      element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const safeAreaName = (value: string) => !!value &&
      !/password|passphrase|\b(?:secret|token|otp|private|cvv|ssn)\b|api[\s_-]*key|https?:\/\/|[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}|\b\d{6,}\b|\b[A-Za-z0-9_-]{32,}\b/i.test(value);
    if (wantAreas && canIndex) for (const candidate of new Set([...idNodes, ...labelNodes])) {
      const kind = kindOf(candidate);
      if (!kind || !safelyVisible(candidate)) continue;
      const references = (candidate.getAttribute("aria-labelledby") ?? "").trim().split(/\s+/).filter(Boolean);
      const name = references.length <= 4 && references.every(ref => {
        const matches = ids.get(ref);
        const label = matches?.[0];
        return matches?.length === 1 && !!label && safelyVisible(label) &&
          !label.querySelector(excluded) && (label.textContent?.length ?? 0) <= 512;
      }) ? explicitName(candidate) : "";
      const id = candidate.id;
      const locator: TextRegionLocator | undefined = safeAreaName(name) && labelled.get(JSON.stringify([kind, name]))?.length === 1
        ? { by: "label", kind, value: name }
        : safeAreaName(id) && /^[A-Za-z][A-Za-z0-9_:-]{0,119}$/.test(id) && ids.get(id)?.length === 1
          ? { by: "id", kind, value: id } : undefined;
      if (!locator) continue;
      if (areaInventory.size >= 80) { areasTruncated = true; break; }
      areaInventory.set(candidate, { alias: safeAreaName(name) ? name : id, locator });
    }
    // A committed document can still be parsing its head. An incomplete
    // sample may be polled again but cannot establish a new-occurrence baseline.
    if (!document.body) return { lines: [], locations: [], truncated: true };
    let root: Element = document.body;
    if (region) {
      const matches = region.by === "id" ? ids.get(region.value) : labelled.get(JSON.stringify([region.kind, region.value]));
      if (matches && matches.length > 1) return { lines: [], truncated: false, locations: [], areaError: "ambiguous" as const };
      const candidate = matches?.[0];
      if (!candidate || kindOf(candidate) !== region.kind || !safelyVisible(candidate)) {
        return { lines: [], truncated: false, locations: [], areaError: "missing" as const };
      }
      root = candidate;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const headingSelector = "h1,h2,h3,h4,h5,h6";
    const textContainer = "button,a,label,output,[role=status],[role=alert],li,td,th,[role=listitem]";
    const lines: string[] = [];
    const prominent = new Set<string>();
    const paragraphs = new Set<string>();
    const locations: (SavedTextRegion | null)[] = [];
    const areaLists: SavedTextRegion[][] = [];
    const styles = new Map<Element, CSSStyleDeclaration>();
    const style = (element: Element) => {
      const existing = styles.get(element);
      if (existing) return existing;
      const observed = getComputedStyle(element);
      styles.set(element, observed);
      return observed;
    };
    let visited = 0, text = "", current: Element | null = null, truncated = false, blockTruncated = false;
    let containing: Set<SavedTextRegion> | undefined;
    let hasProminentText = false;
    // Avoid proposing label/status text that echoes a field on this document.
    const fields = authoring ? document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=tel],[type=url],[type=number])") : [];
    const fieldValues = fields.length <= 200 ? Array.from(fields, field => normalize(field.value)).filter(Boolean) : [];
    function flush() {
      const line = normalize(text);
      if (!blockTruncated && line && line.length <= 500) {
        lines.push(line);
        const paragraph = includeParagraphs && current?.matches("p") &&
          !current.closest("form,nav,footer,[role=navigation],a,button") &&
          !current.querySelector(excluded);
        if ((hasProminentText || paragraph) && fields.length <= 200 && line.length <= 120 && safeAreaName(line) &&
            !fieldValues.some(value => line.includes(value))) {
          if (hasProminentText) prominent.add(line);
          if (paragraph) paragraphs.add(line);
        }
        if (includeLocations && !authoring) locations.push(current ? nearestArea(current) : null);
        if (wantAreas) areaLists.push([...(containing ?? [])]);
      }
      truncated ||= blockTruncated;
      text = "";
      blockTruncated = false;
      containing = undefined;
      hasProminentText = false;
    }
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++visited > 5000 || lines.length >= 250) { truncated = true; break; }
      const element = node.parentElement;
      const heading = headingsOnly ? element?.closest(headingSelector) : undefined;
      if (headingsOnly && !(heading instanceof HTMLElement)) continue;
      const form = element?.closest("form");
      if (!element || element.closest(excluded) || inProtectedContext(element) ||
          style(element).visibility !== "visible") continue;
      const range = document.createRange();
      range.selectNode(node);
      if (!Array.from(range.getClientRects()).some(rect => rect.width > 0 && rect.height > 0)) continue;
      let block: Element = element;
      let transparent = false;
      let foundBlock = false;
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const { display, opacity } = style(ancestor);
        if (opacity === "0") { transparent = true; break; }
        if (!foundBlock && (ancestor.matches(textContainer) || !["inline", "contents"].includes(display))) {
          block = ancestor;
          foundBlock = true;
        }
      }
      if (transparent) continue;
      if (heading) block = heading;
      if (block !== current) { flush(); current = block; }
      const dialogHeading = element.closest(headingSelector)?.closest("dialog,[role=dialog],[role=alertdialog]");
      if (authoring && (!form || (dialogHeading && !element.closest("label"))) && !element.closest("nav,footer,[role=navigation],a,button") &&
          (element.closest("h1,h2,h3,h4,h5,h6,strong,b,output,[role=status],[role=alert]") ||
           Number.parseInt(style(element).fontWeight) >= 600 || Number.parseFloat(style(element).fontSize) >= 22))
        hasProminentText = true;
      // A longer block cannot equal an authored expectation, even when neighbouring text is added.
      const addition = node.textContent ?? "";
      if (wantAreas && addition.trim()) {
        const nodeAreas = new Set<SavedTextRegion>();
        for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
          const area = areaInventory.get(ancestor);
          if (area) nodeAreas.add(area);
        }
        if (!containing) containing = nodeAreas;
        else for (const area of containing) if (!nodeAreas.has(area)) containing.delete(area);
      }
      if (text.length + addition.length > 8000) blockTruncated = true;
      if (!blockTruncated) text += addition;
    }
    flush();
    const previewTargets: AreaTarget[] = [];
    if (includeBounds) for (const [node, area] of areaInventory) {
      const selector = node.id && ids.get(node.id)?.length === 1 ? "#" + CSS.escape(node.id) :
        node.getAttribute("aria-label") === area.locator.value ? "[aria-label=" + CSS.escape(area.locator.value) + "]" :
        node.hasAttribute("aria-labelledby") ? node.localName + "[aria-labelledby=" + CSS.escape(node.getAttribute("aria-labelledby")!) + "]" : "";
      if (!selector || document.querySelectorAll(selector).length !== 1) continue;
      const {x,y,width,height} = node.getBoundingClientRect();
      previewTargets.push({selector, key:JSON.stringify(area.locator), bounds:{x,y,width,height}});
    }
    return { ...(authoring && {prominent:[...prominent]}), ...(includeParagraphs && {paragraphs:[...paragraphs]}), ...(includeBounds && {previewTargets}), lines: lines.slice(0, 250), locations: locations.slice(0, 250), truncated: truncated || lines.length > 250,
      ...(wantAreas && { areaInventory: [...areaInventory.values()], areaLists: areaLists.slice(0, 250), areasTruncated }) };
  }, { sensitiveAutocomplete: sensitiveFlowAutocomplete, ...scope });
}

function occurrences(lines: string[]) {
  const counts = new Map<string, number>();
  for (const text of lines) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
}

export async function observeFlowText(page: Page, before: Capture | undefined, timeout: number, expected?: string, mode: "new" | "visible" = "new",
  scope?: TextCaptureScope, readiness?: { timeoutMs: number; signal?: AbortSignal }, preview?: {url:string; capture:PreviewCapture}, precedingAction?: Capture) {
  const baseline = occurrences(before?.lines ?? []);
  const prior = scope?.authoring && precedingAction && !precedingAction.truncated
    ? occurrences(precedingAction.lines) : undefined;
  const captureScope = prior ? { ...scope, includeParagraphs: true } : scope;
  const text = expected?.replace(/\s+/g, " ").trim();
  const initialCount = text === undefined ? 0 : baseline.get(text) ?? 0;
  // With no expected value, sample through the observation window so a delayed outcome can appear.
  const sampleStart = performance.now();
  const deadline = sampleStart + (readiness?.timeoutMs ?? Math.min(1200, timeout));
  let capture: Capture;
  let observed: Map<string, number>;
  let actualCount: number;
  let matched = false;
  do {
    readiness?.signal?.throwIfAborted();
    capture = await captureVisibleFlowText(page, captureScope);
    observed = occurrences(capture.lines);
    actualCount = text === undefined ? 0 : observed.get(text) ?? 0;
    matched = !capture.truncated && (mode === "visible" ? actualCount > 0 : !before?.truncated && actualCount > initialCount);
    if ((mode === "new" && before?.truncated) || matched || (readiness && capture.areaError === "ambiguous") || performance.now() >= deadline) break;
    await delay(Math.min(100, Math.max(0, deadline - performance.now())), undefined, { signal: readiness?.signal });
  } while (true);
  if (preview && scope?.authoring) {
    // Wait for the authored prefix above. Tie both pixels and returned counts to
    // one final DOM observation after the matching text has become ready.
    capture = await observeWithPreview(page, preview.url, () => captureVisibleFlowText(page, {...captureScope, includeBounds:true}),
      result => result.previewTargets, preview.capture);
    observed = occurrences(capture.lines);
    actualCount = text === undefined ? 0 : observed.get(text) ?? 0;
    matched = !capture.truncated && (mode === "visible" ? actualCount > 0 : !before?.truncated && actualCount > initialCount);
  }
  const areas = new Map<string, Map<string, { region: SavedTextRegion; count: number }>>();
  for (const [index, locations] of (capture.areaLists ?? capture.locations.map(region => region ? [region] : [])).entries()) {
    for (const region of locations) {
      const text = capture.lines[index], key = JSON.stringify(region.locator);
      const matches = areas.get(text) ?? new Map();
      matches.set(key, { region, count: (matches.get(key)?.count ?? 0) + 1 });
      areas.set(text, matches);
    }
  }
  const changed = (text: string) => !!prior && (observed.get(text) ?? 0) > (prior.get(text) ?? 0);
  // An ordinary paragraph qualifies only as an observed change after a replay.
  const candidates = new Set([...(capture.prominent ?? []), ...(capture.paragraphs ?? []).filter(changed)]);
  const observation: DiscoveryTextObservation = {
    ...(scope?.authoring && { sampleWindowMs: Math.round(performance.now() - sampleStart), suggestions: [...candidates]
      .map(text => ({ text, changed: changed(text) }))
      .sort((left, right) => Number(right.changed) - Number(left.changed)).slice(0,20) }),
    entries: Array.from(observed, ([text, count]) => ({ text, count, newCount: Math.max(0, count - (baseline.get(text) ?? 0)),
      ...(areas.has(text) && { areas: Array.from(areas.get(text)!.values()) }) })),
    ...(capture.previewTargets && {previewTargets:capture.previewTargets}),
    truncated: !!before?.truncated || capture.truncated,
    ...(capture.areaInventory && { areas: capture.areaInventory, areasTruncated: !!capture.areasTruncated }),
    ...(text !== undefined && { expectation: { text: expected!, before: initialCount, after: actualCount,
      ...(mode === "visible" && { mode }) } }),
  };
  return { observation, matched, areaError: capture.areaError };
}
