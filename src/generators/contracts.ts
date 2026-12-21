import { createHash } from "node:crypto";
import { z } from "zod";

export const TEXT_PRESETS = [
  "Standard", "Boundary", "Character diversity", "Whitespace", "Pattern", "Custom", "Comprehensive",
] as const;
export const TEXT_CATEGORIES = ["boundary", "whitespace", "characters", "long", "pattern", "custom", "seeded"] as const;
export const MAX_DATASET_ROWS = 5_000;
export const MAX_DATASET_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_UNITS = 10_000;
export const exactString = z.string().max(MAX_TEXT_UNITS).refine(value => {
  for (const point of value) {
    const unit = point.charCodeAt(0);
    if (point.length === 1 && unit >= 0xd800 && unit <= 0xdfff) return false;
  }
  return true;
}, "Use well-formed Unicode.");

export const textConfigSchema = z.object({
  generator: z.literal("text").default("text"),
  version: z.literal("1.0.0").default("1.0.0"),
  seed: z.string().regex(/^[0-9a-f]{32}$/),
  preset: z.enum(TEXT_PRESETS).default("Standard"),
  control: z.enum(["generic", "text", "search", "textarea"]).default("generic"),
  required: z.boolean().optional(),
  min: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  max: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  unit: z.literal("utf16").default("utf16"),
  pattern: z.object({ source: exactString, support: z.enum(["review", "literal-v1"]) }).strict().optional(),
  multiline: z.boolean().default(false),
  categories: z.array(z.enum(TEXT_CATEGORIES)).max(TEXT_CATEGORIES.length).default([]),
  alphabets: z.array(exactString.refine(value => value.length > 0 && value.length <= 256, "Use 1–256 UTF-16 units.")).max(16).default([]),
  literals: z.array(exactString).max(500).default([]),
  count: z.number().int().min(1).max(MAX_DATASET_ROWS).default(20),
  maxUnits: z.number().int().min(0).max(MAX_TEXT_UNITS).default(256),
  maxBytes: z.number().int().min(1).max(MAX_DATASET_BYTES).default(MAX_DATASET_BYTES),
}).strict().superRefine((config, context) => {
  if (config.min !== undefined && config.max !== undefined && config.min > config.max) {
    context.addIssue({ code: "custom", path: ["min"], message: "Minimum must not exceed maximum." });
  }
  if (config.pattern?.support === "literal-v1" && !/^[A-Za-z0-9]+$/.test(config.pattern.source)) {
    context.addIssue({ code: "custom", path: ["pattern"], message: "Use a whole-string ASCII alphanumeric literal or mark the pattern for review." });
  }
});

export type TextConfigV1 = z.output<typeof textConfigSchema>;
export type Relation = "within" | "outside" | "unknown" | "inapplicable";
export interface TextCase {
  caseId: string;
  value: string;
  tags: string[];
  sourceRuleIds: string[];
  facts: ReturnType<typeof textFacts>;
  relations: Record<string, Relation>;
}

export interface GeneratedText {
  config: TextConfigV1;
  cases: TextCase[];
  omitted: Array<{ rule: string; reason: string }>;
  hash: string;
}

export function textFacts(value: string) {
  return { units: value.length, points: Array.from(value).length, bytes: Buffer.byteLength(value, "utf8") };
}

export function textRelations(config: TextConfigV1, value: string): TextCase["relations"] {
  return {
    required: config.required === undefined ? "unknown" : config.required && value === "" ? "outside" : "within",
    min: config.min === undefined ? "unknown" : value.length >= config.min ? "within" : "outside",
    max: config.max === undefined ? "unknown" : value.length <= config.max ? "within" : "outside",
    pattern: !config.pattern ? "inapplicable" : config.pattern.support === "review" ? "unknown"
      : value === "" || value === config.pattern.source ? "within" : "outside",
  };
}

export function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJSON(entry)}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Use a safe integer.");
  if (value === undefined) throw new Error("Missing canonical value.");
  return JSON.stringify(value);
}

export function contentHash(value: unknown): string {
  return createHash("sha256").update(canonicalJSON(value), "utf8").digest("hex");
}
