import { createHash } from "node:crypto";
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const root = resolve("tests");
const output = resolve(process.argv[2] || "qa-audit");
const inventory = [];
const findings = [];
const fingerprints = new Map();

function* testSources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* testSources(path);
    else if (/\.(?:[cm]?[jt]s|tsx|jsx)$/.test(entry.name)) yield path;
  }
}

function stringValue(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : "";
}

function numericValue(node) {
  if (!node) return undefined;
  if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll("_", ""));
  if (ts.isParenthesizedExpression(node)) return numericValue(node.expression);
  if (ts.isBinaryExpression(node)) {
    const left = numericValue(node.left);
    const right = numericValue(node.right);
    if (left === undefined || right === undefined) return undefined;
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right;
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right;
  }
}

function callName(node) {
  return node.expression.getText().replace(/\s+/g, "").replace(/\?\./g, ".");
}

function apiPath(value) {
  return /\/(?:api|graphql)(?:\/|\b)/i.test(value);
}

function literalRoute(node) {
  if (!node) return false;
  if (ts.isStringLiteralLike(node)) return apiPath(node.text);
  if (ts.isTemplateExpression(node)) {
    return [node.head, ...node.templateSpans.map(span => span.literal)].some(part => apiPath(part.text));
  }
  if (ts.isBinaryExpression(node)) return literalRoute(node.left) || literalRoute(node.right);
  return false;
}

function contains(node, predicate) {
  return !!node && (predicate(node) || Boolean(ts.forEachChild(node, child => contains(child, predicate) || undefined)));
}

