<script setup lang="ts">
/**
 * @module pages/content/index
 * "My content" (`/content`): the creator's paged list of protected items —
 * title, state, viewable-until, recipient/license/share counts, and a delete
 * action per row.
 *
 * Access: any signed-in user (mTLS); the list itself is scoped server-side to
 * items the caller created. Creating requires `canCreate` (checked again by
 * `POST /api/content`); this page only links to the create flow.
 *
 * Data flow: `GET /api/content?limit&offset` via the `usePagedList`
 * composable (lazy DataTable paging, no client-side sort). Fetched in
 * `onMounted` — SSR has no client certificate, so a setup-time fetch would
 * 401. Deletes call `DELETE /api/content/:id` and reload the current page.
 * Lifecycle: tombstoned (deleted) items never appear here; the server keeps
 * the row for audit/license references.
 */
/** One row of `GET /api/content`. */
type Item = {
  id: string;
  title: string;
  contentType: "text" | "image";
  status: string;
  notBefore: string;
  notAfter: string;
  allowedTiers: Tier[];
  createdAt: string;
  segmentCount: number;
  recipientCount: number;
  liveLicenseCount: number;
  liveShareCount: number;
};
const {
  rows: items,
  total,
  first,
  error,
  reload,
  onPage,
  size,
} = usePagedList<Item>("/api/content");
onMounted(reload);
const toast = useToast();
const confirm = useConfirm();

/**
 * Confirm, then delete one item (`DELETE /api/content/:id`, creator only).
 * The server tombstones the row, revokes live licenses/shares, and deletes
 * the encrypted blobs; open viewers go blank via the resulting revocations.
 * Called by: Vue, on click of Delete.
 * @param i list row being deleted
 */
function deleteItem(i: Item) {
  confirm.require({
    header: "Delete this item?",
    message: `"${i.title}" will be removed from your list and from everyone else's, open copies will go blank, and its encrypted files will be deleted. This can't be undone.`,
    acceptProps: { label: "Delete item", severity: "danger" },
    rejectProps: { label: "Keep", severity: "secondary", text: true },
    accept: async () => {
      try {
        const r = await api(`/api/content/${i.id}`, { method: "DELETE" });
        toast.add({
          severity: "success",
          summary: "Item deleted",
          detail: r.blobsRemoved
            ? `${r.blobsRemoved} encrypted file${r.blobsRemoved > 1 ? "s" : ""} removed.`
            : "",
          life: 5000,
        });
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not deleted",
          detail: (e as Error).message,
          life: 6000,
        });
      } finally {
        await reload();
      }
    },
  });
}

/**
 * Display state for one item: the stored status, refined by the clock —
 * a still-"active" item before its window is "not yet open", after it is
 * "closed". Computed in the browser (client clock), never during SSR.
 * Called by: the template, for each row.
 * @param i list row to classify
 * @returns state label shown in the table
 */
function windowState(i: Item) {
  if (i.status !== "active") return i.status;
  const now = Date.now();
  if (now < new Date(i.notBefore).getTime()) return "not yet open";
  if (now > new Date(i.notAfter).getTime()) return "closed";
  return "active";
}
/**
 * The `.pq-state` color for a state (assets/console.css).
 * Called by: the template, for each row.
 * @param s label from windowState()
 */
const stateKey = (s: string) =>
  s === "active" ? "live" : s === "revoked" ? "revoked" : "expired";
</script>

<template>
  <main class="pq-page">
    <div class="pq-row-between">
      <div>
        <h1>My content</h1>
        <p class="pq-lede">
          Everything you've protected, and who can open it right now.
        </p>
      </div>
      <NuxtLink to="/content/new"
        ><Button label="Protect something new"
      /></NuxtLink>
    </div>

    <DraftList />

    <p v-if="error" class="pq-error">Couldn't load your content: {{ error }}</p>
    <p v-else-if="!items" class="pq-muted">Loading…</p>
    <div v-else-if="total === 0" class="pq-band pq-empty">
      <p>You haven't protected anything yet.</p>
      <NuxtLink to="/content/new"
        ><Button label="Protect something new"
      /></NuxtLink>
    </div>
    <div v-else class="pq-band flush">
      <DataTable
        :value="items"
        data-key="id"
        striped-rows
        lazy
        paginator
        :rows="size"
        :first="first"
        :total-records="total"
        @page="onPage"
      >
        <Column field="title" header="Title">
          <template #body="{ data }">
            <NuxtLink :to="`/content/${data.id}`" class="title">{{
              data.title
            }}</NuxtLink>
            <div class="pq-muted small">
              {{
                { text: "Text", image: "Image", document: "Document" }[
                  data.contentType as string
                ]
              }}, {{ data.segmentCount }} encrypted parts
            </div>
          </template>
        </Column>
        <Column header="State">
          <template #body="{ data }">
            <span class="pq-state" :data-state="stateKey(windowState(data))">{{
              windowState(data)
            }}</span>
          </template>
        </Column>
        <Column field="notAfter" header="Viewable until">
          <template #body="{ data }">{{ fmtDate(data.notAfter) }}</template>
        </Column>
        <Column field="recipientCount" header="Sent to" />
        <Column field="liveLicenseCount" header="Open licenses" />
        <Column field="liveShareCount" header="Live shares" />
        <Column field="createdAt" header="Created">
          <template #body="{ data }">{{ fmtDate(data.createdAt) }}</template>
        </Column>
        <Column header="">
          <template #body="{ data }">
            <Button
              label="Delete"
              text
              severity="danger"
              @click="deleteItem(data)"
            />
          </template>
        </Column>
      </DataTable>
    </div>
  </main>
</template>

<style scoped>
.flush {
  padding: 0;
  overflow: hidden;
}
.title {
  color: var(--pq-ink);
  font-weight: 600;
}
.small {
  font-size: 0.85rem;
}
</style>
