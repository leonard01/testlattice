import { expect, test, type APIRequestContext, type Browser } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryAuthFixture } from "../src/demo/discovery-auth-fixture.js";
import { defaultDiscoveryEnvironment } from "../src/discovery-auth.js";
import type { DiscoveryFlowStep } from "../src/discovery-flow.js";
import { fixtureProvider } from "../src/local-providers.js";
import { createReviewServer } from "../src/review-server.js";

const standard = { username: "standard@example.test", password: "fixture-standard-password" };
const admin = { username: "admin@example.test", password: "fixture-admin-password" };
const label = (name: string) => ({ strategy: "label", name } as const);
const role = (name: string, role: "heading" | "button" = "button") => ({ strategy: "role", name, role } as const);
const username = (): DiscoveryFlowStep => ({ id: randomUUID(), kind: "fill-credential", field: "username", target: label("Email") });
const password = (): DiscoveryFlowStep => ({ id: randomUUID(), kind: "fill-credential", field: "password", target: label("Password") });
const click = (name: string): DiscoveryFlowStep => ({ id: randomUUID(), kind: "click", target: role(name) });
const visible = (name: string): DiscoveryFlowStep => ({ id: randomUUID(), kind: "assert-visible", target: role(name, "heading") });
const path = (path: string): DiscoveryFlowStep => ({ id: randomUUID(), kind: "assert-path", path });

