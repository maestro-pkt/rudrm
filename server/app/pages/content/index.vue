<script setup lang="ts">
type Item = {
  id: string; title: string; contentType: "text" | "image"; status: string;
  notBefore: string; notAfter: string; allowedTiers: Tier[]; createdAt: string;
  segmentCount: number; recipientCount: number; liveLicenseCount: number; liveShareCount: number;
};
const items = ref<Item[] | null>(null);
const error = ref("");

onMounted(async () => {
  try {
    items.value = await api<Item[]>("/api/content");
  } catch (e) {
    error.value = (e as Error).message;
  }
});

function windowState(i: Item) {
  if (i.status !== "active") return i.status;
  const now = Date.now();
  if (now < new Date(i.notBefore).getTime()) return "not yet open";
  if (now > new Date(i.notAfter).getTime()) return "closed";
  return "active";
}
const stateKey = (s: string) => (s === "active" ? "live" : s === "revoked" ? "revoked" : "expired");
</script>

<template>
  <main class="pq-page">
    <div class="pq-row-between">
      <div>
        <h1>My content</h1>
        <p class="pq-lede">Everything you've protected, and who can open it right now.</p>
      </div>
      <NuxtLink to="/content/new"><Button label="Protect something new" /></NuxtLink>
    </div>

    <p v-if="error" class="pq-error">Couldn't load your content: {{ error }}</p>
    <p v-else-if="!items" class="pq-muted">Loading…</p>
    <div v-else-if="items.length === 0" class="pq-band pq-empty">
      <p>You haven't protected anything yet.</p>
      <NuxtLink to="/content/new"><Button label="Protect something new" /></NuxtLink>
    </div>
    <div v-else class="pq-band flush">
      <DataTable :value="items" data-key="id" sort-field="createdAt" :sort-order="-1" striped-rows>
        <Column field="title" header="Title" sortable>
          <template #body="{ data }">
            <NuxtLink :to="`/content/${data.id}`" class="title">{{ data.title }}</NuxtLink>
            <div class="pq-muted small">{{ { text: "Text", image: "Image", document: "Document" }[data.contentType as string] }}, {{ data.segmentCount }} encrypted parts</div>
          </template>
        </Column>
        <Column header="State" sortable sort-field="status">
          <template #body="{ data }">
            <span class="pq-state" :data-state="stateKey(windowState(data))">{{ windowState(data) }}</span>
          </template>
        </Column>
        <Column field="notAfter" header="Viewable until" sortable>
          <template #body="{ data }">{{ fmtDate(data.notAfter) }}</template>
        </Column>
        <Column field="recipientCount" header="Sent to" sortable />
        <Column field="liveLicenseCount" header="Open licenses" sortable />
        <Column field="liveShareCount" header="Live shares" sortable />
        <Column field="createdAt" header="Created" sortable>
          <template #body="{ data }">{{ fmtDate(data.createdAt) }}</template>
        </Column>
      </DataTable>
    </div>
  </main>
</template>

<style scoped>
.flush { padding: 0; overflow: hidden; }
.title { color: var(--pq-ink); font-weight: 600; }
.small { font-size: 0.85rem; }
</style>
