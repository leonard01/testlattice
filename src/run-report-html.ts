import type { RunReport, StepResult } from "./domain.js";

export const runReportContentPolicy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

type FailureDetails = {
  index: number;
  expected?: string;
  observed?: string;
  scope?: string;
  exactMatches?: { count: number; partial: boolean };
  diagnostic?: string;
};

const verdictLabels: Record<StepResult["status"], string> = {
  passed: "Passed",
  "assertion-failed": "Assertion failed",
  "execution-error": "Execution error",
  cancelled: "Cancelled",
  skipped: "Not executed",
};

function verdict(status?: StepResult["status"]) {
  return status && Object.hasOwn(verdictLabels, status) ? verdictLabels[status] : "Outcome unavailable";
}

function html(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function duration(ms?: number) {
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? (ms / 1000).toFixed(3) + " s" : "Unavailable";
}

function field(label: string, value: string) {
  return "<div><dt>" + html(label) + "</dt><dd>" + html(value || '"" (empty string)') + "</dd></div>";
}

export function renderRunReportHtml(report: RunReport, runId: string, startedAt: string, {
  title, stepNames = [], failure, includeIterationValues = false, includeIterationNames = false,
}: { title?: string; stepNames?: (string | undefined)[]; failure?: FailureDetails;
  includeIterationValues?: boolean; includeIterationNames?: boolean } = {}): string {
  const safeTitle = html(title || "Test run");
  const start = [report.startedAt, startedAt].find(date => typeof date === "string" && Number.isFinite(Date.parse(date)));
  const details = failure ? ([
    failure.expected !== undefined && field("Expected", failure.expected),
    failure.scope !== undefined && field("Search scope", failure.scope),
    failure.exactMatches && field("Observed", `${failure.exactMatches.count} exact ${failure.exactMatches.count === 1 ? "match" : "matches"} recorded${failure.exactMatches.partial ? " (partial capture)" : ""}`),
    !failure.exactMatches && (failure.observed !== undefined || failure.expected !== undefined) &&
      field("Observed", failure.observed ?? "No shareable observed value"),
    failure.diagnostic !== undefined && field("Diagnostic", failure.diagnostic),
  ].filter(Boolean).join("")) : "";
  const rows = report.steps.map((step, index) => {
    const name = stepNames[index];
    return '<tr><th scope="row">Step ' + (index + 1) + (name ? " · " + html(name) : "") + "</th><td>" +
      verdict(report.cancelled && step?.status==="execution-error" ? "cancelled" : step?.status) + "</td><td>" + (step?.status === "skipped" ? "—" : duration(step?.durationMs)) + "</td></tr>";
  }).join("");
  const group = report.iterationGroup;
  const exact = (value: string | undefined) => value === undefined ? "Unavailable" : JSON.stringify(value);
  const iterations = group && `<section aria-labelledby="iterations">
    <h2 id="iterations">Dataset iterations</h2>
    <p>1 test · ${group.rows.length} selected · ${group.rows.filter(row => row.attemptId).length} attempts · ${html(group.completion)}</p>
    <p>Dataset v${group.datasetRevision} · Seed ${html(group.seed)}</p>
    ${group.rows.map((row,index) => {
      const assertion = row.steps.find(step => step.id === row.assertionId);
      return `<details><summary>Row ${index+1} · ${html(row.verdict.replaceAll("-"," "))} · ${duration(row.durationMs)}</summary>
        ${row.reason ? "<p>"+html(row.reason)+"</p>" : ""}
        ${row.fill ? `<dl>${field("Input",row.fill.method+" · "+row.fill.difference)}
          ${includeIterationValues ? field("Requested",exact(row.fill.requested))+field("Observed",exact(row.fill.observed)) : ""}
          ${row.fill.validity ? field("Native validity",JSON.stringify(row.fill.validity)) : ""}</dl>` : ""}
        ${assertion ? `<dl>${field("Application assertion",verdict(assertion.status))}
          ${includeIterationValues ? field("Expected rendered text",exact(assertion.expected))+field("Observed rendered text",exact(assertion.observed)) : ""}</dl>` : ""}
        <ol>${row.steps.map((step,index) => `<li>${includeIterationNames ? html(step.description) : "Step "+(index+1)} · ${verdict(step.status)}</li>`).join("")}</ol>
      </details>`;
    }).join("")}</section>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${runReportContentPolicy}">
  <title>${safeTitle} · Run report</title>
  <style>
    :root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}
    body{max-width:920px;margin:0 auto;padding:clamp(14px,4vw,32px);overflow-wrap:anywhere}
    header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 20px}
    h1,h2{margin:0}h1{font-size:1.5rem}h2{font-size:1.15rem}
    .metadata{display:flex;flex-wrap:wrap;gap:10px 24px;margin:14px 0 24px}
    dl,dd{margin:0}dt{font-weight:600}
    .failure{border-inline-start:4px solid #b42339;padding:12px;margin:0 0 20px;background:light-dark(#fff3f5,#412732)}
    .failure dl{display:grid;gap:6px;margin-top:6px}
    table{width:100%;border-collapse:collapse;text-align:left;margin-top:8px}
    th,td{border-bottom:1px solid light-dark(#d5dfeb,#425971);padding:8px;vertical-align:top}
    td:last-child{white-space:nowrap}
    @media(max-width:480px){th,td{padding:6px}}
  </style>
</head>
<body>
  <main>
    <header><h1>${safeTitle}</h1><strong>${verdict(report.cancelled ? "cancelled" : report.status)}</strong></header>
    <dl class="metadata">${field("Run ID", runId)}${field("Started (UTC)", start ? new Date(start).toISOString() : "Unavailable")}${field("Duration", duration(report.durationMs))}</dl>
    ${failure && details ? '<section class="failure"><h2>' + (failure.index >= 0 ? "First failure · Step " + (failure.index + 1) : "Run diagnostic") + "</h2><dl>" + details + "</dl></section>" : ""}
    ${iterations || `<section aria-labelledby="execution-steps">
      <h2 id="execution-steps">Execution steps</h2>
      ${rows ? '<table aria-labelledby="execution-steps"><thead><tr><th scope="col">Step</th><th scope="col">Outcome</th><th scope="col">Duration</th></tr></thead><tbody>' + rows + "</tbody></table>" : "<p>No steps recorded.</p>"}
    </section>`}
  </main>
</body>
</html>
`;
}
