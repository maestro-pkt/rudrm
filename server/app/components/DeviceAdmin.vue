<script setup lang="ts">
// Admin -> Devices: machines waiting to be admitted (no company certificate),
// and the enrolled ones, which can be retired. Fetches from the browser only.
import { api } from "~/composables/useSession";

interface Pending { id: string; name: string; code: string; fingerprint: string; reason: string; machineIdentity: string | null; createdAt: string }
interface Device { id: string; name: string; method: string; status: string; keyStorage: string; machineIdentity: string | null; enrolledAt: string; verifiedAt: string | null; lastAttestationAt: string | null }

const toast = useToast();
const confirm = useConfirm();
const data = ref<{ pending: Pending[]; devices: Device[] } | null>(null);
const selected = ref<Pending[]>([]);
const busy = ref(false);
const error = ref("");
const showRetired = ref(false);
const retiredCount = computed(() => (data.value?.devices ?? []).filter((d) => d.status !== "active").length);
const shownDevices = computed(() => (data.value?.devices ?? []).filter((d) => showRetired.value || d.status === "active"));

async function load() {
  try {
    data.value = await api("/api/admin/devices");
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

/** Two requests with the same name or code are worth a second look before approving. */
function duplicate(p: Pending) {
  const list = data.value?.pending ?? [];
  return list.some((o) => o.id !== p.id && (o.name === p.name || o.code === p.code))
    || (data.value?.devices ?? []).some((d) => d.status === "active" && d.name === p.name);
}

async function decide(action: "approve" | "reject") {
  busy.value = true;
  let done = 0;
  try {
    for (const p of selected.value) {
      await api(`/api/admin/device-enrolments/${p.id}/${action}`, { method: "POST", body: {} });
      done++;
    }
    toast.add({ severity: "success", summary: action === "approve" ? `${done} machine(s) admitted` : `${done} request(s) rejected`, life: 4000 });
  } catch (e) {
    toast.add({ severity: "error", summary: `${done} done, then it stopped`, detail: (e as Error).message, life: 6000 });
  } finally {
    selected.value = [];
    busy.value = false;
    await load();
  }
}

function retire(d: Device) {
  confirm.require({
    header: `Retire ${d.name}?`,
    message: "It can't attest or lease again, and every license it holds is revoked now. To use it again it has to enrol again.",
    acceptProps: { label: "Retire", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: async () => {
      try {
        const r = await api<{ revokedLicenses: string[] }>(`/api/admin/devices/${d.id}/retire`, { method: "POST", body: {} });
        toast.add({ severity: "success", summary: "Device retired", detail: `${r.revokedLicenses.length} license(s) revoked.`, life: 4000 });
      } catch (e) {
        toast.add({ severity: "error", summary: "Not retired", detail: (e as Error).message, life: 6000 });
      }
      await load();
    },
  });
}
</script>

<template>
  <section>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
    <p v-if="!data && !error" class="pq-muted">Loading…</p>
    <template v-if="data">
      <h2>Waiting for approval ({{ data.pending.length }})</h2>
      <p class="pq-muted small">Check that the code on the machine matches the one here before you admit it. A machine with a company certificate never waits.</p>
      <DataTable v-model:selection="selected" :value="data.pending" data-key="id" size="small">
        <template #empty>No machines are waiting.</template>
        <Column selection-mode="multiple" header-style="width: 3rem" />
        <Column header="Machine">
          <template #body="{ data: p }">
            <strong>{{ p.name }}</strong>
            <div v-if="duplicate(p)" class="pq-error small">Same name or code as another request or device: check before approving.</div>
          </template>
        </Column>
        <Column header="Code">
          <template #body="{ data: p }">
            <code>{{ p.code }}</code>
            <div class="pq-muted small" :title="p.fingerprint">{{ p.fingerprint }}</div>
          </template>
        </Column>
        <Column field="reason" header="Why it waits" />
        <Column header="Asked">
          <template #body="{ data: p }"><ClientOnly>{{ new Date(p.createdAt).toLocaleString() }}</ClientOnly></template>
        </Column>
      </DataTable>
      <div class="actions">
        <Button label="Approve selected" :disabled="!selected.length || busy" data-testid="approve-selected" @click="decide('approve')" />
        <Button label="Reject" severity="secondary" text :disabled="!selected.length || busy" @click="decide('reject')" />
      </div>

      <h2>Enrolled devices</h2>
      <label v-if="retiredCount" class="show-retired">
        <Checkbox v-model="showRetired" binary /> Show retired devices ({{ retiredCount }})
      </label>
      <DataTable :value="shownDevices" data-key="id" size="small">
        <template #empty>No devices.</template>
        <Column field="name" header="Name" />
        <Column header="How it got in">
          <template #body="{ data: d }">
            {{ d.method === "machine_cert" ? "Company certificate" : d.method === "approval" ? "Approved" : "Set up by hand" }}
            <div v-if="d.machineIdentity" class="pq-muted small">{{ d.machineIdentity }}</div>
          </template>
        </Column>
        <Column field="keyStorage" header="Key" />
        <Column header="Last seen">
          <template #body="{ data: d }">
            <ClientOnly>{{ d.lastAttestationAt ? new Date(d.lastAttestationAt).toLocaleString() : "never" }}</ClientOnly>
          </template>
        </Column>
        <Column header="Status">
          <template #body="{ data: d }">
            {{ d.status === "active" ? "Active" : "Retired" }}
            <Button v-if="d.status === 'active'" label="Retire…" text size="small" severity="danger" :data-testid="`retire-${d.name}`" @click="retire(d)" />
          </template>
        </Column>
      </DataTable>
    </template>
  </section>
</template>

<style scoped>
.show-retired { display: block; margin-bottom: 0.5rem; }
.actions { display: flex; gap: 0.5rem; margin: 0.75rem 0 1.5rem; }
</style>
