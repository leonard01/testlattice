import { randomUUID } from "node:crypto";
import type { CDPSession, Page } from "playwright";
import { PNG } from "pngjs";
import { z } from "zod";

export type PreviewBounds = { x: number; y: number; width: number; height: number };
export type PreviewReason = "available" | "disabled" | "historical" | "sensitive" | "unsupported" | "unstable" |
  "hidden" | "outside" | "no-area" | "timeout" | "capture-failed" | "size" | "budget" | "no-eligible" | "expired" | "evicted" | "replaced";
type PreviewRegion = { bounds: PreviewBounds; redacted?: boolean };
export type PreviewGeometry = (PreviewRegion & { selector: string })[];
export type PreviewDetail = "viewport" | "mask-limit" | "mask-geometry" | "mask-moved" | "mask-style" | "browser" | "top-layer" | "review" |
  "mask-animation" | "mask-change" | "viewport-change" | "mutation-limit" | "fonts" | "target-change" | "document-change";
export type PreviewCoverage = { type: "viewport" | "document" | "bounded"; height: number; startY: number; fallback?: "geometry" };
export type PreviewAvailability = { reason: PreviewReason; scanned: number; available: number; targets: Record<string, PreviewReason>; detail?: PreviewDetail; coverage?: PreviewCoverage };
export type PreviewStatus = { reason: PreviewReason; targets?: Record<string, PreviewReason>; detail?: PreviewDetail; coverage?: PreviewCoverage };
export type PreviewFrame = {
  image: Buffer;
  viewport: { width: number; height: number; scrollX: number; scrollY: number; dpr: number };
  targets: PreviewGeometry;
  coverage?: PreviewCoverage;
};
export type PreviewCapture = ((frame: PreviewFrame) => void) & { onStatus?: (status: PreviewStatus) => void };

const maxCaptureHeight = 2400;
const maxFramePixels = 1280 * maxCaptureHeight;
const maxFrameBytes = 2 * 1024 * 1024;
const maxRetainedBytes = 12 * 1024 * 1024;
const previewLifetime = 30 * 60_000;
const maxFrames = 100;
const screenshotTimeout = 2500;
const baseMaskSelector = 'input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],iframe,frame,canvas,video,object,embed,[data-private],[data-sensitive],[data-secret]';
const privateMaskSelector = 'iframe,frame,canvas,video,object,embed,[data-private],[data-sensitive],[data-secret]';
const protectedPage = 'input[type=password],input[autocomplete*="one-time-code" i],input[autocomplete*="cc-" i],input[autocomplete*="current-password" i],input[autocomplete*="new-password" i],a[href*="logout" i],a[href*="signout" i]';
const sensitivePath = /(?:^|\/)(?:log-?in|sign-?in|account|admin|auth|billing|checkout|profile|password|settings)(?:\/|$)/i;

