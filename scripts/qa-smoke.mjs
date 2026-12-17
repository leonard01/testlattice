import { spawnSync } from "node:child_process";
import { scopes, discover, inventoryCases } from "./qa-run-batch.mjs";
const inventory=inventoryCases(discover(scopes.core));
if (inventory.length!==6 || inventory.some(c=>c.expectedStatus!=="passed"))
  throw Error("Core smoke must select exactly six mandatory cases");
const run=spawnSync(process.execPath,["scripts/run-regression.mjs",...scopes.core],{stdio:"inherit"});
process.exitCode=run.status ?? 1;
