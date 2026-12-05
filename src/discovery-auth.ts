import { randomUUID } from "node:crypto";
import { z } from "zod";
import { containsDiscoveryCredential, createDiscoveryCredentialVault } from "./discovery-credential-vault.js";
import {
  discoveryFingerprint, freshDiscoveryAuth, readDiscoveryAuthMemory, sameAuthPin, writeDiscoveryAuthMemory,
  type DiscoveryAuthMemory, type DiscoveryAuthPin,
} from "./discovery-auth-memory.js";
import { discoveryOutcome, runDiscoveryAuthentication, type DiscoveryAuthRunResult } from "./discovery-auth-runner.js";
import { discoveryFlowReviewProblems, discoveryPathSchema, type DiscoveryAccount, type DiscoveryFlowDraft, type DiscoveryFlowStep } from "./discovery-flow.js";
import { DiscoveryFlowStorageError, discoveryScopeSchema, withDiscoveryWorkspace, type DiscoveryFlowWorkspace, type DiscoveryScope } from "./discovery-flow-storage.js";
import type { PageSnapshot } from "./inspect.js";

const uuid = z.string().uuid();
const prepareRequest = discoveryScopeSchema.extend({
  workspaceVersion: z.number().int().nonnegative().safe(), flowId: uuid, accountId: uuid,
  paths: z.array(discoveryPathSchema).max(4).default([]),
});
const runRequest = z.object({ approvalId: uuid, approveExecution: z.literal(true) }).strict();
const retainRequest = z.object({ runId: uuid, approveRetention: z.literal(true) }).strict();
const quarantineRequest = discoveryScopeSchema.extend({ memoryId: uuid, confirmQuarantine: z.literal(true) });
const lifetime = 10 * 60_000;
const maxPending = 30;
export const defaultDiscoveryEnvironment = "00000000-0000-4000-8000-000000000001";

export function supportsDiscoveryAuthEntry(snapshot: PageSnapshot, baseURL: string, steps: DiscoveryFlowStep[]) {
  if (snapshot.url !== new URL(baseURL).href) return false;
  const first = steps[0];
  if (!first || !(first.kind === "fill-credential" || first.kind === "click" || first.kind === "press")) return false;
  const { target } = first;
  const matches = snapshot.controls.filter(control => !control.hidden && (
    target.strategy === "role" ? control.kind === target.role && control.name === target.name
      : target.strategy === "label" ? control.label === target.name : control.placeholder === target.name
  ));
  if (matches.length !== 1 || matches[0].disabled) return false;
  if (first.kind !== "fill-credential") return true;
  const type = matches[0].type?.toLowerCase() ?? (matches[0].kind === "textbox" ? "text" : "");
  return first.field === "password" ? type === "password" : ["text", "tel", "email"].includes(type);
}

type Selection = { scope: DiscoveryScope; pin: DiscoveryAuthPin; setup?: DiscoveryAuthMemory; paths: string[] };
type Prepared = Selection & { expires: number };
type Pending = Selection & { expires: number; verifiedAt: string; result: Extract<DiscoveryAuthRunResult, { status: "verified" }> };

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown) {
  const value = schema.safeParse(input);
  if (!value.success) throw new DiscoveryFlowStorageError(400, "Invalid authentication discovery request");
  return value.data;
}

function selected(workspace: DiscoveryFlowWorkspace, flowId: string, accountId: string) {
  const flow = workspace.flows.find(item => item.id === flowId);
  const account = workspace.accounts.find(item => item.id === accountId);
  if (!account || !flow) throw new DiscoveryFlowStorageError(404, "Save and select a flow and an account in this workspace");
  return { flow, account };
}

function pinFor(flow: DiscoveryFlowDraft, account: DiscoveryAccount, credentialVersion: string): DiscoveryAuthPin {
  return {
    flowId: flow.id, flowRevision: flow.revision, flowFingerprint: discoveryFingerprint(flow),
    accountId: account.id, profileFingerprint: discoveryFingerprint(account), credentialVersion,
  };
}

