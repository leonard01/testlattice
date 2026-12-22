import { z } from "zod";
import { exactString } from "./generators/contracts.js";

export const textFieldFactsSchema = z.object({
  version: z.literal(1),
  source: z.literal("dom"),
  kind: z.enum(["text", "search", "textarea"]),
  unit: z.literal("utf16"),
  required: z.boolean(),
  min: z.number().int().min(0).max(2147483647).optional(),
  max: z.number().int().min(0).max(2147483647).optional(),
  pattern: exactString.optional(),
  patternUnavailable: z.literal(true).optional(),
}).strict();
export type TextFieldFacts = z.infer<typeof textFieldFactsSchema>;

export function isLocalIterationPage(value: string) {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.username && !url.password;
}
