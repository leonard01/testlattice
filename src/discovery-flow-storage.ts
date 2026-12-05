import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { discoveryAccountSchema, discoveryFlowDraftSchema } from "./discovery-flow.js";
import { discoveryCredentialRecordExists } from "./discovery-credential-vault.js";
import { manualFlowAccountDependents } from "./manual-flow-account-dependencies.js";

export const discoveryScopeSchema = discoveryAccountSchema.pick({origin:true,environmentId:true}).strict();
const scopeSchema = discoveryScopeSchema;
const workspaceSchema = scopeSchema.extend({
  schemaVersion:z.literal(1),
  version:z.number().int().nonnegative().safe(),
  accounts:z.array(discoveryAccountSchema).max(100),
  flows:z.array(discoveryFlowDraftSchema).max(100),
  retiredAccountIds: z.array(z.string().uuid()).max(5000).optional(),
  retiredFlowIds: z.array(z.string().uuid()).max(5000).optional(),
}).strict().superRefine((value,ctx)=>{
  for (const [kind,records] of [["accounts",value.accounts],["flows",value.flows]] as const) {
    if (new Set(records.map(x=>x.id)).size!==records.length ||
        new Set(records.map(x=>x.name.toLowerCase())).size!==records.length)
      ctx.addIssue({code:z.ZodIssueCode.custom,path:[kind],message:"Duplicate identity or name"});
    if (records.some(x=>x.origin!==value.origin||x.environmentId!==value.environmentId))
      ctx.addIssue({code:z.ZodIssueCode.custom,path:[kind],message:"Scope mismatch"});
  }
  const accounts=new Set(value.accounts.map(a=>a.id));
  if(value.flows.some(f=>f.defaultAccountId&&!accounts.has(f.defaultAccountId)))
    ctx.addIssue({code:z.ZodIssueCode.custom,path:["flows"],message:"Default account is missing"});
});
const writeSchema = z.object({expectedVersion:z.number().int().nonnegative().safe(),workspace:workspaceSchema}).strict();
export type DiscoveryScope=z.infer<typeof scopeSchema>;
type Scope=DiscoveryScope;
export type DiscoveryFlowWorkspace=z.infer<typeof workspaceSchema>;
const maxBytes=1024*1024;
export class DiscoveryFlowStorageError extends Error {
  constructor(public readonly status:400|404|409|500,message:string){super(message);}
}
function fileFor(root:string,scope:Scope){
  return join(resolve(root),"discovery-flows",createHash("sha256").update(JSON.stringify([scope.origin,scope.environmentId])).digest("hex")+".json");
}
function empty(scope:Scope):DiscoveryFlowWorkspace{
  return {...scope,schemaVersion:1,version:0,accounts:[],flows:[]};
}
async function read(root:string,scope:Scope):Promise<DiscoveryFlowWorkspace>{
  const file=fileFor(root,scope);
  try{
    const info=await stat(file);
    if(!info.isFile()||info.size>maxBytes)throw Error("Invalid size");
    const data=workspaceSchema.parse(JSON.parse(await readFile(file,"utf8")));
    if(data.origin!==scope.origin||data.environmentId!==scope.environmentId)throw Error("Scope mismatch");
    return data;
  }catch(error){
    if((error as NodeJS.ErrnoException)?.code==="ENOENT")return empty(scope);
    throw new DiscoveryFlowStorageError(500,"Saved discovery flow workspace is invalid or unavailable; not overwritten");
  }
}
export async function readDiscoveryFlowWorkspace(root:string,input:unknown){
  const parsed=scopeSchema.safeParse(input);
  if(!parsed.success)throw new DiscoveryFlowStorageError(400,"Invalid application or environment");
  return read(root,parsed.data);
}
// Single review-server process. Reject overlapping writes rather than silently losing edits.
// A future multi-process deployment needs an inter-process transaction/lock.
const busy=new Set<string>();
export async function withDiscoveryWorkspace<T>(root: string, scope: Scope, operation: (current: DiscoveryFlowWorkspace) => Promise<T>): Promise<T> {
  const file = fileFor(root, scope);
  if (busy.has(file)) throw new DiscoveryFlowStorageError(409, "Another discovery operation is in progress");
  busy.add(file);
  try { return await operation(await read(root, scope)); }
  finally { busy.delete(file); }
}

export async function saveDiscoveryFlowWorkspace(root:string,input:unknown){
  const parsed=writeSchema.safeParse(input);
  if(!parsed.success)throw new DiscoveryFlowStorageError(400,"Invalid discovery flow workspace; check names, scope and account references");
  const {workspace:proposed,expectedVersion}=parsed.data;
  const scope={origin:proposed.origin,environmentId:proposed.environmentId};
  return withDiscoveryWorkspace(root, scope, async current => {
    if(current.version!==expectedVersion||proposed.version!==expectedVersion)
      throw new DiscoveryFlowStorageError(409,"Discovery workspace changed; reload before saving");
    return updateWorkspace(root, current, proposed);
  });
}