function matches(pin: DiscoveryAuthPin, workspace: DiscoveryFlowWorkspace) {
  const flow = workspace.flows.find(item => item.id === pin.flowId);
  const account = workspace.accounts.find(item => item.id === pin.accountId);
  if (!flow || !account || !sameAuthPin(pin, pinFor(flow, account, pin.credentialVersion))) return undefined;
  return { flow, account };
}

export function createDiscoveryAuth(root: string, key?: string) {
  const prepared = new Map<string, Prepared>();
  const pending = new Map<string, Pending>();
  const failedAt = new Map<string, number>();
  let running = false;
  const vault = () => createDiscoveryCredentialVault(root, key);
  function add<T extends { expires: number }>(map: Map<string, T>, id: string, item: T) {
    const now = Date.now();
    for (const [key, value] of map) if (value.expires <= now) map.delete(key);
    if (map.size >= maxPending) map.delete(map.keys().next().value!);
    map.set(id, item);
  }
  function eligible(item: DiscoveryAuthMemory) {
    return freshDiscoveryAuth(item) && Date.parse(item.verifiedAt) > (failedAt.get(discoveryFingerprint(item.pin)) ?? 0);
  }
  async function current(workspace: DiscoveryFlowWorkspace, pin: DiscoveryAuthPin) {
    const pair = matches(pin, workspace);
    if (!pair || (await vault().status(pair.account)).version !== pin.credentialVersion)
      throw new DiscoveryFlowStorageError(409, "Flow, account or credentials changed. Prepare and approve a new run.");
    return pair;
  }

  return {
    async prepare(input: unknown) {
      const { origin, environmentId, workspaceVersion, flowId, accountId, paths } = parse(prepareRequest, input);
      const scope = { origin, environmentId };
      return withDiscoveryWorkspace(root, scope, async workspace => {
        const url = new URL(origin);
        if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
          throw new DiscoveryFlowStorageError(400, "Authentication execution requires HTTPS or a loopback test fixture");
        if (workspace.version !== workspaceVersion) throw new DiscoveryFlowStorageError(409, "Discovery workspace changed. Reopen it before review.");
        const { flow, account } = selected(workspace, flowId, accountId);
        const problems = discoveryFlowReviewProblems(flow, account);
        if ([flow.entryPath, ...flow.steps.flatMap(step => "path" in step ? [step.path] : [])].some(path => !discoveryPathSchema.safeParse(path).success))
          problems.push("Use canonical same-origin paths in the entry and flow steps");
        const outcome = discoveryOutcome(flow);
        if (flow.kind === "authentication" && outcome?.kind === "assert-hidden") problems.push("Use a visible signed-in control or a protected path for login verification");
        if (flow.kind === "authentication") {
          const passwordStep = flow.steps.map(step => step.kind === "fill-credential" && step.field === "password").lastIndexOf(true);
          if (passwordStep >= 0 && !flow.steps.slice(passwordStep + 1).some(step => step.kind === "click" || step.kind === "press" && step.key === "Enter"))
            problems.push("Put a submit click or Enter action after the password reference");
        }
        if (flow.kind === "logout" && (paths.length || flow.steps.some(step => step.kind === "fill-credential")))
          problems.push("Logout uses an approved sign-in prerequisite and allows only logout actions");
        if (new Set(paths).size !== paths.length) problems.push("Use each observation path once");
        if (problems.length) throw new DiscoveryFlowStorageError(400, problems.join(". "));
        const status = await vault().status(account);
        if (!status.version) throw new DiscoveryFlowStorageError(409, "Save credentials for the selected account first");
        const pin = pinFor(flow, account, status.version);
        let setup: DiscoveryAuthMemory | undefined;
        let setupFlow: DiscoveryFlowDraft | undefined;
        if (flow.kind === "logout") {
          const choices = (await readDiscoveryAuthMemory(root, scope)).filter(item => eligible(item) && item.pin.accountId === accountId &&
            item.pin.credentialVersion === pin.credentialVersion && matches(item.pin, workspace)?.flow.kind === "authentication");
          if (choices.length !== 1) throw new DiscoveryFlowStorageError(409, "Logout requires one current, retained sign-in verification for the selected account");
          setup = choices[0];
          setupFlow = matches(setup.pin, workspace)!.flow;
        }
        const approvalId = randomUUID();
        add(prepared, approvalId, { scope, pin, setup, paths, expires: Date.now() + lifetime });
        return { approvalId, flow, account, credentialVersion: pin.credentialVersion, prerequisites: setupFlow ? [setupFlow] : [], paths };
      });
    },
    async run(input: unknown) {
      const { approvalId } = parse(runRequest, input);
      if (running) throw new DiscoveryFlowStorageError(409, "Another authentication run is in progress");
      const plan = prepared.get(approvalId);
      prepared.delete(approvalId);
      if (!plan || plan.expires <= Date.now()) throw new DiscoveryFlowStorageError(409, "Execution approval expired or has already been used. Review the flow again.");
      running = true;
      try {
        return await withDiscoveryWorkspace(root, plan.scope, async workspace => {
          const { flow, account } = await current(workspace, plan.pin);
          let setup: DiscoveryFlowDraft | undefined;
          if (plan.setup) {
            const records = await readDiscoveryAuthMemory(root, plan.scope);
            if (!records.some(item => item.id === plan.setup!.id && eligible(item)))
              throw new DiscoveryFlowStorageError(409, "The sign-in prerequisite is no longer available");
            setup = (await current(workspace, plan.setup.pin)).flow;
          }
          const credentials = await vault().resolve(account, plan.pin.credentialVersion);
          // Credential values must not have been copied into labels or approved paths.
          const authored = [flow, ...(setup ? [setup] : [])].flatMap(item => [item.name, item.entryPath, ...item.steps.flatMap(step => "target" in step ? [step.target.name] : [step.path])]);
          if ([...authored, ...plan.paths, account.name, account.role].some(value => containsDiscoveryCredential(value, credentials)))
            throw new DiscoveryFlowStorageError(400, "Remove credential values from flow paths or labels before execution");
          const result = await runDiscoveryAuthentication(flow, credentials, plan.paths, setup);
          const runId = randomUUID();
          if (result.status === "verified") add(pending, runId, { ...plan, result, verifiedAt: new Date().toISOString(), expires: Date.now() + lifetime });
          else {
            if (failedAt.size >= 250) failedAt.delete(failedAt.keys().next().value!);
            failedAt.set(discoveryFingerprint(plan.pin), Date.now());
            if (result.reason === "outcome-unverified") {
              const records = await readDiscoveryAuthMemory(root, plan.scope);
              if (records.some(item => sameAuthPin(item.pin, plan.pin) && !item.quarantinedAt)) {
                await writeDiscoveryAuthMemory(root, plan.scope, records.map(item => sameAuthPin(item.pin, plan.pin)
                  ? { ...item, quarantinedAt: item.quarantinedAt ?? new Date().toISOString() } : item));
              }
            }
          }
          return { runId, ...result };
        });
      } finally { running = false; }
    },
    async retain(input: unknown) {
      const { runId } = parse(retainRequest, input);
      const run = pending.get(runId);
      if (!run || run.expires <= Date.now()) throw new DiscoveryFlowStorageError(409, "Verified result expired or is unavailable. Run the approved flow again.");
      return withDiscoveryWorkspace(root, run.scope, async workspace => {
        const { flow } = await current(workspace, run.pin);
        const records = await readDiscoveryAuthMemory(root, run.scope);
        if (run.setup && !records.some(item => item.id === run.setup!.id && eligible(item)))
          throw new DiscoveryFlowStorageError(409, "The sign-in prerequisite is no longer available");
        if (run.setup) await current(workspace, run.setup.pin);
        const record: DiscoveryAuthMemory = { id: runId, pin: run.pin, states: run.result.states, verifiedAt: run.verifiedAt,
          approvedAt: new Date().toISOString(), ...(run.setup ? { prerequisiteId: run.setup.id } : {}) };
        if (!eligible(record)) throw new DiscoveryFlowStorageError(409, "A later failed run superseded the verification");
        const conflicting = records.some(item => eligible(item) && sameAuthPin(item.pin, run.pin) &&
          (item.prerequisiteId !== record.prerequisiteId || discoveryFingerprint(item.states) !== discoveryFingerprint(record.states)));
        if (conflicting) throw new DiscoveryFlowStorageError(409, "Review and quarantine the existing verification before retaining different state observations");
        const matching = records.find(item => eligible(item) && sameAuthPin(item.pin, run.pin));
        if (!matching) await writeDiscoveryAuthMemory(root, run.scope, [...records, record]);
        pending.delete(runId);
        return { retained: true, flowKind: flow.kind, memoryId: matching?.id ?? runId };
      });
    },
    async list(input: unknown) {
      const scope = parse(discoveryScopeSchema, input);
      return withDiscoveryWorkspace(root, scope, async workspace => {
        const records = await readDiscoveryAuthMemory(root, scope);
        return Promise.all(records.map(async record => {
          const pair = matches(record.pin, workspace);
          const account = workspace.accounts.find(item => item.id === record.pin.accountId);
          const flow = workspace.flows.find(item => item.id === record.pin.flowId);
          const parent = record.prerequisiteId ? records.find(item => item.id === record.prerequisiteId) : undefined;
          const hasPrerequisite = !record.prerequisiteId || !!parent && eligible(parent) && !!matches(parent.pin, workspace);
          const usable = !!pair && hasPrerequisite && eligible(record) && await vault().status(pair.account).then(status => status.version === record.pin.credentialVersion).catch(() => false);
          return { id: record.id, flow: flow?.name, account: account?.name, verifiedAt: record.verifiedAt, states: record.states,
            status: record.quarantinedAt ? "quarantined" : usable ? "current" : "stale" };
        }));
      });
    },
    async quarantine(input: unknown) {
      const { origin, environmentId, memoryId } = parse(quarantineRequest, input);
      const scope = { origin, environmentId };
      return withDiscoveryWorkspace(root, scope, async () => {
        const records = await readDiscoveryAuthMemory(root, scope);
        if (!records.some(item => item.id === memoryId)) throw new DiscoveryFlowStorageError(404, "Verification not found");
        await writeDiscoveryAuthMemory(root, scope, records.map(item => item.id === memoryId ? { ...item, quarantinedAt: item.quarantinedAt ?? new Date().toISOString() } : item));
        return { quarantined: true };
      });
    },
    async offer(baseURL: string, requirements: string) {
      const url = new URL(baseURL);
      const request = /^Sign in as ([\p{L}\p{N} _'-]{1,120})\.?\s*(?:\r?\n|$)/iu.exec(requirements.trim());
      if (!request || url.search || url.hash || /\b(?:invalid|incorrect|wrong|unauthenticated|anonymous|guest|without|never|not|skip|fail|failure|negative|bypass|avoid|omit|exclude|no|blank|empty|expired|reject|logged out|signed out)\b/i.test(requirements)) return undefined;
      const scope = { origin: url.origin, environmentId: defaultDiscoveryEnvironment };
      return withDiscoveryWorkspace(root, scope, async workspace => {
        const records = await readDiscoveryAuthMemory(root, scope);
        const offers = records.flatMap(item => {
          const pair = matches(item.pin, workspace);
          return pair && pair.flow.kind === "authentication" && pair.flow.entryPath === url.pathname && eligible(item) &&
            pair.account.name.toLowerCase() === request[1].trim().toLowerCase() ? [{ item, ...pair }] : [];
        });
        if (!offers.length) return undefined;
        const credential = await vault().status(offers[0].account);
        const currentOffers = offers.filter(offer => offer.item.pin.credentialVersion === credential.version);
        if (currentOffers.length !== 1) return undefined;
        const { item, flow, account } = currentOffers[0];
        return { memoryId: item.id, flowName: flow.name, flowRevision: flow.revision, accountName: account.name,
          accountRole: account.role, entryPath: flow.entryPath, verifiedAt: item.verifiedAt, stateCount: item.states.length, steps: flow.steps };
      }).catch(() => undefined);
    },
  };
}
