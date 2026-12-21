import {z} from "zod";

export const sensitiveKey = (key:string) =>
  /authorization|cookie|password|passwd|passphrase|apikey|secret|token|privatekey|credential|sessionid/i.test(key.replace(/[^a-z0-9]/gi,""));
// Match whole response keys. Ordinary code, key, period and status fields
// require explicit schema context before they are treated as confidential.
export const confidentialResponseKey = (name:string) =>
  /^(?:(?:totp|hotp|otp)(?:code)?|onetime(?:password|passcode|(?:authentication|auth)?code)|(?:recovery|backup)codes?)$/i
    .test(name.replace(/[^a-z0-9]/gi,""));
export const safeLabel = z.string().max(2048).refine(s =>
  !/[\x00-\x1f]|\b(?:basic|bearer)\s+\S+|https?:\/\/[^/\s]*@|-----BEGIN .*PRIVATE KEY-----/i.test(s));
const scalar = z.union([safeLabel,z.number().finite(),z.boolean(),z.null()]);
const limit = z.number().int().nonnegative().safe();
const base = z.object({
  type:z.enum(["object","array","integer","number","string","boolean","null"]).optional(),
  nullable:z.boolean().optional(), format:safeLabel.optional(),
  enum:z.array(scalar).max(1000).optional(), required:z.array(safeLabel).optional(),
  multipleOf:z.number().positive().finite().optional(),
  minimum:z.number().finite().optional(), maximum:z.number().finite().optional(),
  exclusiveMinimum:z.boolean().optional(), exclusiveMaximum:z.boolean().optional(),
  minLength:limit.optional(), maxLength:limit.optional(), pattern:safeLabel.refine(pattern => pattern.length <= 256).optional(),
  minItems:limit.optional(), maxItems:limit.optional(), additionalProperties:z.boolean().optional(),
  unsupported:z.array(safeLabel).optional(),
}).strict();
export type Shape = z.infer<typeof base> & {properties?:Record<string,Shape>; items?:Shape};
export const shape:z.ZodType<Shape> = z.lazy(() => base.extend({
  properties:z.record(safeLabel,shape).optional(), items:shape.optional(),
}).strict());
export const statusSelector = z.string().regex(/^(?:[1-5]\d\d|[1-5]XX|default)$/);
export const operation = z.object({
  key:safeLabel, method:safeLabel, path:safeLabel, operationId:safeLabel.optional(),
  supported:z.boolean(), selected:z.boolean(),
  // Missing on older snapshots. Only newly imported contracts carry scoped review evidence.
  review:z.object({version:z.literal(1),access:z.enum(["none","optional","required"]),
    securitySource:z.enum(["document","operation"]).optional(),
    omissions:z.array(z.object({path:z.array(safeLabel.nullable()),type:safeLabel,required:z.boolean(),
      source:safeLabel.optional(),location:z.enum(["path","query","header"]).optional()}).strict()).optional(),
    privateResponse:z.array(safeLabel).optional(),
    protectedInput:z.boolean(),inputIssues:z.array(safeLabel),resourceFields:z.array(safeLabel)}).strict().optional(),
  parameters:z.array(z.object({
    in:z.enum(["path","query","header"]), name:safeLabel, required:z.boolean(), schema:shape,
  }).strict()),
  body:z.object({required:z.boolean(),schema:shape}).strict().optional(),
  responses:z.record(statusSelector,z.object({schema:shape.optional(),limitation:safeLabel.optional(),
    media:z.array(safeLabel).optional(),
    format:z.object({name:safeLabel,options:z.array(z.object({value:safeLabel,type:safeLabel}).strict()),
      fallback:safeLabel.optional()}).strict().optional(),
    condition:z.object({name:safeLabel,in:z.enum(["query","header"]),absent:safeLabel,
      present:safeLabel.optional()}).strict().optional()}).strict()),
}).strict();
export type Operation = z.infer<typeof operation>;
export const catalogue = z.object({
  version:safeLabel, title:safeLabel, bases:z.array(safeLabel),
  operations:z.array(operation).max(1000), warnings:z.array(safeLabel).max(1000),
}).strict();
export type Catalogue = z.infer<typeof catalogue>;
