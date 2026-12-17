// Read-only, disposable two-site fixture for the Group 2 acceptance checklist.
// Run with node scripts/group-two-demo.mjs. Stop both listeners with Ctrl+C.
import { createServer } from "node:http";

const shop = "http://127.0.0.1:3210/shop";
const pay = "http://localhost:3211/pay?item=2";

function fixture(port, pages) {
  createServer((req, res) => {
    const body = pages.get(req.url);
    if (req.method !== "GET" || !body) return res.writeHead(404).end();
    res.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control":"no-store"});
    res.end("<!doctype html><title>Group 2 practice</title>" + body);
  }).listen(port, "127.0.0.1");
}

fixture(3210, new Map([
  ["/shop", `<h1>Shop ready</h1>
    <a href="${pay}">Pay</a>
    <button type="button" onclick="location.href='/next'">Next</button>
    <button type="button" onclick="document.querySelector('p').textContent='Help displayed'">Help</button><p></p>`],
  ["/next", `<h1>Next page</h1><a href="${shop}">Back</a>`],
]));

fixture(3211, new Map([
  ["/pay?item=2", `<h1>Payment</h1><a href="${shop}">Return</a>
    <button type="button" onclick="document.querySelector('h1').textContent='Payment checked'">Confirm</button>`],
]));

console.log("Group 2 practice sites", shop, pay);
