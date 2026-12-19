import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { replaceDiscoveryJSON } from "./discovery-local-json.js";
import { SAVED_NAME } from "./site-storage.js";
import { previousFiles } from "./standard-revisions.js";
import type { TestDefinition } from "./domain.js";

const point=z.number().finite().min(-1e7).max(1e7);
const layout=z.object({expanded:z.boolean(),positions:z.array(z.tuple([z.string().max(6200),
  z.object({x:point,y:point}).strict()])).max(205)}).strict();

function location(root:string,file:string) {
  if(!SAVED_NAME.test(file)) throw Error("Unknown revision.");
  return join(root,"layouts","standard",file);
}

export async function loadLayout(root:string,file:string) {
  for(const id of [file,...(await previousFiles(root,file)).keys()]) {
    try {return layout.parse(JSON.parse(await readFile(location(root,id),"utf8")));}
    catch(error) {if((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;}
  }
}

export async function saveLayout(root:string,file:string,data:unknown,definition:TestDefinition) {
  const parsed=layout.parse(data);
  const keys=new Set(["start","end","standard"]);
  for(const step of definition.steps) {
    const id="standard/"+encodeURIComponent(step.id);
    keys.add(id);
    keys.add(id+"/page");
  }
  if(parsed.positions.some(([key])=>!keys.delete(key))) throw Error("Save changes to the steps before saving this layout.");
  await replaceDiscoveryJSON(location(root,file),JSON.stringify(parsed),true);
}
