import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { discoveryDemoAttachment } from "../discovery-flow-control-policy.js";
import { discoverySharedControlsFixture } from "./discovery-shared-controls-fixture.js";

function longJourneyPage(visit: number) {
  const next = visit + 1;
  return `<!doctype html><h1>Journey visit ${visit}</h1>
    <p id="progress"></p>
    ${visit < 52 ? '<a id="continue" href="/long-journey/' + next + '">Continue to visit ' + next + '</a>' : ''}
    <script>
      const visit = ${visit};
      const history = visit === 1 ? [] : JSON.parse(sessionStorage.getItem("long-journey") || "[]");
      history.push(visit);
      const inOrder = history.every((value, index) => value === index + 1) && history.length === visit;
      document.getElementById("progress").textContent = inOrder
        ? "Completed " + visit + " visits in order" : "Journey history is incomplete";
      document.getElementById("continue")?.addEventListener("click", () =>
        sessionStorage.setItem("long-journey", JSON.stringify(history)));
    </script>`;
}

/** Loopback fixture for the Discovery acceptance checklist. */
export function createDiscoveryElementsFixture(variant: () => "original" | "append" | "remove" | "failed" = () => "original", omitFlowButton = false, expandFlow: () => boolean = () => false,
  replaceIdentityTarget = false) {
  return createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    const sharedFixture = discoverySharedControlsFixture(request.url ?? "");
    if (sharedFixture) return response.end(sharedFixture);
    const journeyPage = /^\/long-journey\/([1-9]\d?)$/.exec(request.url ?? "");
    if (journeyPage) {
      const visit = Number(journeyPage[1]);
      if (visit <= 52) return response.end(longJourneyPage(visit));
    }
    if (request.url === "/two-page/start") return response.end(`<!doctype html><h1>Choose an item</h1>
      <p>Item added</p>
      <button id="add-item" type="button" onclick="document.body.dataset.wrongPageAction = 'true'">Add item</button>
      <a id="details-link" href="/two-page/details">Open details link</a>
      <button id="details-button" type="button">Open details button</button>
      <script>
        document.getElementById('details-link').addEventListener('click', () => sessionStorage.setItem('two-page-item', 'link'));
        document.getElementById('details-button').addEventListener('click', () => {
          sessionStorage.setItem('two-page-item', 'button');
          location.assign('/two-page/details');
        });
      </script>`);
    if (request.url === "/two-page/details") return response.end(`<!doctype html><h1>Item details</h1>
      <main id="item-details"><output id="item-result" role="status"></output></main>
      <p id="item-echo"></p>
      <script>
        const source = sessionStorage.getItem('two-page-item');
        const details = document.getElementById('item-details');
        const result = document.getElementById('item-result');
        const echo = document.getElementById('item-echo');
        if (source) {
          const button = document.createElement('button');
          button.id = 'add-item';
          button.type = 'button';
          button.textContent = 'Add item';
          const clear = document.createElement('button');
          clear.id = 'clear-item';
          clear.type = 'button';
          clear.textContent = 'Clear item';
          clear.onclick = () => {
            result.textContent = 'Item cleared';
            details.dataset.cleared = 'true';
          };
          button.onclick = () => {
            details.dataset.addedFrom = source;
            details.dataset.addCount = String(Number(details.dataset.addCount ?? 0) + 1);
            result.textContent = 'Item added';
            echo.textContent = 'Item added';
            details.append(clear);
          };
          details.prepend(button);
        } else result.textContent = 'Choose an item on the start page first';
      </script>`);
    if (request.url === "/other") return response.end("<!doctype html><button>Other page</button>");
    if (request.url === "/repeated-controls") return response.end(`<!doctype html><h1>Item queue</h1>
      <button type="button" id="add-queue-item">Add item</button>
      <ol id="queue-items" aria-label="Queued items"></ol>
      <output id="queue-status" role="status">No items</output>
      <script>
        const list = document.getElementById('queue-items');
        const status = document.getElementById('queue-status');
        let nextId = 1;
        document.getElementById('add-queue-item').onclick = () => {
          const id = nextId++;
          const row = document.createElement('li');
          row.dataset.itemId = String(id);
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.textContent = 'Remove';
          remove.onclick = () => { row.remove(); status.textContent = 'Removed item ' + id; };
          row.append('Item ' + id + ' ', remove);
          list.append(row);
          status.textContent = 'Added item ' + id;
        };
      </script>`);
    if (request.url === "/element-identification") return response.end(`<!doctype html><h1>Element identification fixture</h1>
      <label>Task <input placeholder="Optional task" value="fixture-entered-task"></label>
      <section aria-labelledby="shipping-heading"><h2 id="shipping-heading">Shipping details</h2>
        <button id="shipping-save" type="button" onclick="document.querySelector('output').textContent = 'Shipping saved'">Save</button>
      </section>
      <section><h2>Billing details</h2>
        <button id="billing-save" type="button" onclick="document.querySelector('output').textContent = 'Billing saved'">Save</button>
      </section>
      <button type="button" aria-label="Preview order"><svg aria-hidden="true" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg></button>
      <button type="button"></button>
      <label>Password <input type="password" aria-label="Suppress this credential caption" value="fixture-entered-password"></label>
      <input autocomplete="one-time-code" placeholder="Suppress this code caption" value="fixture-entered-code">
      <input placeholder="Reference number" value="fixture-entered-reference">
      <button type="button">&lt;img src=x onerror=alert(1)&gt;</button>
      <button type="button">Long observed label Long observed label Long observed label Long observed label Long observed label Long observed label Long observed label Long observed label Long observed label Long observed label </button>
      <button type="button" aria-labelledby="caption-reference"></button>
      <span id="caption-reference">Linked caption<span hidden> Suppress hidden caption</span><span contenteditable>Suppress editable caption</span></span>
      <button type="button" data-private>Suppress marked caption</button>
      <div role="combobox" aria-labelledby="custom-value" aria-expanded="false" tabindex="0">
        <span id="custom-value">Selected violet variant</span>
      </div>
      <input type="button" value="&lt;img src=x onerror=alert(2)&gt;">
      <input type="button" data-private value="Suppress native caption">
      <section><h2>Account sign-in</h2>
        <div><span>Account username</span><input autocomplete="username" value="fixture-entered-username"></div>
        <div><span id="confirm-password-caption">Confirm password<span role="status">Suppress live caption</span></span>
          <input type="password" aria-labelledby="confirm-password-caption" value="fixture-entered-confirmation"></div>
        <div><label>Password: sample-copy <input type="password" value="fixture-entered-reflection"></label></div>
        <div><input name="username" aria-label="Suppress this username attribute" value="fixture-entered-raw"
          placeholder="Suppress this username placeholder"></div>
        <div data-private><label>Suppress marked username <input autocomplete="username" value="fixture-entered-marked"></label></div>
        <div><span>adjacent-opaque-value</span><input autocomplete="username" value="fixture-entered-opaque"></div>
      </section>
      <output aria-label="Result">Waiting for action</output>`);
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
    if (request.url === "/dynamic-elements" || request.url === "/delayed-discovery") {
      const delayed = request.url === "/delayed-discovery";
      return response.end(`<!doctype html><h1>Additional task fields</h1>
      <button id="show-extra" type="button">Reveal fields</button>
      <button id="later-action" type="button">Continue editing</button>
      <label>Existing detail <input id="existing-detail" hidden disabled readonly></label>
      <button id="original-target" type="button">Review draft</button>
      <section id="extra-fields" aria-label="Additional fields"></section>
      <output id="extra-status" role="status">Waiting for fields</output>
      <output id="later-status">Waiting for later action</output>
      <script>
        function enableExistingField() {
          const field = document.getElementById('existing-detail');
          field.hidden = field.disabled = field.readOnly = false;
        }
        let preparing = false;
        function revealControls() {
          if (!preparing) return;
          preparing = false;
          enableExistingField();
          const target = document.getElementById('extra-fields');
          if (target.childElementCount) return;
          const label = document.createElement('label');
          const input = document.createElement('input');
          input.id = 'late-note';
          label.append('Additional note ', input);
          target.append(label);
          document.getElementById('extra-status').textContent = 'Extra fields ready';
        }
        document.getElementById('later-action').addEventListener('click', () => {
          document.getElementById('later-status').textContent = 'Later action ran';
          ${delayed ? "revealControls();" : ""}
        });
        document.getElementById('show-extra').addEventListener('click', () => {
          ${delayed ? "" : "enableExistingField();"}
          document.getElementById('original-target').textContent = 'Archive draft';
          preparing = true;
          setTimeout(revealControls, ${delayed ? 2600 : 300});
        });
      </script>`);
    }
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
    if (request.url === "/element-previews" || request.url === "/element-previews-next") {
      const cards = request.url === "/element-previews" ? ["Red gloves", "Blue boots"] : ["Red bag", "Blue coat"];
      return response.end(
        "<!doctype html><main style=\"font:16px sans-serif;padding:10px\"><h1>Preview practice</h1>" +
        "<article style=\"display:inline-block;background:#cf2233;color:white;padding:30px\"><h2>" + cards[0] + "</h2><button>Add to cart</button></article> " +
        "<article style=\"display:inline-block;background:#1357d1;color:white;padding:30px\"><h2>" + cards[1] + "</h2><button>Add to cart</button></article>" +
        "<p><button id=open aria-label=\"Open catalog\" onclick=\"document.getElementById('details').hidden=false\">&#x2605;</button> " +
        "<label>Search <input id=search value=\"SYNTHETIC-PREVIEW-INPUT\" style=\"color:lime;background:lime\"></label></p>" +
        "<section id=details hidden><h2>Catalog details</h2><button id=continue>Continue shopping</button></section>" +
        "<button hidden>Hidden control</button><button style=\"position:absolute;top:1900px\">Below viewport</button></main>",
      );
    }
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