export async function observeWithPreview<T>(
  page: Page, url: string, observe: () => Promise<T>, geometry: (snapshot: T) => PreviewGeometry | undefined,
  capture?: PreviewCapture, extendDocument = false,
): Promise<T> {
  if (!capture) return observe();
  const report = (reason: PreviewReason, targets?: Record<string, PreviewReason>, detail?: PreviewDetail, coverage?: PreviewCoverage) =>
    capture.onStatus?.({ reason, targets, ...(detail && { detail }), ...(coverage && { coverage }) });
  if (sensitivePath.test(new URL(url).pathname)) {
    report("sensitive");
    return observe();
  }
  await page.evaluate(async selector => {
    // Wait before observation, never reuse pre-animation coordinates.
    const pending = document.getAnimations().slice(0, 64).filter(animation => {
      const effect = animation.effect;
      if (!(effect instanceof KeyframeEffect) || !effect.target || !Number.isFinite(effect.getComputedTiming().endTime)) return false;
      return (animation.playState === "running" || animation.pending) &&
        (effect.target.matches(selector) || effect.target.querySelector(selector));
    });
    if (pending.length) await Promise.race([
      Promise.allSettled(pending.map(a=>a.finished)),
      new Promise(resolve=>setTimeout(resolve,450)),
    ]);
    if (document.fonts.status === "loading")
      await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 180))]);
  }, baseMaskSelector).catch(() => {});
  const guard = await page.evaluateHandle(({ protectedPage, baseMaskSelector, privateMaskSelector, maxFramePixels, maxCaptureHeight }) => {
    const mutations: MutationRecord[] = [];
    const scrollers: Element[] = [];
    let overflow = false;
    let viewportMoved = false;
    let initialViewport = { x: scrollX, y: scrollY };
    const viewportScroll = (event: Event) => {
      if (event.target === document || event.target === window)
        viewportMoved ||= scrollX !== initialViewport.x || scrollY !== initialViewport.y;
      else if (event.target instanceof Element && !scrollers.includes(event.target)) scrollers.push(event.target);
    };
    const initialSize = { width: innerWidth, height: innerHeight };
    const resized = () => { viewportMoved ||= innerWidth !== initialSize.width || innerHeight !== initialSize.height; };
    const observer = new MutationObserver(records => {
      if (mutations.length + records.length > 1500) overflow = true;
      else mutations.push(...records);
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    window.addEventListener("scroll", viewportScroll, true);
    window.addEventListener("resize", resized);
    const viewport = () => ({ width: innerWidth, height: innerHeight, scrollX, scrollY, dpr: devicePixelRatio });
    const intersects = (left: DOMRect, right: DOMRect) =>
      left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top;
    const close = (a: number, b: number) => Math.abs(a - b) <= .01;
    const sameBounds = (a: PreviewBounds, b: PreviewBounds) =>
      close(a.x, b.x) && close(a.y, b.y) && close(a.width, b.width) && close(a.height, b.height);

    function safeViewport(): PreviewReason | undefined {
      if (Array.from(document.querySelectorAll(protectedPage)).some(node =>
        !node.matches("a") || node.getClientRects().length && getComputedStyle(node).visibility === "visible"))
        return "sensitive";
      if (!visualViewport || visualViewport.scale !== 1 || visualViewport.offsetLeft !== 0 || visualViewport.offsetTop !== 0)
        return "unsupported";
      if (innerWidth <= 0 || innerHeight <= 0 || innerWidth * innerHeight > maxFramePixels) return "size";
      if (overflow || viewportMoved || document.fonts.status === "loading") return "unstable";
    }

    function viewportDetail(): PreviewDetail | undefined {
      if (overflow) return "mutation-limit";
      if (viewportMoved) return "viewport-change";
      if (document.fonts.status === "loading") return "fonts";
      return undefined;
    }
    function maskNodes() {
      const nodes = document.querySelectorAll("*");
      if (nodes.length > 20000) return;
      const masks: Element[] = [];
      const extra = new Set<string>();
      for (const node of nodes) {
        if (node.localName.includes("-")) extra.add(CSS.escape(node.localName));
        else if (node.shadowRoot) {
          // A whole host is redacted, including its shadow content.
          const path: string[] = [];
          for (let part: Element | null = node; part; part = part.parentElement) {
            let position = 1;
            for (let previous = part.previousElementSibling; previous; previous = previous.previousElementSibling)
              if (previous.localName === part.localName) position++;
            path.unshift(CSS.escape(part.localName) + ":nth-of-type(" + position + ")");
          }
          extra.add(path.join(">"));
        }
        if (node.matches(baseMaskSelector) || node.localName.includes("-") || node.shadowRoot) masks.push(node);
        if (masks.length > 200 || extra.size > 80) return;
      }
      return { masks, selector: [baseMaskSelector, ...extra].join(",") };
    }

    function rectangles(masks: Element[]) {
      const bounds = new Map<Element, DOMRect>();
      const windowRect = new DOMRect(0, 0, innerWidth, coverage.height);
      for (const node of masks) {
        if (!(node instanceof HTMLElement) && !(node instanceof SVGElement)) return;
        // Inline priority can defeat the capture stylesheet. Never retain pixels in that case.
        if (node.style.getPropertyPriority("opacity") === "important" && Number(node.style.opacity) !== 0) return;
        // A boxless region does not apply opacity to its descendants.
        if (getComputedStyle(node).display === "contents") return;
        const rect = node.getBoundingClientRect();
        if (intersects(rect, windowRect) && rect.width > 0 && rect.height > 0) bounds.set(node, rect);
      }
      return bounds;
    }

    function affected(node: Element) {
      return mutations.some(record => {
        if (node.contains(record.target)) return true;
        return record.type === "childList" && Array.from([...record.addedNodes, ...record.removedNodes])
          .some(child => child.contains(node));
      });
    }

    function targetReason(node: Element | null, bounds: PreviewBounds): PreviewReason | undefined {
      if (!(node instanceof HTMLElement) || !node.isConnected || affected(node) ||
          scrollers.some(scroller => scroller.contains(node))) return "unstable";
      if (!node.getClientRects().length || getComputedStyle(node).visibility !== "visible") return "hidden";
      const rect = node.getBoundingClientRect();
      if (!sameBounds(rect, bounds)) return "unstable";
      if (!(rect.width > 0 && rect.height > 0)) return "no-area";
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= coverage.height) return "outside";
    }

    const runningAnimations = () => document.getAnimations().filter(animation => animation.playState === "running" || animation.pending);
    const masksMove = (redactions: Map<Element, DOMRect>, animations: Animation[]) => animations.some(animation => {
      const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      if (!target || !Array.from(redactions.keys()).some(mask => target.contains(mask))) return false;
      // Only ancestor colour changes qualify. Treat unknown properties,
      // including custom properties and transforms, as possible movement.
      const frames = (animation.effect as KeyframeEffect).getKeyframes();
      return redactions.has(target) || !frames.length || frames.some(frame =>
        Object.keys(frame).some(key=>!["offset","computedOffset","easing","composite","color","backgroundColor"].includes(key)));
    });
    let before = viewport();
    let coverage: PreviewCoverage = { type: "viewport", height: before.height, startY: before.scrollY };
    let originalMasks = new Map<Element, DOMRect>();
    let maskStyle: HTMLStyleElement | undefined;
    let maskOverlay: HTMLDivElement | undefined;
    let captureMutationStart = 0;
    let pinned: { selector: string; bounds: PreviewBounds; node: Element }[] = [];
    const movedTargets = new Set<Element>();
    let maskMoved = false;
    let watchFrame: number | undefined;
    function watchTargetBounds() {
      viewportMoved ||= innerWidth !== before.width || innerHeight !== before.height || devicePixelRatio !== before.dpr ||
        visualViewport?.scale !== 1 || visualViewport.offsetLeft !== 0 || visualViewport.offsetTop !== 0;
      for (const [node,bounds] of originalMasks) {
        if (!node.isConnected || getComputedStyle(node).opacity !== "0" || !sameBounds(node.getBoundingClientRect(), bounds)) maskMoved = true;
      }
      for (const { node, bounds } of pinned) {
        if (!sameBounds(node.getBoundingClientRect(), bounds)) movedTargets.add(node);
      }
      watchFrame = requestAnimationFrame(watchTargetBounds);
    }
    function stopWatchingBounds() {
      if (watchFrame !== undefined) cancelAnimationFrame(watchFrame);
    }
    let reasons: Record<string, PreviewReason> = Object.create(null);
    const sameMasks = (redactions: Map<Element, DOMRect>) =>
      redactions.size === originalMasks.size && Array.from(originalMasks).every(([node, bounds]) => {
        const rect = redactions.get(node);
        return !!rect && sameBounds(rect, bounds);
      });

    return {
      prepare(targets: PreviewGeometry, extend: boolean) {
        const issue = safeViewport();
        if (issue) return { issue, detail: issue === "unsupported" ? "viewport" as const : viewportDetail() };
        before = viewport();
        const documentHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
        const remaining = Math.floor(documentHeight - before.scrollY);
        const proposedHeight = Math.min(remaining, maxCaptureHeight, Math.floor(maxFramePixels / before.width));
        const useDocument = extend && proposedHeight > before.height && targets.some(({ selector, bounds }) => {
          if (bounds.width <= 0 || bounds.height <= 0 || bounds.x + bounds.width <= 0 || bounds.x >= before.width ||
              bounds.y + bounds.height <= before.height || bounds.y >= proposedHeight) return false;
          const node = document.querySelector(selector);
          return node?.getClientRects().length && getComputedStyle(node).visibility === "visible";
        });
        coverage = { type: useDocument ? (proposedHeight < remaining ? "bounded" : "document") : "viewport",
          height: useDocument ? proposedHeight : before.height, startY: before.scrollY };
        const region = maskNodes();
        if (!region) return { issue: "unsupported" as const, detail: "mask-limit" as const };
        const redactions = rectangles(region.masks);
        if (!redactions) return { issue: "unsupported" as const, detail: "mask-geometry" as const };
        initialViewport = { x: before.scrollX, y: before.scrollY };
        originalMasks = redactions;
        pinned = [];
        reasons = Object.create(null);
        const animations = runningAnimations();
        if (masksMove(redactions, animations)) return { issue: "unstable" as const, detail:"mask-animation" as const };
        for (const target of targets) {
          const node = document.querySelector(target.selector);
          const issue = targetReason(node, target.bounds);
          if (issue) reasons[target.selector] = issue;
          else if (node) pinned.push({ ...target, node });
        }
        return { viewport: before, selector: region.selector, eligible: pinned.length, reasons, coverage };
      },
      redact(selector: string): PreviewDetail | undefined {
        maskStyle = document.createElement("style");
        // Explicitly verify that the style clips all ink from each masked subtree.
        maskStyle.textContent = ":is(#testlattice-mask-priority#testlattice-mask-priority#testlattice-mask-priority, " + selector +
          "){opacity:0!important;transition:none!important;animation:none!important}";
        mutations.push(...observer.takeRecords());
        captureMutationStart = mutations.length;
        document.documentElement.append(maskStyle);
        const region = maskNodes();
        if (!region) return "mask-limit";
        if (region.selector !== selector || !region.masks.every(node => getComputedStyle(node).opacity === "0"))
          return "mask-style";

        // These noninteractive rectangles mark masked bounds without opening
        // a popover in the browser's top layer.
        maskOverlay = document.createElement("div");
        const clipStyle = coverage.type === "viewport" ? "position:fixed!important;inset:0!important;" :
          "position:absolute!important;left:" + before.scrollX + "px!important;top:" + before.scrollY +
          "px!important;width:" + before.width + "px!important;height:" + coverage.height + "px!important;";
        maskOverlay.style.cssText = "all:initial!important;display:block!important;" + clipStyle +
          "pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important";
        const shadow = maskOverlay.attachShadow({ mode: "closed" });
        for (const bounds of originalMasks.values()) {
          const marker = document.createElement("span");
          marker.style.cssText = "position:absolute;background:#232b37;left:" + bounds.x + "px;top:" + bounds.y +
            "px;width:" + bounds.width + "px;height:" + bounds.height + "px";
          shadow.append(marker);
        }
        document.documentElement.append(maskOverlay);
        if (coverage.type !== "viewport" && !sameBounds(maskOverlay.getBoundingClientRect(),
          { x: 0, y: 0, width: before.width, height: coverage.height })) return "mask-geometry";
        const redactions = rectangles(region.masks);
        if (!redactions || !sameMasks(redactions)) return "mask-geometry";
        pinned = pinned.filter(({ node, bounds, selector }) => {
          const retained = document.querySelector(selector) === node && sameBounds(node.getBoundingClientRect(), bounds);
          if (!retained) reasons[selector] = "unstable";
          return retained;
        });
        watchFrame = requestAnimationFrame(watchTargetBounds);
      },
      finish() {
        stopWatchingBounds();
        const issue = safeViewport();
        if (issue) return { issue, detail:viewportDetail() };
        if (JSON.stringify(viewport()) !== JSON.stringify(before)) return { issue: "unstable" as const, detail:"viewport-change" as const };
        const region = maskNodes();
        const redactions = region && rectangles(region.masks);
        const redactionChanged = mutations.slice(captureMutationStart).some(record => {
          if (record.target === maskStyle || maskStyle?.contains(record.target) || record.target === maskOverlay) return true;
          if (record.type === "attributes" && record.target instanceof Element)
            // A native input is always masked independently of aria-busy.
            // Its own target stays ineligible. Geometry and opacity are
            // checked during capture and at both boundaries.
            return originalMasks.has(record.target) &&
              !(record.attributeName === "aria-busy" && record.target instanceof HTMLInputElement);
          if (record.type !== "childList") return false;
          return Array.from([...record.addedNodes, ...record.removedNodes]).some(node => {
            if (!(node instanceof Element) || node === maskStyle) return false;
            if (node.matches(privateMaskSelector) || node.localName.includes("-") || node.shadowRoot) return true;
            const descendants = node.querySelectorAll("*");
            return descendants.length > 300 || Array.from(descendants).some(child =>
              child.matches(privateMaskSelector) || child.localName.includes("-") || !!child.shadowRoot);
          });
        });
        if (!maskStyle?.isConnected || !maskOverlay?.isConnected || !region || !region.masks.every(node => getComputedStyle(node).opacity === "0") ||
            redactionChanged) return { issue: "unstable" as const, detail:"mask-change" as const };
        maskStyle.remove();
        maskOverlay.remove();
        if (maskMoved || !redactions || !sameMasks(redactions)) return { issue: "unstable" as const, detail: "mask-moved" as const };

        const animations = runningAnimations();
        if (masksMove(redactions, animations)) return { issue: "unstable" as const, detail:"mask-animation" as const };
        const targets: PreviewGeometry = [];
        for (const { selector, bounds, node } of pinned) {
          const current = document.querySelector(selector);
          const issue = current === node && !movedTargets.has(node) ? targetReason(node, bounds) : "unstable";
          if (issue) reasons[selector] = issue;
          else targets.push({ selector, bounds, ...(Array.from(redactions.values()).some(area =>
            intersects(node.getBoundingClientRect(), area)) && { redacted: true }) });
        }
        return { targets, reasons };
      },
      dispose() {
        stopWatchingBounds();
        observer.disconnect();
        maskStyle?.remove();
        maskOverlay?.remove();
        window.removeEventListener("scroll", viewportScroll, true);
        window.removeEventListener("resize", resized);
      },
    };
  }, { protectedPage, baseMaskSelector, privateMaskSelector, maxFramePixels, maxCaptureHeight }).catch(() => undefined);
  if (!guard) {
    report("unsupported", undefined, "browser");
    return observe();
  }
  try {
    const snapshot = await observe();
    const targets = geometry(snapshot);
    if (!targets?.length || page.url() !== url) {
      report("unstable");
      return snapshot;
    }
    let layerSession: CDPSession | undefined;
    try {
      const prepare = (extend: boolean) => guard.evaluate((state, { candidates, extended }) =>
        state.prepare(candidates, extended), { candidates: targets, extended: extend });
      let prepared = await prepare(extendDocument);
      if (prepared.issue || !prepared.eligible || !prepared.viewport || !prepared.selector || !prepared.coverage) {
        report(prepared.issue ?? "no-eligible", prepared.reasons, prepared.detail, prepared.coverage);
        return snapshot;
      }
      if (page.viewportSize()?.width !== prepared.viewport.width || page.viewportSize()?.height !== prepared.viewport.height) {
        report("unsupported", undefined, "viewport");
        return snapshot;
      }

      // Browser top-layer content can escape an opaque ancestor, including
      // popovers inside closed shadow roots.
      layerSession = await page.context().newCDPSession(page).catch(() => undefined);
      if (!layerSession) {
        report("unsupported", undefined, "browser");
        return snapshot;
      }
      await layerSession.send("DOM.enable");
      await layerSession.send("DOM.getDocument", { depth: 0 });
      let layerChanged = false;
      layerSession.on("DOM.topLayerElementsUpdated", () => { layerChanged = true; });
      const layer = await layerSession.send("DOM.getTopLayerElements");
      if (layer.nodeIds.length) {
        report("unsupported", undefined, "top-layer");
        return snapshot;
      }

      let fallback: PreviewCoverage["fallback"];
      if (prepared.coverage.type !== "viewport" && !await validDocumentClip(layerSession, prepared.viewport, prepared.coverage).catch(() => false)) {
        prepared = await prepare(false);
        fallback = "geometry";
      }
      if (prepared.issue || !prepared.eligible || !prepared.viewport || !prepared.selector || !prepared.coverage) {
        report(prepared.issue ?? "no-eligible", prepared.reasons, prepared.detail,
          prepared.coverage && { ...prepared.coverage, fallback });
        return snapshot;
      }
      const viewport = prepared.viewport;
      const coverage = { ...prepared.coverage, ...(fallback && { fallback }) };
      const detail = await guard.evaluate((state, selector) => state.redact(selector), prepared.selector);
      if (detail) {
        report("unsupported", undefined, detail, coverage);
        return snapshot;
      }

      // Use Playwright’s existing session to preserve its configured device pixel ratio.
      const image = await page.screenshot({ type: "png", scale: "css", caret: "initial", timeout: screenshotTimeout,
        ...(coverage.type !== "viewport" && { fullPage: true,
          clip: { x: viewport.scrollX, y: viewport.scrollY, width: viewport.width, height: coverage.height } }),
      });
      const after = await guard.evaluate(state => state.finish());
      const layersAfter = await layerSession.send("DOM.getTopLayerElements");
      if (layerChanged || layersAfter.nodeIds.length || page.url() !== url) report("unstable", undefined, page.url() !== url ? "document-change" : "top-layer");
      else if (after.issue) report(after.issue, undefined, after.detail);
      else if (coverage.type !== "viewport" && !await validDocumentClip(layerSession, viewport, coverage).catch(() => false))
        report("unstable", undefined, "viewport-change");
      else if (!validFrame(image, viewport, coverage)) report("size");
      else if (!after.targets?.length) report("unstable", after.reasons, "target-change");
      else {
        capture({ image, viewport, coverage, targets: after.targets });
        report("available", after.reasons, undefined, coverage);
      }
    } catch (error) {
      report(error instanceof Error && error.name === "TimeoutError" ? "timeout" : "capture-failed");
    } finally {
      await layerSession?.detach().catch(() => {});
    }
    return snapshot;
  } finally {
    await guard.evaluate(state => state.dispose()).catch(() => {});
    await guard.dispose().catch(() => {});
  }
}

