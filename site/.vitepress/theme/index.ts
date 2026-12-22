import DefaultTheme from "vitepress/theme";
import HomeLanding from "./HomeLanding.vue";
import DiagramZoom from "./DiagramZoom.vue";
import "./custom.css";

export default {
  ...DefaultTheme,
  enhanceApp({ app }) {
    app.component("HomeLanding", HomeLanding);
    app.component("DiagramZoom", DiagramZoom);
  },
};
