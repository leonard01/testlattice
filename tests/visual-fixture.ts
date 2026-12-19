import { expect, type Page } from "@playwright/test";
import type { Server } from "node:http";

export async function listen(server: Server) {
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing fixture address");
  return "http://127.0.0.1:" + address.port;
}

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });


export async function authorJourney(page: Page, home: string, pause?: (text: string) => Promise<void>) {
  const click = (name: string) => button(page, name).click();
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const save = async () => {
    const done = page.waitForResponse(r => r.url().endsWith("/discovery-two-page/saveDraft"));
    await click("Save flow");
    expect((await done).ok()).toBeTruthy();
  };
  await click("Elements");
  await click("New suite");
  await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Package selection");
  await field("Page 1 URL").fill(home);
  await click("Create suite");
  await click("Add page");
  await field("Page 1 URL").fill(home + "catalog");
  await click("Add to suite");
  await pause?.("Discovery • Add the setup and catalog pages to one suite.");
  await click("Scan a single page");
  await field("Page URL").fill(home);
  await click("Scan page");
  for (const caption of ["Project name", "Open catalog"]) {
    const row = page.getByRole("region", { name: "Found elements" }).getByRole("row").filter({ hasText: caption });
    await row.getByRole("button", { name: "Use suggested name" }).click();
    await row.getByRole("checkbox").check();
  }
  await pause?.("Keep the project name field and the link to the catalog.");
  const saved = page.waitForResponse(r => r.url().endsWith("/discovery-elements/save"));
  await click("Save selected elements");
  expect((await saved).ok()).toBeTruthy();
  await click("Flows");
  await field("Pages for flows").selectOption(home);
  await click("New Flow");
  await page.locator("#manual-flow-name").fill("Browse packages");
  await click("Add step");
  await field("Step 1 element").selectOption({ label: "Project name (Text field)" });
  await field("Step 1 interaction").selectOption("fill");
  await field("Step 1 value").fill("Sandbox project");
  await click("Add step");
  await field("Step 2 element").selectOption({ label: "Open catalog (Link)" });
  await field("Step 2 interaction").selectOption("click");
  await pause?.("Browse packages • Enter a project name and open the catalog.");
  await click("Expand step 1");
  await click("Wait for next step after step 1");
  await field("Step 1 timeout").selectOption("5000");
  await field("Maximum wait after step 1").selectOption("3000");
  await click("Switch page");
  await field("Expected destination URL").fill(home + "catalog");
  await field("Destination observation window").selectOption("3000");
  await save();
  await pause?.("Review the destination before reusing this flow.");
  await click("Review destination");
  const captured = page.waitForResponse(r => r.url().endsWith("/discovery-two-page/capture"));
  await click("Run and review");
  const { report } = await (await captured).json();
  expect(report.steps.at(-1).transition.actualUrl).toBe(home + "catalog");
  await click("Add step");
  await field("Step 3 element").selectOption({ label: "Visible heading" });
  await field("Step 3 expected text").fill("Package catalog");
  await pause?.("Check the destination heading and save the flow.");
  await save();
}

export async function authorOverview(page:Page,home:string) {
  const click=(name:string)=>button(page,name).click();
  const field=(name:string)=>page.getByLabel(name,{exact:true});
  await click("Discovery");
  await click("New suite");
  await page.getByRole("dialog").getByRole("textbox", { name: "Suite name" }).fill("Setup");
  await field("Page 1 URL").fill(home);
  await click("Create suite");
  await click("Flows");
  await field("Pages for flows").selectOption(home);
  await click("New Flow");
  await page.locator("#manual-flow-name").fill("Project heading");
  await click("Add step");
  await field("Step 1 element").selectOption({ label: "Visible heading" });
  await field("Step 1 expected text").fill("Project setup");
  await click("Save flow");
  await expect(page.locator("#manual-flow-save-status")).toContainText(/saved/i);
  await click("Saved suite flows");
  await click("Add Flow");
  await field("Saved flow to insert").selectOption({ label: "Project heading · " + home + " (page flow) · Compatible" });
  await page.locator("#gf-name").fill("Project overview");
  await click("Save flow");
  await expect(page.locator("#gf-status")).toContainText("Flow saved");
}
