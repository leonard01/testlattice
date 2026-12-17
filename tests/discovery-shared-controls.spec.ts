import {openDiscoverySuite} from "./open-discovery-suite.js";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverySharedControlsFixture } from "../src/demo/discovery-shared-controls-fixture.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test("reviewed shared controls bind only eligible scanned pages and retain independent target identity", async ({ page, browser, request }) => {
  test.setTimeout(80_000);
  let replaceDetailsTarget = false;
  const fixture = createServer((req, res) => {
    const markup = discoverySharedControlsFixture(req.url ?? "");
    if (!markup) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(replaceDetailsTarget && req.url === "/shared-controls/details"
      ? markup.replace('<div class="header-actions">', '<div><button type="button" id="wrong-target">Unrelated</button></div><div class="header-actions">')
      : markup);
  });
  const origin = await listen(fixture);
  const url = (leaf: string) => origin + "/shared-controls/" + leaf;
  const leaves = ["start", "catalog", "details", "ambiguous"];
  const root = await mkdtemp(join(tmpdir(), "shared-control-bindings-"));
  const create = () => createReviewServer(root, browser, async () => { throw Error("Unexpected AI call"); });
  let review = await create();
  let home = await listen(review);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const responseFor = (path: string, data: object) => request.post(home + "/api/" + path, { data });
  async function post(path: string, data: object) {
    const result = await responseFor(path, data);
    expect(result.ok(), path + ": " + await result.text()).toBe(true);
    return result.json();
  }
  try {
    const group = await post("discovery-url-groups/save", {
      expectedRevision: 0, name: "Shared fixture pages", pages: leaves.map(leaf => ({ label: leaf, url: url(leaf) })),
    });
    const groupId = group.groups[0].id;
    let source;
    for (const leaf of leaves) {
      const { report } = await post("discovery-url-groups/scan", { groupId, url: url(leaf) });
      if (leaf !== "start") continue;
      const selected = report.elements.filter((item: { description?: { text: string } }) =>
        ["Show shared help", "Group home"].includes(item.description?.text ?? "")).map((item: { id: string; description: { text: string } }) =>
        ({ id: item.id, name: item.description.text }));
      source = await post("discovery-elements/save", { url: url(leaf), scanId: report.scanId, expectedRevision: 0, selected });
    }
    const pending = await post("discovery-url-groups/proposeShared", { groupId, url: url("start") });
    expect(pending.proposals.map(({ url, name }: { url: string; name: string }) => [url, name])).toEqual([
      [url("catalog"), "Show shared help"], [url("catalog"), "Group home"],
      [url("details"), "Show shared help"], [url("ambiguous"), "Group home"],
    ]);
    const candidate = pending.proposals[0];
    const selected = [{ url: candidate.url, sourceId: candidate.sourceId, observedId: candidate.observedId, expectedRevision: candidate.expectedRevision }];
    const attempted = await responseFor("discovery-url-groups/saveShared", {
      groupId, url: url("start"), expectedRevision: pending.revision, sourceRevision: pending.sourceRevision - 1, confirmed: true, selected,
    });
    expect(attempted.status()).toBe(409);
    expect((await post("discovery-elements/recall", { url: url("catalog") })).elements).toHaveLength(0);

    await page.goto(home);
    await button("Discovery").click();
    await openDiscoverySuite(page, groupId);
    await button("Review start · " + url("start")).click();
    await button("Review shared controls · Experimental").click();
    const share = page.getByRole("dialog", { name: "Proposed shared controls · Experimental" });
    await expect(share.getByRole("checkbox", { name: "Bind Show shared help on " + url("catalog") })).not.toBeChecked();
    await expect(share.getByRole("checkbox", { name: "Bind Show shared help on " + url("ambiguous") })).toHaveCount(0);
    await expect(share.getByRole("checkbox", { name: "Bind Group home on " + url("details") })).toHaveCount(0);
    for (const leaf of ["catalog", "details"])
      await share.getByRole("checkbox", { name: "Bind Show shared help on " + url(leaf) }).check();
    await share.getByRole("button", { name: "Save selected bindings" }).click();
    await expect(share.getByText(url("details") + " · 1 binding saved", { exact: true })).toBeVisible();
    await share.getByRole("button", { name: "Close shared review" }).click();
    await button("Review catalog · " + url("catalog")).click();
    await page.locator("#inventory-saved").click();
    const savedControls = page.locator("#element-saved-rows").getByRole("row");
    await expect(savedControls).toHaveCount(1);
    await expect(savedControls).toContainText(["Show shared help"]);
    await expect(savedControls).toContainText(["Reviewed shared binding from " + url("start")]);

    await close(review);
    review = await create();
    home = await listen(review);
    const snapshots: { url: string; id: string; expectedRevision: number; expectedElementRevision: number }[] = [];
    for (const leaf of ["catalog", "details"]) {
      const saved = await post("discovery-elements/recall", { url: url(leaf) });
      expect(saved.elements).toHaveLength(1);
      const control = saved.elements[0];
      const original = source.elements.find((item: { name: string }) => item.name === "Show shared help");
      expect(control).toMatchObject({ name: original.name, sharedFrom: { groupId, sourceUrl: url("start"), elementId: original.id, sourceRevision: source.revision } });
      expect(control.id).not.toBe(original.id);
      expect(control.locator.selector).not.toBe(original.locator.selector);
      expect(control.identityFingerprint).not.toBe(original.identityFingerprint);
      const flow = await post("manual-discovery-flows/save", { url: url(leaf), name: "Shared help " + leaf, expectedRevision: 0, steps: [
        { id: randomUUID(), elementId: control.id, action: "click" },
        { id: randomUUID(), action: "find-text", value: "Shared help opened on " + leaf },
      ] });
      const selection = { url: url(leaf), id: flow.flows[0].id, expectedRevision: flow.revision, expectedElementRevision: saved.revision };
      snapshots.push(selection);
      const checked = await post("manual-discovery-flows/verify", selection);
      expect(checked.steps.map(({ status }: { status: string }) => status)).toEqual(["passed", "passed"]);
    }
    replaceDetailsTarget = true;
    const replaced = await post("manual-discovery-flows/verify", snapshots[1]);
    expect(replaced.steps[0]).toMatchObject({ status: "failed" });
    expect(replaced.steps[1]).toMatchObject({ status: "not-executed" });
  } finally {
    await close(review);
    await close(fixture);
    await rm(root, { recursive: true, force: true });
  }
});

