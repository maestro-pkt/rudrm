<script setup lang="ts">
/**
 * @module pages/about
 * About page (/about): re-presents the marketing {@link LandingPage} component
 * to already-signed-in users (the home page links here).
 *
 * Access: unlike `/`, this route is NOT public — mTLS middleware requires a
 * valid enrolled client certificate before the page is served at all.
 * Data flow: none. No `/api` calls; all copy and imagery come from the
 * statically imported `LandingPage` component (assets/landing.json), so this
 * page renders identically server- and client-side with no hydration caveats.
 * Lifecycle: stateless wrapper only.
 */
// The landing page again, for people who are signed in (the home page links
// here). Needs a certificate like every page except "/".
</script>

<template>
  <LandingPage />
</template>
