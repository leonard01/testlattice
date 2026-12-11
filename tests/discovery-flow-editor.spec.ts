import {test,expect} from "@playwright/test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import type {AddressInfo} from "node:net";
import {createReviewServer} from "../src/review-server.js";

test("edit reusable authentication flow and multiple accounts through independent discovery UI @sanity",async({browser,page})=>{
 const root=await mkdtemp(join(tmpdir(),"discovery-flow-ui-"));
 const server=await createReviewServer(root,browser,undefined,undefined,true,{experimentalMemory:true});
 try{
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  await page.goto(url);
  await expect(page.getByLabel("Application URL")).toHaveCount(1);
  await page.locator("#nav-discovery").click();
  await expect(page.locator("#instructions-screen")).toBeHidden();
  await page.getByLabel("Discovery site URL").fill("https://example.test/login");
  await page.locator("#flow-load").click();
  await expect(page.locator("#flow-workspace-editor")).toBeVisible();
  await page.locator("#flow-account-add").click();
  await page.locator("#flow-account-name").fill("Standard");
  await page.locator("#flow-account-add").click();
  await page.locator("#flow-account-name").fill("Admin");
  await page.locator("#flow-account-role").fill("Administrator");
  await page.locator("#flow-add").click();
  await page.locator("#flow-name").fill("Login");
  await page.locator("#flow-entry-path").fill("/login");
  await page.locator("#flow-default-account").selectOption({label:"Standard"});
  await page.locator("#flow-step-add").click();
  await page.locator("#flow-step-kind").selectOption("fill-credential");
  await page.locator("#flow-step-add").click();
  await page.locator("#flow-step-kind").selectOption("fill-credential");
  await page.locator("#flow-step-credential").selectOption("password");
  await page.locator("#flow-step-target").fill("Password");
  await page.locator("#flow-step-add").click();
  await page.locator("#flow-step-add").click();
  await page.locator("#flow-step-kind").selectOption("assert-visible");
  await page.locator("#flow-step-up").click();
  await page.locator("#flow-step-down").click();
  await expect(page.locator("#flow-step-list button")).toHaveCount(4);
  await page.locator("#flow-save").click();
  await expect(page.locator("#flow-dirty-status")).toContainText("Saved workspace");
  await page.reload();
  await page.locator("#nav-discovery").click();
  await page.locator("#flow-site-url").fill("https://example.test");
  await page.locator("#flow-load").click();
  await expect(page.locator("#flow-name")).toHaveValue("Login");
  await expect(page.locator("#flow-account-select option")).toHaveCount(3);
  await expect(page.locator("#flow-default-account option:checked")).toHaveText("Standard");
  await expect(page.locator("#flow-step-list button").nth(1)).toContainText("password reference");
  await expect(page.locator("#flow-step-list button").last()).toContainText("assert-visible");
  await page.locator("#flow-name").fill("Updated login");
  await page.locator("#flow-save").click();
  await expect(page.locator("#flow-revision")).toContainText("revision 2");
  await page.locator("#flow-site-url").fill("https://other.test");
  await page.locator("#flow-load").click();
  await expect(page.locator("#flow-workspace-status")).toContainText("https://other.test");
  await expect(page.locator("#flow-account-select option")).toHaveCount(1);
  await expect(page.locator("#flow-fields")).toBeHidden();
 }finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});
 }
});

test("manage separate write-only credentials for saved Discovery accounts @sanity", async ({page, browser}) => {
  const root = await mkdtemp(join(tmpdir(), "discovery-credential-ui-"));
  const server = await createReviewServer(root, browser, undefined, randomBytes(32).toString("base64"), true, { experimentalMemory: true });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    await page.goto("http://127.0.0.1:" + (server.address() as AddressInfo).port);
    await page.getByRole("button", { name: "Discovery", exact: true }).click();
    await page.getByLabel("Discovery site URL").fill("https://fixture.example.test");
    await page.getByRole("button", { name: "Open application" }).click();
    const name = page.getByLabel("Account name", { exact: true });
    for (const profile of ["Standard", "Admin"]) {
      await page.getByRole("button", { name: "Add account" }).click();
      await name.fill(profile);
    }
    const username = page.getByLabel("Stored credential username");
    const password = page.getByLabel("Stored credential password");
    await expect(username).toBeHidden();
    await page.getByRole("button", { name: "Save discovery drafts" }).click();
    await expect(username).toBeVisible();
    await expect(username).toHaveAttribute("type", "password");
    await expect(password).toHaveAttribute("type", "password");
    const profiles = page.getByLabel("Saved or draft account");
    for (const profile of ["Admin", "Standard"]) {
      await profiles.selectOption({ label: profile });
      await expect(username).toHaveValue("");
      await username.fill(profile + "-synthetic");
      await password.fill("synthetic-credential");
      await page.getByRole("button", { name: "Save credentials" }).click();
      await expect(page.getByRole("button", { name: "Replace credentials" })).toBeVisible();
      await expect(username).toHaveValue("");
      await expect(password).toHaveValue("");
    }
    await username.fill("unsubmitted-fixture");
    await profiles.selectOption({ label: "Admin" });
    await expect(username).toHaveValue("");
    await page.getByRole("button", { name: "Remove account", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Remove this account’s stored credentials" })).toBeVisible();
    await page.getByRole("button", { name: "Remove credentials" }).click();
    await page.getByRole("dialog", { name: "Remove credentials", exact: true }).getByRole("button", { name: "Remove credentials", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save credentials" })).toBeVisible();
    await profiles.selectOption({ label: "Standard" });
    await expect(page.getByRole("button", { name: "Replace credentials" })).toBeVisible();
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
