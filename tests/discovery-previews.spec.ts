import {openDiscoverySuite} from "./open-discovery-suite.js";
import { expect, test as base, type Page, type APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { createElementPreviewStore, observeWithPreview, type PreviewFrame, type PreviewStatus } from "../src/discovery-element-previews.js";
import { createReviewServer } from "../src/review-server.js";

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function pixels(image: PNG, r: number, g: number, b: number) {
  let matches = 0;
  for (let index = 0; index < image.data.length; index += 4)
    if (image.data[index] === r && image.data[index + 1] === g && image.data[index + 2] === b) matches++;
  return matches;
}

type Rig = {
  home: string; site: string; root: string; requests: string[]; captures: string[]; captureHeights: number[];
  post: (path: string, data: object) => ReturnType<APIRequestContext["post"]>;
};

const test = base.extend<{ rig: Rig }>({
  rig: async ({ browser, request }, use) => {
    const root = await mkdtemp(join(tmpdir(), "element-preview-"));
    const requests: string[] = [], captures: string[] = [], captureHeights: number[] = [];
    const fixture = createServer((req, res) => {
      if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
      requests.push(req.url!);
      res.setHeader("Content-Type", "text/html; charset=utf-8");

      if (req.url === "/busy-input" || req.url === "/colour" || req.url === "/extended-reflow") {
        const count = req.url === "/busy-input" ? 100 : 220;
        res.end('<style>button{width:106px;height:46px;color:white}@keyframes tint{to{background-color:#ccc}}' +
          (req.url === "/colour" ? 'header{animation:tint 1s alternate infinite}' : '') +
          '</style><header><input id="busy" value="masked" style="background:lime"></header>' +
          Array.from({length:count},(_,i)=>'<button id="c'+i+'" style="background:'+(i===0?'#cf2233':'#168045')+'">Card '+(i+1)+'</button>').join(""));
        return;
      }
      if (req.url === "/delayed-thumbnail.svg") {
        setTimeout(() => {
          res.setHeader("Content-Type", "image/svg+xml");
          res.end('<svg xmlns="http://www.w3.org/2000/svg" width="125" height="125"><rect width="125" height="125" fill="#1752c9"/></svg>');
        }, 160);
        return;
      }
      if (req.url === "/delayed-product") {
        res.end('<!doctype html><style>a{display:inline-block;line-height:0}img{vertical-align:top}</style><main><a title="View product thumbnail" href="/product"><img src="/delayed-thumbnail.svg"></a><button>Add to cart</button></main>');
        return;
      }
      if (req.url === "/blocked-mask-style") res.setHeader("Content-Security-Policy", "style-src 'none'");
      if (req.url === "/tall-cards" || req.url === "/tall-cards-fallback") {
        res.end('<!doctype html><style>@media(min-height:900px){#lower-card{background:#000!important}}</style>' +
          '<main style="min-height:2650px">' +
          '<a href="/category" style="position:absolute;left:20px;top:344px;width:230px;height:424px;background:#1357d1">Tall category</a>' +
          '<a id="lower-card" href="/catalog" style="position:absolute;left:20px;top:1470px;width:230px;height:424px;background:#cf2233">Below old viewport</a>' +
          '<input aria-label="Below-fold input" value="SYNTHETIC_SENTINEL" style="position:absolute;top:1418px;left:24px;background:#fb0df7;color:#fb0df7">' +
          '<a href="/below" style="position:absolute;left:20px;top:2500px;width:230px;height:64px">Beyond capture viewport</a></main>');
        return;
      }
      const second = req.url === "/second";
      res.end(`<!doctype html><main style="font:16px sans-serif;padding:10px">
        ${req.url === "/scrolled" ? '<div style="height:450px"></div>' : ''}
        <article style="display:inline-block;background:${second ? "#168045" : "#cf2233"};padding:30px"><h2>First product</h2><button>Add to cart</button></article>
        <article style="display:inline-block;background:#1357d1;padding:30px"><h2>Second product</h2><button>Add to cart</button></article>
        <button id="open" aria-label="Open catalog" onclick="document.getElementById('details').hidden=false">&#x2605;</button>
        <input id="mask" style="font:20px sans-serif;color:lime;background:lime;text-shadow:0 0 10px lime" value="SYNTHETIC_INPUT_SENTINEL">
        <section id="details" hidden><button id="continue">Continue shopping</button></section>
        <button aria-label="Hidden control" hidden>Hidden control</button>
        <button style="position:absolute;top:2700px">Below viewport</button>
        <div style="width:20px;overflow:hidden"><button style="width:160px">Clipped control</button></div>
        <div style="position:relative;width:130px"><button>Obscured control</button><div style="position:absolute;inset:0;background:black"></div></div>
        ${["/private", "/changing-mask"].includes(req.url ?? "") ? '<p data-private style="background:#fb0df7">NEARBY_PRIVATE_SENTINEL</p><iframe title="Hidden regions" srcdoc="<body style=&quot;background:#fb0df7&quot;>SYNTHETIC_SECRET</body>" width="96" height="35"></iframe><canvas width="30" height="22" style="background:#fb0df7"></canvas><secret-card style="display:inline-block;background:#fb0df7">SYNTHETIC_SECRET</secret-card>' : ''}
        ${req.url === "/sensitive" ? '<input type="password" value="SYNTHETIC_SECRET">' : ''}
        ${req.url === "/boxless-mask" ? '<div data-private style="display:contents"><div>SYNTHETIC_SECRET</div></div>' : ''}
        ${req.url === "/top-layer" ? '<div id="fixture-layer" popover>Overlay</div><script>document.querySelector("#fixture-layer").showPopover()</script>' : ''}
        ${req.url === "/scrolled" ? '<script>scrollTo(0, 300)</script>' : ''}
      </main>`);
    });
    const site = await listen(fixture);
    const tracked = new Proxy(browser, {
      get(target, key, receiver) {
        if (key !== "newContext") return Reflect.get(target, key, receiver);
        return async (...args: Parameters<typeof browser.newContext>) => {
          const context = await browser.newContext({ ...args[0], deviceScaleFactor: 2 });
          const newSession = context.newCDPSession.bind(context);
          context.newCDPSession = async page => {
            const session = await newSession(page);
            if (!("url" in page) || !page.url().endsWith("/tall-cards-fallback")) return session;
            const send = session.send.bind(session);
            session.send = (...args) => {
              if (args[0] === "Page.getLayoutMetrics") return Promise.reject(new Error("Unavailable layout metrics"));
              return send(...args);
            };
            return session;
          };
          context.on("page", page => {
            const goto = page.goto.bind(page);
            page.goto = async (url, options) => {
              const navigation = await goto(url, options);
              if (url.endsWith("/scrolled")) {
                // This fixture tests a settled offset. The separate scroll guard test exercises queued notifications.
                const offset = await page.evaluate(() => new Promise<number>(resolve =>
                  requestAnimationFrame(() => requestAnimationFrame(() => resolve(scrollY)))));
                expect(offset).toBe(300);
              }
              return navigation;
            };
            const screenshot = page.screenshot.bind(page);
            page.screenshot = async (...args) => {
              if (args[0]?.scale !== "css" || args[0].caret !== "initial") return screenshot(...args);
              captures.push(new URL(page.url()).pathname);
              if (page.url().endsWith("/busy-input"))
                await page.locator("#busy").evaluate(node => node.setAttribute("aria-busy", "true"));
              if (page.url().endsWith("/extended-reflow") && args[0]?.fullPage)
                await page.locator("header").evaluate(node => { node.style.marginLeft = "44px"; });
              captureHeights.push(args[0]?.clip?.height ?? page.viewportSize()!.height);
              if (page.url().endsWith("/moving"))
                await page.locator("article:first-of-type").evaluate(node => { node.style.marginLeft = node.style.marginLeft === "15px" ? "30px" : "15px"; });
              if (page.url().endsWith("/mask-ancestor-reflow") || page.url().endsWith("/mask-reflow-once"))
                await page.locator("main").evaluate((node, persistent) => {
                  node.style.marginLeft = persistent && node.style.marginLeft === "40px" ? "80px" : "40px";
                }, page.url().endsWith("/mask-ancestor-reflow"));
              if (page.url().endsWith("/changing-mask"))
                await page.locator("[data-private]").evaluate(node => { (node as HTMLElement).style.marginLeft = "40px"; });
              if (page.url().endsWith("/timeout")) throw Object.assign(new Error("Synthetic capture timeout"), { name: "TimeoutError" });
              if (page.url().endsWith("/capture-error")) throw new Error("Synthetic screenshot failure");
              return screenshot(...args);
            };
          });
          return context;
        };
      },
    });
    const review = await createReviewServer(root, tracked, async () => { throw Error("Unexpected model call"); });
    const home = await listen(review);
    try {
      await use({ home, site, root, requests, captures, captureHeights, post: (path, data) => request.post(home + "/api/" + path, { data }) });
    } finally { await Promise.all([close(fixture), close(review)]); await rm(root, { recursive: true, force: true }); }
  },
});

test.describe.configure({ timeout: 90_000 });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const captureCheckbox = (page: Page) => page.getByRole("checkbox", { name: "Capture previews for this public or synthetic page", exact: true });
async function openElements(page: Page, rig: Rig) {
  await page.goto(rig.home);
  await button(page, "Discovery").click();
  await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
}
async function scan(page: Page, url: string) {
  await page.getByLabel("Page URL", { exact: true }).fill(url);
  const response = page.waitForResponse(result => result.url().endsWith("/api/discovery-elements/scan"));
  await button(page, "Scan page").click();
  return (await response).json();
}
async function preview(page: Page, trigger: ReturnType<typeof button>) {
  await expect(trigger).toBeVisible();
  const pending = page.waitForResponse(result => result.url().endsWith("/api/discovery-elements/preview"));
  await trigger.click();
  const response = await pending;
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-store");
  const displayed = page.getByRole("dialog", { name: /Element preview/ }).getByRole("img");
  await expect(displayed).toBeVisible();
  await expect.poll(() => displayed.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const image = PNG.sync.read(await response.body());
  const input = response.request().postDataJSON();
  await button(page, "Close preview").click();
  await expect(trigger).toBeFocused();
  return { image, input };
}

test("one scan serves distinct repeated captions, an icon and masked values without additional page requests", async ({ page, rig }) => {
  await openElements(page, rig);
  const noCapture = await scan(page, rig.site + "/first");
  expect(noCapture.preview).toBeUndefined();
  expect(noCapture.previewStatus.reason).toBe("disabled");
  expect(rig.captures).toEqual([]);
  await captureCheckbox(page).check();
  const result = await scan(page, rig.site + "/first");
  expect(result.previewStatus).toMatchObject({ reason: "available", available: 6 });
  expect(result.preview?.elementIds).toHaveLength(6);
  const found = page.getByRole("table", { name: "Discovered elements", exact: true });
  const repeated = found.getByRole("button", { name: "Preview Add to cart", exact: true });
  await expect(repeated).toHaveCount(2);
  const rename = found.getByRole("textbox", { name: "Rename button1", exact: true });
  await rename.fill("First cart");
  await rename.press("Tab");
  const selected = found.getByRole("checkbox", { name: "Select First cart", exact: true });
  await selected.check();
  const left = await preview(page, repeated.first()), right = await preview(page, repeated.last());
  expect(pixels(left.image, 207, 34, 51)).toBeGreaterThan(80);
  expect(left.input.contextPx).toBe(64);
  expect(pixels(right.image, 19, 87, 209)).toBeGreaterThan(80);
  expect(pixels(right.image, 255, 195, 46)).toBeGreaterThan(20);
  await preview(page, button(page, "Preview Open catalog"));
  const input = await preview(page, button(page, "Preview mask"));
  expect(pixels(input.image, 35, 43, 55)).toBeGreaterThan(100);
  expect(pixels(input.image, 0, 255, 0)).toBe(0);
  const outside = found.getByRole("row").filter({ hasText: "Below viewport" });
  await expect(outside.getByText("Outside captured bounds", { exact: true })).toBeVisible();
  await expect(outside.getByRole("button", { name: /^Preview/ })).toHaveCount(0);
  for (const label of ["Clipped control", "Obscured control"]) {
    const advisory = await preview(page, button(page, "Preview " + label));
    expect(pixels(advisory.image, 255, 195, 46)).toBeGreaterThan(20);
  }
  const initialPreview = page.waitForResponse(response => response.url().endsWith("/discovery-elements/preview"));
  await repeated.first().click();
  await initialPreview;
  const margin = page.getByLabel("Context margin");
  for (const contextPx of ["0", "256"]) {
    const waiting = page.waitForResponse(response => response.url().endsWith("/discovery-elements/preview"));
    await margin.selectOption(contextPx);
    const response = await waiting;
    const crop = PNG.sync.read(await response.body());
    expect(response.request().postDataJSON().contextPx).toBe(Number(contextPx));
    if (contextPx === "0") expect(crop.width).toBeLessThan(left.image.width);
    else expect(crop.width).toBeGreaterThan(left.image.width);
    expect(pixels(crop, 255, 195, 46)).toBeGreaterThan(20);
  }
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("Context limited");
  await button(page, "Close preview").click();
  expect((await preview(page, repeated.first())).input.contextPx).toBe(256);
  await expect(selected).toBeChecked();
  expect(rig.captures).toEqual(["/first"]);
  expect(rig.requests).toEqual(["/first", "/first"]);
  for (const invalid of [{ url: rig.site + "/second" }, { elementId: randomUUID() }, { reviewId: randomUUID() }, { observationId: "../image.png" }])
    expect((await rig.post("discovery-elements/preview", { ...left.input, ...invalid })).status()).toBe(404);
  await button(page, "Save selected elements").click();
  await expect(page.getByText("Saved 1 element.", { exact: true })).toBeVisible();
  const files = await readdir(join(rig.root, "discovery-elements"));
  const saved = await readFile(join(rig.root, "discovery-elements", files[0]), "utf8");
  expect(saved).not.toMatch(/preview|SYNTHETIC_INPUT_SENTINEL|data:image/i);
  const released = page.waitForResponse(response => response.url().endsWith("/releaseReview"));
  await button(page, "Flows").click();
  await released;
  expect((await rig.post("discovery-elements/preview", left.input)).status()).toBe(404);
  await page.reload();
  await button(page, "Discovery").click();
  await page.getByRole("button", { name: "Scan a single page", exact: true }).click();
  await captureCheckbox(page).check();
  await scan(page, rig.site + "/first");
  expect((await preview(page, repeated.first())).input.contextPx).toBe(256);
});

test("paint-only animation keeps exact crops at the inventory cap and a busy input only loses its own preview", async ({page,rig})=>{
  await openElements(page,rig);
  await captureCheckbox(page).check();
  const large = await scan(page,rig.site+"/colour");
  expect(large.previewStatus).toMatchObject({scanned:200,available:200});
  expect(new Set(large.preview.elementIds).size).toBe(200);
  const left = await preview(page, button(page,"Preview Card 1"));
  expect(pixels(left.image,207,34,51)).toBeGreaterThan(100);
  expect(pixels(left.image,0,255,0)).toBe(0);
  for (let i=0;i<3;i++) {
    const right = await preview(page, button(page,"Preview Card 5"));
    expect(pixels(right.image,22,128,69)).toBeGreaterThan(100);
    expect(pixels(right.image,207,34,51)).toBe(0);
  }
  const busy = await scan(page,rig.site+"/busy-input");
  expect(busy.previewStatus).toMatchObject({scanned:101,available:100});
  expect(Object.values(busy.previewStatus.targets)).toEqual(["unstable"]);
  const current = await preview(page, button(page,"Preview Card 1"));
  expect(pixels(current.image,0,255,0)).toBe(0);
  expect(rig.captures).toEqual(["/colour","/busy-input"]);
});

test("a reflow induced by extended capture falls back once to a fresh viewport",async({page,rig})=>{
  await openElements(page,rig);
  await captureCheckbox(page).check();
  const report = await scan(page,rig.site+"/extended-reflow");
  expect(rig.captures).toEqual(["/extended-reflow","/extended-reflow"]);
  expect(rig.captureHeights[0]).toBeGreaterThan(rig.captureHeights[1]);
  expect(report.previewStatus.coverage.type).toBe("viewport");
  expect(report.previewStatus.available).toBeGreaterThan(0);
  expect(report.previewStatus.available).toBeLessThan(report.previewStatus.scanned);
  const first = await preview(page,button(page,"Preview Card 1"));
  expect(pixels(first.image,207,34,51)).toBeGreaterThan(100);
  expect(pixels(first.image,0,255,0)).toBe(0);
});

test("a delayed in-view thumbnail settles before the link region is captured", async ({ page, rig }) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  const result = await scan(page, rig.site + "/delayed-product");
  expect(result.previewStatus).toMatchObject({ available: 2 });
  const thumbnail = await preview(page, button(page, "Preview View product thumbnail"));
  expect(pixels(thumbnail.image, 23, 82, 201)).toBe(125 * 125);
  expect(rig.requests).toEqual(["/delayed-product", "/delayed-thumbnail.svg"]);
  expect(rig.captures).toEqual(["/delayed-product"]);
});

test("a bounded scan previews below-fold cards in their original layout and masks below-fold values", async ({ page, rig }) => {
  await openElements(page, rig);
  const url = rig.site + "/tall-cards";
  const plain = await scan(page, url);
  expect(plain.previewStatus).toMatchObject({ reason: "disabled", scanned: 4, available: 0 });
  expect(rig.captures).toEqual([]);

  await captureCheckbox(page).check();
  const report = await scan(page, url);
  expect(report.previewStatus).toMatchObject({ reason: "available", scanned: 4, available: 3,
    coverage: { type: "bounded", height: 2400, startY: 0 } });
  const top = await preview(page, button(page, "Preview Tall category"));
  const bottom = await preview(page, button(page, "Preview Below old viewport"));
  expect(top.image.height).toBeGreaterThan(424);
  expect(bottom.image.height).toBeGreaterThan(424);
  expect(pixels(top.image, 19, 87, 209)).toBeGreaterThan(100);
  expect(pixels(bottom.image, 207, 34, 51)).toBeGreaterThan(100);
  expect(pixels(bottom.image, 35, 43, 55)).toBeGreaterThan(100);
  expect(pixels(bottom.image, 251, 13, 247)).toBe(0);
  await expect(page.getByText(/Captured page y 0–2400 px/).first()).toBeVisible();
  const beyond = page.getByRole("row").filter({ hasText: "Beyond capture viewport" });
  await expect(beyond.getByText("Outside captured bounds", { exact: true })).toBeVisible();
  expect(rig.captures).toEqual(["/tall-cards"]);
  expect(rig.captureHeights).toEqual([2400]);
  expect(rig.requests).toEqual(["/tall-cards", "/tall-cards"]);
});

test("unverified document geometry falls back before taking its single viewport screenshot", async ({ page, rig }) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  const result = await scan(page, rig.site + "/tall-cards-fallback");
  expect(result.previewStatus).toMatchObject({ reason: "available", available: 1,
    coverage: { type: "viewport", height: 720, startY: 0, fallback: "geometry" } });
  await expect(page.getByText(/extended capture geometry could not be verified/).first()).toBeVisible();
  await preview(page, button(page, "Preview Tall category"));
  const below = page.getByRole("row").filter({ hasText: "Below old viewport" });
  await expect(below.getByText("Outside captured bounds", { exact: true })).toBeVisible();
  expect(rig.captures).toEqual(["/tall-cards-fallback"]);
  expect(rig.captureHeights).toEqual([720]);
});

