import { z } from "zod";
import { DatasetError, datasetIdSchema, datasetRevisionSchema, type DatasetStore } from "./dataset-store.js";
import { contentHash, MAX_DATASET_BYTES } from "./generators/contracts.js";
import { generateText } from "./generators/text.js";
import { containsSensitiveDatasetValue } from "./generators/value-eligibility.js";
import { isLocalIterationPage, type TextFieldFacts } from "./text-field-facts.js";
import { fieldIdentitySchema, resolveTextSettings, TextMetadataError, textSettingOverridesSchema, type TextFieldMetadataProvider } from "./text-field-metadata.js";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const contextSchema = z.object({
  suiteId:z.string().uuid(), field:fieldIdentitySchema, overrides:textSettingOverridesSchema.default({}),
}).strict();
const saveSchema = z.object({
  digest:digestSchema, name:z.string().trim().min(1).max(120).optional(),
  saved:z.object({id:datasetIdSchema,revision:datasetRevisionSchema,hash:digestSchema}).strict().optional(),
}).strict();
const stale = "The field or generator settings changed. Preview again.";
type Context = z.infer<typeof contextSchema>;

export function createQuickTextGenerator({
  workspace, datasets, provider, loadTarget,
}: {
  workspace:string; datasets:DatasetStore; provider?:TextFieldMetadataProvider;
  loadTarget:(context:Context)=>Promise<TextFieldFacts | undefined>;
}) {
  async function context(raw:unknown) {
    const quick = contextSchema.parse(raw);
    if (!isLocalIterationPage(quick.field.pageUrl)) throw new DatasetError("Choose an eligible loopback text field.",400);
    const dom = await loadTarget(quick);
    if (!dom || dom.kind !== quick.field.kind || dom.patternUnavailable) {
      throw new DatasetError("Review or rescan the saved text field, then preview again.",409);
    }
    const records = await provider?.({workspace,suiteId:quick.suiteId,field:quick.field}) ?? [];
    const resolved = resolveTextSettings(quick.field,dom,records,quick.overrides);
    if (containsSensitiveDatasetValue([
      ...Object.values(resolved.matched).map(record => record.facts.pattern ?? ""),
      resolved.settings.pattern?.source ?? "",
    ])) throw new DatasetError("Remove possible credential data from the generation constraints.",400);
    return { quick, dom, ...resolved };
  }
  async function prefill(raw:unknown) {
    const { settings,resolution } = await context(raw);
    return { settings,resolution };
  }
  async function materialize(raw:unknown, config:unknown) {
    const { quick,dom,settings,resolution,overrides,matched } = await context(raw);
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new DatasetError("Check the generator settings.",400);
    const generated = generateText({ ...config,...settings,control:dom.kind });
    if (Buffer.byteLength(JSON.stringify(generated)) > MAX_DATASET_BYTES) {
      throw new DatasetError("The preview exceeds 8 MiB. Reduce the case count or value limits.",413);
    }
    const { preset:_, ...literalOverrides } = overrides;
    const provenance = {
      field:quick.field, observed:{
        required:dom.required,
        ...(dom.min !== undefined && {min:dom.min}),
        ...(dom.max !== undefined && {max:dom.max}),
        ...(dom.pattern !== undefined && {pattern:dom.pattern}),
      },
      overrides:literalOverrides, resolution,
    };
    const digest = contentHash({workspace,quick,dom,matched,resolution,preview:generated.hash});
    return { generated, provenance, digest };
  }
  async function save(raw:unknown, config:unknown, input:unknown) {
    const parsed = saveSchema.safeParse(input);
    if (!parsed.success) throw new DatasetError("Check the dataset name or selection, then preview again.",400);
    const choice = parsed.data;
    const { generated,provenance,digest } = await materialize(raw,config).catch(error => {
      if (error instanceof TextMetadataError) throw new DatasetError(stale,409);
      throw error;
    });
    if (digest !== choice.digest) throw new DatasetError(stale,409);
    if (choice.saved) {
      const saved = await datasets.read(choice.saved.id,choice.saved.revision);
      if (saved.contentHash !== choice.saved.hash || saved.generated.hash !== generated.hash ||
          contentHash(saved.provenance ?? null) !== contentHash(provenance)) throw new DatasetError(stale,409);
      if (saved.rows.length !== generated.cases.length || saved.rows.some((row,index) =>
        row.rowId !== generated.cases[index].caseId || row.value !== generated.cases[index].value)) {
        throw new DatasetError("The saved rows differ from the quick preview. Generate a fresh preview or select the edited revision through Saved dataset.",409);
      }
      return saved;
    }
    return datasets.save({name:choice.name,config:generated.config},false,provenance);
  }
  return { prefill,materialize,save };
}
