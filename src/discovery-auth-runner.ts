import { createHash } from "node:crypto";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { captureExecutionDiscovery } from "./application-discovery.js";
import { createDiscoveryAuthTransport } from "./discovery-auth-transport.js";
import { containsDiscoveryCredential, type DiscoveryCredentials } from "./discovery-credential-vault.js";
import { discoveryPathSchema, type DiscoveryFlowDraft, type DiscoveryFlowStep } from "./discovery-flow.js";

const stepTimeout = 3500;
const runTimeout = 40_000;
type Target = Extract<DiscoveryFlowStep, { target: unknown }>["target"];
type Assertion = Extract<DiscoveryFlowStep, { kind: `assert-${string}` }>;
export type AuthenticatedState = { fingerprint: string; controls: number };
export type DiscoveryAuthRunResult =
  | { status: "verified"; stepsPassed: number; states: AuthenticatedState[] }
  | { status: "failed"; stepsPassed: number; reason: "origin-blocked" | "action-failed" | "outcome-unverified" | "browser-unavailable" | "timed-out" };

export function discoveryOutcome(flow: DiscoveryFlowDraft): Assertion | undefined {
  const last = flow.steps.at(-1);
  return last?.kind === "assert-visible" || last?.kind === "assert-hidden" || last?.kind === "assert-path" ? last : undefined;
}

function locate(page: Page, target: Target): Locator {
  const exact = { exact: true };
  if (target.strategy === "label") return page.getByLabel(target.name, exact);
  if (target.strategy === "placeholder") return page.getByPlaceholder(target.name, exact);
  return page.getByRole(target.role!, { name: target.name, exact: true });
}

async function assertion(page: Page, expected: Assertion, wait: boolean) {
  if (expected.kind === "assert-path") {
    if (wait) await page.waitForURL(url => url.pathname === expected.path && !url.search && !url.hash, { timeout: stepTimeout });
    const url = new URL(page.url());
    return url.pathname === expected.path && !url.search && !url.hash;
  }
  const locator = locate(page, expected.target);
  const state = expected.kind === "assert-visible" ? "visible" : "hidden";
  if (wait) await locator.waitFor({ state, timeout: stepTimeout });
  const count = await locator.count();
  if (count > 1) throw Error();
  const visible = count === 1 && await locator.isVisible();
  return state === "visible" ? visible : !visible;
}

function safePagePath(page: Page, origin: string, credentials: DiscoveryCredentials) {
  const url = new URL(page.url());
  if (url.origin !== origin || url.username || url.password || url.search || url.hash || !discoveryPathSchema.safeParse(url.pathname).success) return null;
  return containsDiscoveryCredential(url.pathname, credentials) ? null : url.pathname;
}

async function observe(page: Page, origin: string, status: number | null): Promise<AuthenticatedState | undefined> {
  const observed = await captureExecutionDiscovery(page, origin, status);
  if (observed.status !== "observed" || !observed.controls.length) return undefined;
  const structural = observed.controls.map(({ tag, kind, inputType, visible, disabled, editable }) => [tag, kind, inputType, visible, disabled, editable]);
  return {
    fingerprint: createHash("sha256").update(JSON.stringify([observed.pageFingerprint, structural])).digest("hex"),
    controls: structural.filter(control => control[3]).length,
  };
}

async function open(page: Page, origin: string, path: string) {
  const response = await page.goto(new URL(path, origin).href, { waitUntil: "domcontentloaded", timeout: stepTimeout });
  return response?.status() ?? 0;
}

