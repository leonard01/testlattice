import { readFileSync } from "node:fs";
import { inventoryCases,discover } from "./qa-run-batch.mjs";
import { checkoutPin,requireApproval } from "./qa-readiness.mjs";

// Applied by Playwright itself, including direct CLI launches. Listing cases
// does not run globalSetup, start tests or recursively enter this check.
export default async function guard(config) {
  const args=process.argv.slice(2);
  const selectors=[];
  for (let i=0;i<args.length;i++) {
    const arg=args[i];
    if (["--test-list","--grep","-g","--grep-invert","--test-list-invert"].includes(arg)) selectors.push(arg,args[++i]);
    else if (/^--(test-list|grep)(-invert)?=/.test(arg) || !arg.startsWith("-") && /\.spec\.ts(?::\d+)?\$?$/.test(arg)) selectors.push(arg);
  }
  const all=inventoryCases(discover([]));
  const selected=selectors.length ? inventoryCases(discover(selectors)) : all;
  if (!selected.length || !all.length) throw Error("Cannot verify regression selection");
  const file=process.env.QA_BATCH_PLAN;
  const plan=file && JSON.parse(readFileSync(file,"utf8"));
  if (plan) {
    const ids=new Set(plan.selected.map(c=>c.id));
    if (ids.size!==selected.length || selected.some(c=>!ids.has(c.id))) throw Error("Attempt selection changed before launch");
  }
  if (selected.length < all.length && plan?.scope!=="release") return;
  if (!plan || plan.scope!=="release" || plan.profile!==process.env.TEST_PROFILE ||
      config.workers!==({performance:4,standard:2,ci:2,"low-spec":1})[plan.profile])
    throw Error("Full regression blocked. Use the approved release batch (#350).");
  requireApproval(checkoutPin(all,plan.profile));
}