test("a document clip retains CSS coordinates, fixed and sticky controls at DPR 2 from a settled scroll", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 2 });
  try {
    await page.route("http://example.invalid/fixture", route => route.fulfill({ contentType: "text/html", body: `<!doctype html><style>
      body {margin: 0; height: 3000px} button {border: 0; width: 40px; height: 40px}
      #fixed {position: fixed; top: 0; left: 0; background: #fa1414}
      #sticky {position: sticky; top: 20px; margin-left: 60px; background: #23c034}
      #below {position: absolute; top: 900px; left: 100px; transform: translateX(10px); background: #2548b8}
      #private {position: absolute; top: 1040px; left: 120px; width: 60px; height: 40px; background: #fb0df7}
      #partial {position: absolute; top: 2480px; left: 200px; background: #ce8224}
      #outside {position: absolute; top: 2550px; left: 240px}
      #nested {position: absolute; top: 1300px; left: 300px; width: 30px; height: 30px; overflow: auto}
      #nested button {background: #6a2cb1}
      @media (min-height: 600px) {#below {background: black}}
    </style><button id="fixed"></button><button id="sticky"></button><button id="below"></button>
    <div id="private" data-private>SYNTHETIC_PRIVATE_SENTINEL</div><button id="partial"></button>
    <button id="outside"></button><div id="nested"><button id="nested-control"></button></div>` }));
    await page.goto("http://example.invalid/fixture");
    await page.evaluate(() => new Promise<void>(resolve => {
      scrollTo(0, 110);
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    let captured: PreviewFrame | undefined, status: PreviewStatus | undefined;
    const selectors = ["#fixed", "#sticky", "#below", "#partial", "#outside", "#nested-control"];
    await observeWithPreview(page, "http://example.invalid/fixture", () => page.evaluate(values =>
      values.map(selector => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return { selector, bounds: { x, y, width, height } };
      }), selectors), geometry => geometry, Object.assign((frame: PreviewFrame) => { captured = frame; },
      { onStatus: (value: PreviewStatus) => { status = value; } }), true);
    expect(status).toMatchObject({ reason: "available", coverage: { type: "bounded", height: 2400, startY: 110 },
      targets: { "#outside": "outside" } });
    expect(captured?.viewport).toMatchObject({ dpr: 2, scrollY: 110, height: 480 });
    expect(captured?.targets.map(target => target.selector)).toEqual(selectors.filter(selector => selector !== "#outside"));
    const image = PNG.sync.read(captured!.image);
    expect([image.width, image.height]).toEqual([640, 2400]);
    for (const [x, y, red, green, blue] of [[10,10,250,20,20], [70,30,35,192,52], [120,800,37,72,184],
      [125,935,35,43,55], [210,2390,206,130,36], [305,1195,106,44,177]]) {
      const offset = (y * image.width + x) * 4;
      expect(Array.from(image.data.subarray(offset, offset + 3))).toEqual([red, green, blue]);
    }
    expect(pixels(image, 251, 13, 247)).toBe(0);
    expect(await page.evaluate(() => [scrollX, scrollY, innerWidth, innerHeight])).toEqual([0, 110, 640, 480]);
  } finally {
    await page.close();
  }
});

