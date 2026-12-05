import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { discoveryAccountSchema, type DiscoveryAccount } from "./discovery-flow.js";

const version = z.string().uuid();
const credentialsSchema = z.object({
  username: z.string().min(1).max(2048),
  password: z.string().min(1).max(4096),
}).strict();
export type DiscoveryCredentials = z.infer<typeof credentialsSchema>;
export const discoveryCredentialVersionSchema = version;
export const discoveryCredentialsInputSchema = credentialsSchema;

/** Detect credentials copied into authored text or a path segment without
 * treating an incidental character in a label as a credential reference. */
export function containsDiscoveryCredential(value: string, credentials: DiscoveryCredentials) {
  let text = value;
  if (value.startsWith("/")) {
    try { text = decodeURIComponent(value); } catch { return true; }
  }
  const segments = text.startsWith("/") ? text.split("/") : [text];
  return Object.values(credentials).some(secret => segments.includes(secret) || text === secret || secret.length >= 8 && text.includes(secret));
}
const envelopeSchema = z.object({
  schemaVersion: z.literal(1),
  version,
  iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
  tag: z.string().regex(/^[A-Za-z0-9+/]{22}==$/),
  ciphertext: z.string().min(4).max(65536).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
type Envelope = z.infer<typeof envelopeSchema>;

export class DiscoveryCredentialVaultError extends Error {
  constructor(public readonly code: "unconfigured"|"invalid"|"conflict"|"unavailable", message:string) {
    super(message);
  }
}
const unavailable = () => new DiscoveryCredentialVaultError("unavailable", "Credential record unavailable or cannot be authenticated");
const busy = new Set<string>();
function accountIdentity(input:unknown): DiscoveryAccount {
  const result=discoveryAccountSchema.safeParse(input);
  if(!result.success)throw new DiscoveryCredentialVaultError("invalid","Invalid account metadata");
  return result.data;
}
function recordPath(root: string, account: DiscoveryAccount) {
  const identity = JSON.stringify([account.origin, account.environmentId, account.id]);
  return join(resolve(root), "discovery-credentials", createHash("sha256").update(identity).digest("hex") + ".json");
}

/** Account deletion must check for even unreadable records without accessing a key. */
export async function discoveryCredentialRecordExists(root: string, account: DiscoveryAccount) {
  try {
    await stat(recordPath(root, account));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw unavailable();
  }
}
function associatedData(a:DiscoveryAccount,v:string){
  return Buffer.from(JSON.stringify(["discovery-credentials-v1",a.origin,a.environmentId,a.id,v]),"utf8");
}
function requireVersion(input:unknown){
  if(!version.safeParse(input).success)throw new DiscoveryCredentialVaultError("invalid","Invalid credential version");
  return input as string;
}

/** Local encrypted credential records. The key MUST come from a separate trusted
 * source (e.g. process environment supplied by the OS or secret manager).
 * Never generate a fallback key, persist the key, or expose resolve() through HTTP.
 * Single-process writes only; caller must validate account existence and coordinate
 * deletion/rotation with metadata before integrating this service with the UI. */
export function createDiscoveryCredentialVault(root:string,keyMaterial=process.env.DISCOVERY_VAULT_KEY){
  if(typeof keyMaterial!=="string"||!/^[A-Za-z0-9+/]{43}=$/.test(keyMaterial))
    throw new DiscoveryCredentialVaultError("unconfigured","Configure a separate 32-byte base64 discovery vault key");
  const key=Buffer.from(keyMaterial,"base64");
  if(key.length!==32||key.toString("base64")!==keyMaterial)
    throw new DiscoveryCredentialVaultError("unconfigured","Invalid discovery vault key");
  const directory=join(resolve(root),"discovery-credentials");
  function file(a:DiscoveryAccount){
    return recordPath(root, a);
  }
  async function read(a:DiscoveryAccount):Promise<{version:string;credentials:DiscoveryCredentials}|null>{
    const path=file(a);
    let data:Envelope;
    try{
      const info=await stat(path);
      if(!info.isFile()||info.size>100000)throw Error();
      data=envelopeSchema.parse(JSON.parse(await readFile(path,"utf8")));
    }catch(error){
      if((error as NodeJS.ErrnoException)?.code==="ENOENT")return null;
      throw unavailable();
    }
    let clear:Buffer|undefined;
    try{
      const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(data.iv,"base64"));
      decipher.setAAD(associatedData(a,data.version));
      decipher.setAuthTag(Buffer.from(data.tag,"base64"));
      clear=Buffer.concat([decipher.update(Buffer.from(data.ciphertext,"base64")),decipher.final()]);
      return {version:data.version,credentials:credentialsSchema.parse(JSON.parse(clear.toString("utf8")))};
    }catch{throw unavailable();}
    finally{clear?.fill(0);}
  }
  async function mutate<T>(a:DiscoveryAccount,operation:(path:string)=>Promise<T>):Promise<T>{
    const path=file(a);
    if(busy.has(path))throw new DiscoveryCredentialVaultError("conflict","Another credential update is in progress");
    busy.add(path);
    try{return await operation(path);}
    finally{busy.delete(path);}
  }
  function match(actual:string|null,expected:unknown){
    if(expected!==null)requireVersion(expected);
    if(actual!==expected)throw new DiscoveryCredentialVaultError("conflict","Credentials changed; refresh account status");
  }
  return {
    /** Safe for metadata display; returns no actual credential fields. */
    async status(input:unknown){
      const record=await read(accountIdentity(input));
      return record?{configured:true as const,version:record.version}:{configured:false as const,version:null};
    },
    async save(input:unknown,secretInput:unknown,expectedVersion:string|null){
      const a=accountIdentity(input);
      const parsed=credentialsSchema.safeParse(secretInput);
      if(!parsed.success)throw new DiscoveryCredentialVaultError("invalid","Both credential fields are required");
      return mutate(a,async path=>{
        match((await read(a))?.version??null,expectedVersion);
        const v=randomUUID(),iv=randomBytes(12);
        const clear=Buffer.from(JSON.stringify(parsed.data),"utf8");
        let temporary:string|undefined;
        try{
          const cipher=createCipheriv("aes-256-gcm",key,iv);
          cipher.setAAD(associatedData(a,v));
          const ciphertext=Buffer.concat([cipher.update(clear),cipher.final()]);
          const envelope:Envelope={schemaVersion:1,version:v,iv:iv.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:ciphertext.toString("base64")};
          await mkdir(directory,{recursive:true,mode:0o700});
          temporary=path+"."+randomUUID()+".tmp";
          await writeFile(temporary,JSON.stringify(envelope)+"\n",{mode:0o600,flag:"wx"});
          await rename(temporary,path);
          return {configured:true as const,version:v};
        }catch{throw unavailable();}
        finally{clear.fill(0);if(temporary)await rm(temporary,{force:true}).catch(()=>{});}
      });
    },
    /** Local runner only. Pin the exact credential version approved for the run. */
    async resolve(input:unknown,expectedVersion:string):Promise<DiscoveryCredentials>{
      const a=accountIdentity(input);
      const v=requireVersion(expectedVersion),record=await read(a);
      if(!record)throw new DiscoveryCredentialVaultError("unavailable","Credentials are not configured");
      match(record.version,v);
      return record.credentials;
    },
    async remove(input:unknown,expectedVersion:string){
      const a=accountIdentity(input);
      const v=requireVersion(expectedVersion);
      return mutate(a,async path=>{
        match((await read(a))?.version??null,v);
        try{await rm(path);}catch{throw unavailable();}
        return {configured:false as const,version:null};
      });
    },
  };
}
