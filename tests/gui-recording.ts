import { type Page, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Only the synthetic Development walkthrough opts into video and reading pauses.
// Keep normal regression on its original page with no delays or extra artifacts.
export async function walkthrough(fixture: Page) {
  const dir = process.env.GRAPHICAL_EVIDENCE;
  if (!dir) return {page: fixture, pause: async (_text: string) => {}, finish: async () => {}};
  const size = {width: 1500, height: 1020};
  const browser = fixture.context().browser();
  if (!browser) throw Error("Recording requires a browser");
  const page = await browser.newPage({
    viewport: size, recordVideo: {dir: test.info().outputPath("recording"), size}
  });
  const started = Date.now();
  const timestamp = () => new Date(Date.now() - started).toISOString().slice(11, 23);
  const captions = ["WEBVTT", ""];
  let cue: {start: string, text: string} | undefined;
  function endCue() {
    if (cue) captions.push(cue.start + " --> " + timestamp(), cue.text, "");
  }
  async function pause(text: string) {
    endCue();
    cue = {start: timestamp(), text};
    await page.waitForTimeout(2300);
  }
  async function finish() {
    endCue();
    const video = page.video();
    await page.close();
    if (!video) throw Error("Walkthrough was not recorded");
    await mkdir(dir!, {recursive: true});
    await video.saveAs(join(dir!, "package-journey.webm"));
    await writeFile(join(dir!, "package-journey.vtt"), captions.join("\n"));
  }
  return {page, pause, finish};
}
