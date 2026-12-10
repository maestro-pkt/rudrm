<script setup lang="ts">
// Shared with me (plan.md §8): shares sent to you, with their notes. Ended
// shares stay listed, marked, so nothing silently disappears.
type Share = {
  shareId: string; contentId: string; title: string; contentType: string; tier: Tier;
  sourceRangeKind: "whole" | "range"; sourceRangeStart: number | null; sourceRangeEnd: number | null;
  contextNote: string | null; notAfter: string; createdAt: string; status: "active" | "expired" | "revoked";
};
const rows = ref<Share[] | null>(null);
const error = ref("");
onMounted(async () => {
  try {
    rows.value = await api<Share[]>("/api/shares/inbox");
  } catch (e) {
    error.value = (e as Error).message;
  }
});
const what = (s: Share) => {
  const w = ({ image: "tile", text: "paragraph" } as Record<string, string>)[s.contentType] ?? "part";
  if (s.sourceRangeKind === "whole") return "All of it";
  return s.sourceRangeStart === s.sourceRangeEnd ? `${w} ${s.sourceRangeStart! + 1}` : `${w}s ${s.sourceRangeStart! + 1}-${s.sourceRangeEnd! + 1}`;
};
const stateKey = (s: string) => (s === "active" ? "live" : s);
</script>

<template>
  <main class="pq-page">
    <h1>Shared with me</h1>
    <p class="pq-lede">What other people have passed on to you. Items sent to you directly open from the link or ID you were given.</p>
    <p v-if="error" class="pq-error">Couldn't load your shares: {{ error }}</p>
    <p v-else-if="!rows" class="pq-muted">Loading…</p>
    <div v-else-if="rows.length === 0" class="pq-band pq-empty"><p>Nobody has shared anything with you yet.</p></div>
    <div v-else class="pq-band flush">
      <DataTable :value="rows" data-key="shareId">
        <Column header="Item">
          <template #body="{ data }">
            <strong>{{ data.title }}</strong>
            <div class="pq-muted small">{{ what(data) }}, on {{ TIER_NAMES[data.tier as Tier] }}</div>
          </template>
        </Column>
        <Column header="Note">
          <template #body="{ data }"><span class="note">{{ data.contextNote || "-" }}</span></template>
        </Column>
        <Column header="Until"><template #body="{ data }">{{ fmtDate(data.notAfter) }}</template></Column>
        <Column header="State">
          <template #body="{ data }"><span class="pq-state" :data-state="stateKey(data.status)">{{ data.status }}</span></template>
        </Column>
        <Column header="">
          <template #body="{ data }">
            <div v-if="data.status === 'active'" class="acts">
              <NuxtLink :to="`/viewer/${data.contentId}`" target="_blank"><Button label="Open" size="small" /></NuxtLink>
              <NuxtLink :to="`/share/${data.contentId}`"><Button label="Share on…" size="small" severity="secondary" text /></NuxtLink>
            </div>
          </template>
        </Column>
      </DataTable>
    </div>
  </main>
</template>

<style scoped>
.flush { padding: 0; overflow: hidden; }
.small { font-size: 0.85rem; }
.note { white-space: pre-line; }
.acts { display: flex; gap: 0.25rem; }
</style>