test("preview dialog follows crop size and keeps its close action and whole image in the viewport (#260)", async ({ page, rig }, testInfo) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  await scan(page, rig.site + "/first");
  const dialog = page.getByRole("dialog", { name: /Element preview/ });
  const img = dialog.getByRole("img");
  const margin = dialog.getByLabel("Context margin");
  const closePreview = button(page, "Close preview");
  const open = async (name: string) => {
    const pending = page.waitForResponse(response => response.url().endsWith("/discovery-elements/preview"));
    await button(page, name).click();
    expect((await pending).ok()).toBe(true);
    await expect(img).toBeVisible();
  };
  const resizeCrop = async (value: string) => {
    if (await margin.inputValue() !== value) {
      const pending = page.waitForResponse(response => response.url().endsWith("/discovery-elements/preview"));
      await margin.selectOption(value);
      expect((await pending).ok()).toBe(true);
    }
    await expect(img).toBeVisible();
  };
  const dimensions = () => dialog.evaluate(node => {
    const image = node.querySelector("img")!;
    const close = node.querySelector(".element-preview-header button")!;
    const body = node.querySelector(".element-preview-body")!;
    const d = node.getBoundingClientRect(), i = image.getBoundingClientRect(), c = close.getBoundingClientRect();
    return { width: d.width, height: d.height, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight,
      imageWidth: i.width, imageHeight: i.height,
      contained: d.left >= 0 && d.top >= 0 && d.right <= innerWidth + 1 && d.bottom <= innerHeight + 1 &&
        i.left >= d.left && i.top >= d.top && i.right <= d.right + 1 && i.bottom <= d.bottom + 1,
      closeAtTop: c.top >= d.top && c.bottom <= i.top && c.right <= d.right,
      scroll: Math.max(node.scrollHeight - node.clientHeight, body.scrollHeight - body.clientHeight,
        node.scrollWidth - node.clientWidth, body.scrollWidth - body.clientWidth) };
  });
  const checkFit = async () => {
    await expect.poll(async () => {
      const d = await dimensions();
      return d.naturalWidth > 0 && d.contained && d.closeAtTop && d.scroll <= 1 &&
        d.imageWidth <= d.naturalWidth + .5 && d.imageHeight <= d.naturalHeight + .5 &&
        Math.abs(d.imageHeight / d.imageWidth - d.naturalHeight / d.naturalWidth) < .03;
    }).toBe(true);
    const d = await dimensions();
    expect(d.width).toBeLessThanOrEqual(Math.max(320, d.imageWidth + 32) + 2);
    return d;
  };
  await page.setViewportSize({ width: 1280, height: 720 });
  await open("Preview Open catalog");
  await resizeCrop("0");
  const small = await checkFit();
  expect(small.imageWidth).toBe(small.naturalWidth);
  await testInfo.attach("small-preview", { body: await dialog.screenshot(), contentType: "image/png" });
  await resizeCrop("256");
  const expanded = await checkFit();
  expect(expanded.width).toBeGreaterThan(small.width);
  await closePreview.click();
  await expect(button(page, "Preview Open catalog")).toBeFocused();
  await open("Preview mask");
  await resizeCrop("0");
  await checkFit();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(button(page, "Preview mask")).toBeFocused();
  await scan(page, rig.site + "/tall-cards");
  await open("Preview Tall category");
  for (const size of [{width:1280,height:720}, {width:1366,height:768}, {width:1920,height:1080}]) {
    await page.setViewportSize(size);
    for (const context of ["0", "64", "256"]) {
      await resizeCrop(context);
      await checkFit();
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await checkFit();
  await testInfo.attach("tall-preview", { body: await dialog.screenshot(), contentType: "image/png" });
  await page.setViewportSize({ width: 360, height: 300 });
  await expect(closePreview).toBeInViewport();
  await closePreview.click();
  await expect(dialog).not.toBeVisible();
  expect(rig.captures).toEqual(["/first", "/tall-cards"]);
  expect(rig.requests).toEqual(["/first", "/tall-cards"]);
});

test("group previews retain their page ownership, isolate replacement and fail closed on unsafe or moving pages", async ({ page, rig }) => {
  await openElements(page, rig);
  const pages = ["/first", "/second", "/private", "/scrolled", "/moving"].map((path, i) => ({ label: "Page " + (i + 1), url: rig.site + path }));
  const saved = await (await rig.post("discovery-url-groups/save", { expectedRevision: 0, name: "Preview group", pages })).json() as { groups: { id: string }[] };
  await button(page, "Back to suite pages").click();
  await openDiscoverySuite(page, saved.groups[0].id);
  await captureCheckbox(page).check();
  await button(page, "Scan pages").click();
  await expect(page.getByText("5 of 5 scanned", { exact: true })).toBeVisible({ timeout: 20000 });
  const select = (index: number) => button(page, "Review " + pages[index].label + " · " + pages[index].url).click();
  const firstCart = () => page.getByRole("button", { name: "Preview Add to cart", exact: true }).first();
  await select(0);
  const groupSelection = page.getByRole("checkbox", { name: "Select button1", exact: true });
  await groupSelection.check();
  const left = await preview(page, firstCart());
  await select(1);
  const right = await preview(page, firstCart());
  expect(pixels(left.image, 207, 34, 51)).toBeGreaterThan(80);
  expect(pixels(right.image, 22, 128, 69)).toBeGreaterThan(80);
  await select(2);
  const privateCrop = await preview(page, firstCart());
  const expanded = await rig.post("discovery-elements/preview", { ...privateCrop.input, contextPx: 256 });
  const masked = PNG.sync.read(await expanded.body());
  expect(pixels(masked, 251, 13, 247)).toBe(0);
  expect(pixels(masked, 35, 43, 55)).toBeGreaterThan(200);
  await select(3);
  const scrolled = await preview(page, firstCart());
  expect(pixels(scrolled.image, 207, 34, 51)).toBeGreaterThan(80);
  await select(4);
  await expect(page.getByText("Page capture discarded", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Preview Add to cart$/ })).toHaveCount(0);
  expect(rig.captures).toEqual(["/first", "/second", "/private", "/scrolled", "/moving", "/moving"]);
  expect(rig.captureHeights).toEqual([720, 720, 720, 720, 720, 720]);
  const disk = await readFile(join(rig.root, "discovery-url-groups.json"), "utf8");
  expect(disk).not.toMatch(/NEARBY_PRIVATE_SENTINEL|SYNTHETIC_INPUT_SENTINEL|observationId|data:image/);
  await select(0);
  await expect(groupSelection).toBeChecked();
  await button(page, "Save selected elements").click();
  await expect(page.getByText("Saved 1 element.", { exact: true })).toBeVisible();
  await expect(firstCart()).toBeEnabled();
  const refreshed = page.waitForResponse(response => response.url().endsWith("/discovery-url-groups/scan"));
  await button(page, "Rescan page").click();
  await refreshed;
  await expect(firstCart()).toBeEnabled();
  const replaced = await rig.post("discovery-elements/preview", left.input);
  expect(replaced.status()).toBe(410);
  expect(await replaced.json()).toEqual({ reason: "replaced" });
  expect((await rig.post("discovery-elements/preview", right.input)).status()).toBe(200);
  await button(page, "Scan a single page").click();
  expect((await scan(page, rig.site + "/changing-mask")).previewStatus.reason).toBe("unstable");
  expect((await scan(page, rig.site + "/sensitive")).previewStatus.reason).toBe("sensitive");
  await expect(page.getByText("Sensitive context", { exact: true }).first()).toBeVisible();
  expect((await scan(page, rig.site + "/timeout")).previewStatus.reason).toBe("timeout");
  expect((await scan(page, rig.site + "/capture-error")).previewStatus.reason).toBe("capture-failed");
  await expect(page.getByRole("button", { name: /^Preview Add to cart$/ })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Select button1", exact: true }).check();
  await button(page, "Save selected elements").click();
  await expect(page.getByText("Saved 1 element.", { exact: true })).toBeVisible();
});

test("an explicit Flow Rescan offers one preview of the revealed state and releases it on close", async ({ page, rig }) => {
  const url = rig.site + "/first";
  const initial = await (await rig.post("discovery-elements/scan", { url })).json() as {
    scanId: string; elements: { id: string; description?: { text: string } }[];
  };
  const trigger = initial.elements.find(item => item.description?.text === "Open catalog");
  if (!trigger) throw Error("Missing reveal button in the fixture.");
  await rig.post("discovery-elements/save", { url, scanId: initial.scanId, expectedRevision: 0, selected: [{ id: trigger.id, name: "Open catalog" }] });
  const flow = await (await rig.post("manual-discovery-flows/save", { url, expectedRevision: 0, name: "Open catalog",
    steps: [{ id: randomUUID(), elementId: trigger.id, action: "click" }] })).json() as { flows: { id: string }[] };
  await openElements(page, rig);
  await button(page, "Back to suite pages").click();
  await button(page, "Flows").click();
  await page.getByLabel("Flow page URL", { exact: true }).fill(url);
  await button(page, "Create/Edit Flows").click();
  await page.getByLabel("Saved flow", { exact: true }).selectOption(flow.flows[0].id);
  await page.getByRole("button", { name: "Rescan after all steps", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: /Run.*scan for elements/ });
  await confirm.getByLabel("Capture previews for this public or synthetic page").check();
  await confirm.getByRole("button", { name: "Run and scan", exact: true }).click();
  const revealed = button(page, "Preview Continue shopping");
  await expect(revealed).toBeVisible({ timeout: 15000 });
  const requests = rig.requests.length;
  const output = await preview(page, revealed);
  expect(pixels(output.image, 255, 195, 46)).toBeGreaterThan(20);
  expect(rig.requests).toHaveLength(requests);
  expect(rig.captures).toEqual(["/first"]);
  await button(page, "Close observation").click();
  await expect.poll(async () => (await rig.post("discovery-elements/preview", output.input)).status()).toBe(404);
});

test("a queued scroll notification preserves an already settled viewport but a new scroll invalidates the image", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent('<div style="height:450px"></div><button>Target</button><div style="height:900px"></div>');
    await page.evaluate(async () => {
      scrollTo(0, 300);
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });

    async function captureAfterScroll(offset: number) {
      let frame: PreviewFrame | undefined;
      await observeWithPreview(page, page.url(), () => page.evaluate(scrollOffset => {
        scrollTo(0, scrollOffset);
        document.dispatchEvent(new Event("scroll"));
        const { x, y, width, height } = document.querySelector("button")!.getBoundingClientRect();
        return [{ selector: "button", bounds: { x, y, width, height } }];
      }, offset), geometry => geometry, captured => { frame = captured; });
      return frame;
    }

    expect((await captureAfterScroll(300))?.viewport.scrollY).toBe(300);
    expect(await captureAfterScroll(310)).toBeUndefined();
  } finally {
    await page.close();
  }
});

