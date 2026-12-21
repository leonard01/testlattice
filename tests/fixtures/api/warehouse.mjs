import {startWarehouse} from "../../../demo/warehouse.mjs";
import {mkdtemp,rm,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {authoriseFixture} from "../../../dist/api/transport.js";
import {createApiStore} from "../../../dist/api/store.js";

export async function preserve(name,data) {
  if (process.env.API_FIXTURE_EVIDENCE !== "true") return;
  await mkdir("qa-audit/warehouse",{recursive:true});
  await writeFile("qa-audit/warehouse/"+name+".json",JSON.stringify(data));
}

export async function warehouse(t) {
  const root = await mkdtemp(join(tmpdir(),"warehouse-"));
  const calls = [];
  const demo = await startWarehouse(0,c => calls.push(c));
  async function close() {
    await demo.close();
    await rm(root,{recursive:true,force:true});
  }
  t?.after(close);
  const access = authoriseFixture(demo.server,[],demo.operations,{profile:"controlled"});
  return {...demo,root,store:createApiStore(root),access,calls,close};
}
