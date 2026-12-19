import {expect, type Locator, type Page} from "@playwright/test";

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
      (["Standard editor","New Test"].includes(name) && !await button(name).isVisible())) {
    await button("More actions").click();
  } else if (name==="Select multiple" || name==="Paste") {
    await button("View").click();
  }
  await button(name).click();
}

// Narrow, temporary diagnostic for mixed suites. Preserve the exception,
// and emit only a known failure class from the synthetic browser context.
export function diagnoseSuiteTraces(browser: import("@playwright/test").Browser) {
  const create = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const context = await create(options);
    const start = context.tracing.start.bind(context.tracing);
    context.tracing.start = async settings => {
      try { await start(settings); }
      catch (error) {
        console.log("Mixed suite trace diagnostic:", /tracing has been already started|tracing already started|must stop tracing|already started recording/i.test(String(error))
          ? "context.tracing.start rejected a second trace" : "other trace setup error");
        throw error;
      }
    };
    return context;
  };
}


export async function openAdvanced(builder: Locator) {
  const options = builder.locator("#vb-properties .vb-advanced");
  await expect(options).toBeVisible();
  if (!await options.locator("summary").first().evaluate(el => el.parentElement?.hasAttribute("open")))
    await options.locator("summary").first().click();
}