async function open(server: Server) {
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function setup(request: APIRequestContext, browser: Browser) {
  const root = await mkdtemp(join(tmpdir(), "auth-acceptance-"));
  const servers: Server[] = [];
  let remoteRequests = 0;
  const receiver = createServer((_req, res) => { remoteRequests++; res.writeHead(200).end("Remote response"); });
  servers.push(receiver);
  const external = await open(receiver);
  const app = createDiscoveryAuthFixture(external + "/receive");
  servers.push(app.server);
  const origin = await open(app.server);
  const prompts: string[] = [];
  const provider = fixtureProvider();
  const review = await createReviewServer(root, browser, async input => {
    prompts.push(input.prompt);
    return provider(input);
  }, randomBytes(32).toString("base64"), true, { experimentalMemory: true });
  servers.push(review);
  const reviewURL = await open(review);
  const scope = { origin, environmentId: defaultDiscoveryEnvironment };
  const account = (name: string, role: string) => ({ ...scope, schemaVersion: 1, id: randomUUID(), name, role, credentialRevision: 1 });
  const member = account("Standard", "Member");
  const administrator = account("Admin", "Administrator");
  const flow = (name: string, entryPath: string, steps: DiscoveryFlowStep[], kind = "authentication") => ({
    ...scope, schemaVersion: 1, id: randomUUID(), name, kind, revision: 1, entryPath, steps, defaultAccountId: member.id,
  });
  async function post(endpoint: string, data: unknown, status = 200) {
    const response = await request.post(reviewURL + "/api/" + endpoint, { data, timeout: 55_000 });
    const body = await response.text();
    for (const credential of [...Object.values(standard), ...Object.values(admin)]) expect(body).not.toContain(credential);
    expect(response.status(), body).toBe(status);
    return JSON.parse(body);
  }
  const login = flow("Primary sign-in", "/login", [username(), password(), click("Sign in"), visible("Dashboard")]);
  const logout = flow("Sign-out", "/dashboard", [click("Sign out"), path("/login")], "logout");
  const snapshot = await post("discovery-flows/read", scope);
  let workspace = await post("discovery-flows/save", { expectedVersion: 0, workspace: { ...snapshot, accounts: [member, administrator], flows: [login, logout] } });
  const credentials = (accountId: string, secret: typeof standard, expectedVersion: string | null = null) =>
    post("discovery-credentials/save", { ...scope, accountId, credentials: secret, expectedVersion });
  const memberSecret = await credentials(member.id, standard);
  await credentials(administrator.id, admin);
  const prepare = (flowId = login.id, accountId = member.id, paths: string[] = [], status = 200) =>
    post("discovery-auth/prepare", { ...scope, flowId, accountId, paths, workspaceVersion: workspace.version }, status);
  const run = (approvalId: string, status = 200) => post("discovery-auth/run", { approvalId, approveExecution: true }, status);
  const retain = (runId: string, status = 200) => post("discovery-auth/retain", { runId, approveRetention: true }, status);
  const memory = () => post("discovery-auth/list", scope);
  async function saveFlows(flows: unknown[]) {
    workspace = await post("discovery-flows/save", { expectedVersion: workspace.version, workspace: { ...workspace, flows } });
  }
  const close = async () => {
    for (const server of servers.reverse()) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  };
  return { post, scope, root, reviewURL, member, administrator, memberSecret, login, logout, flow, saveFlows, credentials,
    prepare, run, retain, memory, prompts, close, submissions: () => app.counters.loginSubmissions, remoteRequests: () => remoteRequests };
}

test("exact approvals, role-scoped states, explicit retention, generation and logout @sanity", async ({ request, browser }) => {
  test.setTimeout(100_000);
  const f = await setup(request, browser);
  try {
    const generate = (requirements: string, useApplicationMemory = true) => f.post("generate", {
      baseURL: f.scope.origin + "/login", requirements, provider: "groq", useApplicationMemory,
    });
    const requirements = "Sign in as Standard\nVerify that Dashboard is visible";
    expect((await generate(requirements, false)).authenticationPrerequisite).toBeUndefined();
    expect((await generate(requirements)).authenticationPrerequisite).toBeUndefined();
    await f.prepare(f.logout.id, f.member.id, [], 409);
    const plan = await f.prepare(f.login.id, f.member.id, ["/account"]);
    expect(plan.flow.revision).toBe(1);
    expect(plan.account.id).toBe(f.member.id);
    expect(plan.credentialVersion).toBe(f.memberSecret.version);
    expect(f.submissions()).toBe(0);
    await f.post("discovery-auth/run", { approvalId: plan.approvalId }, 400);
    const result = await f.run(plan.approvalId);
    expect(result, JSON.stringify(result)).toMatchObject({ status: "verified", stepsPassed: 4 });
    expect(result.states).toHaveLength(2);
    await f.run(plan.approvalId, 409);
    expect(await f.memory()).toEqual([]);
    await f.post("discovery-auth/retain", { runId: result.runId }, 400);
    const retained = await f.retain(result.runId);
    expect(retained.retained).toBe(true);
    const populated = await generate(requirements);
    expect(populated.authenticationPrerequisite).toMatchObject({ accountName: "Standard", stateCount: 2, flowRevision: 1 });
    expect(populated.memoryProvenance.entries.some((entry: { kind: string }) => entry.kind === "prerequisite")).toBe(true);
    expect(f.prompts.at(-1)).toContain("tester-approved historical Discovery verification");
    const disabled = await generate(requirements, false);
    expect(disabled.authenticationPrerequisite).toBeUndefined();
    expect(f.prompts.at(-1)).not.toContain("tester-approved historical Discovery verification");
    expect(disabled.definition.steps.map((step: { action: unknown }) => step.action)).toEqual(populated.definition.steps.map((step: { action: unknown }) => step.action));
    expect((await generate("Sign in as Standard\nUse an invalid password")).authenticationPrerequisite).toBeUndefined();
    expect((await generate("Sign in as Admin\nVerify Dashboard")).authenticationPrerequisite).toBeUndefined();
    const adminResult = await f.run((await f.prepare(f.login.id, f.administrator.id)).approvalId);
    expect(adminResult.status).toBe("verified");
    await f.retain(adminResult.runId);
    expect((await generate("Sign in as Admin\nVerify Dashboard")).authenticationPrerequisite.accountRole).toBe("Administrator");
    const logout = await f.prepare(f.logout.id);
    expect(logout.prerequisites.map((flow: { id: string }) => flow.id)).toEqual([f.login.id]);
    expect(await f.run(logout.approvalId)).toMatchObject({ status: "verified", stepsPassed: 2, states: [] });
    await f.post("discovery-auth/quarantine", { ...f.scope, memoryId: retained.memoryId, confirmQuarantine: true });
    expect((await generate(requirements)).authenticationPrerequisite).toBeUndefined();
    await f.prepare(f.logout.id, f.member.id, [], 409);
    const memoryDirectory = join(f.root, "discovery-auth-memory");
    const files = await readdir(memoryDirectory);
    const saved = await readFile(join(memoryDirectory, files[0]), "utf8");
    for (const raw of [...Object.values(standard), ...Object.values(admin), "/account", "Dashboard"]) expect(saved).not.toContain(raw);
    for (const prompt of f.prompts) for (const credential of [...Object.values(standard), ...Object.values(admin)]) expect(prompt).not.toContain(credential);
  } finally { await f.close(); }
});

test("suggestions, multi-page login and approval invalidation after edits and rotation @sanity", async ({ request, browser }) => {
  test.setTimeout(90_000);
  const f = await setup(request, browser);
  try {
    const suggest = (entryPath: string) => f.post("discovery-auth/suggest", { ...f.scope, entryPath });
    expect((await suggest("/login")).flow.steps.map((step: DiscoveryFlowStep) => step.kind)).toEqual(["fill-credential", "fill-credential", "click"]);
    expect((await suggest("/ambiguous-login")).flow).toBeUndefined();
    const first = (await suggest("/multi-login")).flow;
    expect(first.steps.map((step: DiscoveryFlowStep) => step.kind)).toEqual(["fill-credential", "click"]);
    first.steps.push(password(), click("Sign in"), path("/dashboard"));
    expect(f.submissions()).toBe(0);
    const old = await f.prepare();
    await f.saveFlows([{ ...f.login, name: "Updated sign-in" }, f.logout, first]);
    await f.run(old.approvalId, 409);
    const multi = await f.prepare(first.id);
    const verified = await f.run(multi.approvalId);
    expect(verified, JSON.stringify(verified)).toMatchObject({ status: "verified", stepsPassed: 5 });
    const oldCredentialPlan = await f.prepare(first.id);
    await f.credentials(f.member.id, { ...standard, password: "intentional-invalid-fixture" }, f.memberSecret.version);
    await f.run(oldCredentialPlan.approvalId, 409);
    await f.retain(verified.runId, 409);
    const failed = await f.run((await f.prepare(first.id)).approvalId);
    expect(failed).toMatchObject({ status: "failed", reason: "outcome-unverified" });
    await f.retain(failed.runId, 409);
    expect(await f.memory()).toEqual([]);
  } finally { await f.close(); }
});

test("public or transient outcomes and chained cross-origin credential redirects fail closed @sanity", async ({ request, browser }) => {
  test.setTimeout(65_000);
  const f = await setup(request, browser);
  try {
    const publicFlow = f.flow("Public redirect", "/public-login", [username(), password(), click("Sign in"), visible("Public page")]);
    const transient = f.flow("Transient login marker", "/transient-login", [username(), password(), click("Sign in"), visible("Dashboard")]);
    const external = f.flow("Cross-origin redirect", "/redirect-login", [username(), password(), click("Sign in"), path("/dashboard")]);
    await f.saveFlows([f.login, publicFlow, transient, external]);
    const publicResult = await f.run((await f.prepare(publicFlow.id)).approvalId);
    expect(publicResult).toMatchObject({ status: "failed", reason: "outcome-unverified" });
    await f.retain(publicResult.runId, 409);
    expect(await f.run((await f.prepare(transient.id)).approvalId)).toMatchObject({ status: "failed", reason: "outcome-unverified" });
    const outside = await f.run((await f.prepare(external.id)).approvalId);
    expect(outside).toMatchObject({ status: "failed", reason: "origin-blocked" });
    expect(f.remoteRequests()).toBe(0);
    expect(await f.memory()).toEqual([]);
  } finally { await f.close(); }
});

test("the editor separates reviewing, running and retaining verification and shows the prerequisite in the draft @sanity", async ({ request, browser, page }) => {
  test.setTimeout(60_000);
  const f = await setup(request, browser);
  try {
    await page.goto(f.reviewURL);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByLabel("Discovery site URL").fill(f.scope.origin);
    await page.getByRole("button", { name: "Open application" }).click();
    await page.getByLabel("Additional protected pages (optional)").fill("/account");
    await page.getByRole("button", { name: "Review verification run" }).click();
    const plan = page.locator("#flow-auth-preview");
    await expect(plan).toContainText("Primary sign-in, revision 1, entry /login");
    await expect(plan).toContainText("Standard (Member)");
    expect(f.submissions()).toBe(0);
    await page.getByRole("button", { name: "Approve and run verification" }).click();
    await expect(page.locator("#flow-auth-result")).toContainText("4 steps passed", { timeout: 40_000 });
    expect(f.submissions()).toBe(1);
    expect(await f.memory()).toEqual([]);
    await page.getByRole("button", { name: "Approve and retain verification" }).click();
    await expect(page.locator("#flow-auth-records")).toContainText("Primary sign-in · Standard · current");
    expect(await f.memory()).toHaveLength(1);

    await page.reload();
    await page.getByRole("textbox", { name: "Test name (required)", exact: true }).fill("Synthetic authentication review");
    await page.getByLabel("Application URL").fill(f.scope.origin + "/login");
    await page.getByLabel("Generate with").selectOption("groq");
    await page.locator("#requirements").fill("Sign in as Standard\nVerify that Dashboard is visible");
    await page.locator("#provider").selectOption("fixture");
    await page.getByRole("button", { name: "Generate draft" }).click();
    const prerequisite = page.getByText("Review verified sign-in prerequisite", { exact: true });
    await expect(prerequisite).toBeVisible({ timeout: 20_000 });
    await prerequisite.click();
    await expect(page.locator("#draft-auth-prerequisite-content")).toContainText("Primary sign-in · revision 1 · Standard (Member)");
    await expect(page.locator("#draft-auth-prerequisite-content")).toContainText("fill credential · label · Password · password reference");
    expect(f.submissions()).toBe(1);
  } finally { await f.close(); }
});

test("paused authentication is unavailable by default even with retained evidence; ordinary generation remains available @sanity", async ({ request, browser, page }) => {
  test.setTimeout(100_000);
  const f = await setup(request, browser);
  let paused: Server | undefined;
  try {
    const result = await f.run((await f.prepare()).approvalId);
    expect(result.status).toBe("verified");
    await f.retain(result.runId);
    const fixture = fixtureProvider();
    paused = await createReviewServer(f.root, browser, fixture, undefined, false);
    const url = await open(paused);
    await page.goto(url);
    await page.locator("#nav-discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await expect(page.getByRole("button", { name: "Scan page" })).toBeVisible();
    await expect(page.locator("#authentication-discovery-editor")).toBeHidden();
    await expect(page.locator("#flow-account-add")).toBeHidden();
    await page.locator("#nav-new").click();
    await expect(page.locator("#open-flow-discovery")).toBeHidden();
    for (const endpoint of ["discovery-flows/read", "discovery-flows/save", "discovery-credentials/status", "discovery-credentials/save", "discovery-credentials/remove", "discovery-auth/prepare", "discovery-auth/run", "discovery-auth/retain", "discovery-auth/list", "discovery-auth/quarantine", "discovery-auth/suggest"]) {
      const response = await request.post(url + "/api/" + endpoint, { data: f.scope });
      expect(response.status(), endpoint).toBe(503);
    }
    const response = await request.post(url + "/api/generate", { data: {
      baseURL: f.scope.origin + "/login", requirements: "Sign in as Standard\nVerify that Dashboard is visible", provider: "fixture", useApplicationMemory: true,
    } });
    expect(response.status()).toBe(200);
    const generated = await response.json();
    expect(generated.definition.steps.length).toBeGreaterThan(0);
    expect(generated.authenticationPrerequisite).toBeUndefined();
    expect(f.submissions()).toBe(1);
    expect(await f.memory()).toHaveLength(1);
  } finally {
    if (paused) {
      paused.closeAllConnections();
      await new Promise<void>(resolve => paused!.close(() => resolve()));
    }
    await f.close();
  }
});