/** Runs only saved, server-approved QA flows in a dedicated, non-persistent browser. */
export async function runDiscoveryAuthentication(flow: DiscoveryFlowDraft, credentials: DiscoveryCredentials, paths: string[], setup?: DiscoveryFlowDraft): Promise<DiscoveryAuthRunResult> {
  let stepsPassed = 0, timedOut = false, outcomePhase = false, forbiddenPage = false;
  const fail = (reason: Extract<DiscoveryAuthRunResult, { status: "failed" }>["reason"]): DiscoveryAuthRunResult => ({ status: "failed", reason, stepsPassed });
  if (process.env.PWDEBUG || process.env.DEBUG || process.env.NODE_DEBUG) return fail("browser-unavailable");
  const transport = await createDiscoveryAuthTransport(flow.origin);
  let browser: Browser | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let observing = false;
  const documentStatus = new WeakMap<Page, number>();
  try {
    browser = await chromium.launch({
      timeout: 10_000,
      proxy: { server: transport.url, bypass: "<-loopback>" },
      args: ["--disable-quic", "--disable-http2", "--dns-prefetch-disable", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    deadline = setTimeout(() => { timedOut = true; void browser?.close().catch(() => {}); }, runTimeout);
    const newContext = async () => {
      const context = await browser!.newContext({ serviceWorkers: "block", acceptDownloads: false });
      await context.routeWebSocket("**/*", socket => { forbiddenPage = true; socket.close(); });
      // Prevent unexpected mutations while observing additional application pages.
      await context.route("**/*", route => {
        if (observing && !["GET", "HEAD"].includes(route.request().method())) {
          forbiddenPage = true;
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      return context;
    };
    const main = await newContext();
    const page = await singlePage(main);
    async function singlePage(context: BrowserContext) {
      const page = await context.newPage();
      page.on("response", response => {
        const request = response.request();
        if (request.isNavigationRequest()) {
          try { if (request.frame() === page.mainFrame()) documentStatus.set(page, response.status()); }
          catch { /* Ignore requests without an attached frame. */ }
        }
      });
      context.on("page", unexpected => { forbiddenPage = true; void unexpected.close().catch(() => {}); });
      page.on("framenavigated", frame => {
        if (frame === page.mainFrame() && new URL(frame.url()).origin !== flow.origin) forbiddenPage = true;
      });
      return page;
    }
    function checkOrigin(page: Page) {
      if (transport.blocked() || forbiddenPage || new URL(page.url()).origin !== flow.origin) throw Error();
    }
    async function visitGuest(path: string, assess: (guest: Page, status: number) => Promise<boolean>) {
      const wasObserving = observing;
      observing = true;
      const anonymous = await newContext();
      try {
        const guest = await singlePage(anonymous);
        const status = await open(guest, flow.origin, path);
        checkOrigin(guest);
        return await assess(guest, status);
      } finally { await anonymous.close(); observing = wasObserving; }
    }
    async function perform(current: DiscoveryFlowDraft, countSteps: boolean) {
      const outcome = discoveryOutcome(current);
      if (!outcome) throw Error();
      const initial = await open(page, current.origin, current.entryPath);
      if (initial < 200 || initial >= 400) throw Error();
      checkOrigin(page);
      if (await assertion(page, outcome, false)) { outcomePhase = true; throw Error(); }
      for (const step of current.steps.slice(0, -1)) {
        if (step.kind === "navigate") {
          const status = await open(page, current.origin, step.path);
          if (status < 200 || status >= 400) throw Error();
        } else if (step.kind === "fill-credential") {
          const locator = locate(page, step.target);
          const type = await locator.evaluate(element => element instanceof HTMLInputElement ? element.type : "", undefined, { timeout: stepTimeout });
          if (step.field === "password" ? type !== "password" : !["email", "text", "tel"].includes(type)) throw Error();
          await locator.fill(credentials[step.field], { timeout: stepTimeout });
        } else if (step.kind === "click") await locate(page, step.target).click({ timeout: stepTimeout });
        else if (step.kind === "press") await locate(page, step.target).press(step.key, { timeout: stepTimeout });
        else if (!await assertion(page, step, true)) throw Error();
        checkOrigin(page);
        if (countSteps) stepsPassed++;
      }
      outcomePhase = true;
      if (!await assertion(page, outcome, true)) throw Error();
      const observedPath = safePagePath(page, flow.origin, credentials);
      if (!observedPath || (documentStatus.get(page) ?? 500) >= 400) throw Error();
      checkOrigin(page);
      if (current.kind === "authentication") {
        // Revisit the exact URL without cookies or browser storage. Public pages
        // or markers reachable without signing in cannot verify this outcome.
        if (!await visitGuest(observedPath, async (guest, status) =>
          status >= 200 && status < 500 && (status >= 400 || !await assertion(guest, outcome, false)))) throw Error();
        // A submit handler can briefly show a positive marker. Confirm the
        // authorized session can independently return to the protected page.
        const wasObserving = observing;
        observing = true;
        try {
          const status = await open(page, flow.origin, observedPath);
          if (status < 200 || status >= 400 || safePagePath(page, flow.origin, credentials) !== observedPath || !await assertion(page, outcome, true)) throw Error();
          checkOrigin(page);
        } finally { observing = wasObserving; }
      }
      if (countSteps) stepsPassed++;
      outcomePhase = false;
      return observedPath;
    }
    let setupPath: string | undefined;
    if (setup) setupPath = await perform(setup, false);
    const verifiedPath = await perform(flow, true);
    outcomePhase = true;
    const states: AuthenticatedState[] = [];
    if (setup && setupPath) {
      const loginOutcome = discoveryOutcome(setup)!;
      const status = await open(page, flow.origin, setupPath);
      if (!status || status < 400 && await assertion(page, loginOutcome, false)) throw Error();
    } else {
      observing = true;
      const initial = await observe(page, flow.origin, documentStatus.get(page) ?? null);
      if (initial) states.push(initial);
      for (const path of paths) {
        if (!discoveryPathSchema.safeParse(path).success || containsDiscoveryCredential(path, credentials)) throw Error();
        const status = await open(page, flow.origin, path);
        checkOrigin(page);
        if (status < 200 || status >= 400 || safePagePath(page, flow.origin, credentials) !== path) throw Error();
        const state = await observe(page, flow.origin, status);
        if (!state) throw Error();
        if (!await visitGuest(path, async (guest, guestStatus) => {
          if (guestStatus < 200 || guestStatus >= 500) return false;
          if (guestStatus >= 400 || safePagePath(guest, flow.origin, credentials) !== path) return true;
          const publicState = await observe(guest, flow.origin, guestStatus);
          return !!publicState && publicState.fingerprint !== state.fingerprint;
        })) throw Error();
        if (!states.some(existing => existing.fingerprint === state.fingerprint)) states.push(state);
      }
      if (paths.length) {
        const status = await open(page, flow.origin, verifiedPath);
        if (status < 200 || status >= 400 || !await assertion(page, discoveryOutcome(flow)!, true)) throw Error();
      }
    }
    checkOrigin(page);
    return { status: "verified", stepsPassed, states };
  } catch {
    if (timedOut) return fail("timed-out");
    if (transport.blocked() || forbiddenPage) return fail("origin-blocked");
    if (!browser) return fail("browser-unavailable");
    return fail(outcomePhase ? "outcome-unverified" : "action-failed");
  } finally {
    clearTimeout(deadline);
    await browser?.close().catch(() => {});
    await transport.close();
  }
}
