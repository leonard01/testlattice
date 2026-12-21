import {createHash} from "node:crypto";
import {configuration, technique, type GenerationConfiguration} from "../contracts.js";
import type {createApiStore} from "../store.js";

export const generatorVersion = "1.0.0";
export const int32Version = "1.0.1";
export const scopedVersion = "1.0.3";
export const techniques = Object.freeze([...technique.options]);
export type Technique = typeof techniques[number];
export type Settings = Omit<GenerationConfiguration,"id">;

export function canonical(value:unknown) {
  return JSON.stringify(value,(_key,v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
}
export function digest(value:unknown) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function stableId(...parts:unknown[]) {
  const h = digest(parts);
  return [h.slice(0,8),h.slice(8,12),"8"+h.slice(13,16),"a"+h.slice(17,20),h.slice(20,32)].join("-");
}

export function configurationFor(input:Settings):GenerationConfiguration {
  if ("id" in input) throw new Error("A new configuration gets a new immutable identifier.");
  const result = configuration.safeParse({...input,id:stableId("draft")});
  if (!result.success) throw new Error("Invalid generation configuration. Set a limit of 1 to 5000 and valid strategies.");
  const {id:_,...settings} = result.data;
  if (settings.techniques !== "complete") {
    const selected = new Set(settings.techniques);
    if (selected.size !== settings.techniques.length) throw new Error("Select each technique only once.");
    settings.techniques.sort((a,b) => techniques.indexOf(a)-techniques.indexOf(b));
  }
  return {id:stableId("configuration",settings),...settings};
}

// A complete run has no hidden per-technique overrides.
export function selection(config:GenerationConfiguration) {
  const {techniques:chosen} = configuration.parse(config);
  if (chosen !== "complete" && new Set(chosen).size !== chosen.length) throw new Error("Duplicate technique.");
  return {individualDisabled:chosen === "complete",
    enabled:techniques.filter(k => chosen === "complete" || chosen.includes(k))};
}

export async function saveConfiguration(store:ReturnType<typeof createApiStore>,apiId:string,revision:number,input:Settings) {
  const config = configurationFor(input);
  const {workspace} = await store.open(apiId,revision);
  const existing = workspace.configurations.find(c => c.id === config.id);
  if (existing) {
    if (canonical(existing) !== canonical(config)) throw new Error("Saved configuration has changed.");
    return {config,revision};
  }
  workspace.configurations.push(config);
  const saved = await store.save(workspace,revision);
  return {config,revision:saved.revision};
}
