import { z } from "zod";
import { TEXT_PRESETS, exactString } from "./generators/contracts.js";
import type { TextFieldFacts } from "./text-field-facts.js";

export const fieldIdentitySchema = z.object({
  pageUrl:z.string().max(2048).url(),
  elementId:z.string().uuid(),
  fingerprint:z.string().regex(/^[a-f0-9]{64}$/),
  revision:z.string().regex(/^[1-9]\d{0,15}$/),
  kind:z.enum(["text","search","textarea"]),
}).strict();
const bound = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const preset = z.enum(TEXT_PRESETS);
const facts = z.object({
  required:z.boolean().optional(), min:bound.optional(), max:bound.optional(),
  pattern:exactString.optional(), preferredPreset:preset.optional(),
}).strict();
const metadataSource = z.enum(["current","reusable"]);
const selectionSource = z.enum(["override","current","reusable","dom","default","unknown"]);
const setting = z.enum(["required","min","max","pattern","preset"]);
const reason = z.enum(["identity","stale","unconfirmed"]);
export const metadataV1Schema = z.object({
  version:z.literal(1), field:fieldIdentitySchema, unit:z.literal("utf16"),
  source:metadataSource, confirmed:z.boolean(), facts,
}).strict();
export const textSettingOverridesSchema = z.object({
  required:z.boolean().nullable().optional(), min:bound.nullable().optional(), max:bound.nullable().optional(),
  pattern:exactString.nullable().optional(), preset:preset.optional(),
}).strict();
export const resolutionV1Schema = z.object({
  version:z.literal(1), unit:z.literal("utf16"),
  selected:z.object({required:selectionSource,min:selectionSource,max:selectionSource,pattern:selectionSource,preset:selectionSource}).strict(),
  conflicts:z.array(setting).max(5),
  excluded:z.array(z.object({source:metadataSource,reason}).strict()).max(2),
}).strict();
export type MetadataV1 = z.infer<typeof metadataV1Schema>;
export type ResolutionV1 = z.infer<typeof resolutionV1Schema>;
export type FieldIdentity = z.infer<typeof fieldIdentitySchema>;
export type TextSettingOverrides = z.infer<typeof textSettingOverridesSchema>;
export type TextFieldMetadataProvider = (scope:{
  workspace:string; suiteId:string; field:Readonly<FieldIdentity>;
}) => Promise<readonly MetadataV1[]> | readonly MetadataV1[];

export class TextMetadataError extends Error {}

export function resolveTextSettings(field:FieldIdentity, dom:TextFieldFacts, input:unknown, edits:unknown = {}) {
  const records = z.array(metadataV1Schema).max(2).safeParse(input);
  const overrides = textSettingOverridesSchema.safeParse(edits);
  if (!records.success || !overrides.success) throw new TextMetadataError("Check field metadata and edits. Only UTF-16 constraints and supported setting types are accepted.");
  if (new Set(records.data.map(record => record.source)).size !== records.data.length) {
    throw new TextMetadataError("Review duplicate metadata sources for this field.");
  }
  const excluded:ResolutionV1["excluded"] = [];
  const matched:Partial<Record<MetadataV1["source"],MetadataV1>> = {};
  for (const record of records.data) {
    const pin = record.field;
    const failure = pin.pageUrl !== field.pageUrl || pin.elementId !== field.elementId ||
      pin.fingerprint !== field.fingerprint || pin.kind !== field.kind ? "identity" :
      pin.revision !== field.revision ? "stale" : !record.confirmed ? "unconfirmed" : undefined;
    if (failure) excluded.push({source:record.source,reason:failure});
    else matched[record.source] = record;
  }
  const conflicts:ResolutionV1["conflicts"] = [];
  function choose<T>(key:z.infer<typeof setting>, override:T|null|undefined, current:T|undefined,
      reusable:T|undefined, observed:T|undefined, fallback?:T):{
        value:T|undefined; source:z.infer<typeof selectionSource>;
      } {
    const facts = [
      {source:"override" as const,value:override}, {source:"current" as const,value:current},
      {source:"reusable" as const,value:reusable}, {source:"dom" as const,value:observed},
    ];
    const first = facts.find(fact => fact.value !== undefined);
    if (first && facts.some(fact => fact.value !== undefined && fact.value !== first.value)) conflicts.push(key);
    return first ? {source:first.source,value:first.value ?? undefined} :
      {source:fallback === undefined ? "unknown" : "default",value:fallback};
  }

  const user = overrides.data;
  const current = matched.current?.facts, reusable = matched.reusable?.facts;
  const required = choose("required",user.required,current?.required,reusable?.required,dom.required);
  const min = choose("min",user.min,current?.min,reusable?.min,dom.min);
  const max = choose("max",user.max,current?.max,reusable?.max,dom.max);
  const pattern = choose("pattern",user.pattern,current?.pattern,reusable?.pattern,dom.pattern);
  const preferred = choose("preset",user.preset,current?.preferredPreset,reusable?.preferredPreset,undefined,"Standard" as z.infer<typeof preset>);
  if (min.value !== undefined && max.value !== undefined && min.value > max.value) {
    throw new TextMetadataError("Minimum exceeds maximum. Edit or clear one of the bounds.");
  }
  const resolution:ResolutionV1 = {
    version:1,unit:"utf16",
    selected:{required:required.source,min:min.source,max:max.source,pattern:pattern.source,preset:preferred.source},
    conflicts,excluded,
  };
  return {
    settings:{
      required:required.value,min:min.value,max:max.value,preset:preferred.value,
      pattern:pattern.value === undefined ? undefined :
        {source:pattern.value,support:/^[A-Za-z0-9]+$/.test(pattern.value) ? "literal-v1" as const : "review" as const},
    },
    resolution,
    overrides:user,
    matched,
  };
}
