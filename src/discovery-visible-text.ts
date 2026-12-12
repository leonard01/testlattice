import { setTimeout as delay } from "node:timers/promises";
import { observeWithPreview, type PreviewCapture, type PreviewGeometry } from "./discovery-element-previews.js";
import type { Page } from "playwright";
import { sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import type { SavedTextRegion, TextRegionLocator } from "./discovery-text-region.js";

type AreaTarget = PreviewGeometry[number] & { key: string };
type Capture = { previewTargets?: AreaTarget[]; lines: string[]; truncated: boolean; locations: (SavedTextRegion | null)[];
  areaInventory?: SavedTextRegion[]; areaLists?: SavedTextRegion[][]; areasTruncated?: boolean; areaError?: "missing" | "ambiguous" };
type TextCaptureScope = { region?: TextRegionLocator; includeLocations?: boolean; headingsOnly?: boolean; authoring?: boolean; includeBounds?: boolean };
export type DiscoveryTextObservation = {
  previewTargets?: AreaTarget[];
  entries: { text: string; count: number; newCount: number; areas?: { region: SavedTextRegion; count: number }[] }[];
  truncated: boolean;
  areas?: SavedTextRegion[];
  areasTruncated?: boolean;
  expectation?: { text: string; before: number; after: number; mode?: "visible" };
};

export async function captureVisibleFlowText(page: Page, scope: TextCaptureScope = {}): Promise<Capture> {
  return page.evaluate(({ sensitiveAutocomplete, region, includeLocations, headingsOnly, authoring, includeBounds }) => {
    const excluded = "script,style,noscript,template,input,textarea,select,[role=textbox],[contenteditable]:not([contenteditable=false]),[hidden],[aria-hidden=true]" +
      (authoring ? ",[data-private],[data-sensitive]" : "");
    const sensitive = new RegExp(sensitiveAutocomplete);
    const protectedForms = new Set(Array.from(document.forms).filter(form => Array.from(form.elements).some(item =>
      (item instanceof HTMLInputElement && item.type === "password") ||
      (item.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some(token => sensitive.test(token)))));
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
        return matches?.length === 1 ? matches[0].textContent ?? "" : "";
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
      !protectedForms.has(element.closest("form") as HTMLFormElement) &&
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
    let root: Element = document.body;
    if (region) {
      const matches = region.by === "id" ? ids.get(region.value) : labelled.get(JSON.stringify([region.kind, region.value]));
      if (matches && matches.length > 1) return { lines: [], truncated: false, locations: [], areaError: "ambiguous" as const };
      const candidate = matches?.[0];
      if (!candidate || kindOf(candidate) !== region.kind || candidate.closest(excluded) ||
          !candidate.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        return { lines: [], truncated: false, locations: [], areaError: "missing" as const };
      }
      root = candidate;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const headingSelector = "h1,h2,h3,h4,h5,h6";
    const textContainer = "button,a,label,output,[role=status],[role=alert],li,td,th,[role=listitem]";
    const lines: string[] = [];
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
    function flush() {
      const line = normalize(text);
      if (!blockTruncated && line && line.length <= 500) {
        lines.push(line);
        if (includeLocations && !authoring) locations.push(current ? nearestArea(current) : null);
        if (wantAreas) areaLists.push([...(containing ?? [])]);
      }
      truncated ||= blockTruncated;
      text = "";
      blockTruncated = false;
      containing = undefined;
    }
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++visited > 5000 || lines.length >= 250) { truncated = true; break; }
      const element = node.parentElement;
      const heading = headingsOnly ? element?.closest(headingSelector) : undefined;
      if (headingsOnly && !(heading instanceof HTMLElement)) continue;
      const form = element?.closest("form");
      if (!element || element.closest(excluded) || form && protectedForms.has(form as HTMLFormElement) ||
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
    return { ...(includeBounds && {previewTargets}), lines: lines.slice(0, 250), locations: locations.slice(0, 250), truncated: truncated || lines.length > 250,
      ...(wantAreas && { areaInventory: [...areaInventory.values()], areaLists: areaLists.slice(0, 250), areasTruncated }) };
  }, { sensitiveAutocomplete: sensitiveFlowAutocomplete, ...scope });
}

function occurrences(lines: string[]) {
  const counts = new Map<string, number>();
  for (const text of lines) counts.set(text, (counts.get(text) ?? 0) + 1);
  return counts;
}

export async function observeFlowText(page: Page, before: Capture | undefined, timeout: number, expected?: string, mode: "new" | "visible" = "new",
  scope?: TextCaptureScope, readiness?: { timeoutMs: number; signal?: AbortSignal }, preview?: {url:string; capture:PreviewCapture}) {
  const baseline = occurrences(before?.lines ?? []);
  const text = expected?.replace(/\s+/g, " ").trim();
  const initialCount = text === undefined ? 0 : baseline.get(text) ?? 0;
  // Only an authored wait for a specific expectation extends the usual capture window.
  const deadline = performance.now() + (readiness?.timeoutMs ?? Math.min(1200, timeout));
  let capture: Capture;
  let observed: Map<string, number>;
  let actualCount: number;
  let matched = false;
  do {
    readiness?.signal?.throwIfAborted();
    capture = await captureVisibleFlowText(page, scope);
    observed = occurrences(capture.lines);
    actualCount = text === undefined ? 0 : observed.get(text) ?? 0;
    matched = !capture.truncated && (mode === "visible" ? actualCount > 0 : !before?.truncated && actualCount > initialCount);
    if ((mode === "new" && before?.truncated) || matched || (readiness && capture.areaError === "ambiguous") || performance.now() >= deadline) break;
    await delay(Math.min(100, Math.max(0, deadline - performance.now())), undefined, { signal: readiness?.signal });
  } while (true);
  if (preview && scope?.authoring) {
    // Wait for the authored prefix above. Tie both pixels and returned counts to
    // one final DOM observation after the matching text has become ready.
    capture = await observeWithPreview(page, preview.url, () => captureVisibleFlowText(page, {...scope, includeBounds:true}),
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
  const observation: DiscoveryTextObservation = {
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
