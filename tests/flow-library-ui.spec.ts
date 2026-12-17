import {openDiscoverySuite} from "./open-discovery-suite.js";
import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReviewServer } from "../src/review-server.js";

async function start(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing server port");
  return "http://127.0.0.1:" + address.port;
}

test("saved page flows survive copy and replacement and reopen as reusable subsets through the UI", async ({page, browser}) => {
  const root = await mkdtemp(join(tmpdir(), "flow-library-ui-"));
  const visits: string[] = [];
  const shop = createServer((req, res) => {
    visits.push(req.url!);
    res.setHeader("content-type", "text/html");
    res.end(req.url === "/search?q=Health+Book" ? "<h1>Health Book</h1>" : "<h1>Home</h1>");
  });
  const review = await createReviewServer(root, browser);
  const home = await start(shop) + "/", results = home + "search?q=Health+Book";
  const app = await start(review);
  const button = (name: string) => page.getByRole("button", {name,exact:true});
  const field = (name: string) => page.getByLabel(name,{exact:true});
  const groupFlow = page.locator("#gf-flow");
  const saveStatus = page.locator("#manual-flow-save-status");
  let books:string;

  async function openPage(address: string) {
    await page.goto(app);
    await button("Discovery").click();
    await button("Flows").click();
    await field("Pages for flows").selectOption(address);
    await expect(button("New Flow")).toBeEnabled();
  }
  async function openSuite() {
    await page.goto(app);
    await button("Discovery").click();
    await openDiscoverySuite(page,books);
    await button("Flows").click();
    await button("Saved suite flows").click();
    await expect(page.locator("#workspace-suite option:checked")).toContainText("Books");
    await expect(page.locator("#gf-group")).toBeHidden();
  }
  async function create(address: string, name: string, expected: string) {
    await openPage(address);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill(name);
    await button("Add step").click();
    await field("Step 1 element").selectOption({label:"Visible page text"});
    await field("Step 1 expected text").fill(expected);
    await button("Save flow").click();
    await expect(saveStatus).toContainText(/saved/i);
  }
  try {
    await page.goto(app);
    await button("Discovery").click();
    await button("New suite").click();
    await page.getByRole("dialog").getByRole("textbox",{name:"Suite name"}).fill("Books");
    await field("Page 1 URL").fill(home);
    await button("Create suite").click();
    await button("Add page").click();
    await field("Page 1 URL").fill(results);
    await button("Add to suite").click();
    books = await page.locator("#workspace-suite").inputValue();
    await button("Review " + results).waitFor();
    await create(home, "Check home", "Home");
    await create(home, "Second home", "Home");

    async function inspectHome(names: string[], insert?: string) {
      await openPage(home);
      await expect(field("Saved flow").locator("option")).toHaveText(["Choose a saved flow", ...names]);
      await button("New Flow").click();
      await page.locator("#manual-flow-insert-flow").click();
      const picker = field("Saved flow to insert");
      const labels = names.map(name => name + " · " + home + " (page flow) · Compatible");
      await expect(picker.locator("option")).toHaveText(["Choose a saved flow", ...labels]);
      if (insert) {
        await picker.selectOption({label:insert + " · " + home + " (page flow) · Compatible"});
        await expect(page.locator("#gf-steps")).toContainText(insert);
      }
    }
    await inspectHome(["Check home", "Second home"], "Check home");
    await create(home, "Third home", "Home");
    await inspectHome(["Check home", "Second home", "Third home"], "Third home");
    await create(results, "Select book", "Health Book");

    await page.locator("#manual-flow-name").fill("Another book");
    await button("Save as new flow").click();
    await expect(field("Saved flow").getByRole("option",{name:"Another book",exact:true})).toHaveCount(1);
    await openPage(results);
    await field("Saved flow").selectOption({label:"Select book"});
    await page.locator("#manual-flow-name").fill("Check product");
    await button("Replace original").click();
    await expect(field("Saved flow").getByRole("option",{name:"Select book",exact:true})).toHaveCount(0);
    if (await button("Expand all").isEnabled()) await button("Expand all").click();
    await field("Step 1 expected text").fill("Wrong product");
    await button("Save flow").click();
    await expect(saveStatus).toContainText(/saved/i);
    await button("Verify with test run").click();
    await page.locator("#manual-flow-verdict").filter({hasText:/failed/i}).waitFor();
    await expect(page.locator("#manual-flow-run")).toContainText("The expected text was not visible");
    await openSuite();
    await groupFlow.selectOption({label:"Check product · "+results});
    await expect(page.locator("#manual-flow-name")).toHaveValue("Check product");
    await openSuite();
    await button("Add Flow").click();
    const source = field("Saved flow to insert");
    await source.selectOption({label:"Another book · "+results+" (page flow) · Compatible"});
    await expect(page.locator("#gf-steps")).toContainText("Another book");
    await page.locator("#gf-name").fill("Parent");
    await button("Save flow").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    await openPage(results);
    await field("Saved flow").selectOption({label:"Parent"});
    await expect(page.locator("#gf-name")).toHaveValue("Parent");
    visits.length = 0;
    await button("Verify with test run").click();
    await expect(page.locator("#gf-status")).toHaveText("Verification passed");
    expect(visits.filter(url=>url.startsWith("/search"))).toEqual(["/search?q=Health+Book"]);
    await page.locator("#gf-name").fill("Independent parent");
    await button("Save as new flow").click();
    await expect(groupFlow.getByRole("option",{name:"Independent parent",exact:true})).toHaveCount(1);
    await page.locator("#gf-name").fill("Revised parent");
    await button("Replace original").click();
    await expect(groupFlow.getByRole("option",{name:"Independent parent",exact:true})).toHaveCount(0);
    await openSuite();
    await groupFlow.selectOption({label:"Parent"});
    await expect(page.locator("#gf-steps")).toContainText("Another book");
    await groupFlow.selectOption({label:"Revised parent"});
    await expect(page.locator("#gf-steps")).toContainText("Another book");
    await button("Back to page flows").click();
    await field("Pages for flows").selectOption(results);
    await button("New Flow").click();
    await page.locator("#manual-flow-name").fill("Nested suite check");
    await page.locator("#manual-flow-insert-flow").click();
    await source.selectOption({label:"Revised parent · start parent in owning suite · Compatible"});
    await expect(page.locator("#gf-steps")).toContainText("Revised parent");
    await expect(page.locator("#gf-name")).toHaveValue("Nested suite check");
    await button("Save flow").click();
    await expect(page.locator("#gf-status")).toContainText("Flow saved");
    await openPage(results);
    await field("Saved flow").selectOption({label:"Nested suite check"});
    await button("Verify with test run").click();
    await expect(page.locator("#gf-status")).toHaveText("Verification passed");
  } finally {
    for (const server of [review,shop]) {
      server.closeAllConnections();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
    await rm(root,{recursive:true,force:true});
  }
});
