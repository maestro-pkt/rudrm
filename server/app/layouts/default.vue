<script setup lang="ts">
/**
 * @module layouts/default
 * Default console layout: the top bar (brand, nav, signed-in identity, theme
 * toggle) wrapped around every console page. The viewer page uses this
 * layout too, but inside rudrm-agent's protected viewer the layout hides the
 * console links and hosts the viewer's teleported toolbar instead (see
 * `protectedViewer` below and `pages/viewer/[id].vue`).
 *
 * Access: no certificate needed for the layout itself (it renders on the
 * public landing page too); nav links appear only once `useSession()` reports
 * a signed-in user, and the admin link only for admins. Every page/API behind
 * the links still enforces mTLS server-side.
 *
 * Data flow: none directly — identity comes from the `useSession()` composable
 * (`GET /api/session`), and the pending-requests badge is kept current over
 * the `/api/events` SSE stream (`usePendingRequests` / `connectDrmEvents` in
 * `composables/useDrmEvents.ts`, opened here once signed in).
 * Lifecycle: `protectedViewer` is set after mount so server and client
 * hydrate identical markup; nav/badge refresh on sign-in via the watcher.
 */
import { inProtectedViewer } from "~/utils/drm-extension";

const toast = useToast();
const session = useSession();
const route = useRoute();
// Set after mount so server and client hydrate the same markup. Inside
// rudrm-agent's protected viewer the console links are hidden; the viewer
// page teleports its own action buttons into the slot below instead.
const protectedViewer = ref(false);
onMounted(() => {
  protectedViewer.value = inProtectedViewer();
});
/**
 * The nav links this person can use. Only a convenience: the server checks every page and route.
 */
const links = computed(() => {
  const s = session.value;
  if (!s?.signedIn) return [];
  const l = [{ to: "/content", label: "My content" }];
  if (s.canCreate)
    l.push(
      { to: "/content/new", label: "New item" },
      { to: "/groups", label: "Groups" },
    );
  l.push({ to: "/inbox", label: "Shared with me" });
  l.push({ to: "/requests", label: "Requests" });
  l.push({ to: "/connections", label: "Connected services" });
  l.push({ to: "/certificate", label: "My certificate" });
  if (s.isAdmin) l.push({ to: "/admin", label: "Admin" });
  return l;
});
// Extension requests waiting on me: a badge on "Requests", kept current over
// /api/events (composables/useDrmEvents.ts).
const pending = usePendingRequests();
watch(
  () => session.value?.signedIn,
  (signedIn) => {
    if (!signedIn) return;
    refreshPendingRequests();
    refreshUnopened();
    refreshDraftInvites();
    if (session.value?.isAdmin) refreshPendingDevices();
    connectDrmEvents(toast);
  },
  { immediate: true },
);
const unopened = useUnopened();
const invites = useDraftInvites();
const devicesWaiting = usePendingDevices();
// The viewer opens in another tab: recount when this one is looked at again.
const recount = () => {
  if (session.value?.signedIn) void refreshUnopened();
};
onMounted(() => window.addEventListener("focus", recount));
onUnmounted(() => window.removeEventListener("focus", recount));
/**
 * Whether nav link `to` points at the current route, for `aria-current`.
 * "/content" also matches item pages (`/content/<id>`) but not the create
 * page (`/content/new`), which has its own link.
 * Called by: the template, for each nav link.
 * @param to link target path
 * @returns true when the link should be marked current
 */
const isCurrent = (to: string) =>
  to === "/content"
    ? route.path === "/content" || /^\/content\/(?!new)/.test(route.path)
    : route.path.startsWith(to);
</script>

