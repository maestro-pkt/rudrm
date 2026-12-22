<!-- Root Nuxt shell for every page (template-only: no <script setup>).
     The viewer opts out of the console layout via its own `layout: false`,
     so it does not go through the app layout here.
     History: <NuxtPage /> was missing through milestone 6, so no routed page
     rendered and the viewer never appeared at all (site/verify/test-plan.md P4-00).
     CSP relevance: this shell adds no inline scripts of its own; the default
     strict CSP (server/middleware/csp.ts) is refined per rendered page by
     server/plugins/csp-hashes.ts, which hashes whatever inline scripts the
     rendered page actually contains (Nuxt bootstrap/import-map and the
     pre-paint theme script from nuxt.config.ts) — that file, not this one,
     is where inline-script allowance decisions belong. Anything added here
     should stay template-only unless deliberately hashed. -->
<template>
  <!-- Every route renders through here (the viewer opts out of the console
       layout). <NuxtPage /> was missing through milestone 6, so the viewer
       never rendered at all (site/verify/test-plan.md P4-00). -->
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <Toast position="top-right" />
  <ConfirmDialog />
</template>
