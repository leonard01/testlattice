import { expect, test, type Browser } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";
import { clickReviewedButtonPosition } from "../src/discovery-flow-run-policy.js";
import { savedButtonPosition } from "../src/discovery-button-position.js";
import { createReviewServer } from "../src/review-server.js";

const position = { groupId: "queue-items", groupTag: "ol", label: "Remove", position: 2, count: 3 } as const;

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected a loopback server address");
  return `http://127.0.0.1:${address.port}`;
}

test("reviewed-button-position", async ({ browser, page, request }) => {
  test.setTimeout(60_000);
  const root = await mkdtemp(join(tmpdir(), "discovery-position-"));
  const effects: { items: string[]; status: string }[] = [];
  const tracked = new Proxy(browser, { get(target, property) {
    if (property !== "newContext") return Reflect.get(target, property, target);
    return async (...args: Parameters<Browser["newContext"]>) => {
      const context = await target.newContext(...args);
      const close = context.close.bind(context);
      context.close = async options => {
        try {
          const live = context.pages()[0];
          if (live?.url().endsWith("/repeated-controls")) effects.push(await live.evaluate(() => ({
            items: Array.from(document.querySelectorAll<HTMLElement>("#queue-items li"), row => row.dataset.itemId!),
            status: document.querySelector("#queue-status")!.textContent!,
          })));
        } finally { await close(options); }
      };
      return context;
    };
  } });
  const fixture = createDiscoveryElementsFixture();
  const review = await createReviewServer(root, tracked, async () => { throw Error("Unexpected provider call"); });
  try {
    const app = await listen(fixture);
    const origin = await listen(review);
    const url = app + "/repeated-controls";
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const clickAndRead = async (name: string, endpoint: string) => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === `${origin}/api/${endpoint}`), button(name).click(),
      ]);
      if (!response.ok()) throw Error(`${endpoint}: ${await response.text()}`);
      return response.json();
    };

    await page.goto(origin);
    await button("Discovery").click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await label("Page URL").fill(url);
    await clickAndRead("Scan page", "discovery-elements/scan");
    const add = page.getByRole("region", { name: "Found elements" }).getByRole("row").filter({ hasText: "Add item" });
    await add.getByRole("button", { name: "Use suggested name" }).click();
    await add.getByRole("checkbox").check();
    await clickAndRead("Save selected elements", "discovery-elements/save");
    await button("Flows").click();
    await label("Flow page URL").fill(url);
    await clickAndRead("Create/Edit Flows", "manual-discovery-flows/recall");
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Review a repeated button");
    for (let step = 1; step <= 3; step++) {
      await button("Add step").click();
      await label(`Step ${step} element`).selectOption({ label: "Add item (Button)" });
      await label(`Step ${step} interaction`).selectOption("click");
    }

    await button("Rescan after all steps").click();
    await label("Rescan observation window").selectOption("3000");
    const [observationRequest, scan] = await Promise.all([
      page.waitForRequest(sent => sent.url() === origin + "/api/manual-discovery-flows/discover"),
      clickAndRead("Run and scan", "manual-discovery-flows/discover"),
    ]);
    expect(scan.status).toBe("observed");
    const { confirmed: _confirmed, windowMs: _windowMs, previewReviewId: _preview,
      collectPageSuggestions: _suggestions, ...observation } = observationRequest.postDataJSON();
    const captured = scan.elements.find((element: { positionCandidate?: { position: number } }) => element.positionCandidate?.position === 2);
    const unreviewed = await request.post(origin + "/api/manual-discovery-flows/saveDiscovered", { data: {
      observation, scanId: scan.scanId, confirmNew: true, selected: [{ id: captured.id, name: "Unreviewed" }],
    } });
    expect(unreviewed.status()).toBe(400);
    expect(await unreviewed.json()).toMatchObject({ error: "Explicitly review the repeated button position before saving it." });
    const chooseSecond = label("Save position for Remove 2 of 3");
    await expect(chooseSecond).not.toBeChecked();
    await chooseSecond.check();
    await label("Name for Remove 2 of 3").fill("Second queue button");
    await expect(button("Save selected elements")).toBeDisabled();
    await label("I reviewed the selected controls").check();
    const catalog = await clickAndRead("Save selected elements", "manual-discovery-flows/saveDiscovered");
    expect(catalog.elements.filter((item: { positionTarget?: unknown }) => item.positionTarget)).toEqual([
      expect.objectContaining({ name: "Second queue button", positionTarget: position }),
    ]);

    await button("Add step").click();
    await label("Step 4 element").selectOption({ label: "Second queue button (Button)" });
    await label("Step 4 interaction").selectOption("click");
    const flow = await clickAndRead("Save flow", "manual-discovery-flows/save");
    const verify = await clickAndRead("Verify with test run", "manual-discovery-flows/verify");
    const removedSecond = { items: ["1", "3"], status: "Removed item 2" };
    expect(verify.steps.at(-1)).toMatchObject({ status: "passed", element: "Second queue button · Remove · 2 of 3 in #queue-items" });
    expect(effects.at(-1)).toEqual(removedSecond);

    await button("New Test").click();
    await page.locator("#test-name").fill("Approved queue position");
    await page.locator("#base-url").fill(url);
    await label("Saved flow to reuse").selectOption({ label: "Review a repeated button · 4 steps · 1 page" });
    const draft = await clickAndRead("Generate draft", "saved-flow-tests/draft");
    expect(draft.flowSource.steps.at(-1)).toMatchObject({ positionTarget: position });
    await expect(page.locator("#step-list").getByText(/2 of 3 in #queue-items/)).toBeVisible();
    await button("Approve all steps").click();
    const saved = await clickAndRead("Save Test", "saved-flow-tests/approve");

    // Change the live draft after approval. The approved test keeps its reviewed position and the full prefix.
    const { id, name, steps } = flow.flows[0];
    const shortened = await request.post(origin + "/api/manual-discovery-flows/save", { data: {
      url, id, name, expectedRevision: flow.revision, steps: [steps[0], steps[1], steps[3]],
    } });
    expect(shortened.ok()).toBe(true);
    const { revision } = await shortened.json();
    const invalid = await request.post(origin + "/api/manual-discovery-flows/verify", { data: {
      url, id, expectedRevision: revision, expectedElementRevision: catalog.elementRevision,
    } });
    expect(invalid.ok()).toBe(true);
    const failed = await invalid.json();
    expect(failed.steps.at(-1)).toMatchObject({ status: "failed", reason: "Expected exactly 3 Remove buttons in #queue-items. Found 2." });
    expect(effects.at(-1)).toEqual({ items: ["1", "2"], status: "Added item 2" });

    await button("Run Tests").click();
    await label("Test suite (website URL)").selectOption(app);
    await page.getByRole("region", { name: "Run Tests", exact: true }).getByLabel("Test", { exact: true }).selectOption(saved.id);
    const launched = await clickAndRead("Run selected test", "run");
    await expect.poll(async () => (await request.get(`${origin}/api/runs/${launched.id}`).then(res => res.json())).report?.status).toBe("passed");
    expect(effects.at(-1)).toEqual(removedSecond);
    await button("Test Execution History").click();
    await page.getByRole("row", { name: /Approved queue position/ }).getByRole("button", { name: "Open results" }).click();
    await expect(page.getByText(/Second queue button · Remove · 2 of 3 in #queue-items/).last()).toBeVisible();
  } finally {
    await Promise.all([fixture, review].map(async server => {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    }));
    await rm(root, { recursive: true, force: true });
  }
});

test("reviewed positions fail closed when the group, count, availability or order changes", async ({ page }) => {
  const reset = (second = "", tag = "ol", extra = "", duplicates = "") => page.setContent(`
    <${tag} id="queue-items"><li><button>Remove</button></li><li><button ${second}>Remove</button></li><li><button>Remove</button></li>${extra}</${tag}>${duplicates}
    <output></output><script>document.addEventListener('click', () => document.querySelector('output').textContent = 'clicked');</script>`);
  const click = (url = page.url()) => clickReviewedButtonPosition(page, position, url, () => 1000);
  expect(savedButtonPosition.safeParse({ ...position, position: 4 }).success).toBe(false);
  await reset("", "ol", "<li><button>Remove</button></li>");
  await expect(click()).rejects.toThrow("Found 4");
  await reset("", "ol", "", '<div id="queue-items"></div>');
  await expect(click()).rejects.toMatchObject({ reason: "positionGroup" });
  await reset("", "div");
  await expect(click()).rejects.toMatchObject({ reason: "positionGroup" });
  await reset();
  await page.locator("#queue-items").evaluate(element => element.removeAttribute("id"));
  await expect(click()).rejects.toMatchObject({ reason: "positionGroup" });
  await reset();
  await expect(click("http://127.0.0.1/wrong-page")).rejects.toMatchObject({ reason: "positionGroup" });
  for (const state of ["hidden", "disabled"]) {
    await reset(state);
    await expect(click()).rejects.toMatchObject({ reason: "positionChanged" });
  }
  await reset();
  await page.evaluate(() => {
    window.addEventListener("pointerdown", () => {
      const group = document.querySelector("#queue-items")!;
      group.prepend(group.children[1]);
    }, { capture: true, once: true });
  });
  await expect(click()).rejects.toMatchObject({ reason: "positionChanged" });
  await expect(page.locator("output")).toBeEmpty();
});