test("stable targets survive unrelated animation and a same-bounds replacement is rejected", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent('<style>@keyframes tint{to{background:#eea}}</style><div id="banner" style="animation:tint .2s infinite alternate">Before</div><button id="keep">Keep</button><button id="replace">Replace</button>');
    const screenshot = page.screenshot.bind(page);
    page.screenshot = async options => {
      await page.evaluate(() => {
        document.querySelector("#banner")!.textContent = "After";
        const target = document.querySelector("#replace")!;
        target.replaceWith(target.cloneNode(true));
      });
      return screenshot(options);
    };
    let result: PreviewFrame | undefined;
    let diagnostic: PreviewStatus | undefined;
    await observeWithPreview(page, page.url(), () => page.evaluate(() => ["#keep", "#replace"].map(selector => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return { selector, bounds: { x, y, width, height } };
    })), geometry => geometry, Object.assign((frame: PreviewFrame) => { result = frame; },
      { onStatus: (status: PreviewStatus) => { diagnostic = status; } }));
    expect(result?.targets.map(target => target.selector)).toEqual(["#keep"]);
    expect(diagnostic?.targets?.["#replace"]).toBe("unstable");
  } finally {
    await page.close();
  }
});

test("boxless private regions and private top-layer content prevent image retention", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
  try {
    const control = '<button id="target" style="position:absolute;top:15px;left:15px">Target</button>';
    for (const privateRegion of [
      '<div data-private style="display:contents"><div style="height:40px;background:#fb0df7">SYNTHETIC_SECRET</div></div>',
      '<div data-private><div popover id="private-popup" style="height:40px;background:#fb0df7">SYNTHETIC_SECRET</div></div><script>document.querySelector("#private-popup").showPopover()</script>',
    ]) {
      await page.setContent(control + privateRegion);
      let retained = false;
      let reason: PreviewStatus["reason"] | undefined;
      await observeWithPreview(page, page.url(), () => page.evaluate(() => {
        const { x, y, width, height } = document.querySelector("#target")!.getBoundingClientRect();
        return [{ selector: "#target", bounds: { x, y, width, height } }];
      }), geometry => geometry, Object.assign(() => { retained = true; },
        { onStatus: (status: PreviewStatus) => { reason = status.reason; } }));
      expect(retained).toBe(false);
      expect(reason).toBe("unsupported");
    }

    await page.setContent(control + '<div data-private><div popover id="private-popup">SYNTHETIC_SECRET</div></div>');
    const screenshot = page.screenshot.bind(page);
    page.screenshot = async options => {
      const popover = page.locator("#private-popup");
      await popover.evaluate(node => (node as HTMLElement).showPopover());
      const image = await screenshot(options);
      await popover.evaluate(node => (node as HTMLElement).hidePopover());
      return image;
    };
    let retained = false, reason: PreviewStatus["reason"] | undefined;
    await observeWithPreview(page, page.url(), () => page.evaluate(() => {
      const { x, y, width, height } = document.querySelector("#target")!.getBoundingClientRect();
      return [{ selector: "#target", bounds: { x, y, width, height } }];
    }), geometry => geometry, Object.assign(() => { retained = true; },
      { onStatus: (status: PreviewStatus) => { reason = status.reason; } }));
    expect(retained).toBe(false);
    expect(reason).toBe("unstable");
  } finally {
    await page.close();
  }
});

