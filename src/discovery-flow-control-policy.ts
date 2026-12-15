export const flowTextInputTypes = ["text", "email", "search", "tel", "url"];
export const flowNativeValueInputs = { slider: "range", date: "date", time: "time", color: "color" } as const;
export const isFlowNativeValueType = (type: string): type is keyof typeof flowNativeValueInputs =>
  Object.hasOwn(flowNativeValueInputs, type);
export const sensitiveFlowAutocomplete = "^(username|current-password|new-password|one-time-code|webauthn|cc-.+)$";

export const discoveryDemoAttachment = {
  page: "/prototype-controls",
  inputId: "demo-attachment",
  fileName: "discovery-demo.txt",
  content: "Discovery demo sample",
} as const;

export function isDiscoveryDemoAttachmentPage(address: string) {
  const url = new URL(address);
  return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.pathname === discoveryDemoAttachment.page &&
    !url.username && !url.password && !url.search && !url.hash;
}

export const maxDiscoveryAuthoredSteps = 50;

// Bare placeholders and ordinary ID fragments. Exclude text directives and complex URLs.
export const sameDocumentFragmentPattern = "^#[A-Za-z0-9_.:-]{0,128}$";
