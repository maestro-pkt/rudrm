/**
 * @module site/.vitepress/theme/index
 * The site's theme: VitePress's default one, the RUDRM colors (custom.css), one component registered
 * for the Markdown pages (HomeLanding, index.md), and the click-to-zoom viewer (DiagramZoom.vue)
 * mounted once in the layout's bottom slot so every page's pictures zoom. VitePress loads this file
 * by its name.
 */
import { h } from "vue";
import DefaultTheme from "vitepress/theme";
import HomeLanding from "./HomeLanding.vue";
import DiagramZoom from "./DiagramZoom.vue";
import "./custom.css";

/** The theme VitePress uses. */
export default {
  ...DefaultTheme,
  /** The default layout plus the image zoom viewer, once for the whole site. Called by: VitePress, for every page. */
  Layout: () =>
    h(DefaultTheme.Layout, null, { "layout-bottom": () => h(DiagramZoom) }),
  /**
   * Register <HomeLanding /> (index.md).
   * Called by: VitePress, once for each app it makes: in the browser and when building.
   */
  enhanceApp({ app }) {
    app.component("HomeLanding", HomeLanding);
  },
};
