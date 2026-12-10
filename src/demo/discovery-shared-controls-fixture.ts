export function discoverySharedControlsFixture(path: string) {
  const match = /^\/shared-controls\/(start|catalog|details|ambiguous)$/.exec(path);
  if (!match) return;
  const page = match[1];
  const help = '<button type="button" id="help-toggle">Show shared help</button>';
  const duplicate = '<button type="button" id="similar-help">Show shared help</button>';
  const compatible = page === "start" ? help : '<div class="header-actions">' + help +
    (page === "ambiguous" ? duplicate : "") + '</div>';
  const destination = page === "details" ? "catalog" : "start";
  return `<!doctype html><header>${compatible}
    <a id="group-home" href="/shared-controls/${destination}">Group home</a></header>
    <main><h1>Shared controls · ${page}</h1>${page === "details" ? '<section id="different-control"><button type="button" id="same-visual">Local details</button></section>' : ''}
      <p id="shared-result">Help is closed</p>
      <form data-private><button id="private-action" type="button">Private action</button></form>
    </main><footer>${page === "details" ? duplicate.replace("Show shared help", "Show details help") : ""}</footer>
    <script>
      document.getElementById("help-toggle").onclick = () =>
        document.getElementById("shared-result").textContent = "Shared help opened on ${page}";
    </script>`;
}
