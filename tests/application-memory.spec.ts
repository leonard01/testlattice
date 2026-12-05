import { test, expect } from "@playwright/test";
import { createReviewServer } from "../src/review-server.js";
import { observeSuccessfulRun } from "../src/application-memory.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const site = "http://127.0.0.1:3000";
let server: Server;
let dataDir: string;
let reviewURL: string;
let providerPrompt = "";

test.beforeEach(async ({browser}) => {
  dataDir = await mkdtemp(join(tmpdir(),"app-memory-web-"));
  const fixture = JSON.parse(await readFile("examples/add-task.json","utf8"));
  const mock = async ({prompt}: {prompt:string}) => {
    providerPrompt = prompt;
    return JSON.stringify({
      ...fixture,
      coverage:{entries:[{id:"R1",interpretation:"Mock mapping for memory transport test",stepIds:fixture.steps.map((step:{id:string})=>step.id),availability:"identified"}]},
      steps:fixture.steps.map((step:{action:{provenance?:string}}) =>
        step.action.provenance === "human-confirmed"
          ? {...step,action:{...step.action,provenance:"inferred"}} : step),
    });
  };
  server = await createReviewServer(dataDir,browser,mock,undefined,false,{experimentalMemory:true});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  reviewURL = "http://127.0.0.1:"+(server.address() as AddressInfo).port;
  providerPrompt = "";
});
test.afterEach(async()=>{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(dataDir,{recursive:true,force:true});
});

async function teachWebsite(){
  const steps = [
    {id:"open",description:"Open website",action:{kind:"navigate",url:site}},
    {id:"username",description:"Fill username",action:{kind:"fill",target:{by:"label",value:"Username"},value:"user"}},
    {id:"password",description:"Fill password",action:{kind:"fill",target:{by:"label",value:"Password"},value:"SECRET"}},
    {id:"login",description:"Click login",action:{kind:"click",target:{by:"role",role:"button",name:"Login"}}},
    {id:"cart",description:"Add multiple items to basket",action:{kind:"click",target:{by:"role",role:"button",name:"Add to cart"}}},
    {id:"verify",description:"Verify basket",action:{kind:"assert-visible",target:{by:"text",value:"Basket"},provenance:"requirements"}},
  ];
  const definition = {schemaVersion:1,id:"cart-test",title:"Shop after login",version:1,steps} as any;
  const report = {
    schemaVersion:1,testId:null,title:"Shop after login",status:"passed",startedAt:new Date().toISOString(),
    durationMs:1250,steps:steps.map(step=>({
      id:step.id,description:step.description,status:"passed",durationMs:25,
    })),artifacts:{},evidenceErrors:[],
  } as any;
  await observeSuccessfulRun(dataDir,site,definition,report);
}

test("legacy login memory is withheld even with site memory enabled @sanity",async({page})=>{
  await teachWebsite();
  await page.goto(reviewURL);
  await page.getByLabel("Generate with").selectOption("groq");
  const siteMemory = page.getByRole("checkbox", {name: "Use Site Memory"});
  await expect(siteMemory).toBeChecked();
  const optionAboveHeading = await page.locator("#site-memory-option").evaluate(el => {
    const heading = document.querySelector("#instructions-heading");
    return !!heading && !!(el.compareDocumentPosition(heading) &
      Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(optionAboveHeading).toBe(true);
  const help = page.getByRole("button", {name: "About Use Site Memory"});
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#site-memory-description")).toBeHidden();
  await help.click();
  await expect(help).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#site-memory-description")).toBeVisible();
  await expect(page.locator("#site-memory-description")).toContainText("login-before-shopping");
  await page.locator("#test-name").fill("Site memory shopping test");
  await page.getByLabel("Your test instructions").fill("add multiple items to basket");
  await page.getByRole("button",{name:"Check known prerequisites"}).click();
  await expect(page.locator("#application-memory-status")).toContainText("Legacy login prerequisite withheld");
  await page.getByRole("button",{name:"Generate draft"}).click();
  await expect(page.locator("#generation-status")).toContainText("Draft ready");
  expect(providerPrompt).not.toContain("HISTORICAL WEBSITE PREREQUISITE SUGGESTIONS");
  await expect(page.locator("#application-memory-status")).toContainText("No relevant verified prerequisite memory");
  await page.locator('#stage-instructions').click();
  await siteMemory.uncheck();
  await page.getByRole("button",{name:"Generate draft"}).click();
  await expect(page.locator("#generation-status")).toContainText("Draft ready");
  expect(providerPrompt).not.toContain("HISTORICAL WEBSITE PREREQUISITE SUGGESTIONS");
});

test("unknown website or non-shopping instructions do not gain prerequisite hints",async({page})=>{
  await teachWebsite();
  await page.goto(reviewURL);
  await page.getByLabel("Generate with").selectOption("groq");
  await page.getByLabel("Your test instructions").fill("Check heading is visible");
  await page.getByRole("button", {name: "About Use Site Memory"}).click();
  await page.getByRole("button",{name:"Check known prerequisites"}).click();
  await expect(page.locator("#application-memory-status")).toContainText("Legacy login prerequisite withheld");
  await page.getByRole("button", {name: "About Use Site Memory"}).click();
  await expect(page.locator("#site-memory-description")).toBeHidden();
  await expect(page.getByRole("checkbox", {name: "Use Site Memory"})).toBeChecked();
  const response = await page.request.get(reviewURL+"/api/application-memory?"+
    new URLSearchParams({baseURL:"https://other.test",instructions:"add items to basket"}));
  expect(response.ok()).toBe(true);
  expect((await response.json()).suggestions).toEqual([]);
});
