import {test, expect, type Locator, type Page} from "@playwright/test";

// Drive the same visible controls a user would use. An insertion point has
// already opened the picker and must never be redirected to the end.
export async function builderCommand(scope: Locator | Page, name: string) {
  const button = (label: string) => scope.getByRole("button", {name:label, exact:true});
  if (/^Add (action|verification|page transition|reusable flow|IF)$/.test(name)) {
    const menu = scope.locator("#vb-insert-menu");
    if (!await menu.isVisible()) await button("Add Step").click();
    await menu.getByRole("button",{name,exact:true}).click();
    return;
  }
  if (["Test details","Discard changes","Clear canvas","Save as new"].includes(name) ||
      (name==="Standard editor" && !await button(name).isVisible())) {
    await button("More actions").click();
  } else if (name==="Select multiple" || name==="Paste") {
    await button("View").click();
  }
  await button(name).click();
}
// A mixed suite starts the application's own trace on the same context.
// Two trace owners cause Playwright to reject the runner's tracing.start().
export const mixedSuiteTest = test.extend({trace: "off"});

export async function openAdvanced(builder: Locator) {
  const options = builder.locator("#vb-properties .vb-advanced");
  await expect(options).toBeVisible();
  if (!await options.locator("summary").first().evaluate(el => el.parentElement?.hasAttribute("open")))
    await options.locator("summary").first().click();
}