test("shared test IDs require live, unique, actionable same-origin bindings throughout review",async ({browser,request})=>{
  const root = await mkdtemp(join(tmpdir(),"shared-scope-"));
  const app = await createReviewServer(root,browser), base = await listen(app);
  const site = createServer((req,res)=>{
    const leaf = req.url!.slice(1);
    const help = '<button id="'+leaf+'" type="button" data-testid="help">Help</button>';
    const invalid:Record<string,string> = {
      duplicate:help+help, hidden:help.replace("<button","<button hidden"),
      disabled:help.replace("<button","<button disabled"), missing:"",
      sensitive:'<form data-private>'+help+'</form>', type:'<a data-testid="help" href="/home">Help</a>',
      region:'<footer>'+help+'</footer>', label:help.replace(">Help",">Buy")
    };
    res.setHeader("Content-Type","text/html");
    res.end("<header>"+(invalid[leaf]??help)+"</header>");
  });
  try {
    const origin = await listen(site), source = origin+"/start", target = origin+"/other";
    const urls = [source,target,origin.replace("127.0.0.1","localhost")+"/other",
      ...["hidden","disabled","duplicate","missing","sensitive","type","region","label"].map(p=>origin+"/"+p)];
    const post = async (path:string,data:object,status=200)=>{
      const r = await request.post(base+"/api/"+path,{data});
      expect(r.status(),path).toBe(status);
      return r.json();
    };
    const g = "discovery-url-groups/";
    const {savedGroupId:groupId} = await post(g+"save",{expectedRevision:0,newSuiteName:"Shared",name:"Shared",pages:urls.map(url=>({url}))});
    // Scan negatives first so no older scan is mistaken for a live binding.
    for (const url of urls.slice(2)) {
      const {report} = await post(g+"scan",{groupId,url});
      expect(report.requestedPageMatched).toBe(true);
    }
    const {report} = await post(g+"scan",{groupId,url:source});
    await post("discovery-elements/save",{url:source,scanId:report.scanId,expectedRevision:0,selected:[{id:report.elements[0].id,name:"Help"}]});
    await post(g+"scan",{groupId,url:target});
    const proposal = await post(g+"proposeShared",{groupId,url:source});
    expect(proposal.proposals.map((p:{url:string})=>p.url)).toEqual([target]);
    const {sourceId,observedId,expectedRevision} = proposal.proposals[0];
    const body = {groupId,url:source,expectedRevision:proposal.revision,sourceRevision:proposal.sourceRevision,
      selected:[{url:target,sourceId,observedId,expectedRevision}],confirmed:true};
    const suites = await (await request.get(base+"/api/test-suites")).json();
    const detach = {suiteId:groupId,action:"detach",expectedRevision:suites.revision,expectedGroupRevision:proposal.revision,url:target};
    const {confirmation} = await post("test-suites/lifecycle",detach);
    await post("test-suites/lifecycle",{...detach,confirmation});
    await post(g+"saveShared",body,409);
    expect((await post("discovery-elements/recall",{url:target})).elements).toEqual([]);
    expect((await post(g+"proposeShared",{groupId,url:source})).proposals).toEqual([]);
  } finally {
    await Promise.all([close(app),close(site)]);
    await rm(root,{recursive:true,force:true});
  }
});
