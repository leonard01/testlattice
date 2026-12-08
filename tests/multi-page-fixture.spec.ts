import { expect, test } from "@playwright/test";
import { scanPageElements } from "../src/application-discovery.js";
import { createMultiPageFixture } from "../src/demo/multi-page-fixture.js";

test("multi-page practice site carries reviewed items across four local pages @sanity", async ({ page, browser }) => {
  const server = createMultiPageFixture();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The practice site did not start on a loopback port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(origin);
    await label("Project name").fill("Release rehearsal");
    await label("Environment").selectOption("Staging");
    await label("Include diagnostics").check();
    await link("Open catalog").click();
    await expect(page).toHaveURL(origin + "/catalog");
    await expect(page.locator("#catalog-project")).toHaveText("Project: Release rehearsal · Staging");
    await label("Filter packages").fill("Ana");
    await expect(label("Analytics")).toBeChecked();
    await button("Open package details").click();
    await expect(page).toHaveURL(origin + "/details");
    await expect(page.locator("#package-name")).toHaveText("Package: Analytics");
    await label("Seats per item").fill("3");
    await label("Release channel").selectOption("Preview");
    await label("Package notes").fill("Synthetic test run");
    await label("Enable notifications").check();
    for (let index = 0; index < 3; index++) await button("Add item").click();
    await button("Remove").nth(1).click();
    await expect(page.locator("#selected-items > li")).toHaveText(["Item 1 · 3 seats · Preview Remove", "Item 3 · 3 seats · Preview Remove"]);
    await link("Open review").click();
    await expect(page).toHaveURL(origin + "/review");
    await expect(page.locator("#review-items > li")).toHaveText(["Item 1 · 3 seats · Preview", "Item 3 · 3 seats · Preview"]);
    await expect(page.locator("#review-options")).toHaveText("Diagnostics: on · Notifications: on");
    await expect(page.locator("#review-notes")).toHaveText("Notes: Synthetic test run");
    await expect(button("Confirm setup")).toBeDisabled();
    await label("Confirmation reference").fill("QA-104");
    await label("Review date").fill("2026-12-07");
    await label("I reviewed the setup").check();
    await button("Confirm setup").click();
    await expect(page.locator("#confirmation")).toHaveText("Confirmed Release rehearsal · QA-104 · 2026-12-07");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    const fresh = await browser.newPage();
    try {
      await fresh.goto(origin + "/review");
      await expect(fresh.getByRole("button", { name: "Confirm setup", exact: true })).toBeDisabled();
      await expect(fresh.locator("#review-items > li")).toHaveCount(0);
    } finally { await fresh.close(); }

    for (const [path, types] of [["/", ["textbox", "dropdown", "checkbox", "link"]],
      ["/catalog", ["textbox", "dropdown", "radio", "button"]],
      ["/details", ["number", "textbox", "switch", "button"]],
      ["/review", ["textbox", "date", "checkbox", "button"]]] as const) {
      const scan = await scanPageElements(origin + path, browser);
      expect(scan.status).toBe("observed");
      expect(scan.elements.map(({ type }) => type)).toEqual(expect.arrayContaining([...types]));
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
