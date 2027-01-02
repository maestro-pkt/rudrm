/**
 * @module tests/vitest.app.config
 * The browser app's unit and component tests (server/app, server/shared): `npm run test:app` in
 * tests/, and `npm run test:app:cov` for the coverage CI turns into a badge. No server and no
 * browser: happy-dom stands in for the DOM, which lays nothing out, so anything that measures is
 * left to the browser specs (e2e/).
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const modules = (name: string) => resolve(REPO, "server", "node_modules", name);
const own = (name: string) => resolve(HERE, "node_modules", name);

export default defineConfig({
  root: REPO,
  plugins: [vue()],
  // What Nuxt sets when it builds for the browser.
  define: { "import.meta.client": "true", "import.meta.server": "false" },
  resolve: {
    alias: {
      "~": resolve(REPO, "server", "app"),
      // One Vue for the app's files, the tests and @vue/test-utils: two copies don't share state.
      vue: own("vue/index.mjs"),
      yjs: modules("yjs/dist/yjs.mjs"),
    },
  },
  test: {
    // The second group are tests of the app's files that live with the unit tests; counted here too.
    dir: HERE,
    include: [
      "app/**/*.test.ts",
      "unit/{decrypt-worker,annotations,page-setup,text-watermark}.test.ts",
    ],
    environment: "happy-dom",
    setupFiles: ["tests/app/setup.ts"],
    reporters: ["verbose"],
    // The stubbed pages ask for components Nuxt would have registered; that is expected here.
    onConsoleLog: (line) => !/resolve ?component|custom element/i.test(line),
    // Inlined so that the Vue alias reaches them too: tiptap's refs must be the renderer's.
    server: { deps: { inline: ["y-protocols", /@tiptap[\\/]vue-3/] } },
    coverage: {
      provider: "v8",
      // Every source of the app, tested or not.
      include: ["server/app/**/*.{ts,vue}", "server/shared/**/*.ts"],
      reporter: ["text", "json-summary", "lcovonly"],
      reportsDirectory: "./coverage/app",
    },
  },
});
