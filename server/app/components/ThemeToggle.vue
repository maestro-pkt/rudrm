<script setup lang="ts">
/**
 * @module components/ThemeToggle
 * ThemeToggle: light/dark switch shown in the console header (see
 * `layouts/default.vue`).
 *
 * Access/data flow: none — no `/api` calls and no client certificate needed;
 * usable on public pages too. The only state is the `rudrm-dark` class on
 * `<html>` plus `localStorage["rudrm-theme"]`.
 * Lifecycle/hydration: the head script in `nuxt.config.ts` applies the saved
 * (or OS) choice before first paint; this component only flips that class, and
 * the visible icon is chosen purely by CSS off the same class, so server and
 * client render identical markup (no hydration mismatch, no flash).
 */
// Light/dark switch. The class on <html> is the only state: the head script in
// nuxt.config.ts sets it before first paint (saved choice, else the OS), and
// the icon follows it through CSS, so server and client render the same markup.
/**
 * Flip the theme class on `<html>` and persist the choice.
 *
 * Storage failure (blocked/private mode) is swallowed on purpose: the class
 * flip already happened, so the choice simply lasts until the next page load,
 * when the head script falls back to the OS preference again.
 * Called by: Vue, on click of the button.
 */
function toggle() {
  const dark = document.documentElement.classList.toggle("rudrm-dark");
  try {
    localStorage.setItem("rudrm-theme", dark ? "dark" : "light");
  } catch {
    // Storage blocked: the choice lasts until the next page load.
  }
}
</script>

<template>
  <button
    type="button"
    class="theme-toggle"
    aria-label="Switch between light and dark mode"
    title="Light / dark mode"
    data-testid="theme-toggle"
    @click="toggle"
  >
    <svg class="moon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </svg>
    <svg class="sun" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path
        d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"
      />
    </svg>
  </button>
</template>

<style scoped>
.theme-toggle {
  display: inline-grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  flex: none;
}
.theme-toggle:hover {
  background: color-mix(in srgb, currentColor 14%, transparent);
}
svg {
  width: 1.25rem;
  height: 1.25rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* Only the icon of the current theme shows. :global() opts out of scoping, because the class
   is on <html>, outside this component. */
.sun,
:global(html.rudrm-dark .theme-toggle .moon) {
  display: none;
}
:global(html.rudrm-dark .theme-toggle .sun) {
  display: block;
}
</style>
