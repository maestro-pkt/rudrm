import { fileURLToPath } from "node:url";

export default defineNuxtConfig({
  compatibilityDate: "2026-12-07",
  devServer: {
    host: "0.0.0.0",
    port: 3000,
  },
  // Milestone 8: the creator/admin pages use OpenVue (MIT PrimeVue fork, see
  // plan.md §10). Its Nuxt module keeps PrimeVue's config key.
  modules: ["@openvue/nuxt-module"],
  primevue: {
    importTheme: { as: "PqTheme", from: fileURLToPath(new URL("./app/theme.ts", import.meta.url)) },
    // The module leaves Editor (Quill) out by default; "New item" uses it.
    components: { exclude: ["Chart"] },
  },
  css: ["~/assets/console.css"],
  nitro: {
    preset: "node-listener",
    // node-listener leaves static serving off (it assumes the host serves
    // .output/public). server.mjs is a bare https.createServer around the
    // handler, so without this every /_nuxt/*.js chunk - including the
    // decrypt worker - falls through to the Vue router and 404s.
    serveStatic: true,
  },
});
