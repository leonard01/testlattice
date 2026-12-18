import { mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { SAVED_NAME } from "./site-storage.js";
import { parseTestDefinition } from "./schema.js";

// Each immutable child file ID points to exactly one superseded file.
// Legacy definition IDs can repeat (e.g. Save as new), so never join by title
// or definition.id. Only active heads live in the runnable file catalogue.
function directory(root:string,child:string) {
  if (!SAVED_NAME.test(child)) throw Error("Invalid revision.");
  return join(root,"revisions","standard",child);
}

export async function retainPrevious(root:string,child:string,parent:string,path:string) {
  if (!SAVED_NAME.test(parent) || child === parent) throw Error("Invalid revision.");
  const folder = directory(root,child);
  await mkdir(join(root,"revisions","standard"),{recursive:true});
  await mkdir(folder);
  await rename(path,join(folder,parent));
}

export async function previousFiles(root:string,head:string) {
  const previous = new Map<string,string>();
  let child = head;
  for (;;) {
    const folder = directory(root,child);
    const entries = await readdir(folder,{withFileTypes:true}).catch(error=>{
      if (error.code === "ENOENT") return [];
      throw error;
    });
    if (!entries.length) return previous;
    const [entry] = entries;
    if (entries.length !== 1 || !entry.isFile() || !SAVED_NAME.test(entry.name) ||
        previous.has(entry.name) || entry.name === head) throw Error("Check the revision history.");
    previous.set(entry.name,join(folder,entry.name));
    child = entry.name;
  }
}

export async function readPrevious(root:string,head:string,fileId:string) {
  const path = (await previousFiles(root,head)).get(fileId);
  if (!path) throw Error("Unknown historical revision.");
  return parseTestDefinition(JSON.parse(await readFile(path,"utf8")));
}