async function validDocumentClip(session: CDPSession, viewport: PreviewFrame["viewport"], coverage: PreviewCoverage) {
  const { cssLayoutViewport, cssVisualViewport, cssContentSize } = await session.send("Page.getLayoutMetrics");
  const equal = (a: number, b: number) => Math.abs(a - b) <= .01;
  return cssVisualViewport.scale === 1 && cssVisualViewport.offsetX === 0 && cssVisualViewport.offsetY === 0 &&
    equal(cssLayoutViewport.pageX, viewport.scrollX) && equal(cssLayoutViewport.pageY, viewport.scrollY) &&
    equal(cssVisualViewport.pageX, viewport.scrollX) && equal(cssVisualViewport.pageY, viewport.scrollY) &&
    cssLayoutViewport.clientWidth === viewport.width && cssLayoutViewport.clientHeight === viewport.height &&
    viewport.scrollX >= cssContentSize.x && viewport.scrollY >= cssContentSize.y &&
    viewport.scrollX + viewport.width <= cssContentSize.x + cssContentSize.width &&
    viewport.scrollY + coverage.height <= cssContentSize.y + cssContentSize.height;
}

function validFrame(image: Buffer, viewport: PreviewFrame["viewport"], coverage?: PreviewCoverage) {
  if (image.length < 24 || image.length > maxFrameBytes || !image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      image.toString("ascii", 12, 16) !== "IHDR") return false;
  const width = image.readUInt32BE(16), height = image.readUInt32BE(20);
  return width > 0 && height > 0 && width * height <= maxFramePixels &&
    width === viewport.width && height === (coverage?.height ?? viewport.height);
}

