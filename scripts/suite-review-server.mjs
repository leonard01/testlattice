// Isolated process so the restart test cannot inherit an in-memory editor.
import {once} from "node:events";
import {chromium} from "playwright";
import {createReviewServer} from "../dist/review-server.js";

const browser=await chromium.launch();
const server=await createReviewServer(process.argv[2],browser);
server.listen(Number(process.argv[3]),"127.0.0.1");
await once(server,"listening");
process.send({port:server.address().port});
await once(process,"message");
server.closeAllConnections();
await new Promise(done=>server.close(done));
await browser.close();
process.disconnect();
