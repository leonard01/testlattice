import {expect, type Page} from "@playwright/test";

export async function openDiscoverySuite(page: Page, id: string) {
  await page.locator("#discovery-open-suite").click();
  await page.locator("#discovery-suite-choice").selectOption(id);
  await page.locator("#discovery-suite-confirm").click();
  await expect(page.locator("#workspace-suite")).toHaveValue(id);
}
