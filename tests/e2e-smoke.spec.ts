import { test, expect, type Page } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createReviewServer } from "../src/review-server.js";

// Black-box browser journeys. The harness uses Playwright directly, never the
// agent's JSON test authoring APIs, CLI runner or any hosted AI provider.
// Playwright Test instruments every context it sees, including contexts
// launched inside the app runner. Let the app own execution traces while
// keeping Playwright Test screenshots on smoke failures.
test.use({ trace: "off" });

const demoURL = "http://127.0.0.1:3000";
const instructions =
  "Add Prepare interview, complete it, then delete it and check the task count.";

test.describe("@e2e-smoke application smoke", () => {
  let server: Server | undefined;
  let url: string;
  let dataDir: string | undefined;

  test.beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "agent-e2e-smoke-"));
    // Keep the Playwright Test browser separate from the agent's runner.
    // The app launches its own Chromium contexts and traces during execution.
    server = await createReviewServer(dataDir);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  });

  test.afterEach(async () => {
    try {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server!.close((error) => error ? reject(error) : resolve()));
      }
    } finally {
      server = undefined;
      if (dataDir) await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  async function generateFixtureDraft(page: Page) {
    const generate = page.getByRole("button", { name: "Generate draft" });
    await expect(generate).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/generate")), generate.click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator("#generation-status")).toContainText("Draft ready");
    await expect(page.locator("#step-list .step")).toHaveCount(9);
    return response;
  }

  async function proposeFixture(page: Page, testName: string) {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Test Instructions" })).toBeVisible();
    await page.getByLabel("Application URL").fill(demoURL);
    await page.locator("#test-name").fill(testName);
    await page.getByLabel("Generate with").selectOption("fixture");
    await generateFixtureDraft(page);
    await expect(page.locator("#instructions-screen")).toBeHidden();
    await expect(page.locator("#review-workspace")).toBeVisible();
    await expect(page.locator("#test-name")).toHaveValue(testName);
  }

  async function saveApprovedFixture(page: Page, testName: string) {
    await proposeFixture(page, testName);
    await expect(page.getByRole("button", {
      name: "Save Test",
    })).toBeDisabled();
    await page.getByRole("button", { name: "Approve all steps", exact: true }).click();
    await expect(page.locator("#review-progress")).toHaveText("9 of 9 steps confirmed");
    await expect(page.locator("#saved")).toBeEmpty(); // approval is not persistence
    await page.getByRole("button", { name: "Save Test" }).click();
    await expect(page.locator("#saved")).toContainText("Saved and ready to execute");
    await page.locator("#nav-run").click();
    return page.locator("#execution-panel").getByLabel("Test", { exact: true }).inputValue();
  }

  test("workspace controls share sizing and destructive actions stay distinct", async ({ page }) => {
    await page.goto(url);
    await page.locator("#nav-run").click();
    await expect(page.getByRole("heading", { name: "Run Tests", exact: true })).toHaveCount(1);
    await expect(page.locator("#approved-tests")).toHaveAccessibleName("Test");
    await expect(page.locator("#delete-script")).toHaveCSS("color", "rgb(255, 155, 155)");
    await expect(page.locator("#delete-script")).toBeDisabled();
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-search")).toBeVisible();
    await expect(page.locator("#history-search")).toHaveCSS("min-height", "40px");
    await expect(page.locator("#history-site")).toHaveCSS("min-height", "40px");
    await expect(page.locator("#history-search")).toHaveCSS("width", await page.locator("#history-site").evaluate(el => getComputedStyle(el).width));
    await expect(page.locator("#refresh-history")).toHaveAccessibleName("Refresh");
    await expect(page.locator("#delete-all-history")).toHaveCSS("color", "rgb(255, 155, 155)");
    await expect(page.locator("#history-suite-list .empty-state")).toContainText("No matching executions");
  });

  test("New Test defaults to saved flows and shows instructions only for AI", async ({ page }) => {
    await page.goto(url);
    const provider = page.getByLabel("Generate with");
    const instructions = page.locator("#requirements");
    await expect(provider).toHaveValue("saved-flow");
    await expect(page.getByLabel("Saved flow to reuse")).toBeVisible();
    await expect(instructions).toBeHidden();
    await provider.selectOption("groq");
    await expect(instructions).toBeVisible();
    await expect(instructions).toHaveAttribute("required", "");
    await instructions.fill("Keep these unsaved instructions.");
    await provider.selectOption("saved-flow");
    await expect(instructions).toBeHidden();
    await provider.selectOption("groq");
    await expect(instructions).toHaveValue("Keep these unsaved instructions.");
    await instructions.clear();
    await provider.selectOption("fixture");
    await expect(instructions).toBeHidden();
    await page.getByLabel("Application URL").fill(demoURL);
    await page.locator("#test-name").fill("Prewritten without a description");
    const response = await generateFixtureDraft(page);
    expect(response.request().postDataJSON()).toMatchObject({ provider: "fixture", requirements: "Add Prepare interview, complete it, then delete it and check the task count." });
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "New Test", exact: true }).click();
    await expect(provider).toHaveValue("saved-flow");
    await expect(instructions).toBeHidden();
  });

  test("TestLattice appearance follows preference while preserving a working draft", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await proposeFixture(page, "Appearance regression");
    await expect(page).toHaveTitle("TestLattice · Test Workspace");
    const appearance = page.getByLabel("Appearance", { exact: true });
    const root = page.locator("html");
    const draftStage = page.locator("#stage-draft");
    const approvals = page.locator("#step-list .step input[type=checkbox]");
    await expect(appearance).toHaveValue("dark");
    await expect(root).toHaveCSS("color-scheme", "dark");
    await approvals.first().check();
    await expect(page.locator("#review-progress")).toHaveText("1 of 9 steps confirmed");

    const requests: string[] = [];
    const trackRequest = (request: { url(): string }) => { requests.push(request.url()); };
    page.on("request", trackRequest);
    await appearance.focus();
    await appearance.press("ArrowDown");
    await expect(appearance).toHaveValue("light");
    await expect(root).toHaveCSS("color-scheme", "light");
    await expect(appearance).toBeFocused();
    await expect(appearance).toHaveCSS("outline-style", "solid");
    await expect(draftStage).toHaveAttribute("aria-current", "step");
    await expect(page.locator("#test-name")).toHaveValue("Appearance regression");
    await expect(page.locator("#review-progress")).toHaveText("1 of 9 steps confirmed");
    await expect(approvals.first()).toBeChecked();
    expect(requests).toEqual([]);
    page.off("request", trackRequest);

    await page.reload();
    await expect(appearance).toHaveValue("light");
    await appearance.selectOption("system");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(root).toHaveCSS("color-scheme", "dark");
    await page.reload();
    await expect(appearance).toHaveValue("system");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(root).toHaveCSS("color-scheme", "light");
  });

  test("appearance works without storage and navigation fits at 390 pixels", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Storage unavailable", "SecurityError"); } });
    });
    await page.goto(url);
    const appearance = page.getByLabel("Appearance", { exact: true });
    await expect(appearance).toHaveValue("dark");
    await appearance.selectOption("light");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    for (const label of ["Discovery", "Test Management", "Run Tests", "Test Execution History", "AI Usage Analytics", "New Test"]) {
      const button = nav.getByRole("button", { name: label, exact: true });
      await button.click();
      await expect(button).toHaveAttribute("aria-current", "page");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    await nav.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
    await page.getByLabel("Page URL", { exact: true }).fill(demoURL);
    const [scan] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/api/discovery-elements/scan")),
      page.getByRole("button", { name: "Scan page", exact: true }).click(),
    ]);
    expect(scan.ok(), await scan.text()).toBe(true);
    const elements = page.getByRole("region", { name: "Found elements", exact: true });
    await expect(elements.getByRole("table")).toBeVisible();
    expect(await elements.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await elements.focus();
    await elements.press("ArrowRight");
    await expect.poll(() => elements.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    await page.reload();
    await expect(appearance).toHaveValue("dark");
  });

  test("reports remain independent after integrating AI usage with execution history", async ({ page }) => {
    await saveApprovedFixture(page, "Reports integration");
    await page.getByRole("button", { name: "Run selected test" }).click();
    await expect(page.locator("#run-summary")).toContainText("PASSED", { timeout: 30000 });
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(1);
    await expect(page.locator("#history-search")).toBeVisible();
    await page.locator("#nav-ai-usage").click();
    await expect(page.locator("#ai-usage-panel")).toBeVisible();
    await expect(page.locator("#diagnostics-panel")).toBeHidden();
    await expect(page.locator("#nav-ai-usage")).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#usage-status")).toContainText("No recorded AI requests");
    for (const days of ["1", "7", "30", "0"]) {
      const response = page.waitForResponse(r => r.url().includes("/api/ai-usage?days=" + days) && r.ok());
      if (await page.locator("#usage-days").inputValue() === days) {
        await page.locator("#usage-refresh").click();
      } else {
        await page.locator("#usage-days").selectOption(days);
      }
      const payload = await (await response).json();
      expect(payload.summary.requests).toBe(0);
      expect(payload.totalRecords).toBe(0);
    }
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#ai-usage-panel")).toBeHidden();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(1);
    await expect(page.locator("#history-site")).toHaveValue("__all__");
  });

  test("the numbered workflow header is limited to the New Test journey", async ({ page }) => {
    await page.goto(url);
    const workflow = page.getByRole("navigation", { name: "Test workflow" });
    const active = () => workflow.locator('[aria-current="step"]');
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    const visit = (name: string) => navigation.getByRole("button", { name, exact: true }).click();
    await expect(navigation.getByRole("button")).toHaveText([
      "Discovery", "New Test", "Run Tests", "Test Management", "Test Execution History", "AI Usage Analytics",
    ]);
    await navigation.getByRole("button", { name: "New Test", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(navigation.getByRole("button", { name: "Run Tests", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(navigation.getByRole("button", { name: "Test Management", exact: true })).toBeFocused();
    await expect(active()).toHaveAccessibleName("1. Instructions");
    await expect(workflow.getByRole("button", { name: "2. Draft" })).toBeDisabled();
    await expect(workflow.getByRole("button", { name: "3. Results" })).toBeDisabled();
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      if (theme === "dark") await page.setViewportSize({ width: 390, height: 850 });
      for (const view of ["Discovery", "Test Management", "Run Tests", "Test Execution History", "AI Usage Analytics"]) {
        await visit(view);
        await expect(workflow).toHaveCount(0);
        await expect(page.locator(".workflow-nav")).toHaveCSS("display", "none");
        if (view === "Discovery") {
          await page.getByRole("button", { name: "Flows", exact: true }).click();
          await expect(workflow).toHaveCount(0);
        }
        if (view === "Test Execution History") {
          const graphs = page.getByRole("button", { name: "Show graphs", exact: true });
          const refresh = page.getByRole("button", { name: "Refresh", exact: true });
          await expect(graphs).toHaveAttribute("aria-expanded", "false");
          expect(await graphs.evaluate(node => getComputedStyle(node).backgroundColor))
            .not.toBe(await refresh.evaluate(node => getComputedStyle(node).backgroundColor));
          await graphs.press("Enter");
          const hide = page.getByRole("button", { name: "Hide graphs", exact: true });
          await expect(hide).toHaveAttribute("aria-expanded", "true");
          await expect(page.getByRole("region", { name: "Run trends" })).toBeVisible();
          await expect(hide).toBeFocused();
          await hide.press("Enter");
          await expect(graphs).toHaveAttribute("aria-expanded", "false");
          await expect(page.getByRole("region", { name: "Run trends" })).toHaveCount(0);
          if (theme === "dark") {
            await graphs.click();
            await visit("Run Tests");
            await page.getByRole("button", { name: "Hide History", exact: true }).click();
            await visit("Test Execution History");
            await expect(graphs).toHaveAttribute("aria-expanded", "false");
            await expect(page.getByRole("region", { name: "Run trends" })).toHaveCount(0);
          }
        }
      }
      await page.locator("#stage-instructions").evaluate(button => (button as HTMLButtonElement).focus());
      await expect(page.locator("#stage-instructions")).not.toBeFocused();
      await visit("New Test");
      await expect(active()).toHaveAccessibleName("1. Instructions");
    }

  });

  test("New Test keeps the workflow header through draft and results", async ({ page }) => {
    await proposeFixture(page, "Workflow header journey");
    const workflow = page.getByRole("navigation", { name: "Test workflow" });
    const active = () => workflow.locator('[aria-current="step"]');
    await expect(active()).toHaveAccessibleName("2. Draft");
    await page.getByRole("button", { name: "Approve all steps", exact: true }).click();
    await page.locator("#save-and-run").click();
    await expect(page.locator("#run-summary")).toContainText("PASSED", { timeout: 30_000 });
    await expect(active()).toHaveAccessibleName("3. Results");
    await workflow.getByRole("button", { name: "1. Instructions" }).click();
    await expect(page.locator("#test-name")).toHaveValue("Workflow header journey");
    await workflow.getByRole("button", { name: "2. Draft" }).click();
    await expect(page.locator("#review-progress")).toHaveText("9 of 9 steps confirmed");
    await workflow.getByRole("button", { name: "3. Results" }).click();
    await expect(page.locator("#run-summary")).toContainText("Workflow header journey");
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Run Tests", exact: true }).click();
    await page.getByRole("button", { name: "View latest result", exact: true }).click();
    await expect(page.locator("#run-summary")).toContainText("Workflow header journey");
    await expect(workflow).toHaveCount(0);
  });

  test("pristine required fields use neutral styling and invalid submissions keep feedback", async ({ page }) => {
    await page.goto(url);
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "New Test" }).click();
    const name = page.locator("#test-name"), address = page.locator("#base-url");
    const generate = page.getByRole("button", { name: "Generate draft" });
    await page.getByLabel("Generate with").selectOption("fixture");
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      for (const field of [name, address]) {
        await expect(field).toHaveValue("");
        await expect(field).toHaveJSProperty("required", true);
        await expect(field).toHaveAttribute("aria-invalid", "false");
        await expect(field).not.toHaveClass(/missing-field/);
      }
      await expect(generate).toBeDisabled();
      await address.fill("invalid URL");
      await expect(address).toHaveAttribute("aria-invalid", "true");
      await expect(address).toHaveClass(/missing-field/);
      await expect(address).toHaveCSS("outline-style", "solid");
      const readiness = page.locator("#generate-readiness");
      await expect(readiness).toHaveText("Before generating, enter a Test name (1–200 characters), a valid Application URL.");
      await expect(readiness).toHaveCSS("font-size", "16px");
      await name.fill("Verified demo test");
      await address.fill(demoURL);
      await expect(address).not.toHaveClass(/missing-field/);
      await expect(generate).toBeEnabled();
      await name.fill("");
      await address.fill("");
    }
    await page.locator("#generate-form").evaluate(form => (form as HTMLFormElement).requestSubmit());
    await expect(page.locator("#generation-error")).toContainText("Test name");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toBeFocused();
  });

  test("existing error panels are readable and wrap long messages in both themes", async ({ page }, testInfo) => {
    const detail = "Unable to refresh saved drafts. Reference " + "unbroken".repeat(24);
    await page.goto(url);
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Test Management", exact: true }).click();
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    const error = page.locator("#catalog-error");
    await expect(error).toBeHidden();
    await page.route("**/api/drafts", route => route.fulfill({ status: 500, json: { error: detail } }));
    await refresh.click();
    await expect(error).toHaveAttribute("role", "alert");
    await expect(error).toHaveText(`Drafts: ${detail}`);
    expect(await error.ariaSnapshot()).not.toContain("!");
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(error).toBeVisible();
        await expect(error).toHaveCSS("font-size", "16px");
        await expect(error).toHaveCSS("line-height", "24px");
        expect(await error.evaluate(element => {
          const style = getComputedStyle(element);
          return {
            overflow: element.scrollWidth > element.clientWidth,
            cue: getComputedStyle(element, "::before").content,
            textUsesThemeColor: style.color === getComputedStyle(document.documentElement).color,
          };
        })).toEqual({ overflow: false, cue: '"!" / ""', textUsesThemeColor: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        await error.screenshot({ path: testInfo.outputPath(`error-panel-${theme}-${width}.png`) });
      }
    }
    await page.unroute("**/api/drafts");
    await refresh.click();
    await expect(error).toBeHidden();
  });

  test("only the GroqCloud method shows the experimental authoring warning", async ({ page }) => {
    const generationRequests: string[] = [];
    page.on("request", req => {
      if (/\/api\/(?:generate|saved-flow-tests\/draft)$/.test(req.url())) generationRequests.push(req.url());
    });
    await page.goto(url);
    const provider = page.getByLabel("Generate with");
    const warning = page.locator("#experimental-generation-warning");
    const instructionsField = page.getByLabel("Your test instructions (working)");
    await expect(provider).toHaveValue("saved-flow");
    await expect(warning).toBeHidden();
    await expect(provider.locator('option[value="groq"]')).toHaveText("GroqCloud · AI generation (experimental, free tier)");
    for (const theme of ["light", "dark"]) {
      await page.getByLabel("Appearance", { exact: true }).selectOption(theme);
      if (theme === "dark") await page.setViewportSize({ width: 390, height: 850 });
      await provider.selectOption("groq");
      await expect(warning).toBeVisible();
      await expect(warning).toContainText("Approved tests use the deterministic runner");
      await expect(provider).toHaveAccessibleDescription(/Highly experimental AI generation/);
      await expect(instructionsField).toBeVisible();
      await instructionsField.fill("Keep these instructions while switching methods.");
      for (const method of ["fixture", "saved-flow"]) {
        await provider.selectOption(method);
        await expect(warning).toBeHidden();
        await expect(provider).not.toHaveAttribute("aria-describedby");
      }
    }
    await provider.selectOption("groq");
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    await navigation.getByRole("button", { name: "Discovery", exact: true }).click();
    await expect(warning).toBeHidden();
    await navigation.getByRole("button", { name: "New Test", exact: true }).click();
    await expect(warning).toBeVisible();
    await expect(instructionsField).toHaveValue("Keep these instructions while switching methods.");
    expect(generationRequests).toEqual([]);
  });

  test("fixture draft → explicit approval → saved test → execution → history", async ({ page }) => {
    const id = await saveApprovedFixture(page, "Smoke - task lifecycle");
    expect(id).toMatch(/^reviewed-.*\.json$/);
    await expect(page.getByRole("button", { name: "Run selected test" })).toBeEnabled();
    await expect(page.locator("#results-panel")).toBeHidden();
    await expect(page.locator("#stage-results")).toBeDisabled();

    // Click through the real UI; this is not a generated agent test.
    await page.getByRole("button", { name: "Run selected test" }).click();
    await expect(page.locator("#run-status")).toContainText(
      "Run complete", { timeout: 30_000 });
    const reportPath = await page.locator("#run-artifacts a").first().getAttribute("href");
    expect(reportPath).toMatch(/^\/api\/runs\/.*\/report\.json$/);
    const report = await (await page.request.get(url + reportPath)).json();
    expect(report.status, JSON.stringify(report, null, 2)).toBe("passed");
    await expect(page.locator("#run-summary")).toContainText("PASSED");
    await expect(page.locator("#context-label")).toHaveText("Execution context");
    await expect(page.locator("#context-name")).toHaveText("Smoke - task lifecycle");
    await expect(page.locator("#context-url")).toHaveText(demoURL+"/");
    await expect(page.locator("#run-totals")).toContainText("9 passed");
    await expect(page.locator("#run-steps .run-step")).toHaveCount(9);
    await expect(page.locator("#run-steps details[open]")).toHaveCount(0);
    await page.locator("#run-steps details summary").first().click();
    await expect(page.locator("#run-steps details[open]")).toHaveCount(1);
    await page.locator('input[name="run-step-filter"][value="failed"]').check();
    await expect(page.locator("#run-steps .run-step:visible")).toHaveCount(0);
    await expect(page.locator("#run-step-empty")).toBeVisible();
    await page.locator('input[name="run-step-filter"][value="all"]').check();
    await expect(page.locator("#run-steps .run-step:visible")).toHaveCount(9);
    await expect(page.locator("#run-metrics [data-kind=total] strong")).toHaveText("9");
    await expect(page.locator("#results-panel")).toBeVisible();
    await expect(page.locator("#execution-panel")).toBeHidden();
    await expect(page.locator("#suite-output")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "Test workflow" })).toHaveCount(0);
    await expect(page.locator(".app-nav [data-view=results]")).toHaveCount(0);
    await page.locator("#nav-run").click();
    await expect(page.locator("#execution-panel")).toBeVisible();
    await expect(page.locator("#results-panel")).toBeHidden();
    await page.getByRole("button", { name: "View latest result", exact: true }).click();
    await expect(page.locator("#run-summary")).toBeVisible();
    await expect(page.locator("#execution-panel")).toBeHidden();

    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(1);
    await expect(page.locator("#history-site")).toHaveValue("__all__");
    await expect(page.locator("#history-metrics [data-kind=passed] strong")).toHaveText("1");
    await page.locator('input[name="history-verdict"][value="failed"]').check();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(0);
    await expect(page.locator("#history-metrics [data-kind=executions] strong")).toHaveText("1");
    await expect(page.locator("#history-metrics [data-kind=passed] strong")).toHaveText("1");
    await expect(page.locator("#history-metrics [data-kind=failed] strong")).toHaveText("0");
    await page.locator('input[name="history-verdict"][value="passed"]').check();
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(1);
    await page.locator("#history-search").fill("missing execution");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(0);
    await page.locator("#history-search").fill("task lifecycle");
    await expect(page.locator("#history-suite-list .history-entry")).toHaveCount(1);
    await expect(page.locator("#results-panel")).toBeHidden();
    await page.getByRole("button", {name:"Open results", exact:true}).click();
    await expect(page.locator("#results-panel")).toBeVisible();
    await expect(page.locator("#run-summary")).toContainText("PASSED");
    await expect(page.locator("#diagnostics-panel")).toBeHidden();
    await expect(page.getByRole("navigation", { name: "Test workflow" })).toHaveCount(0);
  });

  test("partially approved working draft survives reload without becoming executable", async ({ page }) => {
    await proposeFixture(page, "Smoke - unfinished draft");
    await page.locator("#step-list .step input[type=checkbox]").nth(0).check();
    await page.locator("#step-list .step input[type=checkbox]").nth(1).check();
    await page.getByRole("button", { name: "Save Draft" }).click();
    await expect(page.locator("#draft-save-status")).toContainText("2/9 approved");
    await expect(page.getByRole("button", { name: "Save Test" })).toBeDisabled();

    await page.reload();
    // The review workspace is intentionally hidden until the tester opens it.
    await page.getByRole("button", { name: "Edit existing test or resume draft" }).click();
    await expect(page.locator("#review-workspace")).toBeVisible();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(1);
    await expect(page.locator("#catalog-rows")).toContainText("Draft — not runnable");
    await page.getByRole("button", { name: "Resume Smoke - unfinished draft", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Test workflow" })).toHaveCount(0);
    await expect(page.locator("#review-progress")).toHaveText("2 of 9 steps confirmed");
    await expect(page.getByLabel("Your test instructions")).toHaveValue(instructions);
    await expect(page.getByRole("button", { name: "Save Test" })).toBeDisabled();
    await page.locator("#nav-run").click();
    await expect(page.getByRole("button", { name: "Run selected test" })).toBeDisabled();
  });

  test("navigation preserves instructions and approvals without invoking AI", async ({page}) => {
    await proposeFixture(page, "Navigation state");
    await page.locator("#step-list .step input[type=checkbox]").first().check();
    await page.locator("#stage-instructions").click();
    await expect(page.locator("#requirements")).toHaveValue(instructions);
    await expect(page.locator("#review-workspace")).toBeHidden();
    await page.locator("#nav-existing").click();
    await expect(page.locator("#placeholder")).toBeVisible();
    await expect(page.locator("#draft")).toBeHidden();
    await page.locator("#nav-run").click();
    await page.locator("#execution-url").fill("https://example.com/");
    await page.locator("#nav-diagnostics").click();
    await expect(page.locator("#history-panel")).toBeVisible();
    await page.locator("#nav-new").click();
    await expect(page.locator("#base-url")).toHaveValue(demoURL);
    await expect(page.locator("#requirements")).toHaveValue(instructions);
    await page.locator("#stage-draft").click();
    await expect(page.locator("#review-progress")).toHaveText("1 of 9 steps confirmed");
    await expect(page.locator("#step-list .step input[type=checkbox]").first()).toBeChecked();
  });

  test("compact draft retains executable actions, approval controls and context across navigation", async ({page}) => {
    await proposeFixture(page,"Compact draft");
    const context = page.locator("#test-context");
    await expect(context).toBeVisible();
    await expect(context.locator("#context-name")).toHaveText("Compact draft");
    await expect(context.locator("#context-url")).toHaveText(demoURL+"/");
    const cards = page.locator("#step-list .step");
    await expect(page.locator("#step-list .step-details[open]")).toHaveCount(0);
    await expect(cards.nth(2).locator(".action")).toBeVisible();
    await expect(cards.nth(2).locator(".action")).toContainText("Prepare interview");
    await page.locator("#expand-steps").click();
    await expect(page.locator("#step-list .step-details[open]")).toHaveCount(9);
    await page.locator("#collapse-steps").click();
    await expect(page.locator("#step-list .step-details[open]")).toHaveCount(0);
    await cards.nth(2).getByRole("button",{name:"Edit fields"}).click();
    await expect(cards.nth(2).locator(".edits")).toBeVisible();
    await expect(cards.nth(2).locator(".step-details")).toHaveJSProperty("open",true);
    await cards.nth(2).getByRole("button",{name:"Cancel",exact:true}).click();
    await expect(cards.nth(2).getByRole("button",{name:"Edit fields"})).toBeEnabled();
    await cards.first().locator('input[type=checkbox]').check();
    await expect(cards.first()).toHaveAttribute("data-approved","true");
    await expect(page.locator("#approval-progress")).toHaveJSProperty("value",1);
    await expect(page.locator("#approval-progress")).toHaveJSProperty("max",9);
    await expect(page.locator("#draft-save-bar")).toHaveCSS("position","sticky");
    await page.locator("#stage-instructions").click();
    await expect(context.locator("#context-name")).toHaveText("Compact draft");
    await expect(page.locator("#draft-save-bar")).toBeHidden();
    await page.locator("#stage-draft").click();
    await expect(cards.nth(2).locator(".step-details")).toHaveJSProperty("open",true);
    await expect(page.locator("#review-progress")).toHaveText("1 of 9 steps confirmed");
    await page.locator("#review-add-all").click();
    await expect(page.locator("#approval-progress")).toHaveJSProperty("value",9);
    await expect(page.locator("#save")).toBeEnabled();
    await expect(page.locator("#save-and-run")).toBeEnabled();
  });

  test("New Test resets the editor only after explicit discard and preserves saved tests", async ({page}) => {
    const id = await saveApprovedFixture(page, "Original test");
    await page.locator("#nav-new").click();
    await expect(page.locator("#stage-draft")).toHaveAttribute("aria-current", "step");
    await page.locator("#stage-instructions").click();
    await expect(page.locator("#test-name")).toHaveValue("Original test");
    page.once("dialog", dialog => dialog.dismiss());
    await page.locator("#nav-new").click();
    await expect(page.locator("#test-name")).toHaveValue("Original test");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#nav-new").click();
    for (const field of ["test-name","requirements","base-url","recent-url","save-test-name"]) {
      await expect(page.locator("#"+field)).toHaveValue("");
    }
    await expect(page.locator("#step-list .step")).toHaveCount(0);
    await expect(page.locator("#stage-draft")).toBeDisabled();
    await expect(page.locator("#generate")).toBeDisabled();
    await page.locator("#base-url").fill(demoURL);
    await page.getByLabel("Generate with").selectOption("fixture");
    await page.locator("#test-name").fill(" original TEST ");
    await expect(page.locator("#generate")).toBeDisabled();
    await expect(page.locator("#test-name-conflict")).toBeVisible();
    await expect(page.locator("#test-name-conflict")).toContainText("already exists");
    await expect(page.locator("#test-name")).toHaveAttribute("aria-invalid","true");
    await expect(page.locator("#generate-readiness")).toContainText("Choose a different Test name");
    await page.locator("#test-name").fill("Separate new test");
    await expect(page.locator("#test-name-conflict")).toBeHidden();
    await expect(page.locator("#test-name")).toHaveAttribute("aria-invalid","false");
    await generateFixtureDraft(page);
    await page.locator("#review-add-all").click();
    await page.locator("#save").click();
    await expect(page.locator("#saved")).toContainText("Saved and ready to execute");
    const listing = await (await page.request.get(url+"/api/tests")).json();
    expect(listing.tests).toHaveLength(2);
    expect(listing.tests.some((item:{id:string})=>item.id===id)).toBe(true);
  });

  test("duplicate names are rejected at the API, including concurrent saves and draft promotion", async ({page}) => {
    await proposeFixture(page,"Reserved draft");
    await page.locator("#save-draft").click();
    await expect(page.locator("#draft-save-status")).toContainText("saved and verified");
    const drafts = await (await page.request.get(url+"/api/drafts")).json();
    const draftId = drafts.drafts[0].id;
    const {draft} = await (await page.request.get(url+"/api/drafts/"+draftId)).json();
    const body = {definition:draft.definition,baseURL:demoURL,testName:" reserved DRAFT "};
    const denied = await page.request.post(url+"/api/save",{data:body});
    expect(denied.status()).toBe(409);
    await page.locator("#review-add-all").click();
    await page.locator("#save").click();
    await expect(page.locator("#saved")).toContainText("Saved and ready to execute");
    expect((await (await page.request.get(url+"/api/drafts")).json()).drafts).toHaveLength(0);
    const duplicate = await page.request.post(url+"/api/save",{data:body});
    expect(duplicate.status()).toBe(409);
    const requests = await Promise.all(["Race test"," race TEST "].map(testName =>
      page.request.post(url+"/api/save",{data:{...body,testName}})));
    expect(requests.map(res=>res.status()).sort()).toEqual([200,409]);
    const renamed = await page.request.post(url+"/api/save",{data:{...body,testName:"Unique name"}});
    expect(renamed.status()).toBe(200);
  });

  test("editor status tracks saved drafts and approved tests; catalog filters and resumes them", async ({page}) => {
    await proposeFixture(page,"Catalog unfinished");
    await expect(page.locator("#editor-state")).toHaveText("Unsaved changes");
    await page.locator("#step-list .step input[type=checkbox]").first().check();
    await page.locator("#save-draft").click();
    await expect(page.locator("#draft-save-status")).toContainText("saved and verified");
    await expect(page.locator("#editor-state")).toHaveText("Working draft saved");
    await page.locator("#step-list .step input[type=checkbox]").nth(1).check();
    await expect(page.locator("#editor-state")).toHaveText("Unsaved changes");
    await page.locator("#step-list .step input[type=checkbox]").nth(1).uncheck();
    await expect(page.locator("#editor-state")).toHaveText("Working draft saved");
    await page.locator("#stage-instructions").click();
    await page.getByLabel("Generate with").selectOption("groq");
    await page.locator("#requirements").fill(instructions+" Extra instruction.");
    await expect(page.locator("#editor-state")).toHaveText("Unsaved changes");
    await page.getByLabel("Generate with").selectOption("groq");
    await page.locator("#requirements").fill(instructions);
    await expect(page.locator("#editor-state")).toHaveText("Working draft saved");
    await page.locator("#nav-existing").click();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(1);
    await page.locator('#catalog-status input[value="approved"]').check();
    await expect(page.locator("#catalog-empty")).toBeVisible();
    await page.locator('#catalog-status input[value="draft"]').check();
    await page.locator("#catalog-search").fill("no matching name");
    await expect(page.locator("#catalog-rows tr")).toHaveCount(0);
    await page.locator("#catalog-search").fill("unfinished");
    await expect(page.locator("#catalog-rows tr")).toHaveCount(1);
    await expect(page.locator("#catalog-rows")).toContainText("Draft — not runnable");
    page.once("dialog",dialog=>dialog.accept());
    await page.getByRole("button",{name:"Resume Catalog unfinished",exact:true}).click();
    await expect(page.locator("#editor-state")).toHaveText("Working draft saved");
    await page.locator("#review-add-all").click();
    await page.locator("#save").click();
    await expect(page.locator("#saved")).toContainText("Saved and ready to execute");
    await expect(page.locator("#editor-state")).toHaveText("Approved test saved");
    await page.locator("#nav-existing").click();
    await page.locator('#catalog-status input[value="all"]').check();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(1);
    await expect(page.locator("#catalog-rows")).toContainText("Approved");
    page.once("dialog",dialog=>dialog.accept());
    await page.getByRole("button",{name:"Edit Catalog unfinished",exact:true}).click();
    await expect(page.locator("#editor-state")).toHaveText("Approved test saved");
    await page.locator("#save-test-name").fill("Catalog changed");
    await expect(page.locator("#editor-state")).toHaveText("Unsaved changes");
  });

  test("suite, case, status and search compose without confusing same-name records", async ({page}) => {
    const first = await saveApprovedFixture(page, "Shared name");
    const {definition} = await (await page.request.get(url+"/api/tests/"+first)).json();
    const otherSite = "https://example.com";
    const secondResponse = await page.request.post(url+"/api/save",{data:{definition,baseURL:otherSite,testName:"Shared name"}});
    expect(secondResponse.status()).toBe(200);
    const {id:second} = await secondResponse.json();
    await proposeFixture(page,"Unfinished task");
    await page.locator("#save-draft").click();
    await expect(page.locator("#draft-save-status")).toContainText("saved and verified");
    const drafts = (await (await page.request.get(url+"/api/drafts")).json()).drafts;
    const draftId = drafts.find((item:{title:string})=>item.title==="Unfinished task")?.id;
    expect(draftId).toMatch(/^draft-/);
    await page.reload();
    await page.locator("#nav-existing").click();
    const suite = page.locator("#edit-suite");
    const script = page.locator("#edit-script");
    const rows = page.locator("#catalog-rows tr");
    await expect(rows).toHaveCount(3);
    await expect(page.locator("#catalog-summary")).toHaveText("3 of 3 saved test records · 2 approved · 1 draft");
    await expect(suite).toHaveValue("");
    await expect(script).toHaveValue("");
    await expect(page.locator('#catalog-status input[value="all"]')).toBeChecked();
    await expect(script.locator("option")).toHaveCount(4);
    await script.selectOption(second);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute("data-record-id",second);
    await suite.selectOption("default:" + demoURL);
    await expect(script).toHaveValue("");
    await expect(rows).toHaveCount(2);
    await expect(page.locator("#catalog-summary")).toHaveText("2 of 3 saved test records · 1 approved · 1 draft");
    await expect(script.locator("option")).toHaveCount(3);
    await script.selectOption(first);
    await expect(rows.first()).toHaveAttribute("data-record-id",first);
    await page.locator('#catalog-status input[value="draft"]').check();
    await expect(script).toHaveValue("");
    await expect(script.locator("option")).toHaveCount(2);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute("data-record-id",draftId);
    await expect(page.locator("#catalog-summary")).toHaveText("1 of 3 saved test records · 0 approved · 1 draft");
    await page.locator("#catalog-search").fill("shared");
    await expect(page.locator("#catalog-empty")).toBeVisible();
    await expect(page.locator("#catalog-summary")).toHaveText("0 of 3 saved test records · 0 approved · 0 drafts");
    await page.locator("#catalog-search").fill("unfinished");
    await expect(rows).toHaveCount(1);
    await script.selectOption(draftId);
    await expect(rows.first()).toHaveAttribute("data-record-id",draftId);
    await suite.selectOption("default:" + otherSite);
    await expect(script).toHaveValue("");
    await expect(rows).toHaveCount(0);
    await page.locator('#catalog-status input[value="approved"]').check();
    await page.locator("#catalog-search").fill("");
    await expect(rows).toHaveCount(1);
    await script.selectOption(second);
    await expect(rows.first()).toHaveAttribute("data-record-id",second);
    await page.getByRole("button",{name:"Edit Shared name",exact:true}).click();
    await expect(page.locator("#test-name")).toHaveValue("Shared name");
    await expect(page.locator("#context-url")).toHaveText(otherSite+"/");
    await page.locator("#nav-existing").click();
    await expect(suite).toHaveValue("default:" + otherSite);
    await expect(script).toHaveValue(second);
    await page.reload();
    await page.locator("#nav-existing").click();
    await expect(rows).toHaveCount(3);
    await expect(suite).toHaveValue("");
    await expect(script).toHaveValue("");
  });

  test("unified catalog refresh updates both record types and preserves active filters", async ({page}) => {
    const first = await saveApprovedFixture(page,"Refresh approved");
    await proposeFixture(page,"Refresh draft");
    await page.locator("#save-draft").click();
    await expect(page.locator("#draft-save-status")).toContainText("saved and verified");
    await page.locator("#nav-existing").click();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(2);
    await expect(page.locator("#working-drafts-panel, #draft-select, #edit-load")).toHaveCount(0);
    await page.locator("#edit-suite").selectOption("default:" + demoURL);
    await page.locator('#catalog-status input[value="draft"]').check();
    await page.locator("#catalog-search").fill("refresh");
    await expect(page.locator("#catalog-rows tr")).toHaveCount(1);
    const {definition} = await (await page.request.get(url+"/api/tests/"+first)).json();
    const approved = await page.request.post(url+"/api/save",{data:{definition,baseURL:demoURL,testName:"Refresh external approved"}});
    expect(approved.status()).toBe(200);
    const draft = await page.request.post(url+"/api/drafts/save",{data:{definition,baseURL:demoURL,testName:"Refresh external draft",sourceInstructions:instructions,workingInstructions:instructions,approvedStepIds:[]}});
    expect(draft.status()).toBe(200);
    await page.locator("#catalog-refresh").click();
    await expect(page.locator("#catalog-refresh-status")).toHaveText("Tests and drafts refreshed.");
    await expect(page.locator("#edit-suite")).toHaveValue("default:" + demoURL);
    await expect(page.locator('#catalog-status input[value="draft"]')).toBeChecked();
    await expect(page.locator("#catalog-search")).toHaveValue("refresh");
    await expect(page.locator("#catalog-rows tr")).toHaveCount(2);
    await expect(page.locator("#catalog-summary")).toHaveText("2 of 4 saved test records · 0 approved · 2 drafts");
    await page.locator('#catalog-status input[value="approved"]').check();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(2);
    await expect(page.locator("#catalog-rows")).toContainText("Refresh external approved");
    await page.route("**/api/drafts",route=>route.fulfill({status:500,contentType:"application/json",body:JSON.stringify({error:"Simulated draft listing failure"})}));
    await page.locator("#catalog-refresh").click();
    await expect(page.locator("#catalog-error")).toContainText("Simulated draft listing failure");
    await expect(page.locator("#catalog-refresh-status")).toContainText("Refresh incomplete");
    await page.locator('#catalog-status input[value="draft"]').check();
    await expect(page.locator("#catalog-rows tr")).toHaveCount(2);
  });

  test("two saved scripts can execute as a website suite", async ({ page }) => {
    test.setTimeout(60_000);
    const first = await saveApprovedFixture(page, "Smoke suite - first");
    const second = await saveApprovedFixture(page, "Smoke suite - second");
    expect(second).not.toBe(first);

    await expect(page.getByLabel("Test suite (website URL)")).toHaveValue(demoURL);
    await expect(page.locator("#suite-test-list input[type=checkbox]")).toHaveCount(2);
    await page.getByRole("button", { name: "Select first 10" }).click();
    await expect(page.locator("#suite-selection-status")).toContainText("2 tests selected");
    await page.getByRole("button", { name: "Run selected suite" }).click();
    await expect(page.locator("#suite-status")).toContainText(
      "Suite complete", { timeout: 45_000 });
    await expect(page.locator("#suite-status")).toContainText("PASSED");
    await expect(page.locator("#suite-summary")).toContainText("2 passed, 0 assertion failed, 0 execution errors");
    await page.getByRole("radio", { name: "Failures only", exact: true }).check();
    await expect(page.locator("#suite-result-empty")).toBeVisible();
    await expect(page.locator("#suite-results .run-step:visible")).toHaveCount(0);
    await page.getByRole("radio", { name: "All tests", exact: true }).check();
    await expect(page.locator("#execution-panel")).toBeHidden();
    await expect(page.locator("#suite-output")).toBeVisible();
    await expect(page.locator("#single-output")).toBeHidden();
    await page.getByRole("button", {name:"View details for Smoke suite - first"}).click();
    await expect(page.locator("#run-summary")).toContainText("PASSED");
    await expect(page.locator("#suite-output")).toBeVisible();
    await expect(page.locator("#execution-panel")).toBeHidden();
    await page.locator("#nav-run").click();
    await expect(page.locator("#results-panel")).toBeHidden();
    await expect(page.locator("#execution-panel")).toBeVisible();
  });
});