test("advisory crops retain exact coordinates through occlusion, clipping, transforms and cosmetic animations", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 2 });
  try {
    await page.setContent("<style>\nbody {margin:0;background:#fff} a,button {background:#2070b0;color:white;border:0;padding:0;}\n.box {position:absolute;display:block;width:100px;height:40px}\n#single {top:20px;left:20px}#one-point {position:absolute;top:24px;left:33px;width:6px;height:5px;background:#db3116}\n#fully {top:20px;left:150px}#cover {position:absolute;top:20px;left:150px;width:100px;height:40px;background:#db3116}\n#partial {top:100px;left:-20px}#tiny {top:100px;left:150px;width:.5px;height:.75px}\n#transform {top:100px;left:250px;transform:translateX(15px)}\n#clip-parent {position:absolute;top:160px;left:20px;width:55px;height:25px;overflow:hidden;clip-path:inset(0 .5px);}\n#moving-fill {top:210px;left:200px;animation:shade .4s linear infinite alternate}\n@keyframes shade {to {background:#572ca3}}\n#wrap {position:absolute;top:265px;left:20px;width:82px;font:15px sans-serif}\n#outside {top:650px;left:20px}#zero {top:100px;left:280px;width:0}\n#masked {position:absolute;top:100px;left:400px;background:#f00085}\n</style>\n<button class=\"box\" id=\"single\">One-point overlap</button><div id=\"one-point\"></div>\n<button class=\"box\" id=\"fully\">Fully covered</button><div id=\"cover\"></div>\n<button class=\"box\" id=\"partial\">Partial bounds</button><button class=\"box\" id=\"tiny\"></button>\n<button class=\"box\" id=\"transform\">Transformed</button><div id=\"clip-parent\"><button class=\"box\" id=\"clipped\">Clipped</button></div>\n<button class=\"box\" id=\"moving-fill\">Animated fill</button><div id=\"wrap\"><a id=\"multiline\" href=\"/other\">A wide name short</a></div>\n<button class=\"box\" id=\"outside\">Outside</button><button class=\"box\" id=\"zero\"></button>\n<div id=\"masked\" data-private><button id=\"inside\" style=\"background:#f00085\">SYNTHETIC_SENTINEL</button></div>");
    const selectors = ["#single", "#fully", "#partial", "#tiny", "#transform", "#clipped", "#moving-fill", "#multiline", "#outside", "#zero", "#inside"];
    let captured: PreviewFrame | undefined, status: PreviewStatus | undefined;
    await observeWithPreview(page, page.url(), () => page.evaluate(values => values.map(selector => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return { selector, bounds: { x, y, width, height } };
    }), selectors), geometry => geometry, Object.assign((frame: PreviewFrame) => { captured = frame; },
      { onStatus: (result: PreviewStatus) => { status = result; } }));
    expect(status?.targets).toEqual({ "#outside": "outside", "#zero": "no-area" });
    expect(captured?.targets.map(target => target.selector)).toEqual(selectors.filter(selector => !["#outside", "#zero"].includes(selector)));
    const frame = captured!;
    expect(frame.viewport.dpr).toBe(2);
    const store = createElementPreviewStore();
    const reviewId = randomUUID();
    const elements = frame.targets.map(target => ({ id: randomUUID(), locator: { selector: target.selector } }));
    const retained = store.retain(reviewId, page.url(), frame, elements)!;
    function cropFor(selector: string, contextPx: number) {
      const element = elements.find(item => item.locator.selector === selector)!;
      const output = store.read({ reviewId, url: page.url(), observationId: retained.id, elementId: element.id, contextPx }, () => true);
      if (!output || !("image" in output)) throw Error("Missing crop for " + selector);
      return { ...output, pixels: PNG.sync.read(output.image) };
    }
    try {
      for (const selector of ["#single", "#fully", "#transform", "#clipped", "#moving-fill", "#multiline"])
        expect(pixels(cropFor(selector, 64).pixels, 255, 195, 46)).toBeGreaterThan(0);
      const covered = cropFor("#fully", 0);
      expect([covered.pixels.width, covered.pixels.height]).toEqual([100, 40]);
      expect(pixels(covered.pixels, 219, 49, 22)).toBeGreaterThan(3000);
      const partiallyCovered = cropFor("#single", 0);
      expect(pixels(partiallyCovered.pixels, 219, 49, 22)).toBeGreaterThan(20);
      expect(pixels(partiallyCovered.pixels, 32, 112, 176)).toBeGreaterThan(2500);

      const partial = cropFor("#partial", 0);
      expect(partial.region.clipped).toBe(true);
      expect([partial.pixels.width, partial.pixels.height]).toEqual([80, 40]);
      expect([...partial.pixels.data.subarray(10 * 80 * 4, 10 * 80 * 4 + 4)]).toEqual([32, 112, 176, 255]);
      expect(pixels(partial.pixels, 255, 195, 46)).toBeGreaterThan(0);
      const faint = cropFor("#tiny", 0);
      expect([faint.pixels.width, faint.pixels.height]).toEqual([1, 1]);
      const original = PNG.sync.read(frame.image);
      const offset = (100 * original.width + 150) * 4;
      expect(faint.pixels.data).toEqual(original.data.subarray(offset, offset + 4));

      const privacyRegion = cropFor("#inside", 256);
      expect(privacyRegion.region.redacted).toBe(true);
      expect(pixels(privacyRegion.pixels, 240, 0, 133)).toBe(0);
      expect(pixels(privacyRegion.pixels, 35, 43, 55)).toBeGreaterThan(100);
    } finally {
      store.clear();
    }
  } finally {
    await page.close();
  }
});

