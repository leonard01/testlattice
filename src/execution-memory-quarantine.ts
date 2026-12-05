import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,rename,unlink,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import {websiteOrigin} from "./site-storage.js";
import {executionStepFingerprint,type ExecutionApproval} from "./execution-approval.js";

const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const schema=z.object({schemaVersion:z.literal(1),siteOrigin:z.string(),
 roots:z.array(z.object({runId:z.string().uuid(),stepFingerprint:fingerprint,quarantinedAt:z.string().datetime()}).strict()).max(2048)}).strict();
type Ledger=z.infer<typeof schema>;
const directory=(workspace:string)=>join(workspace,"execution-memory-quarantine");
const pathFor=(workspace:string,origin:string)=>join(directory(workspace),createHash("sha256").update(origin).digest("hex")+".json");
/** Missing means empty; malformed or inaccessible means unsafe to use memory. */
async function readLedger(workspace:string,origin:string):Promise<Ledger>{
 try{
  const raw=await readFile(pathFor(workspace,origin),"utf8");
  if(raw.length>1000000)throw new Error("Quarantine ledger exceeds size limit");
  const ledger=schema.parse(JSON.parse(raw));
  if(ledger.siteOrigin!==origin)throw new Error("Quarantine origin mismatch");
  return ledger;
 }catch(error){
  if((error as NodeJS.ErrnoException).code==="ENOENT")return {schemaVersion:1,siteOrigin:origin,roots:[]};
  throw error;
 }
}
export async function readExecutionQuarantine(workspace:string,siteURL:string):Promise<ReadonlySet<string>>{
 const ledger=await readLedger(workspace,websiteOrigin(siteURL));
 return new Set(ledger.roots.map(root=>root.stepFingerprint));
}
export function isExecutionQuarantined(roots:ReadonlySet<string>,approval?:ExecutionApproval):boolean{
 return !!approval&&(roots.has(approval.stepFingerprint)||approval.precedingStepFingerprints.some(step=>roots.has(step)));
}
/** Atomic origin-scoped tombstone; all subsequent retrieval applies the same rule.
 * The caller serializes writes and validates the completed run and passed step. */
export async function quarantineExecutionStep(workspace:string,siteURL:string,runId:string,stepId:string):Promise<void>{
 const origin=websiteOrigin(siteURL),ledger=await readLedger(workspace,origin);
 const stepFingerprint=executionStepFingerprint(runId,stepId);
 if(ledger.roots.some(root=>root.stepFingerprint===stepFingerprint))return;
 if(ledger.roots.length>=2048)throw new Error("Quarantine ledger full; review memory before continuing");
 const updated=schema.parse({...ledger,roots:[...ledger.roots,{runId,stepFingerprint,quarantinedAt:new Date().toISOString()}]});
 const target=pathFor(workspace,origin),temporary=target+"."+randomUUID()+".tmp";
 await mkdir(directory(workspace),{recursive:true});
 try{await writeFile(temporary,JSON.stringify(updated)+"\n",{mode:0o600});await rename(temporary,target);}
 finally{await unlink(temporary).catch(()=>{});}
}
