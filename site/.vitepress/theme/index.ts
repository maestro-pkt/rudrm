/**
 * @module site/.vitepress/theme/index
 * The site's theme: VitePress's default one, the RUDRM colors (custom.css), and two components
 * registered for use in the Markdown pages. VitePress loads this file by its name.
 */
import DefaultTheme from "vitepress/theme";
import HomeLanding from "./HomeLanding.vue";
import DiagramZoom from "./DiagramZoom.vue";
import "./custom.css";

/** The theme VitePress uses. */
export default {
  ...DefaultTheme,
  /**
   * Register <HomeLanding /> (index.md) and <DiagramZoom /> (the scenario pages).
   * Called by: VitePress, once for each app it makes: in the browser and when building.
   */
  enhanceApp({ app }) {
    app.component("HomeLanding", HomeLanding);
    app.component("DiagramZoom", DiagramZoom);
  },
};