test("a compositor movement restored before the final observation still rejects the affected preview", async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    await page.setContent('<button id="keep">Keep</button><button id="moving">Moving</button>');
    const screenshot = page.screenshot.bind(page);
    page.screenshot = async options => {
      await page.locator("#moving").evaluate(async node => {
        const animation = node.animate([{ transform: "none" }, { transform: "translateX(24px)" }], 100);
        animation.pause();
        animation.currentTime = 60;
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      const image = await screenshot(options);
      await page.locator("#moving").evaluate(node => node.getAnimations().forEach(animation => animation.cancel()));
      return image;
    };
    let captured: PreviewFrame | undefined, diagnostic: PreviewStatus | undefined;
    await observeWithPreview(page, page.url(), () => page.evaluate(() => ["#keep", "#moving"].map(selector => {
      const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
      return { selector, bounds: { x, y, width, height } };
    })), geometry => geometry, Object.assign((frame: PreviewFrame) => { captured = frame; },
      { onStatus: (status: PreviewStatus) => { diagnostic = status; } }));
    expect(captured?.targets.map(target => target.selector)).toEqual(["#keep"]);
    expect(diagnostic?.targets?.["#moving"]).toBe("unstable");
  } finally {
    await page.close();
  }
});

test("redaction refusals show the enforced check without capturing any image", async ({ page, rig }) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  for (const [path, detail, label] of [
    ["/boxless-mask", "mask-geometry", "Redaction bounds unavailable"],
    ["/top-layer", "top-layer", "Browser overlay blocks capture"],
    ["/blocked-mask-style", "mask-style", "Redaction could not be applied"],
  ]) {
    const result = await scan(page, rig.site + path);
    expect(result.previewStatus).toMatchObject({ reason: "unsupported", detail, available: 0 });
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /^Preview / })).toHaveCount(0);
  }
  expect(rig.captures).toEqual([]);
});

