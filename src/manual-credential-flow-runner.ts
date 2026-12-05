import { performance } from "node:perf_hooks";
import { chromium, type Browser, type BrowserContext, type ElementHandle, type Page, type Request, type Route } from "playwright";
import { createDiscoveryAuthTransport } from "./discovery-auth-transport.js";
import { containsDiscoveryCredential, type DiscoveryCredentials } from "./discovery-credential-vault.js";
import { flowTextInputTypes, sensitiveFlowAutocomplete } from "./discovery-flow-control-policy.js";
import type { CredentialFlowSnapshot } from "./manual-discovery-flow-store.js";

const timeout = 3500;
const messages = {
  setup: "The isolated browser could not open the saved sign-in page.",
  target: "The saved control is missing, ambiguous or incompatible with the reviewed form.",
  network: "The flow attempted a request, destination or navigation outside its approved rules.",
  outcome: "The approved sign-in outcome could not be verified independently.",
  action: "The isolated credential action could not complete.",
} as const;
type Field = "username" | "password";
type Step = CredentialFlowSnapshot["steps"][number];
class RunFailure extends Error {
  constructor(readonly reason: keyof typeof messages) { super(messages[reason]); }
}

async function target(page: Page, row: Step) {
  const matches = await page.locator("css=" + row.element.locator.selector).elementHandles();
  if (matches.length !== 1) throw new RunFailure("target");
  const [handle] = matches;
  if (!await handle.isVisible() || !await handle.isEnabled()) throw new RunFailure("target");
  return handle;
}

async function checkField(handle: ElementHandle, field: Field, action: string, pageURL: string, fingerprint: string | undefined) {
  // Return only the field's request key, never text, classes, values or DOM.
  const result = await handle.evaluate(async (node, options) => {
    if (!(node instanceof HTMLInputElement) || !node.isConnected || node.ownerDocument !== document ||
        location.href !== options.pageURL || node.disabled || node.readOnly ||
        node.closest('[inert],[aria-disabled="true"],[aria-readonly="true"]')) return null;
    const sensitivity = new RegExp(options.sensitive);
    const purposes = node.autocomplete.toLowerCase().split(/\s+/).filter(token => sensitivity.test(token));
    const eligible = options.field === "password"
      ? node.type === "password" && purposes.every(purpose => ["current-password", "new-password"].includes(purpose))
      : options.types.includes(node.type) && purposes.every(purpose => purpose === "username");
    const form = node.form;
    if (!eligible || !form || form.action !== options.action || form.method !== "post" ||
        form.enctype !== "application/x-www-form-urlencoded" || !["", "_self"].includes(form.target.toLowerCase()) ||
        !node.name || node.name.length > 120) return null;
    if (!crypto.subtle || Array.from(form.elements).filter(item => item.getAttribute("name") === node.name).length !== 1) return null;
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([node.type, node.id, node.name,
      form.id, form.action, form.method, form.enctype, form.target])));
    const actual = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
    return actual === options.fingerprint ? node.name : null;
  }, { field, action, pageURL, fingerprint, types: flowTextInputTypes, sensitive: sensitiveFlowAutocomplete });
  if (!result) throw new RunFailure("target");
  return result;
}

async function checkSubmit(button: ElementHandle, username: ElementHandle, password: ElementHandle, url: string, pageURL: string) {
  const valid = await button.evaluate((node, args) => {
    if (!(node instanceof HTMLButtonElement || node instanceof HTMLInputElement) || node.type !== "submit" ||
        !node.isConnected || location.href !== args.pageURL ||
        ["formaction", "formmethod", "formenctype", "formtarget", "formnovalidate"].some(attribute => node.hasAttribute(attribute)) ||
        node.closest('[inert],[aria-disabled="true"]')) return false;
    return node.form?.action === args.url && node.form === (args.username as HTMLInputElement).form &&
      node.form === (args.password as HTMLInputElement).form;
  }, { username, password, url, pageURL });
  if (!valid) throw new RunFailure("target");
}

function isMain(request: Request, page: Page) {
  try { return request.isNavigationRequest() && request.frame() === page.mainFrame(); }
  catch { return false; }
}

/** Replay only a reviewed, native form flow in a dedicated origin-bound
 * browser. Do not enable recording, instrumentation or evidence capture. */
