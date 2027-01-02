<script setup lang="ts">
/**
 * @module components/DeviceAdmin
 * DeviceAdmin: the "Devices" tab of the admin console (`pages/admin.vue`) —
 * fleet enrollment queue and enrolled-device list (see CLAUDE.md "Fleet
 * enrollment"). Machines whose enrollment presented no valid company machine
 * certificate wait here for a human to admit or reject them; enrolled devices
 * can be exempted from the TPM check or retired.
 *
 * Access: admin-only. The server re-checks the admin role on every route
 * (`utils/auth.ts` `requireAdmin()`); this UI merely renders what the routes
 * allow.
 *
 * Data flow: `GET /api/admin/devices` on mount; decisions POST to
 * `/api/admin/device-enrollments/:id/{approve,reject}`, exemptions to
 * `/api/admin/devices/:id/exempt`, retirement to `/api/admin/devices/:id/retire`
 * (which also revokes the device's licenses server-side). Fetched from the
 * browser only — SSR has no client cert.
 * Lifecycle: after every mutation the whole list is reloaded; retired devices
 * are hidden behind a toggle (their rows stay, like disabled users).
 */
// Admin -> Devices: machines waiting to be admitted (no company certificate),
// and the enrolled ones, which can be retired. Fetches from the browser only.

/*
 * Per-request state: `busy` guards the batch buttons while a decide()
 * request is in flight; `error` holds the last failed load()
 * (a later success doesn't clear it); `showRetired` hides retired devices until the admin asks.
 * The three `computed`s below are pure derivations of `data` — see them
 * for the counts the template displays (retiredCount, shownDevices).
 */
import { api } from "~/composables/useSession";

/** The TPM check's result: not checked or failed, passed, or waived by an admin. */
type Hardware = "unverified" | "verified" | "exempt";
/** A machine waiting for approval, from GET /api/admin/devices. */
interface Pending {
  keyStorage: string;
  hardware: Hardware;
  ekMaker: string | null;
  id: string;
  name: string;
  code: string;
  fingerprint: string;
  reason: string;
  machineIdentity: string | null;
  createdAt: string;
}
/** An enrolled device, from GET /api/admin/devices. */
interface Device {
  bootProblems: string | null;
  bootReportedAt: string | null;
  hardware: Hardware;
  ekMaker: string | null;
  id: string;
  name: string;
  method: string;
  status: string;
  keyStorage: string;
  machineIdentity: string | null;
  enrolledAt: string;
  verifiedAt: string | null;
  lastAttestationAt: string | null;
}

const toast = useToast();
const events = useDrmEvents();
const devicesWaiting = usePendingDevices();
const confirm = useConfirm();
const data = ref<{
  attestation: "off" | "report" | "require";
  pending: Pending[];
  devices: Device[];
} | null>(null);
const selected = ref<Pending[]>([]);
const busy = ref(false);
const error = ref("");
const showRetired = ref(false);
const retiredCount = computed(
  () => (data.value?.devices ?? []).filter((d) => d.status !== "active").length,
);
const shownDevices = computed(() =>
  (data.value?.devices ?? []).filter(
    (d) => showRetired.value || d.status === "active",
  ),
);

/**
 * Load pending enrollments + enrolled devices from `GET /api/admin/devices`.
 * Errors surface in the banner.
 * Called by: Vue, on mount; decide(), exempt() and retire().
 */
