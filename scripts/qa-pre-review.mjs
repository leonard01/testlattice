// Initial read-only QA audit. Findings are review candidates, not proof of test defects.
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve("tests");
const out = resolve(process.argv[2] || "qa-audit");
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a,b)=>a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (/\.(?:ts|mjs|js)$/.test(entry.name)) files.push(path);
  }
}
walk(root);
const findings = [];
const inventory = [];
for (const path of files) {
  const file = relative(process.cwd(), path).replaceAll("\\", "/");
  const source = ts.createSourceFile(path, readFileSync(path,"utf8"), ts.ScriptTarget.Latest, true);
  const counts = {};
  function flag(node, kind) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    findings.push({file,line,kind,expression:node.getText(source).replace(/\s+/g," ").slice(0,200)});
    counts[kind] = (counts[kind] || 0) + 1;
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(source).replace(/\s+/g,"");
      if (/\.(?:post|put|patch|delete)$/.test(call) && /request/i.test(call)) flag(node,"possible-api-mutation");
      if (/\.(?:route|fulfill|abort)$/.test(call)) flag(node,"possible-interception");
      if (/\.(?:waitForTimeout)$/.test(call) || /^(?:setTimeout|sleep)$/.test(call)) flag(node,"explicit-wait");
      if (/\.setTimeout$/.test(call)) flag(node,"timeout-override");
      if (/\.waitForResponse$/.test(call)) flag(node,"response-observation");
      if (/\.selectOption$/.test(call)) flag(node,"selection-review");
      if (/\.toBeTruthy$/.test(call) || /\.toBeOK$/.test(call) || /\.toBeOk$/.test(call)) flag(node,"generic-assertion-review");
      if (call === "test.skip" || call === "test.fixme" || call === "test.only") flag(node,"execution-modifier");
    }
    if (ts.isCatchClause(node) && node.block.statements.length === 0) flag(node,"empty-catch");
    ts.forEachChild(node,visit);
  }
  visit(source);
  inventory.push({file,lines:source.getLineAndCharacterOfPosition(source.end).line+1,kind:file.endsWith(".spec.ts")?"browser-spec":file.startsWith("tests/unit/")?"unit-or-contract":"helper-or-other",counts});
}
mkdirSync(out,{recursive:true});
const totals={};
for(const {kind} of findings) totals[kind]=(totals[kind]||0)+1;
writeFileSync(join(out,"static-review.json"),JSON.stringify({schemaVersion:1,limitations:["Syntax heuristics only; API aliases, indirect calls and semantic oracle weaknesses need manual/helper inspection.","A response observation or mock is not automatically a defect.","File inventory is not an executed test inventory."],inventory,totals,findings},null,2)+"\n");
console.log(JSON.stringify({files:inventory.length,findings:findings.length,totals},null,2));