<template>
  <div class="shell">
    <header class="bar" :class="{ pinned: protectedViewer }">
      <NuxtLink to="/" class="brand"><BrandLogo />RUDRM</NuxtLink>
      <nav v-if="!protectedViewer" aria-label="Main">
        <NuxtLink
          v-for="l in links"
          :key="l.to"
          :to="l.to"
          :aria-current="isCurrent(l.to) ? 'page' : undefined"
        >
          {{ l.label }}
          <span
            v-if="l.to === '/requests' && pending > 0"
            class="pq-count"
            data-testid="requests-badge"
            :aria-label="`${pending} waiting`"
            >{{ pending }}</span
          >
          <span
            v-if="l.to === '/content' && invites > 0"
            class="pq-count"
            data-testid="drafts-badge"
            :aria-label="`${invites} draft invitations not opened`"
            >{{ invites }}</span
          >
          <span
            v-if="l.to === '/inbox' && unopened > 0"
            class="pq-count"
            data-testid="inbox-badge"
            :aria-label="`${unopened} not opened`"
            >{{ unopened }}</span
          >
          <span
            v-if="l.to === '/admin' && devicesWaiting > 0"
            class="pq-count"
            data-testid="admin-badge"
            :aria-label="`${devicesWaiting} waiting`"
            >{{ devicesWaiting }}</span
          >
        </NuxtLink>
      </nav>
      <!-- The viewer page teleports its toolbar in here, so this must exist whichever page is
           open. -->
      <div
        id="viewer-toolbar-slot"
        class="viewer-toolbar-slot"
        :class="{ active: protectedViewer }"
      ></div>
      <p class="who" aria-live="polite">
        <template v-if="session?.signedIn">{{ session.displayName }}</template>
        <template v-else-if="session">Not signed in</template>
      </p>
      <ThemeToggle />
    </header>
    <p
      v-if="session?.signedIn && session.outdated && !protectedViewer"
      class="outdated"
      role="status"
    >
      Your certificate is from a CA that is being replaced, and will stop
      working. Get a new one from the certificate portal, then add it under
      <NuxtLink to="/certificate">My certificate</NuxtLink>.
    </p>
    <slot />
  </div>
</template>

<style scoped>
.outdated {
  margin: 0;
  padding: 0.6rem 1.5rem;
  background: var(--p-message-warn-background);
  color: var(--p-message-warn-color);
}
.outdated a {
  color: inherit;
}
.bar {
  display: flex;
  align-items: center;
  gap: 2rem;
  padding: 0.6rem 1.5rem;
  background: var(--pq-bar);
  color: var(--pq-bar-ink);
}
/* The protected viewer's toolbar is in this bar: it stays at the top while the item scrolls. */
.bar.pinned {
  position: sticky;
  top: 0;
  z-index: 7;
}
.brand {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  font-family: var(--pq-display);
  font-weight: 800;
  font-size: 1.25rem;
  letter-spacing: 0.03em;
  color: inherit;
  text-decoration: none;
}
nav {
  display: flex;
  gap: 1.25rem;
  flex-wrap: wrap;
  flex: 1;
}
/* Empty outside the protected viewer; holds the teleported viewer toolbar
   there, taking the space the nav links would. */
.viewer-toolbar-slot {
  display: none;
}
.viewer-toolbar-slot.active {
  display: flex;
  align-items: center;
  gap: 0.5rem 0.75rem;
  flex: 1;
  flex-wrap: wrap;
  min-width: 0;
}
nav a {
  color: var(--pq-bar-muted);
  font-weight: 600;
  text-decoration: none;
  padding: 0.2rem 0;
  border-bottom: 3px solid transparent;
}
nav a:hover {
  color: var(--pq-bar-ink);
}
nav a[aria-current="page"] {
  color: var(--pq-bar-ink);
  border-bottom-color: var(--pq-bar-ink);
}
.who {
  margin: 0;
  color: var(--pq-bar-muted);
  font-size: 0.9rem;
}
.bar :focus-visible {
  outline-color: var(--pq-bar-ink);
}
@media (max-width: 640px) {
  .bar {
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    padding: 0.6rem 1rem;
  }
  .brand {
    flex: 1;
  }
  nav {
    order: 1;
    flex-basis: 100%;
  }
  .who {
    order: 2;
    width: 100%;
  }
}
</style>
