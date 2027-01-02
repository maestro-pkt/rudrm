/**
 * @module plugins/security-headers
 * Applies the response hardening headers (utils/security-headers.ts) on the request hook and again
 * on the error hook, so responses refused by earlier middleware (401/403/411/413/429) carry them
 * too, not just responses that reach the last middleware.
 */
import { setResponseHeaders } from "h3";
import { securityHeaders } from "../utils/security-headers";

/** Registers the hooks. Called by: Nitro, once at server start. */
export default defineNitroPlugin((nitroApp) => {
  const apply = (event: Parameters<typeof setResponseHeaders>[0]) => {
    const path = event.node.req.url?.split("?")[0] ?? "";
    setResponseHeaders(event, securityHeaders(path));
  };
  nitroApp.hooks.hook("request", apply);
  nitroApp.hooks.hook("error", (_error, { event }) => {
    if (event) apply(event);
  });
});
