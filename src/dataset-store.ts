import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  MAX_DATASET_BYTES, MAX_DATASET_ROWS, canonicalJSON, contentHash, exactString, textFacts, textRelations,
} from "./generators/contracts.js";
import { generateText } from "./generators/text.js";
import { sensitiveDraft } from "../demo/visual-model.js";
import { containsSensitiveDatasetValue } from "./generators/value-eligibility.js";
import { resolutionV1Schema, textSettingOverridesSchema } from "./text-field-metadata.js";

export const datasetIdSchema = z.string().uuid();
export const datasetRevisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const rowIdSchema = z.union([datasetIdSchema, digestSchema]);
const inputRowSchema = z.object({
  rowId: rowIdSchema,
  caseId: digestSchema.optional(),
  value: exactString,
}).strict();
const fieldConstraintsSchema = z.object({
  required: z.boolean().optional(),
  min: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  max: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  pattern: exactString.optional(),
}).strict();

export const datasetProvenanceSchema = z.object({
  field: z.object({
    pageUrl: z.string().max(8192),
    elementId: z.string().max(200),
    fingerprint: z.string().max(512),
    revision: z.string().max(128),
    kind: z.enum(["text", "search", "textarea"]),
  }).strict().optional(),
  observed: fieldConstraintsSchema.optional(),
  overrides: textSettingOverridesSchema.omit({preset:true}).optional(),
  resolution: resolutionV1Schema.optional(),
}).strict();
export type DatasetProvenance = z.infer<typeof datasetProvenanceSchema>;

const saveSchema = z.object({
  datasetId: datasetIdSchema.optional(),
  baseRevision: datasetRevisionSchema.optional(),
  copy: z.object({ id: datasetIdSchema, revision: datasetRevisionSchema }).strict().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  config: z.unknown().optional(),
  regenerate: z.boolean().default(false),
  rows: z.array(inputRowSchema).min(1).max(MAX_DATASET_ROWS).optional(),
}).strict();

type InputRow = z.infer<typeof inputRowSchema>;
type Generated = ReturnType<typeof generateText>;
type Row = InputRow & {
  origin: "generated" | "edited" | "manual";
  facts: ReturnType<typeof textFacts>;
  relations: ReturnType<typeof textRelations>;
  tags: string[];
  lineageTags?: string[];
  duplicate: boolean;
};
export type DatasetRevision = {
  kind: "text-dataset/v1";
  datasetId: string;
  revision: number;
  parent?: number;
  name?: string;
  generated: Generated;
  provenance?: z.infer<typeof datasetProvenanceSchema>;
  rows: Row[];
  edits: {
    added: string[];
    removed: string[];
    changed: string[];
    reordered: boolean;
    regenerated: boolean;
  };
  contentHash: string;
};

export class DatasetError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class DatasetStore {
  constructor(private readonly directory: string) {}

  private async revisions(id: string) {
    datasetIdSchema.parse(id);
    try {
      const names = await readdir(join(this.directory, id));
      return names.filter(name => /^[1-9]\d*\.json$/.test(name))
        .map(name => Number(name.slice(0, -5))).filter(Number.isSafeInteger).sort((a, b) => b - a);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return [];
    }
  }

  async read(id: string, revision: number): Promise<DatasetRevision> {
    datasetIdSchema.parse(id);
    datasetRevisionSchema.parse(revision);
    try {
      const value = JSON.parse(await readFile(join(this.directory, id, `${revision}.json`), "utf8")) as DatasetRevision;
      const { contentHash: hash, ...payload } = value;
      if (value.kind !== "text-dataset/v1" || id !== value.datasetId || revision !== value.revision || hash !== contentHash(payload)) {
        throw new DatasetError("The saved dataset revision could not be verified.", 409);
      }
      if (value.provenance?.resolution !== undefined && !datasetProvenanceSchema.safeParse(value.provenance).success) {
        throw new DatasetError("The saved dataset source evidence is invalid.", 409);
      }
      return value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new DatasetError("Dataset revision not found.", 404);
      throw error;
    }
  }

