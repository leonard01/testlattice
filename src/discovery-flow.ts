import { z } from "zod";

/** Draft contracts only. No secret resolution, execution or trusted memory. */
const id = z.string().uuid();
const label = z.string().trim().min(1).max(120);
const origin = z.string().url().refine(value => {
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) && u.origin === value;
  } catch { return false; }
}, "Canonical HTTP(S) origin required");
const scope = { origin, environmentId: id };
const target = z.object({
  strategy: z.enum(["role", "label", "placeholder"]),
  name: label,
  role: z.enum(["button", "link", "textbox", "heading", "status", "checkbox"]).optional(),
}).strict().refine(t => t.strategy === "role" ? !!t.role : !t.role, "Role required only for role locator");
const path = z.string().min(1).max(1024).refine(value => {
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\\?#\u0000-\u0020]/u.test(value)) return false;
  try {
    const url = new URL(value, "https://example.invalid");
    return url.origin === "https://example.invalid";
  }
  catch { return false; }
}, "Same-origin path without query or fragment required");
export const discoveryPathSchema = path.refine(value => {
  try { return new URL(value, "https://example.invalid").pathname === value; }
  catch { return false; }
}, "Use a canonical path for execution or observation");

export const discoveryAccountSchema = z.object({
  schemaVersion: z.literal(1), id, ...scope, name: label, role: label,
  credentialRevision: z.number().int().positive(),
  profileRevision: z.number().int().positive().safe().optional(),
}).strict();
export type DiscoveryAccount = z.infer<typeof discoveryAccountSchema>;

const stepBase = { id };
export const discoveryFlowStepSchema = z.discriminatedUnion("kind", [
  z.object({...stepBase, kind: z.literal("navigate"), path}).strict(),
  z.object({...stepBase, kind: z.literal("fill-credential"), target, field: z.enum(["username", "password"])}).strict(),
  z.object({...stepBase, kind: z.literal("click"), target}).strict(),
  z.object({...stepBase, kind: z.literal("press"), target, key: z.enum(["Enter", "Tab"])}).strict(),
  z.object({...stepBase, kind: z.literal("assert-visible"), target}).strict(),
  z.object({...stepBase, kind: z.literal("assert-hidden"), target}).strict(),
  z.object({...stepBase, kind: z.literal("assert-path"), path}).strict(),
]);
export const discoveryFlowDraftSchema = z.object({
  schemaVersion: z.literal(1), id, ...scope, revision: z.number().int().positive(),
  name: label, kind: z.enum(["authentication", "logout"]), entryPath: path,
  defaultAccountId: id.optional(), steps: z.array(discoveryFlowStepSchema).max(50),
}).strict().superRefine((flow, ctx) => {
  if (new Set(flow.steps.map(s => s.id)).size !== flow.steps.length)
    ctx.addIssue({code: z.ZodIssueCode.custom, path: ["steps"], message: "Duplicate step IDs"});
});
export type DiscoveryFlowDraft = z.infer<typeof discoveryFlowDraftSchema>;
export type DiscoveryFlowStep = z.infer<typeof discoveryFlowStepSchema>;

/** Editor can save incomplete drafts. This gate is necessary, not sufficient,
 * for future execution approval; it does not establish authenticated state. */
export function discoveryFlowReviewProblems(input: unknown, accountInput?: unknown): string[] {
  const parsed = discoveryFlowDraftSchema.safeParse(input);
  if (!parsed.success) return ["Invalid flow draft"];
  const flow = parsed.data;
  const problems: string[] = [];
  const last = flow.steps.at(-1);
  if (!last || !["assert-visible", "assert-hidden", "assert-path"].includes(last.kind))
    problems.push("Finish with an explicit outcome assertion");
  if (flow.kind === "authentication") {
    const fields = flow.steps.flatMap(s => s.kind === "fill-credential" ? [s.field] : []);
    if (!fields.includes("username") || !fields.includes("password"))
      problems.push("Authentication requires username and password references");
    const account = discoveryAccountSchema.safeParse(accountInput);
    if (!account.success) problems.push("Select an account");
    else if (account.data.origin !== flow.origin || account.data.environmentId !== flow.environmentId)
      problems.push("Account belongs to a different application or environment");
  }
  return problems;
}
