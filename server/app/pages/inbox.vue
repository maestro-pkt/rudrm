<script setup lang="ts">
/**
 * @module pages/inbox
 * "Shared with me" (`/inbox`): everything the signed-in user can open —
 * items addressed to them by their creators, and shares passed on by other
 * recipients (with the sharer's context note).
 *
 * Access: signed-in users (mTLS); both lists are scoped server-side to the
 * caller. Ended items stay listed and marked (never silently dropped), and
 * an item/share whose access timed out offers "Request extension", which
 * asks the item's creator for more time (see `openAsk`/`sendAsk`).
 *
 * Data flow: both lists load through the `usePagedList` composable from
 * `GET /api/content/received` and `GET /api/shares/inbox`, in `onMounted`
 * (browser-only — SSR has no client certificate). The lists are also reloaded
 * when the layout's `/api/events` stream reports that one of the caller's
 * requests was decided (`events.decided`).
 * Lifecycle: each row's "Open" goes to `/viewer/:id` in a new tab; the
 * extension dialog POSTs to `/api/extension-requests` and reloads both lists.
 */
// Shared with me: items their creators sent to you (addressing,
// GET /api/content/received) and shares other recipients passed on to you
// (plan.md §8, with their notes). Ended items stay listed, marked, so nothing
// silently disappears. An item or share that timed out offers "Request
// extension", which asks the item's creator for more time (2026-12-12;
// POST /api/extension-requests, answered on the Requests page).
/** The caller's latest extension request on a row, or null. */
type ExtReq = {
  id: string;
  status: "pending" | "approved" | "declined" | "ended";
  createdAt: string;
} | null;
/** One row of `GET /api/content/received`. */
type Received = {
  contentId: string;
  title: string;
  contentType: string;
  allowedTiers: Tier[];
  notBefore: string;
  notAfter: string;
  addressedAt: string;
  fromName: string;
  fromEmail: string;
  status: "active" | "not yet" | "closed" | "revoked" | "draft";
  extendedUntil: string | null;
  extensionRequest: ExtReq;
  canRequestExtension: boolean;
  annotationsKeptUntil: string | null;
  unopened: boolean;
};
/** One row of `GET /api/shares/inbox`. */
type Share = {
  shareId: string;
  contentId: string;
  title: string;
  contentType: string;
  tier: Tier;
  sourceRangeKind: "whole" | "range";
  sourceRangeStart: number | null;
  sourceRangeEnd: number | null;
  contextNote: string | null;
  notAfter: string;
  createdAt: string;
  status: "active" | "expired" | "revoked";
  ownerName: string;
  ownerEmail: string;
  extensionRequest: ExtReq;
  canRequestExtension: boolean;
  annotationsKeptUntil: string | null;
  unopened: boolean;
};
const sentList = usePagedList<Received>("/api/content/received");
const sharedList = usePagedList<Share>("/api/shares/inbox");
const received = sentList.rows;
const rows = sharedList.rows;
const error = computed(() => sentList.error.value || sharedList.error.value);
/**
 * Reload both lists.
 * Called by: Vue, on mount and when a request is answered; sendAsk().
 */
const load = () => Promise.all([sentList.reload(), sharedList.reload()]);
onMounted(load);

// "Add sample content": offered only where the server says so (SAMPLE_CONTENT_BUTTON).
const session = useSession();
const adding = ref(false);
const sampleNote = ref("");
/** Sends me the sample items (`POST /api/samples`); they appear under "Sent to you". */
async function addSamples() {
  adding.value = true;
  sampleNote.value = "";
  try {
    const { added } = await api<{ added: number }>("/api/samples", {
      method: "POST",
    });
    if (!added) sampleNote.value = "You already have the sample content.";
    await load();
  } catch (e) {
    sampleNote.value = (e as Error).message;
  } finally {
    adding.value = false;
  }
}
// The owner answered one of my requests (pushed over /api/events by the layout).
const events = useDrmEvents();
watch(() => [events.value.decided, events.value.inbox], load);
// Opening an item happens in another tab: clear its "New" tag on return.
onMounted(() => window.addEventListener("focus", load));
onUnmounted(() => window.removeEventListener("focus", load));

