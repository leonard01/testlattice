import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const multiPageFixturePort = 3203;

const pages = new Map([
  ["/", {
    title: "Project setup",
    body: `<label for="project-name">Project name</label>
      <input id="project-name" type="text" value="Sample project" autocomplete="off">
      <label for="environment">Environment</label>
      <select id="environment"><option>Sandbox</option><option>Staging</option></select>
      <label class="choice"><input id="diagnostics" type="checkbox"> Include diagnostics</label>
      <div class="actions"><a id="open-catalog" href="/catalog">Open catalog</a>
        <button id="reset" type="button">Reset demo</button></div>
      <output id="setup-status" role="status"></output>`,
    script: `const setup = read('setup');
      const name = byId('project-name');
      const environment = byId('environment');
      const diagnostics = byId('diagnostics');
      name.value = setup.name || name.defaultValue;
      if (setup.environment) environment.value = setup.environment;
      diagnostics.checked = Boolean(setup.diagnostics);
      byId('open-catalog').addEventListener('click', () => {
        write('setup', { name: name.value.trim() || name.defaultValue, environment: environment.value, diagnostics: diagnostics.checked });
        sessionStorage.removeItem(key('package'));
        sessionStorage.removeItem(key('review'));
      });
      byId('reset').addEventListener('click', () => {
        for (const part of ['setup', 'package', 'review']) sessionStorage.removeItem(key(part));
        name.value = name.defaultValue;
        environment.selectedIndex = 0;
        diagnostics.checked = false;
        byId('setup-status').textContent = 'Demo reset';
      });`,
  }],
  ["/catalog", {
    title: "Package catalog",
    body: `<p id="catalog-project" role="status"></p>
      <label for="search">Filter packages</label>
      <input id="search" type="search" autocomplete="off">
      <label for="sort">Sort packages</label>
      <select id="sort"><option value="featured">Featured</option><option value="name">Name</option></select>
      <fieldset><legend>Choose a package</legend>
        <div id="packages">
          <label class="choice" data-package="Standard"><input id="standard" type="radio" name="package" value="Standard" checked> Standard</label>
          <label class="choice" data-package="Analytics"><input id="analytics" type="radio" name="package" value="Analytics"> Analytics</label>
          <label class="choice" data-package="Archive"><input id="archive" type="radio" name="package" value="Archive"> Archive</label>
        </div>
      </fieldset>
      <output id="catalog-status" role="status"></output>
      <div class="actions"><button id="open-details" type="button">Open package details</button>
        <a class="back" href="/">Back to setup</a></div>`,
    script: `const setup = read('setup');
      byId('catalog-project').textContent = setup.name ? 'Project: ' + setup.name + ' · ' + setup.environment : 'Open this page from Project setup to carry a project forward.';
      const packages = byId('packages');
      const featured = Array.from(packages.children);
      const search = byId('search');
      const sort = byId('sort');
      const open = byId('open-details');
      const selected = () => featured.find(row => !row.hidden && row.querySelector('input').checked);
      if (!setup.name) open.disabled = true;
      function filter() {
        const matches = featured.filter(row => row.dataset.package.toLowerCase().includes(search.value.trim().toLowerCase()));
        for (const row of featured) row.hidden = !matches.includes(row);
        const ordered = sort.value === 'name' ? [...featured].sort((a, b) => a.dataset.package.localeCompare(b.dataset.package)) : featured;
        packages.append(...ordered);
        if (!selected() && matches.length) matches[0].querySelector('input').checked = true;
        open.disabled = !setup.name || !selected();
        byId('catalog-status').textContent = matches.length + ' packages shown';
      }
      search.addEventListener('input', filter);
      sort.addEventListener('change', filter);
      open.addEventListener('click', () => {
        write('package', { name: selected().dataset.package });
        sessionStorage.removeItem(key('review'));
        location.assign('/details');
      });`,
  }],
  ["/details", {
    title: "Package details",
    body: `<p id="package-name" role="status"></p>
      <label for="seats">Seats per item</label>
      <input id="seats" type="number" min="1" max="20" value="1" required>
      <label for="channel">Release channel</label>
      <select id="channel"><option>Stable</option><option>Preview</option></select>
      <label for="notes">Package notes</label>
      <textarea id="notes" rows="2" maxlength="500"></textarea>
      <label class="choice"><input id="notifications" type="checkbox" role="switch"> Enable notifications</label>
      <div class="actions"><button id="add-item" type="button">Add item</button></div>
      <section aria-labelledby="items-heading">
        <h2 id="items-heading">Selected items</h2><ol id="selected-items" aria-label="Selected items"></ol>
        <output id="item-status" role="status">0 items selected</output>
      </section>
      <div class="actions"><a id="open-review" href="/review" hidden>Open review</a>
        <a class="back" href="/catalog">Back to catalog</a></div>`,
    script: `const selected = read('package');
      byId('package-name').textContent = selected.name ? 'Package: ' + selected.name : 'Choose a package in the catalog to start a selection.';
      const rows = byId('selected-items');
      const next = byId('open-review');
      const add = byId('add-item');
      const seats = byId('seats');
      const channel = byId('channel');
      const items = new Map();
      let nextNumber = 1;
      add.disabled = !selected.name;
      function update() {
        byId('item-status').textContent = items.size + ' items selected';
        next.hidden = !items.size;
      }
      add.addEventListener('click', () => {
        if (!seats.reportValidity()) return;
        if (!Number.isInteger(seats.valueAsNumber)) return;
        const id = nextNumber++;
        const item = { id, seats: seats.valueAsNumber, channel: channel.value };
        items.set(id, item);
        const row = document.createElement('li');
        row.dataset.itemId = String(id);
        row.append('Item ' + id + ' · ' + item.seats + ' seats · ' + item.channel + ' ');
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.addEventListener('click', () => { items.delete(id); row.remove(); update(); });
        row.append(remove);
        rows.append(row);
        update();
      });
      next.addEventListener('click', () => write('review', {
        packageName: selected.name, items: Array.from(items.values()), notes: byId('notes').value,
        notifications: byId('notifications').checked,
      }));`,
  }],
  ["/review", {
    title: "Review setup",
    body: `<section aria-labelledby="summary-heading"><h2 id="summary-heading">Project summary</h2>
        <p id="review-project"></p><p id="review-package"></p><ul id="review-items"></ul><p id="review-options"></p><p id="review-notes"></p></section>
      <label for="reference">Confirmation reference</label>
      <input id="reference" type="text" autocomplete="off">
      <label for="review-date">Review date</label>
      <input id="review-date" type="date">
      <label class="choice"><input id="reviewed" type="checkbox"> I reviewed the setup</label>
      <div class="actions"><button id="confirm-setup" type="button" disabled>Confirm setup</button>
        <a class="back" href="/details">Back to package details</a></div>
      <output id="confirmation" role="status"></output>`,
    script: `const setup = read('setup');
      const review = read('review');
      const ready = Boolean(setup.name && review.items?.length);
      byId('review-project').textContent = setup.name ? 'Project: ' + setup.name + ' · ' + setup.environment : 'No project selected';
      byId('review-package').textContent = ready ? 'Package: ' + review.packageName : 'Add items in Package details before confirming.';
      if (ready) byId('review-options').textContent = 'Diagnostics: ' + (setup.diagnostics ? 'on' : 'off') + ' · Notifications: ' + (review.notifications ? 'on' : 'off');
      for (const item of review.items || []) {
        const row = document.createElement('li');
        row.dataset.itemId = String(item.id);
        row.textContent = 'Item ' + item.id + ' · ' + item.seats + ' seats · ' + item.channel;
        byId('review-items').append(row);
      }
      if (ready && review.notes) byId('review-notes').textContent = 'Notes: ' + review.notes;
      const confirm = byId('confirm-setup');
      const reviewed = byId('reviewed');
      const reference = byId('reference');
      function update() { confirm.disabled = !ready || !reviewed.checked || !reference.value.trim(); }
      reviewed.addEventListener('change', update);
      reference.addEventListener('input', update);
      confirm.addEventListener('click', () => {
        const date = byId('review-date').value;
        byId('confirmation').textContent = 'Confirmed ' + setup.name + ' · ' + reference.value.trim() + (date ? ' · ' + date : '');
      });`,
  }],
]);

