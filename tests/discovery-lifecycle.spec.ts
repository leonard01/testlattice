import { test } from "@playwright/test";
import { createServer } from "node:http";
import { createDiscoveryElementsFixture } from "../src/demo/discovery-elements-fixture.js";
import { createCapabilityServer } from "../scripts/capability-site.mjs";
import { closeFixture, exerciseDiscoveryLifecycle, listenOnLoopback, type Step } from "./helpers/discovery-lifecycle.js";

const click = (target: string): Step => ({ target, action: "click" });
const fill = (target: string, value: string): Step => ({ target, action: "fill", value });
const clear = (target: string): Step => ({ target, action: "clear" });
const text = (value: string): Step => ({ target: "Visible page text", action: "find-text", value });
const heading = (value: string): Step => ({ target: "Visible heading", action: "find-text", value });
const valueEffect = (selector: string, value: string) => ({ selector, event: "input", value });

test.describe("Discovery full UI lifecycle", () => {
  test.setTimeout(90_000);

  test("task-list · add a task and verify the fixture count", async ({ page, browser }) => {
    await exerciseDiscoveryLifecycle(page, browser, {
      id: "task-list", url: "http://127.0.0.1:3000/", controls: { "#task": "Task", 'button[type="submit"]': "Add task" },
      steps: [fill("#task", "Release checklist"), click('button[type="submit"]'), text("1 task, 0 completed")],
      state: { "[aria-label=Tasks] li span": "Release checklist", "[role=status]": "1 task, 0 completed", "#task": "" },
      effects: [valueEffect("#task", "Release checklist")], restartBeforeHistory: true,
    });
  });

  test("task-list-multiple · create two distinct tasks and verify list growth", async ({ page, browser }) => {
    const add = 'button[type="submit"]';
    await exerciseDiscoveryLifecycle(page, browser, {
      id: "task-list-multiple", url: "http://127.0.0.1:3000/", controls: { "#task": "Task", [add]: "Add task" },
      steps: [fill("#task", "Outline"), click(add), text("1 task, 0 completed"),
        fill("#task", "Review"), click(add), text("2 tasks, 0 completed")],
      state: { "[aria-label=Tasks] li:first-child span": "Outline", "[aria-label=Tasks] li:nth-child(2) span": "Review",
        "[role=status]": "2 tasks, 0 completed", "#task": "" },
      effects: [valueEffect("#task", "Outline"), valueEffect("#task", "Review")],
    });
  });

  test.describe("bundled Discovery fixture", () => {
    const fixture = () => createDiscoveryElementsFixture(undefined, false, () => true);

    test("dynamic-elements · discover a delayed field and replay the explicitly authored interaction @sanity", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "dynamic-elements", url: `${await listenOnLoopback(app)}/dynamic-elements`,
          controls: { "#show-extra": "Reveal fields", "#later-action": "Continue editing",
            "#existing-detail": "Saved detail", "#original-target": "Review draft" },
          steps: [click("#show-extra"), click("#later-action"), fill("#late-note", "Same-page evidence")],
          state: { "#extra-status": "Extra fields ready", "#late-note": "Same-page evidence", "#later-status": "Later action ran" },
          effects: [{ selector: "#show-extra", event: "click", value: "Reveal fields" },
            { selector: "#later-action", event: "click", value: "Continue editing" }, valueEffect("#late-note", "Same-page evidence")],
          discovery: { after: 1, target: "#late-note", label: "Additional note", alias: "Discovered note",
            state: { "#extra-status": "Extra fields ready", "#late-note": "", "#later-status": "Waiting for later action" } }, restartBeforeHistory: true,
        });
      } finally { await closeFixture(app); }
    });

    test("delayed discovery · use a five-second Rescan and replay with explicit readiness evidence", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "delayed-discovery", url: `${await listenOnLoopback(app)}/delayed-discovery`,
          controls: { "#show-extra": "Reveal fields", "#later-action": "Continue editing",
            "#existing-detail": "Saved detail", "#original-target": "Review draft" },
          steps: [click("#show-extra"), click("#later-action"), text("Extra fields ready"), fill("#late-note", "Delayed note evidence")],
          state: { "#extra-status": "Extra fields ready", "#late-note": "Delayed note evidence", "#later-status": "Later action ran" },
          effects: [{ selector: "#show-extra", event: "click", value: "Reveal fields" },
            { selector: "#later-action", event: "click", value: "Continue editing" }, valueEffect("#late-note", "Delayed note evidence")],
          discovery: { after: 1, target: "#late-note", label: "Additional note", alias: "Late note", windowMs: 5000,
            state: { "#extra-status": "Extra fields ready", "#late-note": "", "#later-status": "Waiting for later action" } }, restartBeforeHistory: true,
        });
      } finally { await closeFixture(app); }
    });

    test("element-identification · select the intended Save button and replay its distinct effect", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "element-identification", url: `${await listenOnLoopback(app)}/element-identification`,
          controls: { "#billing-save": "Save billing details" },
          steps: [click("#billing-save"), text("Billing saved")],
          state: { output: "Billing saved" },
          effects: [{ selector: "#billing-save", event: "click", value: "Save" }],
        });
      } finally { await closeFixture(app); }
    });

    test("scan-pagination · save controls from separate result pages and click in order", async ({ page, browser }) => {
      const app = fixture();
      const second = "button:nth-of-type(2)";
      const last = "button:nth-of-type(23)";
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "scan-pagination", url: `${await listenOnLoopback(app)}/`,
          controls: { [second]: "Second fixture button", [last]: "Final fixture button" },
          steps: [click(last), click(second)],
          state: { [last]: "Fixture button 23", [second]: "Fixture button 2" },
          effects: [{ selector: last, event: "click", value: "Fixture button 23" },
            { selector: second, event: "click", value: "Fixture button 2" }],
        });
      } finally { await closeFixture(app); }
    });

    test("expanded-flow · long mixed flow with a late mismatch and skipped action", async ({ page, browser }) => {
      const app = fixture();
      const checkbox = "#task-result ~ section input[type=checkbox]";
      const mainCheckbox = "body > label input[type=checkbox]";
      const add = "button[type=button]";
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "expanded-flow", url: `${await listenOnLoopback(app)}/flow`, controls: {
            "#task": "Task", [add]: "Add task", [mainCheckbox]: "Mark complete", "textarea": "Notes", [checkbox]: "Reviewed",
          },
          steps: [fill("#task", "Audit fixture"), click(add), text("Audit fixture"),
            { target: mainCheckbox, action: "check" }, { target: mainCheckbox, action: "uncheck" }, clear("#task"),
            fill("textarea", "Reviewed notes"), { target: checkbox, action: "check" }, heading("Flow authoring fixture"),
            text("Deliberately absent result"), { target: checkbox, action: "uncheck" }],
          failure: 9,
          state: { "#task-result": "Audit fixture", "#task": "", [mainCheckbox]: false, "textarea": "Reviewed notes", [checkbox]: true },
          effects: [valueEffect("#task", "Audit fixture"), { selector: mainCheckbox, event: "change", value: true },
            { selector: mainCheckbox, event: "change", value: false }, valueEffect("#task", ""), valueEffect("textarea", "Reviewed notes")],
        });
      } finally { await closeFixture(app); }
    });

    test("order-controls · select exact option, radio and number", async ({ page, browser }) => {
      const app = fixture();
      const bag = 'input[name="packing"][value="bag"]';
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "order-controls", url: `${await listenOnLoopback(app)}/controls`, controls: {
            "#delivery": "Delivery", [bag]: "Bag", "#quantity": "Quantity", "#summary": "Show order",
          },
          steps: [{ target: "#delivery", action: "select-option", value: "Express" }, { target: bag, action: "select-radio" },
            { target: "#quantity", action: "enter-number", value: "3" }, click("#summary"), text("Express / bag / 3")],
          state: { "#delivery": "today", [bag]: true, "#quantity": "3", output: "Express / bag / 3" },
        });
      } finally { await closeFixture(app); }
    });

    test("order-limit · reject an out-of-range number before changing it", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "order-limit", url: `${await listenOnLoopback(app)}/controls`, controls: {
            "#delivery": "Delivery", "#quantity": "Quantity", "#summary": "Show order",
          },
          steps: [{ target: "#delivery", action: "select-option", value: "Express" },
            { target: "#quantity", action: "enter-number", value: "11" }, click("#summary")],
          failure: 1, assertionFailure: false,
          state: { "#delivery": "today", "#quantity": "1", output: "" },
        });
      } finally { await closeFixture(app); }
    });

    test("prototype-controls · extended flow with value, state and file checks", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "prototype-controls", url: `${await listenOnLoopback(app)}/prototype-controls`, controls: {
            "#volume": "Volume", "#delivery-date": "Delivery date", "#delivery-time": "Delivery time", "#label-colour": "Label colour",
            "#show-values": "Show values", "#delivery-details summary": "Delivery details", "#delivery-alerts": "Delivery alerts",
            "#show-states": "Show states", "#demo-attachment": "Demo attachment",
          },
          steps: [{ target: "#volume", action: "set-slider", value: "6" }, { target: "#delivery-date", action: "set-date", value: "2026-08-12" },
            { target: "#delivery-time", action: "set-time", value: "12:30" }, { target: "#label-colour", action: "set-color", value: "#336699" },
            click("#show-values"), text("6 / 2026-08-12 / 12:30 / #336699"),
            { target: "#delivery-details summary", action: "expand" }, { target: "#delivery-alerts", action: "turn-on" }, click("#show-states"), text("Expanded / On"),
            { target: "#delivery-details summary", action: "collapse" }, { target: "#delivery-alerts", action: "turn-off" }, click("#show-states"), text("Collapsed / Off"),
            { target: "#demo-attachment", action: "attach-demo-file" }, text("discovery-demo.txt / Discovery demo sample")],
          state: { "#values": "6 / 2026-08-12 / 12:30 / #336699", "#delivery-details": false, "#delivery-alerts": false,
            "#states": "Collapsed / Off", "#attachment": "discovery-demo.txt / Discovery demo sample" },
          effects: [{ selector: "#delivery-alerts", event: "change", value: true }, { selector: "#delivery-alerts", event: "change", value: false }],
        });
      } finally { await closeFixture(app); }
    });

    for (const [id, index] of [["heading-shown", 1], ["heading-absent", 2]] as const) {
      test(`${id} · distinguish a heading from matching status text`, async ({ page, browser }) => {
        const app = fixture();
        const target = `body > button:nth-of-type(${index})`;
        try {
          await exerciseDiscoveryLifecycle(page, browser, {
            id, url: `${await listenOnLoopback(app)}/headings`, controls: { [target]: "Show outcome" },
            steps: [click(target), heading("Task details")], ...(index === 2 && { failure: 1 }),
            state: { "#details": index === 1 ? "Task details" : null, "#notification": index === 2 ? "Task details" : "" },
          });
        } finally { await closeFixture(app); }
      });
    }

    test("scoped-area · observe text and promote the selected results area", async ({ page, browser }) => {
      const app = fixture();
      const add = "body > button:first-of-type";
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "scoped-area", url: `${await listenOnLoopback(app)}/text-areas`, controls: { "#task": "Task", [add]: "Add task" },
          steps: [fill("#task", "Review evidence"), click(add), text("")],
          area: { name: "Tasks", sample: "Review evidence", expected: "Review evidence" },
          state: { "ul li": "Review evidence", "[role=status]": "Review evidence" },
        });
      } finally { await closeFixture(app); }
    });

    test("scoped-area-mismatch · reject exact text shown only outside Tasks", async ({ page, browser }) => {
      const app = fixture();
      const add = "body > button:first-of-type";
      const notify = "body > button:nth-of-type(2)";
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "scoped-area-mismatch", url: `${await listenOnLoopback(app)}/text-areas`,
          controls: { "#task": "Task", [add]: "Add task", [notify]: "Notify only" },
          steps: [fill("#task", "List item"), click(add), fill("#task", "Notification only"), click(notify), text("")],
          area: { name: "Tasks", sample: "List item", expected: "Notification only" }, failure: 4,
          state: { "ul li": "List item", "[role=status]": "Notification only" },
        });
      } finally { await closeFixture(app); }
    });

    test("target-identity · execute the intended original control", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "target-identity", url: `${await listenOnLoopback(app)}/target-identity`, controls: { "#primary": "Save draft" },
          steps: [click("#primary"), text("Action performed: Save draft")],
          state: { "#result": "Action performed: Save draft" },
        });
      } finally { await closeFixture(app); }
    });

    test("target-identity-pair · keep distinct saved controls in order", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "target-identity-pair", url: `${await listenOnLoopback(app)}/target-identity-multiple`,
          controls: { "#primary": "Save draft", "#secondary": "Open draft" },
          steps: [click("#secondary"), click("#primary"), text("Action performed: Save draft")],
          state: { "#result": "Action performed: Save draft" },
          effects: [{ selector: "#secondary", event: "click", value: "Open draft" },
            { selector: "#primary", event: "click", value: "Save draft" }],
        });
      } finally { await closeFixture(app); }
    });

    test("other-page · scope the saved flow to its original URL", async ({ page, browser }) => {
      const app = fixture();
      try {
        await exerciseDiscoveryLifecycle(page, browser, {
          id: "other-page", url: `${await listenOnLoopback(app)}/other`, controls: { button: "Other page" },
          steps: [click("button"), text("Other page")], state: { button: "Other page" },
          effects: [{ selector: "button", event: "click", value: "Other page" }],
        });
      } finally { await closeFixture(app); }
    });
  });

  test("standalone-inputs · fill and clear five HTML input types", async ({ page, browser }) => {
    const values = {
      text: "Notebook", email: "sample@example.test", search: "Search example", tel: "0123456789", url: "https://example.test/",
    };
    const controls = Object.entries(values).map(([type, value]) => ({ type, selector: `#input-${type}`, value }));
    const app = createServer((_request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html>${controls.map(({ type }) => `<label>${type} <input id="input-${type}" type="${type}"></label>`).join("")}`);
    });
    try {
      await exerciseDiscoveryLifecycle(page, browser, {
        id: "standalone-inputs", url: `${await listenOnLoopback(app)}/`,
        controls: Object.fromEntries(controls.map(({ selector, type }) => [selector, `${type} input`])),
        steps: controls.flatMap(({ selector, value }) => [fill(selector, value), clear(selector)]),
        state: Object.fromEntries(controls.map(({ selector }) => [selector, ""])),
        effects: controls.flatMap(({ selector, value }) => [valueEffect(selector, value), valueEffect(selector, "")]),
      });
    } finally { await closeFixture(app); }
  });

  test("native-editable · fill and clear a textarea and editable content", async ({ page, browser }) => {
    const app = createCapabilityServer();
    try {
      await exerciseDiscoveryLifecycle(page, browser, {
        id: "native-editable", url: `${await listenOnLoopback(app)}/native`,
        controls: { "#native-notes": "Notes", "#editable": "Editable note" },
        steps: [fill("#native-notes", "Synthetic notes"), clear("#native-notes"), fill("#editable", "Edited note"), clear("#editable")],
        state: { "#native-notes": "", "#editable": "" },
        effects: [valueEffect("#native-notes", "Synthetic notes"), valueEffect("#native-notes", ""),
          valueEffect("#editable", "Edited note"), valueEffect("#editable", "")],
      });
    } finally { await closeFixture(app); }
  });

  test("native-form-refusal · block a text field in a password form before filling it", async ({ page, browser }) => {
    const app = createCapabilityServer();
    const textInput = '[data-testid="native-text"]';
    try {
      await exerciseDiscoveryLifecycle(page, browser, {
        id: "native-form-refusal", url: `${await listenOnLoopback(app)}/native`,
        controls: { [textInput]: "Inventory text" }, steps: [fill(textInput, "Synthetic text")], failure: 0, assertionFailure: false,
        failureReason: "This control belongs to a form with a password or sensitive field. Discovery verification blocks this interaction.", state: { [textInput]: "" },
      });
    } finally { await closeFixture(app); }
  });

  const labJourneys: { path: string; scenario: Omit<Parameters<typeof exerciseDiscoveryLifecycle>[2], "url"> }[] = [
    { path: "/", scenario: { id: "lab-home", controls: { "#save-record": "Save record" },
      steps: [click("#save-record"), text("Saved")], state: { "#save-result": "Saved" } } },
    { path: "/widgets", scenario: { id: "widget-accordion", controls: { "#shipping-toggle": "Shipping", "#returns-toggle": "Returns" },
      steps: [click("#shipping-toggle"), text("Delivery takes three days"), click("#returns-toggle"), text("Returns accepted within 30 days")],
      state: { "#shipping-panel": "Delivery takes three days", "#returns-panel": "Returns accepted within 30 days" } } },
    { path: "/interactions", scenario: { id: "covered-action", controls: { "#cover-toggle": "Remove overlay", "#covered-action": "Covered action" },
      steps: [click("#cover-toggle"), click("#covered-action"), text("Covered action clicked")],
      state: { "#overlay": null, "#state-result": "Covered action clicked" } } },
    { path: "/contexts", scenario: { id: "load-records", controls: { "#load-more": "Load records" },
      steps: [click("#load-more"), text("4 records loaded"), click("#load-more"), text("6 records loaded")],
      state: { "#load-result": "6 records loaded", "#infinite-items p:last-child": "Loaded record 6" },
      scanLimitations: ["Child frames are not traversed.", "Open shadow roots are detected but not traversed; closed roots are not observable."] } },
  ];

  for (const { path, scenario } of labJourneys) {
    test(`${scenario.id} · capability laboratory ${path}`, async ({ page, browser }) => {
      const app = createCapabilityServer();
      try { await exerciseDiscoveryLifecycle(page, browser, { ...scenario, url: `${await listenOnLoopback(app)}${path}` }); }
      finally { await closeFixture(app); }
    });
  }

  test("same-page-link · activate a link with an observable in-page effect", async ({ page, browser }) => {
    const app = createServer((_request, response) => response.end(`<!doctype html><a id="status-link" href="/" onclick="event.preventDefault();document.getElementById('result').textContent='Link activated'">Open status</a><output id="result">Waiting</output>`));
    try {
      await exerciseDiscoveryLifecycle(page, browser, {
        id: "same-page-link", url: `${await listenOnLoopback(app)}/`, controls: { "#status-link": "Open status" },
        steps: [click("#status-link"), text("Link activated")], state: { "#result": "Link activated" },
      });
    } finally { await closeFixture(app); }
  });
});