function crop(frame: PreviewFrame, target: PreviewRegion, contextPx: number) {
  const source = PNG.sync.read(frame.image);
  const { bounds, redacted = false } = target;
  const scaleX = source.width / frame.viewport.width, scaleY = source.height / (frame.coverage?.height ?? frame.viewport.height);
  const regionLeft = Math.floor(bounds.x * scaleX), regionTop = Math.floor(bounds.y * scaleY);
  const regionRight = Math.ceil((bounds.x + bounds.width) * scaleX), regionBottom = Math.ceil((bounds.y + bounds.height) * scaleY);
  const x = Math.max(0, regionLeft), y = Math.max(0, regionTop);
  const right = Math.min(source.width, regionRight), bottom = Math.min(source.height, regionBottom);
  const marginX = Math.round(contextPx * scaleX), marginY = Math.round(contextPx * scaleY);
  const left = Math.max(0, x - marginX), top = Math.max(0, y - marginY);
  const width = Math.min(source.width, right + marginX) - left, height = Math.min(source.height, bottom + marginY) - top;
  const result = new PNG({ width, height });
  PNG.bitblt(source, result, left, top, width, height, 0, 0);
  const clipped = regionLeft < 0 || regionTop < 0 || regionRight > source.width || regionBottom > source.height;
  const tiny = right - x < 3 || bottom - y < 3;
  const outline = (pad: number, color: number[]) => {
    const x1 = Math.max(0, regionLeft - left - pad), x2 = Math.min(width - 1, regionRight - left - 1 + pad);
    const y1 = Math.max(0, regionTop - top - pad), y2 = Math.min(height - 1, regionBottom - top - 1 + pad);
    for (let col = x1; col <= x2; col++) {
      if (regionTop >= 0 && (!tiny || top + y1 < y)) result.data.set(color, (y1 * width + col) * 4);
      if (regionBottom <= source.height && (!tiny || top + y2 >= bottom)) result.data.set(color, (y2 * width + col) * 4);
    }
    for (let row = y1; row <= y2; row++) {
      if (regionLeft >= 0 && (!tiny || left + x1 < x)) result.data.set(color, (row * width + x1) * 4);
      if (regionRight <= source.width && (!tiny || left + x2 >= right)) result.data.set(color, (row * width + x2) * 4);
    }
  };
  outline(2, [16, 24, 36, 255]);
  outline(1, [255, 195, 46, 255]);
  return { image: PNG.sync.write(result), region: { clipped, redacted }, context: { top: (y - top) / scaleY,
    right: (left + width - right) / scaleX, bottom: (top + height - bottom) / scaleY, left: (x - left) / scaleX } };
}

