// OpenVue theme for the creator/admin pages (milestone 8): Aura, recoloured.
// Primary is the oxblood "seal" used for create/save and for revoking;
// surfaces are a cool stone grey. Tokens match app/assets/console.css.
import { definePreset } from "@openuxkit/themes";
import Aura from "@openvue/themes/aura";

const Seal = definePreset(Aura, {
  semantic: {
    primary: {
      50: "#f8eef0",
      100: "#efd6db",
      200: "#deadb6",
      300: "#c67e8c",
      400: "#a8566a",
      500: "#7b2d3a",
      600: "#6b2733",
      700: "#5a202b",
      800: "#481a22",
      900: "#36131a",
      950: "#230c11",
    },
    colorScheme: {
      light: {
        surface: {
          0: "#ffffff",
          50: "#f6f7f5",
          100: "#edefeb",
          200: "#dde1dc",
          300: "#c8cec9",
          400: "#9ba5a2",
          500: "#56686f",
          600: "#435258",
          700: "#334046",
          800: "#26323a",
          900: "#1c2a2f",
          950: "#111a1e",
        },
      },
    },
    focusRing: { width: "2px", style: "solid", color: "{primary.500}", offset: "2px" },
  },
});

// No dark mode: the console is a light, paper-like surface by design.
export default { preset: Seal, options: { darkModeSelector: ".pq-dark-never" } };