test("one layout shift recovers previews from a fresh observation on the same visit", async ({ page, rig }) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  const report = await scan(page, rig.site + "/mask-reflow-once");
  expect(report.previewStatus.reason).toBe("available");
  expect(rig.captures).toEqual(["/mask-reflow-once", "/mask-reflow-once"]);
  expect(rig.requests.filter(path => path === "/mask-reflow-once")).toHaveLength(1);
  const masked = await preview(page, button(page, "Preview mask"));
  expect(pixels(masked.image, 35, 43, 55)).toBeGreaterThan(100);
  expect(pixels(masked.image, 0, 255, 0)).toBe(0);
});

test("preview reports a protected-region reflow without retaining a shifted image", async ({ page, rig }) => {
  await openElements(page, rig);
  await captureCheckbox(page).check();
  const report = await scan(page, rig.site + "/mask-ancestor-reflow");
  expect(report.previewStatus).toMatchObject({ reason: "unstable", detail: "mask-moved", available: 0 });
  expect(report.elements.length).toBeGreaterThan(0);
  expect(rig.captures).toEqual(["/mask-ancestor-reflow", "/mask-ancestor-reflow"]);
  await expect(page.getByText(/Protected regions moved during capture/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Preview / })).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Select button1", exact: true }).check();
  await button(page, "Save selected elements").click();
  await expect(page.getByText("Saved 1 element.", { exact: true })).toBeVisible();
});
