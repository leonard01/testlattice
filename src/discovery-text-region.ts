import { z } from "zod";

const regionKind = z.enum(["list", "region", "status"]);
const label = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
export const textRegionLocator = z.discriminatedUnion("by", [
  z.object({ by: z.literal("id"), kind: regionKind, value: z.string().regex(/^[A-Za-z][A-Za-z0-9_:-]{0,119}$/) }).strict(),
  z.object({ by: z.literal("label"), kind: regionKind, value: label }).strict(),
]);
export const savedTextRegion = z.object({ alias: label, locator: textRegionLocator }).strict();
export type TextRegionLocator = z.infer<typeof textRegionLocator>;
export type SavedTextRegion = z.infer<typeof savedTextRegion>;