const requestInput = z.object({ reviewId: z.string().uuid(), observationId: z.string().uuid(),
  elementId: z.string().uuid(), url: z.string().max(2048), contextPx: z.number().int().min(0).max(256).default(64) }).strict();

type RetainedPreview = { reviewId: string; url: string; frame: PreviewFrame;
  elements: Map<string, PreviewRegion>; expiresAt?: number; expiryTimer?: NodeJS.Timeout };

export function createElementPreviewStore() {
  const frames = new Map<string, RetainedPreview>();
  const ended = new Map<string, { reviewId: string; url: string; elements: Set<string>; reason: PreviewReason }>();
  let retainedBytes = 0;
  function forget(predicate: (item: RetainedPreview) => boolean, reason?: PreviewReason) {
    for (const [id, item] of frames) if (predicate(item)) {
      clearTimeout(item.expiryTimer);
      retainedBytes -= item.frame.image.length;
      frames.delete(id);
      if (reason) {
        if (ended.size >= 200) ended.delete(ended.keys().next().value!);
        ended.set(id, { reviewId: item.reviewId, url: item.url, elements: new Set(item.elements.keys()), reason });
      }
    }
  }
  return {
    clear() { forget(() => true); ended.clear(); },
    forgetPage(reviewId: string, url: string) { forget(item => item.reviewId === reviewId && item.url === url, "replaced"); },
    close(reviewId: string) {
      forget(item => item.reviewId === reviewId);
      for (const [id, item] of ended) if (item.reviewId === reviewId) ended.delete(id);
    },
    retain(reviewId: string, url: string, frame: PreviewFrame | undefined,
      elements: { id: string; locator: { selector: string } }[]) {
      if (!frame || !validFrame(frame.image, frame.viewport, frame.coverage)) return;
      forget(item => item.expiresAt !== undefined && item.expiresAt <= Date.now(), "expired");
      const bySelector = new Map(frame.targets.map(target => [target.selector, target]));
      const located = new Map<string, PreviewRegion>();
      for (const element of elements) {
        const target = bySelector.get(element.locator.selector);
        if (!target) continue;
        const { bounds, redacted } = target;
        const right = bounds.x + bounds.width, bottom = bounds.y + bounds.height;
        if ([bounds.x, bounds.y, bounds.width, bounds.height, right, bottom].every(Number.isFinite) &&
            bounds.width > 0 && bounds.height > 0 && right > bounds.x && bottom > bounds.y &&
            bounds.x < frame.viewport.width && bounds.y < (frame.coverage?.height ?? frame.viewport.height) && right > 0 && bottom > 0)
          located.set(element.id, { bounds, redacted });
      }
      if (!located.size) return;
      while (frames.size >= maxFrames || retainedBytes + frame.image.length > maxRetainedBytes) {
        const oldest = frames.values().next().value;
        if (!oldest) return;
        forget(item => item === oldest, "evicted");
      }
      const id = randomUUID();
      const record: RetainedPreview = { reviewId, url, frame, elements: located };
      record.expiresAt = Date.now() + previewLifetime;
      record.expiryTimer = setTimeout(() => forget(item => item === record, "expired"), previewLifetime).unref();
      frames.set(id, record);
      retainedBytes += frame.image.length;
      return { id, elementIds: [...located.keys()] };
    },
    read(input: unknown, activeReview: (id: string) => boolean) {
      const parsed = requestInput.safeParse(input);
      if (!parsed.success) return;
      const { reviewId, observationId, elementId, url, contextPx } = parsed.data;
      if (!activeReview(reviewId)) return;
      const record = frames.get(observationId);
      if (record?.expiresAt !== undefined && record.expiresAt <= Date.now()) forget(item => item === record, "expired");
      const retired = ended.get(observationId);
      if (retired?.reviewId === reviewId && retired.url === url && retired.elements.has(elementId)) return { reason: retired.reason };
      if (!record || record.reviewId !== reviewId || record.url !== url) return;
      const target = record.elements.get(elementId);
      if (!target) return;
      try { return crop(record.frame, target, contextPx); } catch { return { reason: "capture-failed" as const }; }
    },
  };
}
