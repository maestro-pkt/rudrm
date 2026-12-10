<script setup lang="ts">
// Shared with me: items their creators sent to you (addressing,
// GET /api/content/received) and shares other recipients passed on to you
// (plan.md §8, with their notes). Ended items stay listed, marked, so nothing
// silently disappears.
type Received = {
  contentId: string; title: string; contentType: string; allowedTiers: Tier[];
  notBefore: string; notAfter: string; addressedAt: string; fromName: string; fromEmail: string;
  status: "active" | "not yet" | "closed" | "revoked" | "draft";
};
type Share = {
  shareId: string; contentId: string; title: string; contentType: string; tier: Tier;
  sourceRangeKind: "whole" | "range"; sourceRangeStart: number | null; sourceRangeEnd: number | null;
  contextNote: string | null; notAfter: string; createdAt: string; status: "active" | "expired" | "revoked";
};
const rows = ref<Share[] | null>(null);
const received = ref<Received[] | null>(null);
const error = ref("");
onMounted(async () => {
  try {
    [received.value, rows.value] = await Promise.all([
      api<Received[]>("/api/content/received"),
      api<Share[]>("/api/shares/inbox"),
    ]);
  } catch (e) {
    error.value = (e as Error).message;
  }
});
const tiers = (t: Tier[]) => t.map((x) => TIER_NAMES[x]).join(" or ");
const what = (s: Share) => {
  const w = ({ image: "tile", text: "paragraph" } as Record<string, string>)[s.contentType] ?? "part";
  if (s.sourceRangeKind === "whole") return "All of it";
  return s.sourceRangeStart === s.sourceRangeEnd ? `${w} ${s.sourceRangeStart! + 1}` : `${w}s ${s.sourceRangeStart! + 1}-${s.sourceRangeEnd! + 1}`;
};
const stateKey = (s: string) => (s === "active" ? "live" : s === "closed" || s === "not yet" ? "expired" : s);
</script>

<template>
  <main class="pq-page">
    <h1>Shared with me</h1>
    <p class="pq-lede">Everything you can open: items sent to you by the people who made them, and parts other people passed on to you.</p>
    <p v-if="error" class="pq-error">Couldn't load your items: {{ error }}</p>
    <p v-else-if="!rows || !received" class="pq-muted">Loading…</p>
    <template v-else>
      <h2>Sent to you</h2>
      <div v-if="received.length === 0" class="pq-band pq-empty"><p>Nobody has sent you anything yet.</p></div>
      <div v-else class="pq-band flush" data-testid="received">
        <DataTable :value="received" data-key="contentId" :paginator="received.length > 15" :rows="15">
          <Column header="Item">
            <template #body="{ data }">
              <strong>{{ data.title }}</strong>
              <div class="pq-muted small">from {{ data.fromName }} ({{ data.fromEmail }}), on {{ tiers(data.allowedTiers) }}</div>
            </template>
          </Column>
          <Column header="Viewable">
            <template #body="{ data }">{{ fmtDate(data.notBefore) }} to {{ fmtDate(data.notAfter) }}</template>
          </Column>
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

      <h2>Passed on to you</h2>
      <div v-if="rows.length === 0" class="pq-band pq-empty"><p>Nobody has passed anything on to you yet.</p></div>
      <div v-else class="pq-band flush" data-testid="shares">
        <DataTable :value="rows" data-key="shareId" :paginator="rows.length > 15" :rows="15">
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
    </template>
  </main>
</template>

<style scoped>
.flush { padding: 0; overflow: hidden; }
h2 { margin: 1.6rem 0 0.6rem; }
.small { font-size: 0.85rem; }
.note { white-space: pre-line; }
.acts { display: flex; gap: 0.25rem; }
</style>
