/**
 * @module plugins/analytics
 * Optional analytics for a public site: adds the script named by ANALYTICS_SCRIPT to every page.
 * The CSP (utils/csp.ts) must also allow it, through ANALYTICS_ORIGINS. Unset, this does nothing.
 * Loaded by: Nitro, once at server start.
 */
export default defineNitroPlugin((nitroApp) => {
  const src = process.env.ANALYTICS_SCRIPT;
  if (!src) return;
  const tag = `<script defer src="${src.replaceAll('"', "&quot;")}"></script>`;
  nitroApp.hooks.hook("render:html", (html) => {
    html.head.push(tag);
  });
});
