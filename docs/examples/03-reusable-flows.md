# 03 — Books to Scrape: reusable flows and composition

**Environment:** Public live sandbox · **Interface:** v0.3.9 development candidate · **Scope:** reviewed flow composition · **Candidate check:** 12 December 2026

## Goal

Use two ordinary saved flows as building blocks in a three-page catalogue journey, add an individual verification, approve two tests and run them as a suite. This is read-only browsing; no login, purchase or cart change is needed.

## Before you start

Open [TestLattice](http://127.0.0.1:3100/) and [Books to Scrape](https://books.toscrape.com/). The site can change or be unavailable. Verify the exact title and UPC on the intended page before treating them as test expectations.

## Discover pages

Create the suite `Books to Scrape` through **Discovery → Elements → New suite**, enter Home, choose **Find linked pages**, add Travel and create the suite. Scan Travel, add the product link from Suggested pages, and scan the product page. If needed use **Manage pages** to add the exact address. Mark Travel as an additional **Starting page** before you create the suite, or set it later in **Manage pages**, so its flow can be verified independently.

| Page | Exact URL | Save this control |
| --- | --- | --- |
| Home | https://books.toscrape.com/ | Travel |
| Travel | https://books.toscrape.com/catalogue/category/books/travel_2/index.html | A Summer In Europe (text link) |
| Book details | https://books.toscrape.com/catalogue/a-summer-in-europe_458/index.html | No interaction required for text checks |

Filter **Found elements** for the title and check the **Type** column. On Travel, save the **A Summer In Europe** row with type **Link** and visible link text. The nearby **Add to basket** Button mentions the same title and is a different control. Select the reviewed link and choose **Save selected elements**.

## Build and compose

Open **Discovery → Flows → Saved suite flows**, choose the suite/page group, then **New flow**. Add each row using **Page for the next step**, the saved element or Visible page text, and **Insert step**. Save the two flows separately and verify each.

**Suggested click** lists eligible controls in saved order. After Click Travel, open **Add step**. Choose **Continue on** the Travel page to see its saved controls, or **Stay on** Home to author another Home step. **Choose another page** lets you select a different destination. Verify the flow to confirm where the browser actually arrives.

| Flow | Page | Action | Expected text |
| --- | --- | --- | --- |
| Open Travel | Home | Click Travel | — |
| Open Travel | Travel | Find text | Travel |
| Check travel book | Travel | Click A Summer In Europe | — |
| Check travel book | Book details | Find text | A Summer In Europe |
| Check travel book | Book details | Find text | cc1936a9f4e93477 |

Create another flow named `Browse and check travel book`. Choose **Add Flow** and select Open Travel, then repeat for Check travel book. Add an individual Find text step on Book details with expected text `Product Information`. Expand the inserted flows to inspect their pinned revisions and steps. Save and **Verify with test run**.

Ordinary in-suite transitions are checked against the next step's expected page. The flow must not silently navigate to a different target or ignore a failed transition.

## Approve and run

In **New Test**, select the Books to Scrape suite and **Use saved flow**. Choose **Open Travel** in **Saved flow to reuse**, name the test `Open Travel`, then generate, review, approve and save it. Repeat with `Browse and check travel book`. In Run Tests select the two approved tests in the named suite and **Run selected suite**. Inspect the exact reached URLs, explicit assertions and History.

## Expected result and controlled changes

The composed journey contains six underlying actions/checks (two clicks and four Find text checks) with the expected three page visits. On the candidate run, both approved tests passed and History recorded **2 / 2 passed**. The independent check observed the exact title and UPC on the book page. A separately saved variant using `incorrect sample UPC` failed verification.

For a revision experiment, edit a source flow in a disposable workspace. Review its dependent flows when saving, then choose Update all affected flows, Update selected flows only or Save as new flow. Do not silently change an approved test. Unselected consumers retain their pinned revisions. A separately named variant with an intentionally incorrect UPC should fail when verified.

## Transfer your authoring assets

Use the Test Management import/export controls to export the relevant suite and dependencies. Review the bundle before sharing; credentials, cookies and execution history are excluded, but ordinary test inputs still need inspection. Import into a fresh workspace, review the manifest, resolve conflicts explicitly and locally review/approve the imported test. On the candidate run, the exported suite was imported in a fresh workspace. The composed test was reviewed and approved locally. Authoring asset transfer works offline. Live execution still requires the target site.

## If something differs

Record ambiguous identities, network or navigation failures and the actual failing step. Do not force a match or weaken the expectation. Use [the bundled suite example](02-suite-pages.md) for an offline navigation exercise.

## Screenshots

The selected reusable flow shows six underlying steps and three page visits.

![Saved flow picker with six steps and three pages](assets/composition/reusable-flows.png)

The two expanded insertions show their pinned revisions. The parent flow adds a separate Product Information check.

The Books capture below shows the saved sequence in the earlier editor. In Discovery → Flows the same pinned insertions are labelled **Flow subset (reusable)**.

![Two pinned flow insertions and the final Find text check](assets/composition/composed-flow.png)

![Both approved Books to Scrape tests passed](assets/composition/suite-results.png)

![Execution History records two out of two tests passed](assets/composition/history.png)

The save dialog lists the dependent flow and the available revision choices.

![Revision review showing the dependent flow and Save as new flow option](assets/composition/revision-review.png)

![Import manifest showing authoring assets awaiting confirmation](assets/composition/transfer-review.png)

See the [capture register](assets/README.md) and [group flows and transfer](../group-flows-and-transfer.md).
