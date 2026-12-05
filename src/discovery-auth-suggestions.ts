import { createHash, randomUUID } from "node:crypto";
import type { Browser } from "playwright";
import { z } from "zod";
import { discoverApplication } from "./application-discovery.js";
import { discoveryPathSchema, type DiscoveryFlowDraft, type DiscoveryFlowStep } from "./discovery-flow.js";
import { DiscoveryFlowStorageError, discoveryScopeSchema } from "./discovery-flow-storage.js";

const request = discoveryScopeSchema.extend({ entryPath: discoveryPathSchema });
const usernameNames = ["Username", "User Name", "Email", "E-mail", "Email address", "User ID"];
const submitNames = ["Sign in", "Log in", "Login", "Sign on"];
const continueNames = ["Continue", "Next"];
const passwordNames = ["Password", "Your password", "Enter password", "Passphrase"];

function nameFingerprints(origin: string, names: string[]) {
  const variants = new Set(names.flatMap(name => [name, name.toLowerCase(), name.toUpperCase(), name.replace(/\b\w/g, letter => letter.toUpperCase())]));
  return new Map([...variants].map(name => [createHash("sha256").update(origin + "\0" + name).digest("hex"), name]));
}

/** Suggest only low-ambiguity, allowlisted locators from an anonymous inventory.
 * The draft remains incomplete until the tester supplies an independent outcome. */
export async function suggestDiscoveryAuthentication(input: unknown, browser?: Browser): Promise<{ flow?: DiscoveryFlowDraft; message: string }> {
  const parsed = request.safeParse(input);
  if (!parsed.success) throw new DiscoveryFlowStorageError(400, "Enter a same-origin sign-in path without a query or fragment");
  const { origin, environmentId, entryPath } = parsed.data;
  const report = await discoverApplication(new URL(entryPath, origin).href, browser);
  if (report.status !== "observed") return { message: "The entry page could not be inspected completely. Review it and add the flow manually." };
  const eligible = report.controls.filter(control => control.visible && !control.disabled);
  const usernameLabels = nameFingerprints(origin, usernameNames);
  const usernames = eligible.filter(control => control.tag === "input" && control.editable && ["text", "email", "tel"].includes(control.inputType ?? "") && usernameLabels.has(control.nameFingerprint ?? ""));
  const passwords = eligible.filter(control => control.inputType === "password");
  const submitLabels = nameFingerprints(origin, passwords.length ? submitNames : continueNames);
  const submits = eligible.filter(control => control.kind === "button" && submitLabels.has(control.nameFingerprint ?? ""));
  const passwordName = passwords.length === 1 && passwords[0].editable ? nameFingerprints(origin, passwordNames).get(passwords[0].nameFingerprint ?? "") : undefined;
  if (usernames.length !== 1 || submits.length !== 1 || (passwords.length && !passwordName))
    return { message: "No unambiguous sign-in form was found. Select the controls in a manual draft." };

  const fill = (name: string, field: "username" | "password"): DiscoveryFlowStep => ({ id: randomUUID(), kind: "fill-credential", field, target: { strategy: "label", name } });
  const steps: DiscoveryFlowStep[] = [fill(usernameLabels.get(usernames[0].nameFingerprint!)!, "username")];
  if (passwordName) steps.push(fill(passwordName, "password"));
  steps.push({ id: randomUUID(), kind: "click", target: { strategy: "role", role: "button", name: submitLabels.get(submits[0].nameFingerprint!)! } });
  return {
    flow: { schemaVersion: 1, id: randomUUID(), origin, environmentId, entryPath, name: "Suggested sign-in", kind: "authentication", revision: 1, steps },
    message: passwordName ? "Review the suggested action order and add an independent signed-in outcome." : "Review the first page, then add the remaining sign-in steps and an independent outcome.",
  };
}
