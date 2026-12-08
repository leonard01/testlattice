import { spawn } from "node:child_process";

const { DISCOVERY_VAULT_KEY, GROQ_API_KEY, ...demoEnv } = process.env;
const capabilityPort = "3202";
const servers = [
  { label: "Demo", file: "dist/demo/server.js", url: "http://127.0.0.1:3000" },
  { label: "Review", file: "dist/review-server.js", url: "http://127.0.0.1:3100", env: process.env },
  { label: "Authentication fixture", file: "dist/demo/discovery-auth-fixture.js", url: "http://127.0.0.1:3200/login" },
  { label: "Elements fixture", file: "dist/demo/discovery-elements-fixture.js", url: "http://127.0.0.1:3201", args: process.argv.slice(2) },
  { label: "Capability laboratory", file: "scripts/capability-site.mjs", url: `http://127.0.0.1:${capabilityPort}`, env: { ...demoEnv, CAPABILITY_PORT: capabilityPort } },
  { label: "Multi-page practice site", file: "dist/demo/multi-page-fixture.js", url: "http://127.0.0.1:3203/" },
];
const children = [];
let shuttingDown = false;

function stopAll(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill();
  }
  process.exitCode = exitCode;
}

for (const server of servers) {
  const child = spawn(process.execPath, [server.file, ...(server.args ?? [])], {
    cwd: process.cwd(),
    stdio: ["inherit", "inherit", "inherit"],
    env: server.env ?? demoEnv,
    windowsHide: false,
  });
  children.push(child);
  child.on("error", (error) => {
    console.error(`[${server.label}] could not start at ${server.url}:`, error.message);
    stopAll(1);
  });
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.error(`[${server.label}] exited (${signal ?? code}) at ${server.url}. Stopping the demo servers.`);
      stopAll(code && code !== 0 ? code : 1);
    }
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stopAll());
}
