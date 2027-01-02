/**
 * @module nuxt.config
 * Nuxt 4 config: the node-listener Nitro preset (server.mjs owns the TLS
 * listener), OpenVue (PrimeVue fork) for the creator/admin console, the
 * pre-paint theme script, and static serving (required: server.mjs serves
 * .output itself, so /_nuxt/* - including the decrypt worker - must not 404).
 * Read by nuxi, for `npm run dev` and `npm run build`.
 */
import { fileURLToPath } from "node:url";

// Runs before first paint, so a dark-mode user never sees a light flash: the
// saved choice (components/ThemeToggle.vue) wins, else the OS setting. Inline
// on purpose; plugins/csp-hashes.ts allows it by hash.
const themeScript = `(function(){var m=matchMedia("(prefers-color-scheme: dark)");function a(){var s=null;try{s=localStorage.getItem("rudrm-theme")}catch(e){}document.documentElement.classList.toggle("rudrm-dark",s?s==="dark":m.matches)}a();m.addEventListener("change",a);addEventListener("storage",a)})()`;

// docs/brand/logo/favicon-small.svg as a data: URL: it loads without a client
// certificate and needs no public file.
const favicon =
  "data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%20256%20256%22%3E%3Ctitle%3ERUDRM%3C/title%3E%3Crect%20width=%22256%22%20height=%22256%22%20rx=%2256%22%20fill=%22%23FFD400%22/%3E%3Cg%20transform=%22translate%28128%20128%29%20scale%281.05%29%20translate%28-130%20-130%29%22%3E%3Cpath%20d=%22M72%20188V128a56%2056%200%200%201%2056-56h60%22%20fill=%22none%22%20stroke=%22%23111111%22%20stroke-width=%2232%22%20stroke-linecap=%22round%22/%3E%3Cg%20fill=%22%23111111%22%3E%3Ccircle%20cx=%22128%22%20cy=%22128%22%20r=%2216%22/%3E%3Ccircle%20cx=%22188%22%20cy=%22128%22%20r=%2216%22/%3E%3Ccircle%20cx=%22128%22%20cy=%22188%22%20r=%2216%22/%3E%3Ccircle%20cx=%22188%22%20cy=%22188%22%20r=%2216%22/%3E%3C/g%3E%3C/g%3E%3C/svg%3E";

export default defineNuxtConfig({
  compatibilityDate: "2026-12-07",
  // The server's maps are Nuxt's default, and the server's coverage needs them. The client's are
  // only for the test stack's build (deploy/docker-compose.test.yml), to measure what the browser
  // specs run; "hidden" leaves the scripts themselves unchanged.
  sourcemap: {
    server: true,
    client: process.env.CLIENT_SOURCEMAP === "1" ? "hidden" : false,
  },
  devServer: {
    host: "0.0.0.0",
    port: 3000,
  },
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      title: "RUDRM",
      link: [{ rel: "icon", type: "image/svg+xml", href: favicon }],
      script: [{ innerHTML: themeScript, tagPosition: "head" }],
    },
  },
  // Milestone 8: the creator/admin pages use OpenVue (MIT PrimeVue fork, see
  // plan.md §10). Its Nuxt module keeps PrimeVue's config key.
  modules: ["@openvue/nuxt-module"],
  primevue: {
    importTheme: {
      as: "PqTheme",
      from: fileURLToPath(new URL("./app/theme.ts", import.meta.url)),
    },
    components: { exclude: ["Chart"] },
  },
  css: [
    "~/assets/console.css",
    "~/assets/icons.css",
    "@fontsource/shantell-sans/400.css",
  ], // the font of annotations
  nitro: {
    preset: "node-listener",
    // node-listener leaves static serving off (it assumes the host serves
    // .output/public). server.mjs is a bare https.createServer around the
    // handler, so without this every /_nuxt/*.js chunk - including the
    // decrypt worker - falls through to the Vue router and 404s.
    serveStatic: true,
    // Nitro's default is es2019, which predates BigInt (utils/crl-parse.ts).
    // es2024 is the newest edition its esbuild (0.25) accepts.
    esbuild: { options: { target: "es2024" } },
  },
});
