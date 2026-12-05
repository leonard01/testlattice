import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

/** Loopback-only synthetic application for deterministic authentication acceptance. */
export function createDiscoveryAuthFixture(externalDestination?: string) {
  const accounts = new Map([
    ["standard@example.test", { password: "fixture-standard-password", role: "Member" }],
    ["admin@example.test", { password: "fixture-admin-password", role: "Administrator" }],
  ]);
  const sessions = new Map<string, string>();
  const phases = new Map<string, string>();
  const counters = { loginSubmissions: 0 };
  const redirect = (response: ServerResponse, path: string, status = 303) => response.writeHead(status, { Location: path }).end();
  const send = (response: ServerResponse, content: string, status = 200) => response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
  }).end(`<!doctype html><html lang="en"><title>Authentication fixture</title><main>${content}</main></html>`);
  async function fields(request: IncomingMessage) {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 8192) throw Error();
    }
    return new URLSearchParams(body);
  }
  const form = (action: string, mode: "full" | "username" | "password") => `<h1>Sign in</h1><form action="${action}" method="post">
    ${mode !== "password" ? '<label for="user">Email</label><input id="user" name="username" type="email" required>' : ""}
    ${mode !== "username" ? '<label for="pass">Password</label><input id="pass" name="password" type="password" required>' : ""}
    <button>${mode === "username" ? "Continue" : "Sign in"}</button></form>`;
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const cookie = /(?:^|; )fixture-session=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];
    const phase = /(?:^|; )fixture-phase=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];
    const role = cookie ? sessions.get(cookie) : undefined;
    try {
      if (request.method === "GET") {
        if (path === "/login") return send(response, form("/login", "full"));
        if (path === "/multi-login") return send(response, form("/multi-login", "username"));
        if (path === "/next") return send(response, form("/next", "password"));
        if (path === "/public-login") return send(response, form("/public-login", "full"));
        if (path === "/transient-login") return send(response, form("/transient-login", "full"));
        if (path === "/redirect-login") return send(response, form("/redirect-login", "full"));
        if (path === "/public") return send(response, "<h1>Public page</h1>");
        if (path === "/fixture-status") return send(response, `<h1>Login submissions</h1><p>${counters.loginSubmissions}</p>`);
        if (path === "/bad-login") return send(response, "<h1>Credentials rejected</h1>", 401);
        if (path === "/ambiguous-login") return send(response, form("/login", "full") + form("/login", "full"));
        if (path === "/dashboard" || path === "/account") {
          if (!role) return redirect(response, "/login");
          return send(response, path === "/dashboard" ? `<h1>Dashboard</h1><h2>${role}</h2><a href="/account">Account details</a><form action="/logout" method="post"><button>Sign out</button></form>` : `<h1>Account details</h1><h2>${role}</h2>`);
        }
      } else if (request.method === "POST") {
        if (path === "/logout") {
          if (cookie) sessions.delete(cookie);
          response.setHeader("Set-Cookie", "fixture-session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict");
          return redirect(response, "/login");
        }
        if (path === "/redirect-login" && externalDestination) return redirect(response, "/redirect-hop", 307);
        if (path === "/redirect-hop" && externalDestination) return redirect(response, externalDestination, 307);
        if (path === "/public-login") return redirect(response, "/public");
        if (path === "/transient-login") return send(response, "<h1>Dashboard</h1>");
        const body = await fields(request);
        if (path === "/multi-login") {
          const token = randomUUID();
          phases.set(token, body.get("username") ?? "");
          response.setHeader("Set-Cookie", `fixture-phase=${token}; Path=/next; HttpOnly; SameSite=Strict`);
          return redirect(response, "/next");
        }
        if (path === "/login" || path === "/next") {
          counters.loginSubmissions++;
          const account = accounts.get(path === "/next" ? phases.get(phase ?? "") ?? "" : body.get("username") ?? "");
          if (path === "/next" && phase) phases.delete(phase);
          if (!account || body.get("password") !== account.password) return redirect(response, "/bad-login");
          const session = randomUUID();
          sessions.set(session, account.role);
          response.setHeader("Set-Cookie", `fixture-session=${session}; Path=/; HttpOnly; SameSite=Strict`);
          return redirect(response, "/dashboard");
        }
      }
      send(response, "<h1>Page unavailable</h1>", 404);
    } catch { send(response, "<h1>Bad fixture request</h1>", 400); }
  });
  return { server, counters };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createDiscoveryAuthFixture().server.listen(3200, "127.0.0.1", () => {
    console.log("Synthetic authentication fixture at http://127.0.0.1:3200/login");
  });
}
