import { z } from "zod";
import { datasetIdSchema, datasetRevisionSchema } from "./dataset-store.js";
import { exactString } from "./generators/contracts.js";
import { textFieldFactsSchema } from "./text-field-facts.js";

const block = z.string().regex(/^item-[1-9]\d{0,8}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const row = z.union([z.string().uuid(), digest]);
export const normalizeIterationText = (value:string) => value.replace(/\s+/g, " ").trim();
export const maxIterationRows = 20;
export const maxIterationSteps = 1000;
export const maxIterationBytes = 1024 * 1024;

export const iterationSelectionSchema = z.object({
  kind: z.literal("ui-iterations/v1"),
  dataset: z.object({ id:datasetIdSchema, revision:datasetRevisionSchema, hash:digest }).strict(),
  fill: block,
  target: z.object({ id:z.string().uuid(), page:z.string().max(2048), revision:z.number().int().nonnegative(), identity:digest }).strict(),
  assertion: block.optional(),
  rows: z.array(z.object({ id:row, expected:exactString.optional() }).strict()).min(1).max(maxIterationRows),
}).strict();

export const sealedIterationSchema = z.object({
  kind: z.literal("ui-iterations/v1"),
  selection: iterationSelectionSchema,
  seed: z.string().regex(/^[0-9a-f]{32}$/),
  field: textFieldFactsSchema,
  fillStep: z.string().uuid(),
  rows: z.array(z.object({
    id: row, value:exactString, tags:z.array(z.string().max(80)).max(64), expected:exactString.optional(),
    pageExpected:z.string().min(1).max(500).optional(),
  }).strict()).min(1).max(maxIterationRows),
}).strict();
export type SealedIterations = z.infer<typeof sealedIterationSchema>;
