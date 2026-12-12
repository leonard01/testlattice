# 02 — Test Suite pages and reviewed navigation

**Environment:** Bundled · **Interface:** v0.3.8 development candidate · **Scope:** suite-first Discovery and reviewed same-origin navigation · **Candidate check:** 11 December 2026

## Goal

Create a suite from one starting page, discover and scan another page, save a link, then build a verified flow with an explicit terminal destination.

## Before you start

Start the demo and open the [practice site](http://127.0.0.1:3203/) and [TestLattice](http://127.0.0.1:3100/).

## Walkthrough

1. In **Discovery → Elements → New suite**, name the suite `Practice shop` and enter `http://127.0.0.1:3203/` for Page 1. Click **Find linked pages**.
2. Select the catalog suggestion, choose **Add 1 page**, review its URL and leave only Page 1 marked as a starting page. Choose **Create suite**.
3. Select the catalog row. It initially shows Not scanned. Choose **Scan selected URL**; wait for completion. Switch between Home and Catalog and confirm the results belong to the selected page. Optional public/synthetic preview capture is advisory.
4. On Home, select and save the reviewed **Open catalog** control. In **Manage pages**, optionally mark Catalog as a starting page for later independent flows.
5. Open **Test Management → Manage reusable flows**, select the suite's page group and choose **New flow**. Name it `Open practice catalog`.
6. Open **Add step**, select Home under **Page for the next step**, choose Open catalog and Click, and choose **Insert step**. Select the exact catalog page in **Finish on page** to make arrival itself an explicit outcome.
7. Save, reopen and **Verify with test run**. Review the reached URL.
8. Use **Review as test** or select the saved flow in New Test with Practice shop selected. Approve, save, execute, then reopen the result in History.

## Expected result

The first page's discovery is retained when available, the catalog scan is independent, and the suite context remains consistent across Discovery, Flows, Test Management, Run Tests and History. The executed click reaches `http://127.0.0.1:3203/catalog`. Terminal arrival is reviewed explicitly.

## If something differs

A suggested page is not proof of a successful transition. If the scan fails, inspect its page-specific status and choose Retry scan when appropriate. If the destination is wrong, do not replace the click with a direct page visit to force a pass.

## Screenshots

Verify reached the catalog, and the approved run passed in History.

![Reviewed catalog page suggestion in the new suite](assets/suite-pages/suggestions.png)

![Selected practice page with its saved Open catalog link](assets/suite-pages/page-review.png)

![Open practice catalog passed and reached the reviewed catalog URL](assets/suite-pages/verified-arrival.png)