// "Request extension" dialog.
const asking = ref<{
  title: string;
  ownerName: string;
  contentId: string;
  shareId?: string;
} | null>(null);
const askMessage = ref("");
const askError = ref("");
const askBusy = ref(false);
const notice = ref("");
/**
 * Open the "Request extension" dialog for one ended item or share.
 * Called by: Vue, on click of Request extension.
 * @param target row being asked about; `shareId` present means the access
 *   came via a share (the extension then extends only that share), absent
 *   means addressed access (the extension extends only this person's window)
 */
function openAsk(target: {
  title: string;
  ownerName: string;
  contentId: string;
  shareId?: string;
}) {
  asking.value = target;
  askMessage.value = "";
  askError.value = "";
}
/**
 * Send the extension request (`POST /api/extension-requests`). The creator
 * picks any new end date on the Requests page; approval extends only this
 * person's path (addressed window or that share), never the item globally.
 * Reloads both lists afterwards so the row shows its "requested" state.
 * Called by: Vue, on submit of the dialog.
 */
async function sendAsk() {
  if (!asking.value) return;
  askBusy.value = true;
  askError.value = "";
  try {
    await api("/api/extension-requests", {
      method: "POST",
      body: {
        contentId: asking.value.contentId,
        shareId: asking.value.shareId,
        message: askMessage.value || undefined,
      },
    });
    notice.value = `Asked ${asking.value.ownerName} for more time on "${asking.value.title}".`;
    asking.value = null;
    await load();
  } catch (e) {
    askError.value = (e as Error).message;
  } finally {
    askBusy.value = false;
  }
}
/**
 * Short label for a row's extension-request state; empty when there is none
 * (an approved extension shows via the row's `extendedUntil` instead).
 * Called by: the template, for each ended row.
 * @param r the row's extension request, if any
 */
const reqLabel = (r: ExtReq) =>
  !r
    ? ""
    : r.status === "pending"
      ? "Extension requested"
      : r.status === "declined"
        ? "Extension declined"
        : r.status === "ended"
          ? "Extension ended"
          : "";
/**
 * Human tier list, e.g. "Tier D (deterrence) or Tier E (enforced)".
 * Called by: the template, for each item sent to the caller.
 */
const tiers = (t: Tier[]) => t.map((x) => TIER_NAMES[x]).join(" or ");
/**
 * What portion of an item a share covers, in the item's own vocabulary:
 * "All of it", or 1-based paragraph/tile numbers.
 * Called by: the template, for each share.
 * @param s share row from `GET /api/shares/inbox`
 */
const what = (s: Share) => {
  const w =
    ({ image: "tile", text: "paragraph" } as Record<string, string>)[
      s.contentType
    ] ?? "part";
  if (s.sourceRangeKind === "whole") return "All of it";
  return s.sourceRangeStart === s.sourceRangeEnd
    ? `${w} ${s.sourceRangeStart! + 1}`
    : `${w}s ${s.sourceRangeStart! + 1}-${s.sourceRangeEnd! + 1}`;
};
/**
 * The `.pq-state` color for a row's status (assets/console.css).
 * Called by: the template, for each row.
 */
const stateKey = (s: string) =>
  s === "active" ? "live" : s === "closed" || s === "not yet" ? "expired" : s;
</script>

