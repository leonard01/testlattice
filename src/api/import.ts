import {createHash, randomUUID} from "node:crypto";
import {Worker} from "node:worker_threads";
import {documentLimit, type SpecificationReader} from "./transport.js";
import type {ApiWorkspace, SpecificationRevision} from "./contracts.js";
import type {Catalogue} from "./spec-model.js";
import type {createApiStore} from "./store.js";

type Source = {kind:"file"; name:string; bytes:Uint8Array} |
  {kind:"url"; url:string; read:SpecificationReader};
type Parsed = {catalogue:Catalogue; dialect:SpecificationRevision["dialect"]};

function parse(text:string,json:boolean):Promise<Parsed> {
  return new Promise((resolve,reject) => {
    const worker = new Worker(new URL("./spec-worker.js",import.meta.url),{
      workerData:{text,json}, resourceLimits:{maxOldGenerationSizeMb:96,stackSizeMb:4},
    });
    const timer = setTimeout(() => {
      reject(new Error("Specification parsing exceeded three seconds. Reduce the document."));
      void worker.terminate();
    },3000);
    worker.once("error",() => reject(new Error("Specification parser failed. Check size and nesting.")));
    worker.once("exit",() => {
      clearTimeout(timer);
      reject(new Error("Specification parser exited without a result."));
    });
    worker.once("message",(result:Parsed | {error:string}) => {
      clearTimeout(timer);
      if ("error" in result) reject(new Error(result.error));
      else resolve(result);
    });
  });
}

export function selectEndpoints(catalogue:Catalogue, selected:string[]) {
  const keys = new Set(selected);
  if ([...keys].some(key => !catalogue.operations.some(op => op.key === key && op.supported)))
    throw new Error("Select only documented GET and POST operations.");
  for (const op of catalogue.operations) op.selected = keys.has(op.key);
}

export async function importSpecification(store:ReturnType<typeof createApiStore>, source:Source,
  options:{existing?:{id:string;revision:number}; baseUrl?:string; selected?:string[]} = {}) {
  const {existing,baseUrl,selected} = structuredClone(options);
  const location = source.kind === "file"
    ? {kind:source.kind,name:source.name} : {kind:source.kind,url:source.url};
  const input = source.kind === "file" ? source.bytes : await source.read(source.url);
  if (!(input instanceof Uint8Array) || !input.byteLength || input.byteLength > documentLimit)
    throw new Error("Choose a nonempty specification up to 1 MiB.");
  const bytes = Buffer.from(input);
  let text;
  try { text = new TextDecoder("utf8",{fatal:true}).decode(bytes); }
  catch { throw new Error("Choose a UTF-8 specification."); }
  const parsed = await parse(text,/\.json$/i.test(location.kind === "file" ? location.name : location.url));
  if (selected) selectEndpoints(parsed.catalogue,selected);
  const previous = existing ? await store.open(existing.id,existing.revision) : undefined;
  const workspace:ApiWorkspace = previous?.workspace ?? {
    id:randomUUID(), name:parsed.catalogue.title, baseUrl:parsed.catalogue.bases[0] ?? "https://unconfigured.invalid",
    specifications:[], configurations:[], requests:[], suites:[],
  };
  if (baseUrl !== undefined) workspace.baseUrl = baseUrl;
  const revision = (workspace.specifications.at(-1)?.revision ?? 0)+1;
  workspace.specifications.push({...parsed, id:randomUUID(),revision,source:location,
    digest:createHash("sha256").update(bytes).digest("hex")});
  return store.save(workspace,previous?.revision ?? 0,bytes);
}
