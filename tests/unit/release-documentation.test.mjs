import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

test("release changelog preserves the suite pages and reusable flows release", async () => {
  const changelog = await readFile("CHANGELOG.md", "utf8");
  const releases = changelog.split(/^## /m);
  const prior = releases.findIndex(section => section.startsWith("[0.3.7]"));
  assert.ok(prior > 0);
  assert.ok(releases[prior - 1].startsWith("[0.3.8]"));
  assert.ok(releases[prior + 1].startsWith("[0.3.6]"));
  assert.match(releases[prior], /\[Suite pages and flow walkthrough\]\(docs\/group-flows-and-transfer.md\)/);
});

test("the README, examples and capture register resolve local file links", async () => {
  const guides = (await readdir("docs/examples")).filter(name => name.endsWith(".md"));
  const files = ["README.md","docs/examples/assets/README.md", ...guides.map(name => join("docs/examples",name))];
  for (const file of files) {
    const markdown = await readFile(file,"utf8");
    for (const match of markdown.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].split("#")[0];
      if (!target || /^\w+:/.test(target)) continue;
      await assert.doesNotReject(access(resolve(dirname(file),target)), file + " links to " + target);
    }
  }
});
