<script setup lang="ts">
// Requests (2026-12-12): requests on items I made - an extension (someone whose
// access timed out asking for more time) or, since 2026-12-16, a print (one
// print, optionally without watermark, with their justification) - and the
// requests I sent. Both kinds share these lists; they only ask for different things. Approving
// gives only that person a later end date (server/utils/extensions.ts); the
// item's window stays the same for everyone else.
type Req = {
  type: "extension" | "print";
  clean?: boolean; // print only: without watermark
  usedAt?: string | null;
  id: string; contentId: string; title: string; kind?: "recipient" | "share"; shareId?: string | null;
  message: string | null; status: "pending" | "approved" | "declined" | "ended" | "used";
  extendedUntil?: string | null; decidedAt: string | null; createdAt: string; itemNotAfter?: string;
  requesterName: string; requesterEmail: string; ownerName?: string; ownerEmail?: string;
  share?: { sharedByEmail: string; notAfter: string; range: { start: number; end: number } | null } | null;
};
const data = ref<{ incoming: Req[]; outgoing: Req[] } | null>(null);
const error = ref("");
const notice = ref("");

async function load() {
  try {
    const [ext, prints] = await Promise.all([
      api<{ incoming: any[]; outgoing: any[] }>("/api/extension-requests"),
      api<{ incoming: any[]; outgoing: any[] }>("/api/print-requests"),
    ]);
    const tag = (rows: any[], type: Req["type"]): Req[] =>
      rows.map((r) => ({ ...r, type, message: type === "print" ? r.justification : r.message }));
    const merge = (a: any[], b: any[]) =>
      [...tag(a, "extension"), ...tag(b, "print")].sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    data.value = { incoming: merge(ext.incoming, prints.incoming), outgoing: merge(ext.outgoing, prints.outgoing) };
    refreshPendingRequests();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
const events = useDrmEvents();
watch(() => [events.value.requests, events.value.decided, events.value.printRequests], load);

const waiting = computed(() => data.value?.incoming.filter((r) => r.status === "pending") ?? []);
const answered = computed(() => data.value?.incoming.filter((r) => r.status !== "pending") ?? []);

// Approve dialog: the owner picks the new end, a week from now by default.
const approving = ref<Req | null>(null);
const until = ref<Date>(new Date());
const busy = ref(false);
const dlgError = ref("");
function openApprove(r: Req) {
  approving.value = r;
  until.value = new Date(Date.now() + 7 * 24 * 3600e3);
  dlgError.value = "";
}
// A print without watermark can't be traced, so approving it asks "are you sure?" first.
const confirmingClean = ref<Req | null>(null);
function startApprove(r: Req) {
  if (r.type === "extension") openApprove(r);
  else if (r.clean) confirmingClean.value = r;
  else decide(r, "approve");
}
async function decide(r: Req, decision: "approve" | "decline" | "end") {
  busy.value = true;
  dlgError.value = "";
  error.value = "";
  try {
    if (r.type === "print") {
      await api(`/api/print-requests/${r.id}/decide`, { method: "POST", body: { decision } });
      notice.value = `${decision === "approve" ? "Approved" : "Declined"} ${r.requesterName}'s request to ${kind(r).toLowerCase()} "${r.title}". They have been told.`;
      confirmingClean.value = null;
      await load();
      return;
    }
    await api(`/api/extension-requests/${r.id}/decide`, {
      method: "POST",
      body: decision === "approve" ? { decision, until: until.value.toISOString() } : { decision },
    });
    notice.value =
      decision === "approve" ? `${r.requesterName} can view "${r.title}" until ${fmtDate(until.value)}.`
      : decision === "decline" ? `Declined ${r.requesterName}'s request for "${r.title}".`
      : `Ended ${r.requesterName}'s extension on "${r.title}".`;
    approving.value = null;
    await load();
  } catch (e) {
    confirmingClean.value = null;
    if (decision === "approve" && r.type === "extension") dlgError.value = (e as Error).message;
    else error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const kind = (r: Req) =>
  r.type === "extension" ? "Extension" : r.clean ? "Print without watermark" : "Print";
const answerText = (r: Req) => (r.status === "pending" ? "waiting" : r.status === "used" ? "approved, printed" : r.status);
const how = (r: Req) =>
  r.kind === "recipient"
    ? "you sent it to them"
    : `passed on by ${r.share?.sharedByEmail ?? "someone"}${r.share?.range ? `, part ${r.share.range.start + 1}-${r.share.range.end + 1}` : ""}`;
const stateKey = (s: string) => (s === "approved" || s === "used" ? "live" : s === "declined" ? "revoked" : s === "pending" ? "" : "expired");
const stillExtended = (r: Req) => r.type === "extension" && r.status === "approved" && r.extendedUntil && new Date(r.extendedUntil) > new Date();
</script>

<template>
  <main class="pq-page">
    <h1>Requests</h1>
    <p class="pq-lede">
      People can ask you for more time on an item whose access has ended, or for one print of an
      item. Approving more time lets only that person view it until the date you pick; approving a
      print lets only that person print it once.
    </p>
    <p v-if="notice" class="pq-ok" role="status" data-testid="requests-notice">{{ notice }}</p>
    <p v-if="error" class="pq-error">{{ error }}</p>
    <p v-if="!data && !error" class="pq-muted">Loading…</p>
    <template v-if="data">
      <h2>Waiting for you</h2>
      <div v-if="waiting.length === 0" class="pq-band pq-empty"><p>No requests are waiting.</p></div>
      <div v-else class="pq-band flush" data-testid="waiting">
        <DataTable :value="waiting" data-key="id">
          <Column header="Who">
            <template #body="{ data: r }">
              <strong>{{ r.requesterName }}</strong>
              <div class="pq-muted small">{{ r.requesterEmail }}</div>
            </template>
          </Column>
          <Column header="Item">
            <template #body="{ data: r }">
              <strong>{{ r.title }}</strong>
              <div v-if="r.type === 'extension'" class="pq-muted small">{{ kind(r) }}: {{ how(r) }}; ended {{ fmtDate(r.kind === 'share' ? r.share?.notAfter : r.itemNotAfter) }}</div>
              <div v-else class="pq-muted small">{{ kind(r) }}, once</div>
            </template>
          </Column>
          <Column header="Message / justification">
            <template #body="{ data: r }"><span class="note">{{ r.message || "-" }}</span></template>
          </Column>
          <Column header="Asked"><template #body="{ data: r }">{{ fmtDate(r.createdAt) }}</template></Column>
          <Column header="">
            <template #body="{ data: r }">
              <div class="acts">
                <Button :label="r.type === 'extension' ? 'Approve…' : 'Approve'" size="small" data-testid="approve" :disabled="busy" @click="startApprove(r)" />
                <Button label="Decline" size="small" severity="secondary" text :disabled="busy"
                        data-testid="decline" @click="decide(r, 'decline')" />
              </div>
            </template>
          </Column>
        </DataTable>
      </div>

      <h2>Answered</h2>
      <div v-if="answered.length === 0" class="pq-band pq-empty"><p>Nothing answered yet.</p></div>
      <div v-else class="pq-band flush" data-testid="answered">
        <DataTable :value="answered" data-key="id" :paginator="answered.length > 15" :rows="15">
          <Column header="Who"><template #body="{ data: r }">{{ r.requesterName }} <span class="pq-muted small">({{ r.requesterEmail }})</span></template></Column>
          <Column header="Item"><template #body="{ data: r }">{{ r.title }} <span class="pq-muted small">({{ kind(r) }})</span></template></Column>
          <Column header="Answer">
            <template #body="{ data: r }">
              <span class="pq-state" :data-state="stateKey(r.status)">{{ answerText(r) }}</span>
              <div v-if="r.type === 'extension' && r.status === 'approved'" class="pq-muted small">until {{ fmtDate(r.extendedUntil) }}</div>
            </template>
          </Column>
          <Column header="">
            <template #body="{ data: r }">
              <Button v-if="stillExtended(r)" label="End now" size="small" severity="danger" text :disabled="busy"
                      @click="decide(r, 'end')" />
            </template>
          </Column>
        </DataTable>
      </div>

      <h2>You asked</h2>
      <div v-if="data.outgoing.length === 0" class="pq-band pq-empty"><p>You haven't asked for anything.</p></div>
      <div v-else class="pq-band flush" data-testid="outgoing">
        <DataTable :value="data.outgoing" data-key="id" :paginator="data.outgoing.length > 15" :rows="15">
          <Column header="Item">
            <template #body="{ data: r }">
              <strong>{{ r.title }}</strong>
              <div class="pq-muted small">{{ kind(r) }}<template v-if="r.ownerName">; owner {{ r.ownerName }} ({{ r.ownerEmail }})</template></div>
            </template>
          </Column>
          <Column header="Asked"><template #body="{ data: r }">{{ fmtDate(r.createdAt) }}</template></Column>
          <Column header="Answer">
            <template #body="{ data: r }">
              <span class="pq-state" :data-state="stateKey(r.status)">{{ answerText(r) }}</span>
              <div v-if="r.type === 'extension' && r.status === 'approved'" class="pq-muted small">until {{ fmtDate(r.extendedUntil) }}</div>
            </template>
          </Column>
        </DataTable>
      </div>
    </template>

    <Dialog :visible="!!confirmingClean" modal header="Approve printing without watermark?" :style="{ width: '30rem' }"
            @update:visible="(v: boolean) => { if (!v) confirmingClean = null }">
      <template v-if="confirmingClean">
        <p>
          <strong>{{ confirmingClean.requesterName }}</strong> will be able to print <strong>{{ confirmingClean.title }}</strong>
          once with <strong>no watermark</strong>. The printout can't be traced back to them.
        </p>
        <p class="note">Their reason: {{ confirmingClean.message }}</p>
        <p>Are you sure?</p>
      </template>
      <template #footer>
        <Button label="Cancel" severity="secondary" text @click="confirmingClean = null" />
        <Button label="Yes, approve" :loading="busy" @click="decide(confirmingClean!, 'approve')" />
      </template>
    </Dialog>
    <Dialog :visible="!!approving" modal header="Approve the extension" :style="{ width: '30rem' }"
            @update:visible="(v: boolean) => { if (!v) approving = null }">
      <form v-if="approving" class="dlg" @submit.prevent="decide(approving!, 'approve')">
        <p>
          <strong>{{ approving.requesterName }}</strong> will be able to view
          <strong>{{ approving.title }}</strong> again, on the same terms as before, until:
        </p>
        <div class="pq-field">
          <label for="ext-until">Viewable until</label>
          <ClientOnly><DatePicker v-model="until" input-id="ext-until" show-time hour-format="24" show-icon :min-date="new Date()" /></ClientOnly>
        </div>
        <p class="pq-muted small">Only this person. They can view it but not clip it to Office or pass it on after your item's own end date.</p>
        <p v-if="dlgError" class="pq-error">{{ dlgError }}</p>
        <div class="dlg-acts">
          <Button label="Cancel" severity="secondary" text type="button" @click="approving = null" />
          <Button label="Approve" type="submit" :loading="busy" data-testid="confirm-approve" />
        </div>
      </form>
    </Dialog>
  </main>
</template>

<style scoped>
.flush { padding: 0; overflow: hidden; }
h2 { margin: 1.6rem 0 0.6rem; }
.small { font-size: 0.85rem; }
.note { white-space: pre-line; }
.acts { display: flex; gap: 0.25rem; }
.dlg { display: grid; gap: 0.9rem; }
.dlg p { margin: 0; }
.dlg-acts { display: flex; justify-content: flex-end; gap: 0.5rem; }
</style>
