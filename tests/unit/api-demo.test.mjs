import test from "node:test";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import assert from "node:assert/strict";

test("API A-C scripted stock demonstration",async () => {
  const {stdout} = await promisify(execFile)(process.execPath,["scripts/demo-api.mjs"]);
  console.log(stdout);
  assert.match(stdout,/POST \/items 201/);
  assert.match(stdout,/GET \/items\/17 200/);
  assert.match(stdout,/Verified one stored item and reopened approved history/);
});

test("API D01-D08 scripted safeguards demonstration",async () => {
  const {stdout} = await promisify(execFile)(process.execPath,["scripts/demo-api-policy.mjs"]);
  console.log(stdout);
  assert.match(stdout,/unverified/);
  assert.match(stdout,/unauthorised target blocked, sent 0/);
  assert.ok(!stdout.includes("synthetic-marker"));
});
