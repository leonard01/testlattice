import { z } from "zod";

export const maxDiscoverySelectOptions = 40;
export const maxDiscoveryPageOptions = 400;

const observedOption = z.object({
  label: z.string().min(1).max(120),
  disabled: z.boolean(),
  hidden: z.boolean(),
  selected: z.boolean(),
  ambiguous: z.boolean(),
}).strict();

export const selectOptionsSchema = z.object({
  observedAt: z.string().datetime(),
  count: z.number().int().nonnegative().safe(),
  partial: z.boolean(),
  entries: z.array(observedOption).max(maxDiscoverySelectOptions),
}).strict().refine(snapshot => snapshot.count >= snapshot.entries.length);
export type DiscoverySelectOptions = z.infer<typeof selectOptionsSchema>;
