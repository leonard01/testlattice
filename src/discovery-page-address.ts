export const discoveryPageURLLimit = 2048;

export function canonicalDiscoveryPageURL(input: string): string | undefined {
  const value = input.trim();
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@") || /[#\\\s\u0000-\u001f\u007f]/u.test(value) || value.length > discoveryPageURLLimit) return undefined;
  try {
    const url = new URL(value);
    if (url.href.length > discoveryPageURLLimit || (value.includes("?") && !url.search)) return;
    const entries = [...url.searchParams];
    if (entries.length > 24 || entries.some(([name, value]) =>
      !/^[a-z][a-z0-9_.\[\]-]{0,47}$/i.test(name) ||
      /pass(?:word|wd)?|secret|token|auth|credential|api.?key|session|signature|code|email|phone|card|redirect|return.?url/i.test(name) ||
      /^(?:key|sid|jwt|otp|pin|state|sso|saml|ticket|nonce|sig|assertion)$/i.test(name) ||
      !/^[\p{L}\p{N} _.,+:;()\-]{0,120}$/u.test(value) ||
      /(?:^|[^a-z0-9])[a-z0-9]{28,}(?:$|[^a-z0-9])|\d{12,}/i.test(value))) return;
    return url.href;
  } catch { /* Unsupported input. */ }
}

/** Query-bearing catalogues match the complete reviewed address; bare catalogues match a page path. */
export function matchesDiscoveryDocument(catalogue: string, document: string): boolean {
  const expected = new URL(catalogue), actual = new URL(document);
  actual.hash = "";
  if (!expected.search) actual.search = "";
  return expected.href === actual.href;
}

