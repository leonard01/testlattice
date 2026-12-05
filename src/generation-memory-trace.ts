import {createHash,randomUUID} from "node:crypto";
import {mkdir,rename,unlink,writeFile,readFile} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import {executionApprovalSchema} from "./execution-approval.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const sourceSchema=z.object({recordFingerprint:fingerprint,approval:executionApprovalSchema.optional()}).strict();
export type MemoryTraceSource=z.infer<typeof sourceSchema>;
export const memoryTraceSource=(identity:string,approval?:MemoryTraceSource["approval"]):MemoryTraceSource=>({recordFingerprint:hash(identity),...(approval?{approval}:{})});
const entrySchema=z.object({kind:z.enum(["prerequisite","control","guided-discovery","execution-transition"]),hintFingerprint:fingerprint,sources:z.array(sourceSchema).max(256)}).strict();
export type MemoryTraceEntry=z.infer<typeof entrySchema>;
export function memoryTraceEntry(kind:MemoryTraceEntry["kind"],hint:string,sources:MemoryTraceSource[]):MemoryTraceEntry{
 return entrySchema.parse({kind,hintFingerprint:hash(hint.slice(0,kind==="control"||kind==="prerequisite"?350:500)),sources});
}
const traceSchema=z.object({schemaVersion:z.literal(1),operationId:z.string().uuid(),siteFingerprint:fingerprint,
 createdAt:z.string().datetime(),memoryEnabled:z.boolean(),entries:z.array(entrySchema).max(12)}).strict();
export type GenerationMemoryTrace=z.infer<typeof traceSchema>;
export function makeGenerationMemoryTrace(operationId:string,baseURL:string,memoryEnabled:boolean,entries:MemoryTraceEntry[]):GenerationMemoryTrace{
 return traceSchema.parse({schemaVersion:1,operationId,siteFingerprint:hash(new URL(baseURL).origin),createdAt:new Date().toISOString(),memoryEnabled,entries:memoryEnabled?entries:[]});
}
const folder=(workspace:string)=>join(workspace,"generation-memory-traces");
const path=(workspace:string,id:string)=>join(folder(workspace),z.string().uuid().parse(id)+".json");
/** Local diagnostic record: no instructions, raw names, URLs, values, or model output. */
export async function saveGenerationMemoryTrace(workspace:string,trace:GenerationMemoryTrace){
 const safe=traceSchema.parse(trace),target=path(workspace,safe.operationId),temporary=target+"."+randomUUID()+".tmp";
 await mkdir(folder(workspace),{recursive:true});
 try{await writeFile(temporary,JSON.stringify(safe)+"\n",{mode:0o600});await rename(temporary,target);}
 finally{await unlink(temporary).catch(()=>{});}
}
export async function readGenerationMemoryTrace(workspace:string,id:string):Promise<GenerationMemoryTrace|null>{
 try{
  const raw=await readFile(path(workspace,id),"utf8");
  if(raw.length>2000000)throw Error("Trace exceeds size limit");
  const trace=traceSchema.parse(JSON.parse(raw));
  if(trace.operationId!==id)throw Error("Trace identity mismatch");
  return trace;
 }catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
}
