<script setup lang="ts">
/**
 * @module components/BrandLogo
 * BrandLogo: the RUDRM symbol as an inline SVG in `currentColor`.
 *
 * No props, no state, no `/api` calls, and identical server/client markup —
 * it is safe on public pages (landing, layout header) that must render before
 * any certificate is presented. See the inline note below for why the SVG is
 * inlined rather than loaded as a separate asset file.
 *
 * Used by layouts/default.vue (header) and pages/index.vue. Its height is 1.6em, so it follows the
 * font size of whatever it sits in.
 */
// The RUDRM symbol (docs/brand/logo/tall-symbol-black.svg, cropped to its ink)
// in currentColor, so it follows the theme. Inline, not a file: only "/",
// /favicon.ico, /api/session and /_nuxt/* load without a client certificate.
</script>

<template>
  <svg
    class="brand-logo"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="10 54 310 152"
    aria-hidden="true"
    focusable="false"
  >
    <g transform="translate(114 0)">
      <path
        fill="currentColor"
        d="M150 10C160 24 162 40 158 54C172 52 192 58 206 68C210 72 206 80 198 80C188 82 178 86 170 92C172 104 176 114 180 122L200 140C202 146 196 148 192 144L182 136C188 160 190 186 186 206C204 212 222 218 232 224C236 228 236 236 228 236L144 236C128 236 122 226 126 216C96 226 56 238 16 244C12 242 12 236 18 234C58 222 88 204 104 184C96 150 108 116 136 98C142 82 146 66 146 54C138 40 140 22 150 10ZM134 16C146 28 150 44 146 56L140 58C130 44 128 28 134 16Z"
        transform="translate(-109.26 49.68) scale(0.6325)"
      />
      <path
        d="M72 188V128a56 56 0 0 1 56-56h60"
        fill="none"
        stroke="currentColor"
        stroke-width="32"
        stroke-linecap="round"
      />
      <g fill="currentColor">
        <circle cx="128" cy="128" r="16" />
        <circle cx="188" cy="128" r="16" />
        <circle cx="128" cy="188" r="16" />
        <circle cx="188" cy="188" r="16" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.brand-logo {
  height: 1.6em;
  width: auto;
  flex: none;
}
</style>
