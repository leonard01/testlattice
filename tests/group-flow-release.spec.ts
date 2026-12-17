import {openDiscoverySuite} from "./open-discovery-suite.js";
import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing TCP address");
  return "http://127.0.0.1:" + address.port;
}
async function close(server: Server) {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

test("group flow verifies a page-scoped component, preserves revisions and transfers offline", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "testlattice-group-release-"));
  let redirect = false,
    missing = false;
  let stall = false,
    redirectCheckout = false,
    placeholderHref = "#";
  const effects: string[] = [];
  const app = createServer((req, res) => {
    if (req.url?.startsWith("/event/")) {
      effects.push(req.url);
      res.writeHead(204).end();
      return;
    }
    res.setHeader("Content-Type", "text/html");
    if (req.url === "/checkout" && redirectCheckout) {
      res.writeHead(302, { Location: "/signin" }).end();
      return;
    }
    if (req.url === "/basket")
      res.end(
        '<a id="placeholder" href="' + placeholderHref + '" onclick="event.preventDefault();document.getElementById(&quot;status&quot;).textContent=&quot;Local status ready&quot;">Placeholder</a>' +
        '<a id="fragment" href="#section">Fragment</a><section id="section"></section><p id="status">Waiting</p>' +
        '<a id="external" href="https://example.invalid/">External</a>' +
        '<a id="new-tab" href="/checkout" target="_blank">New tab</a>' +
        '<a id="checkout" href="/checkout" onclick="sessionStorage.setItem(\'basket\',\'present\')">Checkout</a><button id="dynamic" onclick="' +
          (stall ? "return;" : "") +
          "location.assign('" +
          (redirect ? "/signin" : "/checkout") +
          "')\">Continue shopping</button>",
      );
    else
      res.end(
        "<h1>Checkout</h1>" +
          (missing
            ? ""
            : "<button id=\"continue\" onclick=\"fetch('/event/'+location.pathname.slice(1)+'/'+sessionStorage.getItem('basket'))\">Continue</button>"),
      );
  });
  const appUrl = await listen(app),
    basket = appUrl + "/basket",
    checkout = appUrl + "/checkout";
  let review = await createReviewServer(join(root, "first"), browser),
    url = await listen(review);
  const post = async (route: string, body: object) => {
    const r = await request.post(url + "/api/" + route, { data: body });
    expect(r.ok(), route + " " + (await r.text())).toBe(true);
    return r.json();
  };
  try {
    await post("discovery-url-groups/save", {
      expectedRevision: 0,
      name: "Storefront",
      pages: [{ url: basket }, { url: checkout }],
    });
    for (const address of [basket, checkout]) {
      const scan = await post("discovery-elements/scan", { url: address });
      await post("discovery-elements/save", {
        url: address,
        scanId: scan.scanId,
        expectedRevision: 0,
        confirmNew: true,
        selected: scan.elements.map((e: { id: string; description?: { text: string }; name: string }) => ({
          id: e.id,
          name: e.description?.text ?? e.name,
        })),
      });
    }
    await page.goto(url);
    await page.getByRole("button", { name:"Discovery", exact:true }).click();
    await page.getByRole("button",{ name:"Flows",exact:true }).click();
    await page.getByRole("button", { name: "Saved suite flows" }).click();
    const ordinary = await page.context().newPage();
    await ordinary.goto(url);
    const button = (name: string) => ordinary.getByRole("button",{name,exact:true});
    await button("Discovery").click();
    await openDiscoverySuite(ordinary, (await ordinary.locator("#workspace-suite option").filter({hasText:"Storefront"}).getAttribute("value"))!);
    await button("Review " + basket).click();
    await button("Flows").click();
    await ordinary.getByLabel("Flow page URL",{exact:true}).fill(basket);
    await button("Create/Edit Flows").click();
    await button("New Flow").click();
    await ordinary.locator("#manual-flow-name").fill("Explicit continuation");
    await button("Add step").click();
    const clicks = ordinary.locator("[data-composer]").getByLabel("Suggested click",{exact:true});
    await expect(clicks.locator("option")).toHaveCount(4);
    const picker = ordinary.locator("[data-composer]").getByLabel("Step 1 element", {exact:true});
    for (const name of ["Placeholder", "Fragment"])
      await expect(picker.locator("option").filter({hasText:new RegExp("^" + name + " \\(Link\\)$")})).toBeEnabled();
    for (const name of ["External", "New tab"]) {
      const option = ordinary.locator("[data-composer]").getByLabel("Step 1 element", {exact:true}).locator("option").filter({hasText:new RegExp("^" + name + " ")});
      await expect(option).toBeDisabled();
      await expect(option).toContainText(/cannot be verified|reviewed same-origin/);
    }
    await ordinary.locator("[data-composer]").screenshot({path:test.info().outputPath("click-eligibility.png")});
    const original = await clicks.locator("option").allTextContents();
    expect(original.map(label=>label.split(" · ")[0])).toEqual(["Placeholder","Fragment","Checkout","Continue shopping"]);
    const checkoutChoice = clicks.locator("option").filter({hasText:"Checkout"});
    await clicks.selectOption((await checkoutChoice.getAttribute("value"))!);
    await button("Accept step").click();
    await button("Add step").click();
    await expect(clicks).toBeHidden();
    await ordinary.getByRole("button",{name:/^Stay on/}).click();
    await expect(clicks).toBeVisible();
    await expect(clicks.locator("option")).toHaveText(original);
    await ordinary.locator("[data-composer]").getByRole("button",{name:"Cancel"}).click();
    await expect(ordinary.getByRole("button",{name:"Scan /checkout and continue"})).toBeVisible();
    await ordinary.getByText("Choose another page",{exact:true}).click();
    await button("/checkout · /checkout").click();
    await expect(clicks.locator("option")).toHaveText(["Continue · Button"]);
    await button("Accept step").click();
    await expect(ordinary.getByLabel("Step 2 element",{exact:true}).locator("option:checked")).toHaveText(/Continue/);
    const [savedJourney] = await Promise.all([
      ordinary.waitForResponse(response => response.url().endsWith("/api/discovery-two-page/saveDraft")),
      button("Save flow").click()
    ]);
    expect(savedJourney.ok(),await savedJourney.text()).toBe(true);
    await ordinary.close();
    const gf = (s: string) => page.locator("#gf-" + s);
    const chooseStep = async (address: string, target: string) => {
      await gf("step-editor").locator("summary").click();
      await gf("page").selectOption(address);
      await gf("element").selectOption({ label: target });
      await gf("add-step").click();
    };
    const save = async () => {
      await gf("save").click();
      await expect(gf("status")).toContainText("Flow saved.");
    };
    await gf("name").fill("Same-document links");
    await gf("step-editor").locator("summary").click();
    await gf("page").selectOption(basket);
    await gf("suggested-target").selectOption({label:"Placeholder · link"});
    await gf("accept").click();
    await chooseStep(basket, "Fragment");
    await gf("step-editor").locator("summary").click();
    await gf("element").selectOption({label:"Visible page text"});
    await gf("value").fill("Local status ready");
    await gf("add-step").click();
    await save();
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/components/verify")), gf("verify").click()]);
    await expect(gf("status")).toHaveText("Verification passed");
    const sameDocumentScope = {groupId:await gf("group").inputValue(),suiteId:null};
    const sameDocumentCatalog = await post("components/list",sameDocumentScope);
    const sameDocument = await post("components/draft", {
      ...sameDocumentScope, id:await gf("flow").inputValue(), expectedRevision:sameDocumentCatalog.revision,
    });
    const approvedSameDocument = await post("saved-flow-tests/approve", {
      draftId:sameDocument.draftId, testName:"Approved same-document links",
      approvedStepIds:sameDocument.definition.steps.map((step:{id:string})=>step.id),
    });
    const sameDocumentRun = await post("run",{id:approvedSameDocument.id,baseURL:basket});
    await expect.poll(async () => (await request.get(url+"/api/runs/"+sameDocumentRun.id).then(r=>r.json())).report?.status).toBe("passed");
    placeholderHref = "#changed";
    const changedClick = await post("components/verify",{
      ...sameDocumentScope, id:await gf("flow").inputValue(), expectedRevision:sameDocumentCatalog.revision,
    });
    expect(changedClick.steps.map((step:{status:string})=>step.status)).toEqual(["failed","not-executed","not-executed"]);
    const changedRun = await post("run",{id:approvedSameDocument.id,baseURL:basket});
    const readChangedRun = () => request.get(url+"/api/runs/"+changedRun.id).then(r=>r.json());
    await expect.poll(async () => (await readChangedRun()).state).toBe("finished");
    expect((await readChangedRun()).report.steps.map((step:{status:string})=>step.status)).toEqual([
      "execution-error","skipped","skipped",
    ]);
    placeholderHref = "#";
    await gf("flow").selectOption("");
    await gf("name").fill("Checkout action");
    await chooseStep(checkout, "Continue");
    await save();
    const sourceId = await gf("flow").inputValue();
    await gf("flow").selectOption("");
    await gf("name").fill("Shop");
    await gf("step-editor").locator("summary").click();
    await gf("page").selectOption(basket);
    await expect(gf("suggested-target").locator("option")).toHaveCount(4);
    for (const name of ["External", "New tab"])
      await expect(gf("element").locator("option").filter({hasText:new RegExp("^" + name + " ")})).toBeDisabled();
    const savedOrder = await gf("suggested-target").locator("option").allTextContents();
    expect(savedOrder.map(label=>label.split(" · ")[0])).toEqual(["Placeholder","Fragment","Checkout","Continue shopping"]);
    await gf("dismiss").click();
    await expect(gf("steps").locator(":scope > li")).toHaveCount(0);
    await gf("cancel-step").click();
    await gf("step-editor").locator("summary").click();
    await gf("suggested-target").selectOption({label:"Checkout · link · "+checkout});
    await gf("accept").click();
    await expect(gf("steps").locator(":scope > li")).toHaveCount(1);
    const continueOn = gf("steps").getByRole("button",{name:/Continue on/});
    await expect(continueOn).toBeVisible();
    await gf("step-editor").locator("summary").click();
    await expect(gf("suggestion")).toBeHidden();
    await gf("steps").getByRole("button",{name:/Stay on/}).click();
    await expect(gf("suggestion")).toBeVisible();
    await expect(gf("suggested-target").locator("option")).toHaveText(savedOrder);
    await gf("cancel-step").click();
    await continueOn.click();
    await expect(gf("page")).toHaveValue(checkout);
    await expect(gf("suggested-target").locator("option")).toHaveText(["Continue · button"]);
    await gf("cancel-step").click();
    await expect(gf("steps").locator(":scope > li")).toHaveCount(1);
    await gf("add-flow").click();
    await gf("source").selectOption(sourceId);
    const editors = gf("steps").locator(":scope > li > details");
    for (const editor of await editors.all()) {
      if (await editor.getAttribute("open") === null) await editor.locator(":scope > summary").click();
    }
    await expect(gf("steps").locator(":scope > li > details[open]")).toHaveCount(2);
    await gf("step-editor").locator("summary").click();
    await expect(editors.locator("xpath=self::*[@open]")).toHaveCount(2);
    await gf("cancel-step").click();
    await expect(editors).toHaveCount(2);
    await save();
    const shopId = await gf("flow").inputValue();
    await Promise.all([page.waitForResponse(r => r.url().endsWith("/components/verify")), gf("verify").click()]);
    await expect(gf("status")).toHaveText("Verification passed");
    expect(effects).toContain("/event/checkout/present");
    await expect(gf("results")).toContainText("Opened " + checkout);
    const groupId = await gf("group").inputValue(),
      scope = { groupId, suiteId: null };
    let catalog = await post("components/list", scope);
    const selection = { ...scope, id: shopId, expectedRevision: catalog.revision };
    const draft = await post("components/draft", selection);
    const approved = await post("saved-flow-tests/approve", {
      draftId: draft.draftId,
      testName: "Approved shopping test",
      approvedStepIds: draft.definition.steps.map((s: { id: string }) => s.id),
    });
    expect(approved.id).toMatch(/^reviewed-/);

    const launched = await post("run", { id: approved.id, baseURL: basket });
    const run = () => request.get(url + "/api/runs/" + launched.id).then((response) => response.json());
    await expect.poll(async () => (await run()).state, { timeout: 15000 }).toBe("finished");
    const replay = await run();
    expect(replay.report.status).toBe("passed");
    expect(replay.report.steps[1].componentPath.join(" ")).toContain("Checkout action");
    expect(effects.filter((event) => event === "/event/checkout/present")).toHaveLength(2);
    await gf("flow").selectOption(sourceId);
    await gf("name").fill("Checkout action revised");
    await gf("save").click();
    await expect(page.getByRole("dialog", { name: "Save shared flow" })).toBeVisible();
    await gf("impact").getByLabel("Update selected flows").check();
    await gf("dependents").getByRole("checkbox").check();
    await gf("confirm").click();
    await expect(gf("status")).toContainText("Flow saved.");
    catalog = await post("components/list", scope);
    const shop = catalog.flows.find((f: { id: string }) => f.id === shopId);
    expect(shop.head).toBe(2);
    expect(shop.versions[0].nodes[1].revision).toBe(1);
    expect(shop.versions[1].nodes[1].revision).toBe(2);
    const dynamic = catalog.catalogues[0].elements.find(
      (e: { name: string }) => e.name === "Continue shopping",
    );
    const wrong = await post("components/change", {
      ...scope,
      expectedRevision: catalog.revision,
      name: "Wrong destination",
      mode: "save",
      nodes: [
        {
          kind: "step",
          url: basket,
          step: { id: crypto.randomUUID(), action: "click", elementId: dynamic.id },
        },
        shop.versions[1].nodes[1],
      ],
    });
    redirect = true;
    const count = effects.length;
    const failed = await post("components/verify", {
      ...scope,
      expectedRevision: wrong.revision,
      id: wrong.id,
    });
    expect(failed.status).toBe("failed");
    expect(failed.steps[0].transition.expectedUrl).toBe(checkout);
    expect(failed.steps[0].transition.attemptedUrl ?? failed.steps[0].transition.actualUrl).toBe(
      appUrl + "/signin",
    );
    expect(failed.steps[1].pageUrl).toBe(checkout);
    expect(failed.steps[1].status).toBe("not-executed");
    expect(effects).toHaveLength(count);
    redirect = false;
    stall = true;
    const stayed = await post("components/verify", {
      ...scope,
      expectedRevision: wrong.revision,
      id: wrong.id,
    });
    expect(stayed.steps[0].transition.actualUrl).toBe(basket);
    expect(stayed.steps[1].status).toBe("not-executed");
    stall = false;
    const terminal = await post("components/change", {
      ...scope,
      expectedRevision: wrong.revision,
      name: "Confirm checkout arrival",
      mode: "save",
      arrivalUrl: checkout,
      nodes: [shop.versions[0].nodes[0]],
    });
    const arrival = await post("components/verify", {
      ...scope,
      expectedRevision: terminal.revision,
      id: terminal.id,
    });
    expect(arrival.steps).toHaveLength(1);
    expect(arrival.steps[0].transition.actualUrl).toBe(checkout);
    redirectCheckout = true;
    const blocked = await post("run", { id: approved.id, baseURL: basket });
    const readBlocked = () => request.get(url + "/api/runs/" + blocked.id).then((response) => response.json());
    await expect.poll(async () => (await readBlocked()).state, { timeout: 15000 }).toBe("finished");
    const rejected = await readBlocked();
    expect(rejected.report.steps[0].transition.attemptedUrl).toBe(appUrl + "/signin");
    expect(rejected.report.steps[1].status).toBe("skipped");
    expect(effects).toHaveLength(count);
    redirectCheckout = false;
    missing = true;
    const absent = await post("components/verify", {
      ...scope,
      expectedRevision: terminal.revision,
      id: shopId,
    });
    expect(absent.steps[0].status).toBe("passed");
    expect(absent.steps[1].status).toBe("failed");
    await close(app);
    const bundle = await post("transfer/export", {});
    expect(JSON.stringify(bundle)).not.toContain('"signature"');
    await close(review);
    review = await createReviewServer(join(root, "second"), browser);
    url = await listen(review);
    const manifest = await post("transfer/preview", bundle);
    expect(manifest.every((r: { state: string }) => r.state === "new")).toBe(true);
    await page.goto(url);
    await page.getByRole("button", { name: "Test Management", exact: true }).click();
    await page.locator("#transfer-panel summary").click();
    // setInputFiles can target a disabled fieldset while the transfer panel is still loading.
    await expect(page.locator("#transfer-selection option").first()).toHaveText("Entire workspace");
    await expect(page.locator("#transfer-file")).toBeEnabled();
    await page
      .locator("#transfer-file")
      .setInputFiles({
        name: "offline.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(bundle)),
      });
    await expect(page.locator("#transfer-preview")).toContainText("components");
    await page.locator("#transfer-import").click();
    await expect(page.locator("#transfer-status")).toContainText("Imported " + manifest.length + " records.");
    expect((await post("transfer/import", bundle)).added).toBe(0);
    await close(review);
    review = await createReviewServer(join(root, "second"), browser);
    url = await listen(review);
    expect((await post("components/list", scope)).flows.find((f: { id: string }) => f.id === shopId).head).toBe(
      2,
    );
    const imported = await post("transfer/review", { id: approved.id });
    expect(imported.flowSource.steps[1].componentPath.join(" ")).toContain("Checkout action · rev 1");
  } finally {
    await close(app);
    await close(review);
    await rm(root, { recursive: true, force: true });
  }
});