  async list(query: string, offset: number, limit: number) {
    const datasets = [];
    let matches = 0;
    const prefix = query.toLowerCase();
    const names = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const id of names.sort()) {
      if (!datasetIdSchema.safeParse(id).success) continue;
      const revisions = await this.revisions(id);
      if (!revisions.length) continue;
      const head = await this.read(id, revisions[0]);
      if (!head.name?.toLowerCase().includes(prefix)) continue;
      if (matches++ < offset) continue;
      if (datasets.length === limit) return { datasets, nextOffset: offset + limit };
      datasets.push({ id, revision: head.revision, name: head.name, rowCount: head.rows.length });
    }
    return { datasets, nextOffset: null };
  }

  async listRevisions(id: string, offset: number, limit: number) {
    const revisions = await this.revisions(id);
    if (!revisions.length || !(await this.read(id, revisions[0])).name) {
      throw new DatasetError("Saved dataset not found.", 404);
    }
    return {
      revisions: revisions.slice(offset, offset + limit),
      nextOffset: revisions.length > offset + limit ? offset + limit : null,
    };
  }

  async save(input: unknown, validateOnly = false, trustedProvenance?:DatasetProvenance): Promise<DatasetRevision> {
    const request = saveSchema.parse(input);
    const { baseRevision, copy, name } = request;
    if (Boolean(request.datasetId) !== Boolean(baseRevision) || (copy && baseRevision)) {
      throw new DatasetError("Supply the current revision to update a dataset, or duplicate it as a new dataset.", 400);
    }
    const datasetId = request.datasetId ?? randomUUID();
    const head = request.datasetId ? (await this.revisions(datasetId))[0] : undefined;
    if (baseRevision !== head) throw new DatasetError("The dataset changed. Reopen the latest revision or save as new.", 409);
    const previous = baseRevision ? await this.read(datasetId, baseRevision)
      : copy ? await this.read(copy.id, copy.revision) : undefined;
    if (previous && (request.config !== undefined) !== request.regenerate) {
      throw new DatasetError("Use explicit regeneration to replace a saved configuration.", 400);
    }
    const generated = previous && !request.regenerate ? previous.generated : generateText(request.config);
    const originals = new Map(generated.cases.map(row => [row.caseId, row]));
    const before = new Map(previous?.rows.map(row => [row.rowId, row]));
    const inputRows = request.rows ?? (previous && !request.regenerate ? previous.rows
      : generated.cases.map(row => ({ rowId: row.caseId, caseId: row.caseId, value: row.value })));
    if (!inputRows.length) throw new DatasetError("Add at least one dataset row.", 400);
    if (containsSensitiveDatasetValue(inputRows.map(row => row.value)) ||
        sensitiveDraft({blocks:[],name,config:generated.config})) {
      throw new DatasetError("Remove possible credential data before saving these synthetic values.", 400);
    }
    const frequencies = new Map<string, number>();
    for (const row of inputRows) frequencies.set(row.value, (frequencies.get(row.value) ?? 0) + 1);
    const seen = new Set<string>();
    const rows: Row[] = inputRows.map(({ rowId, caseId, value }) => {
      if (seen.has(rowId)) throw new DatasetError("Each dataset row needs a distinct identity.", 400);
      seen.add(rowId);
      const original = caseId ? originals.get(caseId) : undefined;
      if ((caseId && (!original || caseId !== rowId)) || (!caseId && !datasetIdSchema.safeParse(rowId).success)) {
        throw new DatasetError("Dataset row lineage does not match the generated cases.", 400);
      }
      const origin = original ? original.value === value ? "generated" : "edited" : "manual";
      return {
        rowId, caseId, value, origin,
        facts: textFacts(value), relations: textRelations(generated.config, value),
        tags: origin === "generated" ? original?.tags ?? [] : [],
        ...(origin === "edited" && { lineageTags:original?.tags }),
        duplicate: (frequencies.get(value) ?? 0) > 1,
      };
    });
    const priorOrder = [...before.keys()].filter(rowId => seen.has(rowId));
    const currentOrder = rows.filter(row => before.has(row.rowId)).map(row => row.rowId);
    const payload = {
      kind: "text-dataset/v1" as const, datasetId, revision: (baseRevision ?? 0) + 1, parent: baseRevision,
      generated, name: name ?? previous?.name,
      provenance: trustedProvenance === undefined ? (request.regenerate ? undefined : previous?.provenance) :
        datasetProvenanceSchema.parse(trustedProvenance), rows,
      edits: {
        added: rows.filter(row => !before.has(row.rowId)).map(row => row.rowId),
        removed: [...before.keys()].filter(rowId => !seen.has(rowId)),
        changed: rows.filter(row => before.has(row.rowId) && before.get(row.rowId)?.value !== row.value).map(row => row.rowId),
        reordered: priorOrder.some((rowId, index) => currentOrder[index] !== rowId),
        regenerated: request.regenerate,
      },
    };
    const bytes = rows.reduce((total, row) => total + row.facts.bytes, 0);
    if (bytes > generated.config.maxBytes) throw new DatasetError("The dataset exceeds the configured value byte limit.", 413);
    const saved = { ...payload, contentHash: contentHash(payload) };
    const serialized = canonicalJSON(saved);
    if (Buffer.byteLength(serialized) > MAX_DATASET_BYTES) throw new DatasetError("The dataset revision exceeds 8 MiB.", 413);
    if (validateOnly) return saved;
    const folder = join(this.directory, datasetId);
    await mkdir(folder, { recursive: true, mode:0o700 });
    const temp = join(folder, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, serialized, { encoding: "utf8", flag: "wx", mode: 0o600, flush:true });
      await link(temp, join(folder, `${saved.revision}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new DatasetError("The dataset changed. Reopen the latest revision or save as new.", 409);
      }
      throw error;
    } finally {
      await unlink(temp).catch(() => undefined);
    }
    return saved;
  }
}
