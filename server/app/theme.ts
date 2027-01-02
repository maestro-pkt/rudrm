/**
 * @module app/theme
 * OpenVue (PrimeVue fork) preset for the creator/admin console: Aura
 * re-badged with the RUDRM brand colors (yellow #FFD400 with black #111111)
 * and token-synced with app/assets/console.css (layout CSS for non-OpenVue
 * markup). Color semantics here are design tokens, not logic: the numeric
 * scales are brand shades, and the light/dark colorScheme overrides swap the
 * primary role because yellow is unreadable as text on white. Loaded by the
 * Nuxt primevue module's importTheme setting (nuxt.config.ts); dark mode is
 * driven by the `.rudrm-dark` class the pre-paint head script sets on <html>,
 * so these tokens and that class must change together.
 */
// OpenVue theme (milestone 8): Aura in the RUDRM brand colors, yellow
// #FFD400 and black #111111 (docs/brand/logo). Yellow is unreadable as text on
// white, so light mode's primary is black with yellow lettering, and dark
// mode's is yellow with black. Tokens match app/assets/console.css.
import { definePreset } from "@openuxkit/themes";
import Aura from "@openvue/themes/aura";

/**
 * The preset. `{primary.100}` and the like are references to other design tokens, resolved by
 * OpenVue; the numeric scales run from light (0 or 50) to dark (950).
 */
const Roo = definePreset(Aura, {
  semantic: {
    primary: {
      50: "#fffbe0",
      100: "#fff4b3",
      200: "#ffec80",
      300: "#ffe34d",
      400: "#ffdb26",
      500: "#ffd400",
      600: "#d6b200",
      700: "#a88c00",
      800: "#7a6600",
      900: "#524400",
      950: "#2e2600",
    },
    colorScheme: {
      light: {
        primary: {
          color: "#111111",
          contrastColor: "#ffd400",
          hoverColor: "#2e2e2e",
          activeColor: "#444444",
        },
        highlight: {
          background: "{primary.100}",
          focusBackground: "{primary.200}",
          color: "#111111",
          focusColor: "#111111",
        },
        surface: {
          0: "#ffffff",
          50: "#f7f7f4",
          100: "#efefea",
          200: "#e2e2dc",
          300: "#cfcfc8",
          400: "#9d9d96",
          500: "#63635e",
          600: "#4d4d49",
          700: "#383835",
          800: "#262624",
          900: "#191918",
          950: "#111111",
        },
      },
      dark: {
        primary: {
          color: "#ffd400",
          contrastColor: "#111111",
          hoverColor: "#ffdb26",
          activeColor: "#ffe34d",
        },
        highlight: {
          background: "color-mix(in srgb, #ffd400, transparent 84%)",
          focusBackground: "color-mix(in srgb, #ffd400, transparent 76%)",
          color: "#f2f2ee",
          focusColor: "#f2f2ee",
        },
        surface: {
          0: "#ffffff",
          50: "#f2f2ee",
          100: "#e2e2dc",
          200: "#cfcfc8",
          300: "#b4b4ad",
          400: "#a3a39c",
          500: "#73736d",
          600: "#4a4a46",
          700: "#343431",
          800: "#232321",
          900: "#1b1b1a",
          950: "#111111",
        },
      },
    },
    focusRing: {
      width: "2px",
      style: "solid",
      color: "{primary.color}",
      offset: "2px",
    },
  },
});

/**
 * The theme options OpenVue is set up with.
 * The class is set on <html> by the head script in nuxt.config.ts.
 * Called by: the Nuxt module (`importTheme` in nuxt.config.ts).
 */
export default { preset: Roo, options: { darkModeSelector: ".rudrm-dark" } };
