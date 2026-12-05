import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { discoveryDemoAttachment } from "../discovery-flow-control-policy.js";

/** Loopback fixture for the Discovery acceptance checklist. */
export function createDiscoveryElementsFixture(variant: () => "original" | "append" | "remove" | "failed" = () => "original", omitFlowButton = false, expandFlow: () => boolean = () => false,
  replaceIdentityTarget = false) {
  return createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/other") return response.end("<!doctype html><button>Other page</button>");
    if (request.url === "/target-identity" || request.url === "/target-identity-multiple") return response.end(`<!doctype html><h1>Discovery target identity fixture</h1>
      <main><section><button id="primary" type="button" onclick="document.getElementById('result').textContent = 'Action performed: ' + this.textContent.trim()">
        ${replaceIdentityTarget ? "Archive draft" : "Save draft"}
      </button>${request.url === "/target-identity-multiple" ? `<button id="secondary" type="button">${replaceIdentityTarget ? "Preview draft" : "Open draft"}</button>` : ""}</section>
      <output id="result" aria-label="Action performed">Waiting for action</output></main>`);
    if (request.url === "/headings") return response.end(`<!doctype html><h1>Task list</h1>
      <button type="button" onclick="document.getElementById('details').hidden = false">Show details</button>
      <button type="button" onclick="document.getElementById('notification').textContent = 'Task details'">Notify only</button>
      <h2 id="details" hidden>Task <strong>details</strong></h2>
      <div id="notification" role="status"></div>`);
    if (request.url === "/text-areas") return response.end(`<!doctype html><h1>Task results</h1>
      <label>Task <input id="task"></label>
      <button type="button" onclick="showTask(true)">Add task</button>
      <button type="button" onclick="showTask(false)">Notify only</button>
      <h2 id="tasks-heading">Tasks</h2><ul aria-labelledby="tasks-heading"></ul>
      <div role="status" aria-label="Notifications"></div>
      <script>
        function showTask(add) {
          const text = document.getElementById('task').value;
          document.querySelector('[role=status]').textContent = text;
          if (add) {
            const item = document.createElement('li');
            item.textContent = text;
            document.querySelector('ul').append(item);
          }
        }
      </script>`);
    if (request.url === discoveryDemoAttachment.page) return response.end(`<!doctype html><h1>Prototype Discovery controls</h1>
      <label>Volume <input id="volume" type="range" min="0" max="10" step="2" value="2"></label>
      <label>Delivery date <input id="delivery-date" type="date" min="2026-01-01" max="2026-12-31"></label>
      <label>Delivery time <input id="delivery-time" type="time" min="09:00" max="17:00" step="900"></label>
      <label>Label colour <input id="label-colour" type="color" value="#000000"></label>
      <button type="button" id="show-values">Show values</button>
      <output id="values" aria-label="Saved values"></output>
      <details id="delivery-details"><summary>Delivery details</summary><p>Delivery instructions</p></details>
      <label>Delivery alerts <input id="delivery-alerts" type="checkbox" role="switch"></label>
      <button type="button" id="show-states">Show states</button>
      <output id="states" aria-label="Control states"></output>
      <label>Sample file <input id="${discoveryDemoAttachment.inputId}" type="file" accept="text/plain"></label>
      <output id="attachment" aria-label="Attached file"></output>
      <script>
        document.getElementById('show-values').onclick = () => {
          document.getElementById('values').textContent = ['volume', 'delivery-date', 'delivery-time', 'label-colour']
            .map(id => document.getElementById(id).value).join(' / ');
        };
        document.getElementById('show-states').onclick = () => {
          const expanded = document.getElementById('delivery-details').open;
          const on = document.getElementById('delivery-alerts').checked;
          document.getElementById('states').textContent = (expanded ? 'Expanded' : 'Collapsed') + ' / ' + (on ? 'On' : 'Off');
        };
        document.getElementById('${discoveryDemoAttachment.inputId}').onchange = async event => {
          const file = event.target.files[0];
          document.getElementById('attachment').textContent = file ? file.name + ' / ' + await file.text() : '';
        };
      </script>`);
    if (request.url === "/controls") return response.end(`<!doctype html><h1>Native form controls</h1>
      <label>Delivery <select id="delivery"><option value="later">Standard</option><option value="today">Express</option><option disabled>Unavailable</option></select></label>
      <fieldset><legend>Packaging</legend>
        <label><input type="radio" name="packing" value="box" checked> Box</label>
        <label><input type="radio" name="packing" value="bag"> Bag</label>
      </fieldset>
      <label>Quantity <input id="quantity" type="number" min="1" max="10" step="1" value="1"></label>
      <button type="button" id="summary">Show order</button>
      <output aria-label="Order summary"></output>
      <script>
        document.getElementById('summary').onclick = () => {
          document.querySelector('output').textContent = [
            document.getElementById('delivery').selectedOptions[0].label,
            document.querySelector('input[name=packing]:checked').value,
            document.getElementById('quantity').value,
          ].join(' / ');
        };
      </script>`);
    if (request.url === "/flow") return response.end(`<!doctype html><h1>Flow authoring fixture</h1>
      <label>Task <input id="task" type="text"></label>
      ${omitFlowButton ? "" : '<button type="button" onclick="document.getElementById(\'task-result\').textContent = document.getElementById(\'task\').value">Add task</button>'}
      <label>Mark complete <input type="checkbox"></label>
      <label>Dummy password <input type="password"></label>
      <label>Dummy code <input type="text" autocomplete="one-time-code"></label>
      <label>Dummy username <input type="text" autocomplete="username"></label>
      <label>Category <select><option>Sample</option></select></label>
      <output id="task-result"></output>
      ${expandFlow() ? `<section><label>Title <input type="text"></label>
        <label>Reference <input type="text"></label>
        <label>Notes <textarea></textarea></label>
        <label>Reviewed <input type="checkbox"></label></section>` : ""}`);
    const state = variant();
    if (request.url !== "/" || state === "failed") return response.writeHead(404).end("Page unavailable");
    const count = state === "append" ? 24 : state === "remove" ? 22 : 23;
    response.end("<!doctype html><h1>Discovery fixture</h1>" + Array.from({ length: count }, (_, index) =>
      `<button type="button">Fixture button ${index + 1}</button>`).join(""));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const variant = process.argv[2] === "--append" ? "append" : process.argv[2] === "--remove" ? "remove" : "original";
  createDiscoveryElementsFixture(() => variant, process.argv.includes("--flow-missing"), () => process.argv.includes("--flow-expanded"),
    process.argv.includes("--identity-replacement")).listen(3201, "127.0.0.1", () => {
    console.log("Discovery fixture at http://127.0.0.1:3201/");
    console.log("Manual flow fixture at http://127.0.0.1:3201/flow");
    console.log("Native form controls at http://127.0.0.1:3201/controls");
    console.log("Prototype Discovery controls at http://127.0.0.1:3201/prototype-controls");
    console.log("Discovery target identity fixture at http://127.0.0.1:3201/target-identity");
  });
}