export async function assertDiscoveryAccountUnused(root: string, current: DiscoveryFlowWorkspace, accountId: string) {
  const names = current.flows.filter(flow => flow.defaultAccountId === accountId).map(flow => flow.name);
  names.push(...await manualFlowAccountDependents(root, current.origin, current.environmentId, accountId).catch(() => {
    throw new DiscoveryFlowStorageError(500, "Manual flow dependencies could not be read; the account was left in place");
  }));
  if (names.length) throw new DiscoveryFlowStorageError(409, "Account is used by: " + [...new Set(names)].join(", "));
}

/** Called only while withDiscoveryWorkspace owns the matching scope. */
export async function updateWorkspace(root: string, current: DiscoveryFlowWorkspace, proposed: DiscoveryFlowWorkspace) {
    const scope = { origin: current.origin, environmentId: current.environmentId };
    const file = fileFor(root, scope);
    const oldFlows=new Map(current.flows.map(f=>[f.id,f]));
    const oldAccounts=new Map(current.accounts.map(a=>[a.id,a]));
    const retiredAccountIds = new Set(current.retiredAccountIds);
    const retiredFlowIds = new Set(current.retiredFlowIds);
    const accounts=proposed.accounts.map(a=>{
      if (retiredAccountIds.has(a.id)) throw new DiscoveryFlowStorageError(409, "Removed account IDs cannot be reused");
      const old=oldAccounts.get(a.id);
      if(a.credentialRevision!==(old?.credentialRevision??1))
        throw new DiscoveryFlowStorageError(409,"Credential revision cannot be changed by draft editing");
      if (a.profileRevision !== old?.profileRevision)
        throw new DiscoveryFlowStorageError(409, "Account profile changed; reload before saving");
      if (old && (a.name !== old.name || a.role !== old.role))
        return { ...a, profileRevision: (old.profileRevision ?? 1) + 1 };
      return a;
    });
    const flows=proposed.flows.map(f=>{
      if (retiredFlowIds.has(f.id)) throw new DiscoveryFlowStorageError(409, "Removed flow IDs cannot be reused");
      const old=oldFlows.get(f.id);
      if(f.revision!==(old?.revision??1))
        throw new DiscoveryFlowStorageError(409,"Flow revision changed; reload before saving");
      return old&&JSON.stringify(old)!==JSON.stringify(f)?{...f,revision:f.revision+1}:f;
    });
    for (const account of current.accounts) {
      if (accounts.some(a => a.id === account.id)) continue;
      await assertDiscoveryAccountUnused(root, { ...current, flows }, account.id);
      if (await discoveryCredentialRecordExists(root, account))
        throw new DiscoveryFlowStorageError(409, "Remove the stored credentials before removing this account");
      retiredAccountIds.add(account.id);
    }
    for (const flow of current.flows) {
      if (!flows.some(f => f.id === flow.id)) retiredFlowIds.add(flow.id);
    }
    if (retiredAccountIds.size > 5000 || retiredFlowIds.size > 5000)
      throw new DiscoveryFlowStorageError(409, "Discovery workspace identity limit reached");
    const next=workspaceSchema.parse({
      ...scope, schemaVersion: 1, version: current.version+1, accounts, flows,
      ...(retiredAccountIds.size ? { retiredAccountIds: [...retiredAccountIds] } : {}),
      ...(retiredFlowIds.size ? { retiredFlowIds: [...retiredFlowIds] } : {}),
    });
    const bytes=JSON.stringify(next,null,2)+"\n";
    if(Buffer.byteLength(bytes)>maxBytes)throw new DiscoveryFlowStorageError(400,"Discovery workspace exceeds storage limit");
    await mkdir(join(resolve(root),"discovery-flows"),{recursive:true,mode:0o700});
    const temp=file+"."+randomUUID()+".tmp";
    try {
      await writeFile(temp,bytes,{mode:0o600,flag:"wx"});
      await rename(temp,file);
      return next;
    } finally {
      await rm(temp,{force:true}).catch(()=>{});
    }
}

export async function listDiscoveryEnvironments(root: string, origin: string) {
  const directory = join(resolve(root), "discovery-flows");
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const ids: string[] = [];
  for (const file of files.filter(item => item.isFile() && /^[a-f0-9]{64}\.json$/.test(item.name))) {
    const path = join(directory, file.name);
    if ((await stat(path)).size > maxBytes) continue;
    const workspace = workspaceSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (workspace.success && workspace.data.origin === origin && fileFor(root, workspace.data) === path)
      ids.push(workspace.data.environmentId);
  }
  return ids.sort();
}
