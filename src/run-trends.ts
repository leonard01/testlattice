import type { RunReport } from "./domain.js";
import { websiteOrigin } from "./site-storage.js";

type HistoricalRun = {
  id: string;
  state: "running" | "finished" | "error";
  startedAt: string;
  baseURL?: string;
  report?: Pick<RunReport, "status" | "title">;
};

type TrendRun = {
  id: string;
  siteUrl: string;
  title: string;
  verdict: RunReport["status"];
  startedAt: string;
};

export function historySiteOf(baseURL?: string): string {
  if (baseURL) {
    try { return websiteOrigin(baseURL); }
    catch { /* Older runs may not have a usable application origin. */ }
  }
  return "__legacy__";
}

export function runTrends(jobs: Iterable<HistoricalRun>, query: URLSearchParams, now = new Date()) {
  const siteUrl = query.get("siteUrl") || "__all__";
  const days = query.get("days") ?? "7";
  const timeZone = query.get("timeZone") ?? "UTC";
  if (siteUrl.length > 2048 || !["7", "30"].includes(days) || timeZone.length > 80) return;

  let calendar: Intl.DateTimeFormat;
  try {
    calendar = new Intl.DateTimeFormat("sv-SE", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  const through = query.get("through") || calendar.format(now);
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(through)) return;
  const end = new Date(through + "T00:00:00Z");
  if (!Number.isFinite(end.valueOf()) || end.toISOString().slice(0, 10) !== through) return;

  // Advance civil dates in UTC so local daylight saving changes cannot skip a bucket.
  const date = new Date(end);
  date.setUTCDate(date.getUTCDate() - Number(days) + 1);
  const buckets = new Map<string, { date: string; counts: Record<RunReport["status"], number>; runs: TrendRun[] }>();
  for (let index = 0; index < Number(days); index++) {
    const day = date.toISOString().slice(0, 10);
    buckets.set(day, { date: day, counts: { passed: 0, "assertion-failed": 0, "execution-error": 0 }, runs: [] });
    date.setUTCDate(date.getUTCDate() + 1);
  }

  const sites = new Set<string>();
  let first: string | undefined;
  let last: string | undefined;
  for (const job of jobs) {
    if (job.state === "running") continue;
    const verdict = job.state === "error" ? "execution-error" : job.report?.status;
    if (!verdict) continue;
    const origin = historySiteOf(job.baseURL);
    sites.add(origin);
    if (siteUrl !== "__all__" && origin !== siteUrl) continue;
    const day = calendar.format(new Date(job.startedAt));
    if (!first || day < first) first = day;
    if (!last || day > last) last = day;
    const bucket = buckets.get(day);
    if (!bucket) continue;
    bucket.counts[verdict]++;
    bucket.runs.push({ id: job.id, title: job.report?.title || "Test run", siteUrl: origin, verdict, startedAt: job.startedAt });
  }
  for (const bucket of buckets.values()) {
    bucket.runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id));
  }
  return {
    through, timeZone: calendar.resolvedOptions().timeZone, sites: [...sites].sort(),
    available: first && last ? { first, last } : null,
    days: [...buckets.values()],
  };
}