export async function runManualCredentialFlow(snapshot: CredentialFlowSnapshot, credentials: DiscoveryCredentials) {
  const started = performance.now();
  const { url, flowId, flowRevision, elementRevision, login } = snapshot;
  const origin = new URL(url).origin;
  const submitURL = login ? new URL(login.submitPath, origin).href : url;
  const outcomeURL = login && new URL(login.outcomePath, origin).href;
  const steps = snapshot.steps.map(({ step, actionLabel, element }) => ({
    id: step.id, action: actionLabel, element: containsDiscoveryCredential(element.name, credentials) ? "Saved control" : element.name,
    status: "not-executed" as "passed" | "failed" | "not-executed", reason: undefined as string | undefined,
  }));
  let setupError: string | undefined;
  let authentication = "not-checked" as "not-checked" | "verified" | "failed";
  let browser: Browser | undefined, transport: Awaited<ReturnType<typeof createDiscoveryAuthTransport>> | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let blocked = false;

  async function deny(route: Route) {
    blocked = true;
    await route.abort("blockedbyclient").catch(() => {});
  }
  function verifyScope() {
    if (blocked || transport?.blocked()) throw new RunFailure("network");
  }
  async function newPage() {
    const context = await browser!.newContext({ serviceWorkers: "block", acceptDownloads: false });
    context.setDefaultTimeout(timeout);
    context.setDefaultNavigationTimeout(timeout);
    await context.routeWebSocket("**/*", socket => { blocked = true; void socket.close().catch(() => {}); });
    const page = await context.newPage();
    context.on("page", extra => { blocked = true; void extra.close().catch(() => {}); });
    page.on("download", () => { blocked = true; });
    return { context, page };
  }
  async function outcomePresent(page: Page) {
    const marker = page.getByRole(login!.role, { name: login!.name, exact: true });
    const count = await marker.count();
    if (count > 1) throw new RunFailure("outcome");
    return count === 1 && await marker.isVisible();
  }
  async function requestSafe(request: Request) {
    return new URL(request.url()).origin === origin && ![request.url(), ...Object.values(await request.allHeaders())]
      .some(value => containsDiscoveryCredential(value, credentials));
  }
  async function readOnlyRoute(route: Route, guest = false) {
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
    try {
      const header = response.headers().location;
      if (response.status() >= 300 && response.status() < 400) {
        if (guest && header && new URL(header, outcomeURL!).href === url) {
          await route.fulfill({ status: 403, body: "" });
        } else await deny(route);
      } else await route.fulfill({ response });
    } finally { await response.dispose(); }
  }
  async function checkGuest() {
    const guest = await newPage();
    try {
      await guest.context.route("**/*", async route => {
        try {
          const request = route.request();
          if (!await requestSafe(request) || request.method() !== "GET" ||
              (request.isNavigationRequest() && (!isMain(request, guest.page) || request.url() !== outcomeURL)))
            return await deny(route);
          await readOnlyRoute(route, true);
        } catch { await deny(route); }
      });
      const response = await guest.page.goto(outcomeURL!, { waitUntil: "load" });
      verifyScope();
      if (!response || ![200, 401, 403].includes(response.status()) || await outcomePresent(guest.page))
        throw new RunFailure("outcome");
    } finally { await guest.context.close(); }
  }

  try {
    if (process.env.PWDEBUG || process.env.DEBUG || process.env.NODE_DEBUG) throw new RunFailure("setup");
    const entryURL = new URL(url);
    if (entryURL.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(entryURL.hostname))
      throw new RunFailure("setup");
    if ([url, submitURL, outcomeURL ?? "", login?.name ?? "", snapshot.title].some(value => containsDiscoveryCredential(value, credentials)))
      throw new RunFailure("setup");
    transport = await createDiscoveryAuthTransport(origin, { allowLoopbackHttpTunnel: true });
    const { DISCOVERY_VAULT_KEY: _key, GROQ_API_KEY: _provider, ...browserEnvironment } = process.env;
    browser = await chromium.launch({
      timeout: 10_000, proxy: { server: transport.url, bypass: "<-loopback>" },
      env: browserEnvironment,
      args: ["--disable-quic", "--disable-http2", "--dns-prefetch-disable", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
    deadline = setTimeout(() => { void browser?.close().catch(() => {}); }, 40_000);
    if (login) await checkGuest();
    const { context, page } = await newPage();
    let phase: "initial" | "entry" | "submit" | "outcome" = "initial";
    let posted = false, validatedRedirect = false;
    const fields = new Map<Field, { key: string; handle: ElementHandle; fingerprint: string | undefined }>();
    page.on("framenavigated", frame => {
      if (frame !== page.mainFrame() || (frame.url() !== url && !(validatedRedirect && frame.url() === outcomeURL))) blocked = true;
    });
    await context.route("**/*", async route => {
      const request = route.request();
      try {
        if (!await requestSafe(request)) return await deny(route);
        if (phase === "initial" && request.method() === "GET" &&
            (!request.isNavigationRequest() || isMain(request, page) && request.url() === url)) return await readOnlyRoute(route);
        if (phase === "outcome" && request.method() === "GET" && isMain(request, page) && request.url() === outcomeURL)
          return await readOnlyRoute(route);
        if (phase !== "submit" || posted || !outcomeURL || !isMain(request, page) ||
            request.method() !== "POST" || request.url() !== submitURL ||
            !/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers()["content-type"] ?? "")) return await deny(route);
        const data = request.postData();
        const username = fields.get("username")!, password = fields.get("password")!;
        if (!data || data.length > 8192 || username.key === password.key) return await deny(route);
        const body = new URLSearchParams(data);
        if (body.getAll(username.key).length !== 1 || body.get(username.key) !== credentials.username ||
            body.getAll(password.key).length !== 1 || body.get(password.key) !== credentials.password ||
            [...body].some(([key, value]) => containsDiscoveryCredential(key, credentials) ||
              (key !== username.key && key !== password.key && containsDiscoveryCredential(value, credentials)))) return await deny(route);
        posted = true;
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
        try {
          const location = response.headers().location;
          if (response.status() !== 303 || !location || new URL(location, submitURL).href !== outcomeURL ||
              Object.values(response.headers()).some(value => containsDiscoveryCredential(value, credentials)))
            return await deny(route);
          validatedRedirect = true;
          phase = "outcome";
          await route.fulfill({ response });
        } finally { await response.dispose(); }
      } catch { await deny(route); }
    });
    const entry = await page.goto(url, { waitUntil: "load" });
    verifyScope();
    if (!entry?.ok() || page.url() !== url) throw new RunFailure("setup");
    phase = "entry"; // All outbound traffic is blocked during field entry.
    // Validate every control before any value is written. Keep the same handles
    // and recheck them immediately before their individual interactions.
    const targets = await Promise.all(snapshot.steps.map(row => target(page, row)));
    for (const [index, { step, element }] of snapshot.steps.entries()) {
      if (step.action === "submit") continue;
      const fingerprint = element.flowFieldFingerprint;
      const key = await checkField(targets[index], step.action, submitURL, url, fingerprint);
      fields.set(step.action, { key, handle: targets[index], fingerprint });
    }
    if (login) {
      const username = fields.get("username")!, password = fields.get("password")!;
      await checkSubmit(targets.at(-1)!, username.handle, password.handle, submitURL, url);
    }
    for (const [index, { step }] of snapshot.steps.entries()) {
      try {
        verifyScope();
        if (step.action === "submit") {
          const username = fields.get("username")!, password = fields.get("password")!;
          await checkField(username.handle, "username", submitURL, url, username.fingerprint);
          await checkField(password.handle, "password", submitURL, url, password.fingerprint);
          await checkSubmit(targets[index], username.handle, password.handle, submitURL, url);
          phase = "submit";
          await targets[index].click();
          verifyScope();
          if (!validatedRedirect) throw new RunFailure("outcome");
          const revisit = await page.goto(outcomeURL!, { waitUntil: "load" });
          verifyScope();
          if (!revisit?.ok() || page.url() !== outcomeURL || !await outcomePresent(page)) throw new RunFailure("outcome");
          authentication = "verified";
        } else {
          const field = fields.get(step.action)!;
          const current = await checkField(targets[index], step.action, submitURL, url, field.fingerprint);
          if (current !== field.key) throw new RunFailure("target");
          await targets[index].fill(credentials[step.action]);
          // Observe the post-action URL in the browser as well as the transport.
          if (await page.evaluate(() => location.href) !== url) throw new RunFailure("network");
          verifyScope();
        }
        steps[index].status = "passed";
      } catch (error) {
        steps[index].status = "failed";
        steps[index].reason = blocked ? messages.network : error instanceof RunFailure ? messages[error.reason] : messages.action;
        break;
      }
    }
  } catch (error) {
    setupError = blocked ? messages.network : error instanceof RunFailure ? messages[error.reason] : messages.setup;
  } finally {
    if (deadline) clearTimeout(deadline);
    await browser?.close().catch(() => {});
    await transport?.close().catch(() => {});
  }
  if ((blocked || transport?.blocked()) && !setupError && steps.every(step => step.status === "passed")) {
    const last = steps.at(-1)!;
    last.status = "failed";
    last.reason = messages.network;
    if (login) authentication = "failed";
  }
  const passed = steps.filter(step => step.status === "passed").length;
  const failed = steps.filter(step => step.status === "failed").length;
  if (login && authentication !== "verified") authentication = "failed";
  return { url, flowId, flowRevision, elementRevision, authentication, setupError, steps, passed, failed,
    notExecuted: steps.length - passed - failed, durationMs: Math.round(performance.now() - started),
    status: setupError || failed ? "failed" as const : "passed" as const };
}