for (const path of testSources(root)) {
  const file = relative(process.cwd(), path).replaceAll("\\", "/");
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const lineOf = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const kind = file.startsWith("tests/unit/") && /\.test\.[cm]?[jt]s$/.test(file) ? "unit-or-contract"
    : /\.spec\.[cm]?[jt]s$/.test(file) ? "browser-spec" : "helper-or-other";
  const item = { file, kind, lines: source.getLineAndCharacterOfPosition(source.end).line + 1, declarations: 0, counts: {} };
  inventory.push(item);

  function flag(node, rule, detail, context) {
    findings.push({ file, line: lineOf(node), rule, ...(context && { scope: context.label }), ...(detail && { detail }) });
    item.counts[rule] = (item.counts[rule] ?? 0) + 1;
  }

  function inspectCall(node, context) {
    const name = callName(node);
    const method = name.split(".").at(-1);
    const [first, second] = node.arguments;
    const flagCall = (rule, detail) => flag(node, rule, detail ?? method, context);
    const request = /\b(?:req|request|api|apiContext|requestContext)\b/i.test(name);
    if ((request && /^(?:get|post|put|patch|delete|fetch|head)$/.test(method)) ||
        (literalRoute(first) && /^(?:fetch|get|post|put|patch|delete)$/.test(method))) {
      const mutation = /^(?:post|put|patch|delete)$/.test(method);
      flagCall(mutation ? "api-mutation" : "api-access");
      if (context?.type === "case") context.api = true;
    }
    if (/^(?:route|routeFromHAR|routeWebSocket|fulfill|abort|mockImplementation|mockReturnValue|mockResolvedValue)$/.test(method) ||
        /^(?:vi|jest|mock)\.(?:mock|fn|spyOn|method|module)$/.test(name)) {
      flagCall("mock-or-intercept");
      if (context?.type === "case") context.intercept = true;
    }
    if (/^(?:waitForTimeout|sleep|delay|setTimeout)$/.test(method) && (method !== "setTimeout" || name === "setTimeout")) {
      flagCall("fixed-wait", String(numericValue(method === "setTimeout" ? second : first) ?? "nonliteral duration"));
    }
    if (/^(?:waitForResponse|waitForRequest|waitForLoadState|waitForSelector|waitFor|waitForURL)$/.test(method)) {
      flagCall("explicit-wait");
      if (context?.type === "case" && /^(?:waitForResponse|waitForRequest)$/.test(method)) context.api = true;
    }
    const timeout = method === "setTimeout" && name !== "setTimeout" ? numericValue(first)
      : node.arguments.flatMap(argument => ts.isObjectLiteralExpression(argument) ? [...argument.properties] : [])
        .filter(property => ts.isPropertyAssignment(property) && property.name.getText() === "timeout")
        .map(property => numericValue(property.initializer)).find(value => value > 30_000);
    if (timeout > 30_000) flagCall("timeout-over-30s", String(timeout));
    if (method === "setTimeout" && name !== "setTimeout" && timeout === undefined) flagCall("dynamic-timeout");

    if (/^(?:toBeTruthy|toBeFalsy|toBeDefined|toBeOK|toBeOk)$/.test(method) ||
        (method === "toBe" && /^(?:true|false)$/.test(first?.getText() ?? ""))) flagCall("generic-assertion");
    if (/^(?:locator|querySelector|querySelectorAll|selectOption)$/.test(method) &&
        /^#[\w-]+|\[\s*(?:id|data-(?:id|key|index|revision|fingerprint))\b/i.test(stringValue(first))) {
      flagCall("internal-id-selector");
    }
    if (/^test\.(?:skip|fixme|only|describe\.(?:skip|fixme|only))$/.test(name)) flagCall("execution-modifier", name);
    if (method === "catch" && first && (ts.isArrowFunction(first) || ts.isFunctionExpression(first)) &&
        (!contains(first.body, child => ts.isThrowStatement(child)) &&
          (!ts.isBlock(first.body) || first.body.statements.length === 0 ||
            first.body.statements.every(statement => ts.isReturnStatement(statement))))) {
      flagCall("possible-error-suppression");
    }
    if (context?.type === "case" &&
        (/^(?:toBeVisible|toBeHidden|toHaveText|toContainText|toHaveValue|toBeChecked|toHaveURL|toHaveCount|toBeEnabled|toBeDisabled|toHaveValues)$/.test(method) ||
          /^(?:evaluate|evaluateAll|textContent|inputValue|isChecked|getAttribute)$/.test(method))) {
      context.stateSignal = true;
    }
  }

  function visit(node, context) {
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      const [title, ...args] = node.arguments;
      const body = args.find(argument => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
      if (/^(?:test|it|t\.test)(?:\.(?:skip|fixme|only|fail))?$/.test(name) && body &&
          (ts.isStringLiteralLike(title) || ts.isTemplateExpression(title))) {
        const label = stringValue(title) || "<parameterised case>";
        const caseContext = { type: "case", label };
        item.declarations++;
        if (/\b(?:legacy|paused|deprecated)\b/i.test(label)) flag(node, "legacy-or-paused-review", label, caseContext);
        inspectCall(node, caseContext);
        visit(body, caseContext);
        if (kind === "browser-spec" && (caseContext.api || caseContext.intercept) && !caseContext.stateSignal) {
          flag(node, "independent-state-review", "API or interception signal without a direct browser-state signal in this declaration", caseContext);
        }
        if (label !== "<parameterised case>" && body.body.getWidth(source) >= 120) {
          const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, body.body.getText(source));
          const hash = createHash("sha256");
          for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
            hash.update(scanner.getTokenText()).update("\0");
          }
          const key = hash.digest("hex");
          const match = { file, line: lineOf(node), title: label };
          if (fingerprints.has(key)) {
            const start = fingerprints.get(key);
            flag(node, "same-body-review", `${start.file}:${start.line} ${start.title}`, caseContext);
          } else fingerprints.set(key, match);
        }
        return;
      }
      inspectCall(node, context);
    }

    if (ts.isCatchClause(node) && node.block.statements.every(statement => ts.isReturnStatement(statement))) {
      flag(node, "possible-error-suppression", "empty catch or fallback return", context);
    }
    if (ts.isFunctionDeclaration(node) && node.name && node.body && context?.type !== "case") {
      const helper = { type: "helper", label: node.name.text };
      const lines = lineOfEnd(node.body) - lineOf(node.body) + 1;
      if (lines >= 50) flag(node, "shared-helper-review", `${lines} lines in helper body`, helper);
      ts.forEachChild(node, child => visit(child, helper));
      return;
    }
    ts.forEachChild(node, child => visit(child, context));
  }

  function lineOfEnd(node) {
    return source.getLineAndCharacterOfPosition(node.end).line + 1;
  }

  visit(source);
}

const totals = {};
for (const { rule } of findings) totals[rule] = (totals[rule] ?? 0) + 1;
const coverageRegister = "tests/discovery-lifecycle-coverage.json";
const ledger = JSON.parse(readFileSync(coverageRegister, "utf8"));
const deferredCoverage = ["actions", "assertions", "textEntryVariants", "families", "boundaries"]
  .flatMap(group => ledger[group].filter(row => row.status === "paused").map(row => ({ group, entry: row })));
const report = {
  schemaVersion: 2,
  limitations: [
    "Review candidates based on TypeScript syntax. The audit cannot prove intent, oracle independence, actual overlap, or the necessity of a wait.",
    "Calls behind aliases and shared helpers can obscure state signals. Exact duplicate bodies rarely detect equivalent coverage with different authoring paths.",
    "Static declarations include loop templates and cannot replace Playwright's case inventory. The coverage register remains the authority for explicitly paused behavior.",
  ],
  coverageRegister, deferredCoverage, inventory, totals, findings,
};
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "static-review.json"), JSON.stringify(report, null, 2) + "\n", { flag:"wx" });
console.log(JSON.stringify({ files: inventory.length, findings: findings.length, totals, pausedCoverage: deferredCoverage.length }, null, 2));
