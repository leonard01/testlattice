# 03 — Books to Scrape: reusable flows and composition

**Environment:** Public live sandbox · **Interface:** v0.3.7 · **Scope:** reviewed flow composition; no visual GUI builder yet · **Last execution of this exact guide:** pending

## Goal

Use two ordinary saved flows as building blocks in a three-page catalogue journey, add an individual verification, approve two tests and run them as a suite. This is read-only browsing; no login, purchase or cart change is needed.

## Before you start

Open [TestLattice](http://127.0.0.1:3100/) and [Books to Scrape](https://books.toscrape.com/). The site can change or be unavailable. Verify the exact title and UPC on the intended page before treating them as test expectations.

## Discover pages

Create the suite `Books to Scrape` through **Discovery → Elements → New suite**, enter Home, choose **Find linked pages**, add Travel and create the suite. Scan Travel, add the product link from Suggested pages, and scan the product page. If needed use **Manage pages** to add the exact address. Mark Travel as an additional starting page so its flow can be verified independently.

| Page | Exact URL | Save this control |
| --- | --- | --- |
| Home | https://books.toscrape.com/ | Travel |
| Travel | https://books.toscrape.com/catalogue/category/books/travel_2/index.html | A Summer In Europe (text link) |
| Book details | https://books.toscrape.com/catalogue/a-summer-in-europe_458/index.html | No interaction required for text checks |

Choose uniquely reviewed links, not arbitrary duplicate elements.

## Build and compose

Open **Test Management → Manage reusable flows**, choose the suite/page group, then **New flow**. Add each row using **Page for the next step**, the saved element or Visible page text, and **Insert step**. Save the two flows separately and verify each.

| Flow | Page | Action | Expected text |
| --- | --- | --- | --- |
| Open Travel | Home | Click Travel | — |
| Open Travel | Travel | Find text | Travel |
| Check travel book | Travel | Click A Summer In Europe | — |
| Check travel book | Book details | Find text | A Summer In Europe |
| Check travel book | Book details | Find text | cc1936a9f4e93477 |

Create another flow named `Browse and check travel book`. In **Saved flow to insert**, choose Open Travel and **Add flow**, then Check travel book and **Add flow**. Add an individual Find text step on Book details with expected text `Product Information`. Expand the inserted flows to inspect their pinned revisions and steps. Save and **Verify with test run**.

Ordinary in-suite transitions are checked against the next step's expected page. The flow must not silently navigate to a different target or ignore a failed transition.

## Approve and run

In New Test, select Books to Scrape, Use saved flow and Open Travel. Name, generate, review, approve and save the first test. Repeat for Browse and check travel book. In Run Tests select the two approved tests in the named suite and **Run selected suite**. Inspect the exact reached URLs, explicit assertions and History.

## Expected result and controlled changes

The composed journey contains six underlying actions/checks (two clicks and four Find text checks) with the expected three page visits. Both approved tests should pass if the site and reviewed identities are unchanged. Independent verification of the title and UPC distinguishes the intended book from other products.

For a revision experiment, edit a source flow in a disposable workspace. Review its dependent flows when saving, then choose Update all affected flows, Update selected flows only or Save as new flow. Do not silently change an approved test. Unselected consumers retain their pinned revisions. A separately named variant with an intentionally incorrect UPC should fail when verified.

## Transfer your authoring assets

Use the Test Management import/export controls to export the relevant suite and dependencies. Review the bundle before sharing; credentials, cookies and execution history are excluded, but ordinary test inputs still need inspection. Import into a fresh workspace, review the manifest, resolve conflicts explicitly and locally review/approve the imported test. Authoring asset transfer works offline; a live execution still requires the target site.

## If something differs

Record ambiguous identities, network or navigation failures and the actual failing step. Do not force a match or weaken the expectation. Use [the bundled suite example](02-suite-pages.md) for an offline navigation exercise.

## Screenshots

Initial actual UI captures pending: 03A — two reusable flows; 03B — composed flow with expanded insertion; 03C — suite Results/History; 03D — controlled propagation dialog; 03E — export/import review. See [capture register](assets/README.md) and [group flows and transfer](../group-flows-and-transfer.md).
