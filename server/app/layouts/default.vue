<script setup lang="ts">
const session = useSession();
const route = useRoute();
const links = computed(() => {
  const s = session.value;
  if (!s?.signedIn) return [];
  const l = [{ to: "/content", label: "My content" }];
  if (s.canCreate) l.push({ to: "/content/new", label: "New item" });
  l.push({ to: "/inbox", label: "Shared with me" });
  l.push({ to: "/requests", label: "Requests" });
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
    connectDrmEvents();
  },
  { immediate: true },
);
const isCurrent = (to: string) =>
  to === "/content" ? route.path === "/content" || /^\/content\/(?!new)/.test(route.path) : route.path.startsWith(to);
</script>

<template>
  <div class="shell">
    <header class="bar">
      <NuxtLink to="/" class="brand">PQ-DRM</NuxtLink>
      <nav aria-label="Main">
        <NuxtLink v-for="l in links" :key="l.to" :to="l.to" :aria-current="isCurrent(l.to) ? 'page' : undefined">
          {{ l.label }}
          <span v-if="l.to === '/requests' && pending > 0" class="badge" data-testid="requests-badge"
                :aria-label="`${pending} waiting`">{{ pending }}</span>
        </NuxtLink>
      </nav>
      <p class="who" aria-live="polite">
        <template v-if="session?.signedIn">{{ session.displayName }}</template>
        <template v-else-if="session">Not signed in</template>
      </p>
    </header>
    <slot />
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  gap: 2rem;
  padding: 0.75rem 1.5rem;
  background: var(--pq-ink);
  color: #e9eeec;
}
.brand {
  font-family: var(--pq-serif);
  font-weight: 700;
  font-size: 1.15rem;
  color: inherit;
  text-decoration: none;
}
nav { display: flex; gap: 1.25rem; flex-wrap: wrap; flex: 1; }
nav a {
  color: #c4cfcc;
  text-decoration: none;
  padding: 0.2rem 0;
  border-bottom: 2px solid transparent;
}
nav a:hover { color: #fff; }
.badge {
  display: inline-block;
  min-width: 1.25rem;
  margin-left: 0.3rem;
  padding: 0 0.35rem;
  border-radius: 999px;
  background: #c67e8c;
  color: #1c2a2f;
  font-size: 0.75rem;
  font-weight: 700;
  line-height: 1.25rem;
  text-align: center;
}
nav a[aria-current="page"] { color: #fff; border-bottom-color: #c67e8c; }
.who { margin: 0; color: #c4cfcc; font-size: 0.9rem; }
.bar :focus-visible { outline-color: #fff; }
@media (max-width: 640px) {
  .bar { flex-wrap: wrap; gap: 0.5rem 1rem; padding: 0.75rem 1rem; }
  .who { width: 100%; }
}
</style>