<template>
  <main class="pq-page">
    <h1>Shared with me</h1>
    <p class="pq-lede">
      Everything you can open: items sent to you by the people who made them,
      and parts other people shared with you.
    </p>
    <p v-if="session?.signedIn && session.samples">
      <Button
        label="Add sample content"
        icon="pi pi-plus"
        size="small"
        severity="secondary"
        :loading="adding"
        data-testid="add-samples"
        @click="addSamples"
      />
      <span v-if="sampleNote" class="pq-muted" role="status">
        {{ sampleNote }}</span
      >
    </p>
    <p v-if="notice" class="pq-ok" role="status" data-testid="ext-notice">
      {{ notice }}
    </p>
    <p v-if="error" class="pq-error">Couldn't load your items: {{ error }}</p>
    <p v-else-if="!rows || !received" class="pq-muted">Loading…</p>
    <template v-else>
      <div class="hd">
        <h2>Sent to you</h2>
        <Button
          label="Refresh"
          icon="pi pi-refresh"
          size="small"
          severity="secondary"
          text
          data-testid="refresh-sent"
          @click="sentList.reload()"
        />
      </div>
      <div v-if="sentList.total.value === 0" class="pq-band pq-empty">
        <p>Nobody has sent you anything yet.</p>
      </div>
      <div v-else class="pq-band flush" data-testid="received">
        <DataTable
          :value="received"
          data-key="contentId"
          lazy
          paginator
          :rows="sentList.size"
          :first="sentList.first.value"
          :total-records="sentList.total.value"
          @page="sentList.onPage"
        >
          <Column header="Item">
            <template #body="{ data }">
              <strong>{{ data.title }}</strong>
              <span v-if="data.unopened" class="new" data-testid="new-tag"
                >New</span
              >
              <div class="pq-muted small">
                from {{ data.fromName }} ({{ data.fromEmail }}), on
                {{ tiers(data.allowedTiers) }}
              </div>
            </template>
          </Column>
          <Column header="Viewable">
            <template #body="{ data }">
              {{ fmtDate(data.notBefore) }} to {{ fmtDate(data.notAfter) }}
              <div v-if="data.extendedUntil" class="pq-ok small">
                extended for you to {{ fmtDate(data.extendedUntil) }}
              </div>
            </template>
          </Column>
          <Column header="State">
            <template #body="{ data }"
              ><span class="pq-state" :data-state="stateKey(data.status)">{{
                data.status
              }}</span></template
            >
          </Column>
          <Column header="">
            <template #body="{ data }">
              <div v-if="data.status === 'active'" class="acts">
                <NuxtLink :to="`/viewer/${data.contentId}`" target="_blank"
                  ><Button label="Open" size="small"
                /></NuxtLink>
              </div>
              <div v-else class="acts ext">
                <span
                  v-if="data.annotationsKeptUntil && data.status !== 'revoked'"
                  class="pq-muted small"
                  data-testid="annotations-kept"
                  >Your annotations are kept until
                  {{ fmtDate(data.annotationsKeptUntil) }}</span
                >
                <span
                  v-if="reqLabel(data.extensionRequest)"
                  class="pq-muted small"
                  >{{ reqLabel(data.extensionRequest) }}</span
                >
                <Button
                  v-if="data.canRequestExtension"
                  label="Request extension"
                  size="small"
                  severity="secondary"
                  data-testid="request-extension"
                  @click="
                    openAsk({
                      title: data.title,
                      ownerName: data.fromName,
                      contentId: data.contentId,
                    })
                  "
                />
              </div>
            </template>
          </Column>
        </DataTable>
      </div>

      <div class="hd">
        <h2>Shared with you</h2>
        <Button
          label="Refresh"
          icon="pi pi-refresh"
          size="small"
          severity="secondary"
          text
          data-testid="refresh-shared"
          @click="sharedList.reload()"
        />
      </div>
      <div v-if="sharedList.total.value === 0" class="pq-band pq-empty">
        <p>Nobody has passed anything on to you yet.</p>
      </div>
      <div v-else class="pq-band flush" data-testid="shares">
        <DataTable
          :value="rows"
          data-key="shareId"
          lazy
          paginator
          :rows="sharedList.size"
          :first="sharedList.first.value"
          :total-records="sharedList.total.value"
          @page="sharedList.onPage"
        >
          <Column header="Item">
            <template #body="{ data }">
              <strong>{{ data.title }}</strong>
              <span v-if="data.unopened" class="new" data-testid="new-tag"
                >New</span
              >
              <div class="pq-muted small">
                {{ what(data) }}, on {{ TIER_NAMES[data.tier as Tier] }}
              </div>
            </template>
          </Column>
          <Column header="Note">
            <template #body="{ data }"
              ><span class="note">{{ data.contextNote || "-" }}</span></template
            >
          </Column>
          <Column header="Until"
            ><template #body="{ data }">{{
              fmtDate(data.notAfter)
            }}</template></Column
          >
          <Column header="State">
            <template #body="{ data }"
              ><span class="pq-state" :data-state="stateKey(data.status)">{{
                data.status
              }}</span></template
            >
          </Column>
          <Column header="">
            <template #body="{ data }">
              <div v-if="data.status === 'active'" class="acts">
                <NuxtLink :to="`/viewer/${data.contentId}`" target="_blank"
                  ><Button label="Open" size="small"
                /></NuxtLink>
              </div>
              <div v-else class="acts ext">
                <span
                  v-if="data.annotationsKeptUntil && data.status !== 'revoked'"
                  class="pq-muted small"
                  data-testid="annotations-kept"
                  >Your annotations are kept until
                  {{ fmtDate(data.annotationsKeptUntil) }}</span
                >
                <span
                  v-if="reqLabel(data.extensionRequest)"
                  class="pq-muted small"
                  >{{ reqLabel(data.extensionRequest) }}</span
                >
                <Button
                  v-if="data.canRequestExtension"
                  label="Request extension"
                  size="small"
                  severity="secondary"
                  data-testid="request-extension"
                  @click="
                    openAsk({
                      title: data.title,
                      ownerName: data.ownerName,
                      contentId: data.contentId,
                      shareId: data.shareId,
                    })
                  "
                />
              </div>
            </template>
          </Column>
        </DataTable>
      </div>
    </template>

    <Dialog
      :visible="!!asking"
      modal
      header="Request an extension"
      :style="{ width: '32rem' }"
      @update:visible="
        (v: boolean) => {
          if (!v) asking = null;
        }
      "
    >
      <form v-if="asking" class="dlg" @submit.prevent="sendAsk">
        <p>
          Your access to <strong>{{ asking.title }}</strong> has ended. This
          asks its owner, {{ asking.ownerName }}, to let you view it for longer.
          They pick the new end date.
        </p>
        <div class="pq-field">
          <label for="ext-msg">Message (optional)</label>
          <Textarea
            id="ext-msg"
            v-model="askMessage"
            rows="3"
            auto-resize
            maxlength="500"
            placeholder="Why you need more time"
          />
        </div>
        <p v-if="askError" class="pq-error">{{ askError }}</p>
        <div class="dlg-acts">
          <Button
            label="Cancel"
            severity="secondary"
            text
            type="button"
            @click="asking = null"
          />
          <Button
            label="Send request"
            type="submit"
            :loading="askBusy"
            data-testid="send-extension"
          />
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.flush {
  padding: 0;
  overflow: hidden;
}
.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
h2 {
  margin: 1.6rem 0 0.6rem;
}
.small {
  font-size: 0.85rem;
}
.new {
  margin-left: 0.5rem;
  padding: 0 0.45rem;
  border: 1px solid currentColor;
  border-radius: 1rem;
  font-size: 0.75rem;
}
.note {
  white-space: pre-line;
}
.acts {
  display: flex;
  gap: 0.25rem;
}
.acts.ext {
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}
.dlg {
  display: grid;
  gap: 0.9rem;
}
.dlg p {
  margin: 0;
}
.dlg-acts {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
</style>