async function load() {
  try {
    const next =
      await api<NonNullable<typeof data.value>>("/api/admin/devices");
    data.value = next;
    devicesWaiting.value = next.pending.length;
    // A request decided elsewhere must not stay selected.
    selected.value = selected.value.filter((s) =>
      next.pending.some((p) => p.id === s.id),
    );
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(() => events.value.devices, load);

/**
 * Two requests with the same name or code are worth a second look before approving.
 * Called by: the template, for each waiting machine.
 * @param p - the waiting enrollment to compare with the others and with active devices
 */
function duplicate(p: Pending) {
  const list = data.value?.pending ?? [];
  return (
    list.some(
      (o) => o.id !== p.id && (o.name === p.name || o.code === p.code),
    ) ||
    (data.value?.devices ?? []).some(
      (d) => d.status === "active" && d.name === p.name,
    )
  );
}

/**
 * Approve or reject every selected pending enrollment, one request each.
 *
 * Sequential on purpose: if a request fails mid-batch the toast reports how
 * many already succeeded ("N done, then it stopped") rather than claiming all
 * or nothing. The selection is cleared and the list reloaded either way.
 * Called by: Vue, on click of Approve selected or Reject.
 * @param action "approve" admits the machine(s) as devices; "reject" drops them
 */
async function decide(action: "approve" | "reject") {
  busy.value = true;
  let done = 0;
  try {
    for (const p of selected.value) {
      await api(`/api/admin/device-enrollments/${p.id}/${action}`, {
        method: "POST",
        body: {},
      });
      done++;
    }
    toast.add({
      severity: "success",
      summary:
        action === "approve"
          ? `${done} machine(s) admitted`
          : `${done} request(s) rejected`,
      life: 4000,
    });
  } catch (e) {
    toast.add({
      severity: "error",
      summary: `${done} done, then it stopped`,
      detail: (e as Error).message,
      life: 6000,
    });
  } finally {
    selected.value = [];
    busy.value = false;
    await load();
  }
}

/**
 * Human label for a device/enrollment's TPM verification state.
 * Called by: the template, for the TPM column of both tables.
 */
const hardwareText = (r: { hardware: Hardware; keyStorage: string }) =>
  r.keyStorage === "software"
    ? "No TPM"
    : r.hardware === "verified"
      ? "Verified"
      : r.hardware === "exempt"
        ? "Allowed without check"
        : "Not verified";

/**
 * Confirm, then exempt one enrolled device from the TPM hardware check
 * (`POST /api/admin/devices/:id/exempt`). Only offered in "require" mode for
 * live devices that are unverified, or whose boot was rejected (see template).
 * Called by: Vue, on click of Allow without check.
 * @param d enrolled device to allow without the hardware check
 */
function exempt(d: Device) {
  confirm.require({
    header: `Allow ${d.name} without a hardware check?`,
    message: d.bootProblems
      ? `The server rejected this machine's boot (${d.bootProblems}). It will be able to open protected items anyway, and its boot won't be checked again.`
      : "The server hasn't verified that this machine's key is in a real TPM. It will be able to open protected items anyway.",
    acceptProps: { label: "Allow" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: async () => {
      try {
        await api(`/api/admin/devices/${d.id}/exempt`, {
          method: "POST",
          body: {},
        });
        toast.add({
          severity: "success",
          summary: "Device allowed",
          life: 4000,
        });
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not changed",
          detail: (e as Error).message,
          life: 6000,
        });
      }
      await load();
    },
  });
}

/**
 * Confirm, then retire one device (`POST /api/admin/devices/:id/retire`).
 * Retirement revokes every license the device holds server-side (the response
 * counts them for the toast); the machine must re-enroll to be used again.
 * Called by: Vue, on click of Retire.
 * @param d enrolled device to retire
 */
function retire(d: Device) {
  confirm.require({
    header: `Retire ${d.name}?`,
    message:
      "It can't attest or lease again, and every license it holds is revoked now. To use it again it has to enroll again.",
    acceptProps: { label: "Retire", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: async () => {
      try {
        const r = await api<{ revokedLicenses: string[] }>(
          `/api/admin/devices/${d.id}/retire`,
          { method: "POST", body: {} },
        );
        toast.add({
          severity: "success",
          summary: "Device retired",
          detail: `${r.revokedLicenses.length} license(s) revoked.`,
          life: 4000,
        });
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not retired",
          detail: (e as Error).message,
          life: 6000,
        });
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
      <p class="pq-muted small">
        Check that the code on the machine matches the one here before you admit
        it.
        {{
          data.attestation === "require"
            ? "A machine whose TPM is verified never waits. Admitting one of these allows it without the hardware check."
            : data.attestation === "report"
              ? "A machine whose TPM is verified, or with a company certificate, never waits."
              : "TPM checking is off, so only a machine with a company certificate gets in by itself."
        }}
        A machine without a TPM keeps its key in a file, which an administrator
        of that PC could copy.
      </p>
      <DataTable
        v-model:selection="selected"
        :value="data.pending"
        data-key="id"
        size="small"
      >
        <template #empty>No machines are waiting.</template>
        <Column selection-mode="multiple" header-style="width: 3rem" />
        <Column header="Machine">
          <template #body="{ data: p }">
            <strong>{{ p.name }}</strong>
            <div v-if="duplicate(p)" class="pq-error small">
              Same name or code as another request or device: check before
              approving.
            </div>
          </template>
        </Column>
        <Column header="Code">
          <template #body="{ data: p }">
            <code>{{ p.code }}</code>
            <div class="pq-muted small" :title="p.fingerprint">
              {{ p.fingerprint }}
            </div>
          </template>
        </Column>
        <Column field="reason" header="Why it waits" />
        <Column v-if="data.attestation !== 'off'" header="TPM">
          <template #body="{ data: p }">
            {{ hardwareText(p) }}
            <div v-if="p.ekMaker" class="pq-muted small">{{ p.ekMaker }}</div>
          </template>
        </Column>
        <Column header="Asked">
          <template #body="{ data: p }"
            ><ClientOnly>{{
              new Date(p.createdAt).toLocaleString()
            }}</ClientOnly></template
          >
        </Column>
      </DataTable>
      <div class="actions">
        <Button
          label="Approve selected"
          :disabled="!selected.length || busy"
          data-testid="approve-selected"
          @click="decide('approve')"
        />
        <Button
          label="Reject"
          severity="secondary"
          text
          :disabled="!selected.length || busy"
          @click="decide('reject')"
        />
      </div>

      <h2>Enrolled devices</h2>
      <label v-if="retiredCount" class="show-retired">
        <Checkbox v-model="showRetired" binary /> Show retired devices ({{
          retiredCount
        }})
      </label>
      <DataTable :value="shownDevices" data-key="id" size="small">
        <template #empty>No devices.</template>
        <Column field="name" header="Name" />
        <Column header="How it got in">
          <template #body="{ data: d }">
            {{
              d.method === "machine_cert"
                ? "Company certificate"
                : d.method === "tpm"
                  ? "Verified TPM"
                  : d.method === "approval"
                    ? "Approved"
                    : "Set up by hand"
            }}
            <div v-if="d.machineIdentity" class="pq-muted small">
              {{ d.machineIdentity }}
            </div>
          </template>
        </Column>
        <Column field="keyStorage" header="Key" />
        <Column v-if="data.attestation !== 'off'" header="TPM">
          <template #body="{ data: d }">
            {{ hardwareText(d) }}
            <div v-if="d.ekMaker" class="pq-muted small">{{ d.ekMaker }}</div>
            <div v-if="d.bootProblems" class="pq-error small">
              Boot rejected: {{ d.bootProblems }}
            </div>
            <div v-else-if="d.bootReportedAt" class="pq-muted small">
              Boot checked
            </div>
            <Button
              v-if="
                data.attestation === 'require' &&
                d.status === 'active' &&
                (d.hardware === 'unverified' ||
                  (d.hardware === 'verified' && d.bootProblems))
              "
              label="Allow without check…"
              text
              size="small"
              :data-testid="`exempt-${d.name}`"
              @click="exempt(d)"
            />
          </template>
        </Column>
        <Column header="Last seen">
          <template #body="{ data: d }">
            <ClientOnly>{{
              d.lastAttestationAt
                ? new Date(d.lastAttestationAt).toLocaleString()
                : "never"
            }}</ClientOnly>
          </template>
        </Column>
        <Column header="Status">
          <template #body="{ data: d }">
            {{ d.status === "active" ? "Active" : "Retired" }}
            <Button
              v-if="d.status === 'active'"
              label="Retire…"
              text
              size="small"
              severity="danger"
              :data-testid="`retire-${d.name}`"
              @click="retire(d)"
            />
          </template>
        </Column>
      </DataTable>
    </template>
  </section>
</template>

<style scoped>
.show-retired {
  display: block;
  margin-bottom: 0.5rem;
}
.actions {
  display: flex;
  gap: 0.5rem;
  margin: 0.75rem 0 1.5rem;
}
</style>
