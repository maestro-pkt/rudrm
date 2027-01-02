/**
 * @module plugins/csp-hashes
 * Per-page CSP (see server/utils/csp.ts): on render:response, replaces the
 * default policy with one allowing exactly this page's inline-script hashes
 * (Nuxt's bootstrap/import-map scripts) - never 'unsafe-inline'.
 */
import { contentSecurityPolicy, inlineScriptHashes } from "../utils/csp";

// See server/utils/csp.ts. `render:response` runs after the page is rendered
// and before its headers are applied, with the body as a string.
/** Registers the hook. Called by: Nitro, once at server start; the hook runs for each rendered page. */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("render:response", (response) => {
    if (typeof response.body !== "string") return;
    const headers = (response.headers ??= {}) as Record<string, string>;
    // Header names are case-insensitive: drop any spelling, or two policies would be sent.
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === "content-security-policy") delete headers[k];
    }
    headers["content-security-policy"] = contentSecurityPolicy(
      inlineScriptHashes(response.body),
    );
  });
});