function renderPage(page: { title: string; body: string; script: string }, number: number) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${page.title} | Project setup demo</title>
    <style>
      * { box-sizing:border-box; } [hidden] { display:none !important; }
      body { margin:0; background:#f2f6f5; color:#16312c; font:1rem/1.5 system-ui,sans-serif; }
      main { max-width:48rem; margin:clamp(1rem,5vw,3rem) auto; padding:clamp(1rem,4vw,2.5rem); border:1px solid #c5d8d3; border-radius:1rem; background:white; }
      h1 { font-size:clamp(1.7rem,4vw,2.6rem); line-height:1.1; margin:.25rem 0 1.5rem; } h2 { font-size:1.1rem; }
      label { display:block; margin-top:.65rem; font-weight:600; } .choice { display:flex; align-items:center; gap:.5rem; }
      input:not([type=checkbox],[type=radio]), select, textarea { display:block; width:100%; max-width:30rem; min-height:2.6rem;
        border:1px solid #789893; border-radius:.4rem; background:#fff; color:inherit; padding:.45rem .65rem; font:inherit; }
      fieldset { border:1px solid #98b2ad; border-radius:.5rem; margin:1rem 0; max-width:30rem; }
      .actions { display:flex; flex-wrap:wrap; gap:.65rem; margin:1rem 0; }
      button, .actions a { display:inline-block; border:1px solid #246658; border-radius:.45rem; background:#185748;
        color:white; text-decoration:none; padding:.55rem .8rem; font:600 1rem system-ui,sans-serif; cursor:pointer; }
      .actions .back { background:white; color:#185748; } button:disabled { opacity:.6; cursor:default; }
      :focus-visible { outline:3px solid #976419; outline-offset:3px; }
      output:not(:empty) { display:block; padding:.55rem .75rem; border-left:3px solid #246658; background:#e6f3ee; }
      li { margin:.4rem 0; } .progress { color:#3d645c; margin:0; }
      @media (max-width:48rem) { main { margin-inline:.6rem; } }
    </style></head><body><main><p class="progress">Project setup demo · Page ${number} of ${pages.size}</p>
    <h1>${page.title}</h1>${page.body}
    <aside><button id="show-current-page" type="button">Show current page</button>
      <output id="current-page-status" role="status"></output></aside></main>
    <script>
      const byId = id => document.getElementById(id);
      const key = part => 'testlattice-multi-page:' + part;
      const read = part => JSON.parse(sessionStorage.getItem(key(part)) || '{}');
      const write = (part, data) => sessionStorage.setItem(key(part), JSON.stringify(data));
      byId('show-current-page').addEventListener('click', () => {
        byId('current-page-status').textContent = 'Current page: ' + document.querySelector('h1').textContent;
      });
      ${page.script}
    </script></body></html>`;
}

export function createMultiPageFixture() {
  return createServer((request, response) => {
    const path = request.url ?? "";
    const page = pages.get(path);
    if (request.method !== "GET" || !page) return response.writeHead(404).end("Page unavailable");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(renderPage(page, [...pages.keys()].indexOf(path) + 1));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createMultiPageFixture().listen(multiPageFixturePort, "127.0.0.1", () => {
    console.log("Multi-page practice site at http://127.0.0.1:" + multiPageFixturePort + "/");
  });
}
