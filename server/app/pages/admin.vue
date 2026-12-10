<script setup lang="ts">
// Admin (plan.md §10): people, revocations, the audit log. Every route
// behind it checks the admin role itself; hiding the nav link is only
// a convenience.
const session = useSession();
const toast = useToast();
const confirm = useConfirm();
const tab = ref("people");

const users = ref<any[] | null>(null);
const revs = ref<any[] | null>(null);
const audit = ref<any[]>([]);
const nextBefore = ref<number | null>(null);
const verify = ref<{ ok: boolean; rowsChecked: number; brokenAtId?: number; reason?: string } | null>(null);
const error = ref("");
const busyUser = ref<string | null>(null);
// Removed and disabled people stay in the database (their content and the
// audit log refer to them); the list hides them unless asked.
const showDisabled = ref(false);
const shownUsers = computed(() => users.value?.filter((u) => showDisabled.value || u.status === "active") ?? null);
const disabledCount = computed(() => users.value?.filter((u) => u.status !== "active").length ?? 0);

async function loadUsers() {
  users.value = await api("/api/admin/users");
}
async function loadRevs() {
  revs.value = await api("/api/admin/revocations");
}
async function loadAudit(more = false) {
  const q = more && nextBefore.value ? `?limit=50&before=${nextBefore.value}` : "?limit=50";
  const r = await api<{ rows: any[]; nextBefore: number | null }>(`/api/admin/audit${q}`);
  audit.value = more ? [...audit.value, ...r.rows] : r.rows;
  nextBefore.value = r.nextBefore;
}
onMounted(async () => {
  try {
    await Promise.all([loadUsers(), loadRevs(), loadAudit()]);
  } catch (e) {
    error.value = (e as Error).message;
  }
});

async function setUser(u: any, change: Record<string, unknown>, done: string) {
  busyUser.value = u.id;
  try {
    const r = await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: change });
    const n = r.revokedLicenses?.length ?? 0;
    toast.add({ severity: "success", summary: done, detail: n ? `${n} open license${n > 1 ? "s" : ""} revoked.` : undefined, life: 4000 });
    await Promise.all([loadUsers(), loadRevs()]);
  } catch (e) {
    toast.add({ severity: "error", summary: "Not changed", detail: (e as Error).message, life: 6000 });
    await loadUsers();
  } finally {
    busyUser.value = null;
  }
}
function disable(u: any) {
  confirm.require({
    header: `Disable ${u.displayName}?`,
    message: "Their certificate stops working on the next request, and every license they hold is revoked now.",
    acceptProps: { label: "Disable", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: () => setUser(u, { status: "disabled" }, `${u.displayName} disabled`),
  });
}
function remove(u: any) {
  confirm.require({
    header: `Remove ${u.displayName}?`,
    message: "They're signed out for good: account disabled with every role off, their certificates and devices revoked, every license they hold revoked now. Their content and the audit history stay. Afterwards, revoke the certificate at the CA too (the command is shown next).",
    acceptProps: { label: "Remove", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: async () => {
      busyUser.value = u.id;
      try {
        const r = await api<{ revokedCerts: number; revokedDevices: number; revokedLicenses: string[]; pkiCommand: string }>(
          `/api/admin/users/${u.id}`, { method: "DELETE" });
        removed.value = { name: u.displayName, command: r.pkiCommand,
          detail: `${r.revokedCerts} certificate(s), ${r.revokedDevices} device(s) and ${r.revokedLicenses.length} license(s) revoked.` };
        await Promise.all([loadUsers(), loadRevs()]);
      } catch (e) {
        toast.add({ severity: "error", summary: "Not removed", detail: (e as Error).message, life: 6000 });
      } finally {
        busyUser.value = null;
      }
    },
  });
}
const removed = ref<{ name: string; command: string; detail: string } | null>(null);

// Adding a person (docs/user-management.md): the console creates the account
// and its user number; the certificate is issued outside the server by
// pki/user-pki.ps1 and enrolled here. The server never sees a private key.
const adding = ref(false);
const addForm = reactive({ email: "", displayName: "", canCreate: true, canReceive: true, isAdmin: false });
const addError = ref("");
const addBusy = ref(false);
function openAdd() {
  Object.assign(addForm, { email: "", displayName: "", canCreate: true, canReceive: true, isAdmin: false });
  addError.value = "";
  adding.value = true;
}
async function submitAdd() {
  addError.value = "";
  addBusy.value = true;
  try {
    const u = await api<any>("/api/admin/users", { method: "POST", body: { ...addForm } });
    adding.value = false;
    await loadUsers();
    openEnrol({ ...u, certs: [] }, u.pkiCommand);
  } catch (e) {
    addError.value = (e as Error).message;
  } finally {
    addBusy.value = false;
  }
}

const enrolFor = ref<any | null>(null);
const enrolCommand = ref("");
const enrolPem = ref("");
const enrolError = ref("");
const enrolBusy = ref(false);
function openEnrol(u: any, command?: string) {
  enrolFor.value = u;
  enrolCommand.value = command ?? `.\\pki\\user-pki.ps1 add ${u.email}`;
  enrolPem.value = "";
  enrolError.value = "";
}
async function pickCertFile(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) enrolPem.value = await f.text();
}
async function submitEnrol() {
  enrolError.value = "";
  enrolBusy.value = true;
  try {
    const u = enrolFor.value;
    await api(`/api/admin/users/${u.id}/certs`, { method: "POST", body: { certificate: enrolPem.value } });
    enrolFor.value = null;
    toast.add({ severity: "success", summary: `Certificate enrolled for ${u.displayName}`,
      detail: u.canReceive ? "They can sign in now, and appear in the recipient picker." : "They can sign in now.", life: 6000 });
    await loadUsers();
  } catch (e) {
    enrolError.value = (e as Error).message;
  } finally {
    enrolBusy.value = false;
  }
}
async function copy(text: string) {
  await navigator.clipboard?.writeText(text).catch(() => {});
  toast.add({ severity: "info", summary: "Copied", life: 1500 });
}
const isSelf = (u: any) => session.value?.signedIn && session.value.email === u.email;

async function runVerify() {
  verify.value = null;
  try {
    verify.value = await api("/api/admin/audit/verify");
  } catch (e) {
    toast.add({ severity: "error", summary: "Check failed", detail: (e as Error).message, life: 6000 });
  }
}
const certSummary = (certs: any[]) =>
  certs.length ? certs.map((c) => `${c.hierarchy === "pq" ? "PQ" : "Classical"}, ${c.state}`).join("; ") : "none";
const detailText = (d: unknown) => JSON.stringify(d);
</script>

<template>
  <main class="pq-page">
    <h1>Admin</h1>
    <p class="pq-lede">People and their certificates, everything that has been revoked, and the tamper-evident audit log. Anyone can be a creator, a recipient, or both: turn each on or off below.</p>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>

    <Tabs v-model:value="tab">
      <TabList>
        <Tab value="people">People</Tab>
        <Tab value="revocations">Revocations</Tab>
        <Tab value="audit">Audit log</Tab>
      </TabList>
      <TabPanels>
        <TabPanel value="people">
          <div class="people-bar">
            <label v-if="disabledCount" class="show-disabled">
              <Checkbox v-model="showDisabled" binary /> Show disabled and removed people ({{ disabledCount }})
            </label>
            <Button label="Add person…" icon="pi pi-user-plus" @click="openAdd" data-testid="add-person" />
          </div>
          <div v-if="removed" class="pq-band removed" role="status">
            <p><strong>{{ removed.name }} removed.</strong> {{ removed.detail }}</p>
            <p>Now revoke the certificate at the CA, which reissues the CRL, then restart the server so TLS refuses it too:</p>
            <div class="cmd"><code>{{ removed.command }}</code><Button label="Copy" text size="small" @click="copy(removed.command)" /></div>
            <Button label="Done" text size="small" @click="removed = null" />
          </div>
          <p v-if="!users" class="pq-muted">Loading…</p>
          <DataTable v-else :value="shownUsers" data-key="id" size="small">
            <Column header="Person">
              <template #body="{ data }">
                <strong>{{ data.displayName }}</strong>
                <div class="pq-muted small">{{ data.email }}</div>
                <div class="pq-muted small">User no. <span class="user-number">{{ data.userNumber }}</span></div>
              </template>
            </Column>
            <Column header="Certificate">
              <template #body="{ data }">
                <span class="small">{{ certSummary(data.certs) }}</span>
                <div v-if="data.status === 'active'">
                  <Button label="Enrol certificate…" text size="small" :disabled="busyUser === data.id"
                          :data-testid="`enrol-${data.email}`" @click="openEnrol(data)" />
                </div>
              </template>
            </Column>
            <Column header="Devices">
              <template #body="{ data }">
                <div v-for="d in data.devices" :key="d.id" class="small">
                  {{ d.name }}: <span class="pq-state" :data-state="d.status === 'active' ? 'live' : 'revoked'">{{ d.status }}</span>,
                  last attested {{ fmtDate(d.lastAttestationAt) }}
                </div>
                <span v-if="!data.devices.length" class="pq-muted small">none</span>
              </template>
            </Column>
            <Column header="Can create">
              <template #body="{ data }">
                <ToggleSwitch :model-value="data.canCreate" :disabled="busyUser === data.id"
                              :aria-label="`${data.displayName} can create content`"
                              @update:model-value="(v: boolean) => setUser(data, { canCreate: v }, v ? 'Can create content' : 'Can no longer create content')" />
              </template>
            </Column>
            <Column header="Can receive">
              <template #body="{ data }">
                <ToggleSwitch :model-value="data.canReceive" :disabled="busyUser === data.id"
                              :aria-label="`${data.displayName} can receive content`"
                              @update:model-value="(v: boolean) => setUser(data, { canReceive: v }, v ? 'Can receive content' : 'Can no longer receive content')" />
              </template>
            </Column>
            <Column header="Admin">
              <template #body="{ data }">
                <ToggleSwitch :model-value="data.isAdmin" :disabled="busyUser === data.id || isSelf(data)"
                              :aria-label="`${data.displayName} is an admin`"
                              @update:model-value="(v: boolean) => setUser(data, { isAdmin: v }, v ? 'Made an admin' : 'No longer an admin')" />
              </template>
            </Column>
            <Column header="Account">
              <template #body="{ data }">
                <span class="pq-state" :data-state="data.status === 'active' ? 'live' : 'disabled'">{{ data.status }}</span>
              </template>
            </Column>
            <Column header="">
              <template #body="{ data }">
                <Button v-if="data.status === 'active'" label="Disable…" text severity="danger"
                        :disabled="isSelf(data) || busyUser === data.id" @click="disable(data)" />
                <Button v-else label="Enable" text :disabled="busyUser === data.id"
                        @click="setUser(data, { status: 'active' }, `${data.displayName} enabled`)" />
                <Button label="Remove…" text severity="danger" :disabled="isSelf(data) || busyUser === data.id"
                        :data-testid="`remove-${data.email}`" @click="remove(data)" />
              </template>
            </Column>
          </DataTable>
          <p class="pq-muted small note">
            Certificates are issued and revoked in the PKI (<code>pki/user-pki.ps1</code>), never by this
            server. Disabling or removing a person stops their certificate working here at once.
          </p>
        </TabPanel>

        <TabPanel value="revocations">
          <p v-if="!revs" class="pq-muted">Loading…</p>
          <DataTable v-else :value="revs" data-key="id" size="small" paginator :rows="20" :always-show-paginator="false">
            <template #empty><p class="pq-muted">Nothing has been revoked.</p></template>
            <Column header="When"><template #body="{ data }">{{ fmtDate(data.createdAt) }}</template></Column>
            <Column field="targetType" header="What" />
            <Column header="Reason"><template #body="{ data }">{{ data.reason || "-" }}</template></Column>
            <Column header="By"><template #body="{ data }">{{ data.revokedBy || "-" }}</template></Column>
            <Column header="ID"><template #body="{ data }"><span class="pq-id">{{ data.targetId }}</span></template></Column>
          </DataTable>
        </TabPanel>

        <TabPanel value="audit">
          <div class="verify">
            <Button label="Check the chain" severity="secondary" @click="runVerify" />
            <p v-if="verify && verify.ok" class="pq-ok" role="status">Intact: all {{ verify.rowsChecked }} entries link up and match their hashes.</p>
            <p v-else-if="verify" class="pq-error" role="alert">
              Broken at entry {{ verify.brokenAtId }}: {{ verify.reason }}. Someone changed or removed audit history.
            </p>
          </div>
          <DataTable :value="audit" data-key="id" size="small">
            <Column field="id" header="#" />
            <Column header="When"><template #body="{ data }">{{ fmtDate(data.createdAt) }}</template></Column>
            <Column field="eventType" header="Event" />
            <Column header="By"><template #body="{ data }">{{ data.actor || "-" }}</template></Column>
            <Column header="Item"><template #body="{ data }">{{ data.contentTitle || "-" }}</template></Column>
            <Column header="Details"><template #body="{ data }"><code class="detail">{{ detailText(data.detail) }}</code></template></Column>
          </DataTable>
          <div class="pq-actions">
            <Button v-if="nextBefore" label="Load older entries" severity="secondary" text @click="loadAudit(true)" />
          </div>
        </TabPanel>
      </TabPanels>
    </Tabs>

        <Dialog v-model:visible="adding" modal header="Add a person" :style="{ width: '32rem' }">
          <form class="dlg" @submit.prevent="submitAdd">
            <div class="pq-field">
              <label for="add-email">Email</label>
              <InputText id="add-email" v-model="addForm.email" autocomplete="off" required />
              <small>Becomes the name on their certificate.</small>
            </div>
            <div class="pq-field">
              <label for="add-name">Display name</label>
              <InputText id="add-name" v-model="addForm.displayName" required maxlength="100" />
            </div>
            <div class="checks">
              <label><Checkbox v-model="addForm.canCreate" binary /> Can create</label>
              <label><Checkbox v-model="addForm.canReceive" binary /> Can receive</label>
              <label><Checkbox v-model="addForm.isAdmin" binary /> Admin</label>
            </div>
            <p v-if="addError" class="pq-error" role="alert">{{ addError }}</p>
            <div class="pq-actions">
              <Button type="submit" label="Add person" :loading="addBusy" />
              <Button label="Cancel" text severity="secondary" @click="adding = false" />
            </div>
          </form>
        </Dialog>

        <Dialog :visible="!!enrolFor" modal :header="`Enrol a certificate for ${enrolFor?.displayName ?? ''}`"
                :style="{ width: '38rem' }" @update:visible="(v: boolean) => { if (!v) enrolFor = null }">
          <div v-if="enrolFor" class="dlg">
            <p v-if="enrolFor.userNumber" class="small">User no. <span class="user-number">{{ enrolFor.userNumber }}</span>, {{ enrolFor.email }}</p>
            <ol class="steps">
              <li>
                Issue the certificate on the CA machine (this server holds no CA key):
                <div class="cmd"><code>{{ enrolCommand }}</code><Button label="Copy" text size="small" @click="copy(enrolCommand)" /></div>
                It prints a one-time password and writes a <code>.crt</code> and a <code>.p12</code> in
                <code>pki/out/classical/users/</code>. Nothing is imported into any browser.
              </li>
              <li>
                Choose the <code>.crt</code> (or paste it). Never the key or the <code>.p12</code>.
                <input type="file" accept=".crt,.pem,.cer" class="file" aria-label="Certificate file" @change="pickCertFile" />
                <Textarea v-model="enrolPem" rows="6" class="pem" aria-label="Certificate PEM"
                          placeholder="-----BEGIN CERTIFICATE-----" />
              </li>
              <li>Give the person the <code>.p12</code>, and its password by another channel. They import it themselves.</li>
            </ol>
            <p v-if="enrolError" class="pq-error" role="alert">{{ enrolError }}</p>
            <div class="pq-actions">
              <Button label="Enrol certificate" :disabled="!enrolPem.trim()" :loading="enrolBusy" @click="submitEnrol" />
              <Button label="Later" text severity="secondary" @click="enrolFor = null" />
            </div>
          </div>
        </Dialog>
  </main>
</template>

<style scoped>
.small { font-size: 0.85rem; }
.people-bar { display: flex; justify-content: flex-end; align-items: center; gap: 1.5rem; margin-bottom: 0.75rem; }
.show-disabled { display: flex; gap: 0.4rem; align-items: center; font-size: 0.9rem; color: var(--pq-steel); }
.user-number { font-variant-numeric: tabular-nums; letter-spacing: 0.04em; color: var(--pq-ink); }
.removed { margin-bottom: 1rem; }
.removed p { margin: 0 0 0.5rem; }
.cmd { display: flex; align-items: center; gap: 0.5rem; background: var(--pq-ground); border: 1px solid var(--pq-line);
  border-radius: 4px; padding: 0.35rem 0.6rem; margin: 0.4rem 0; overflow-x: auto; }
.cmd code { white-space: nowrap; }
.dlg { display: flex; flex-direction: column; gap: 1rem; }
.checks { display: flex; gap: 1.25rem; flex-wrap: wrap; }
.checks label { display: flex; gap: 0.4rem; align-items: center; }
.steps { margin: 0; padding-left: 1.25rem; display: flex; flex-direction: column; gap: 0.9rem; }
.file { display: block; margin: 0.5rem 0; }
.pem { width: 100%; font-family: ui-monospace, Consolas, monospace; font-size: 0.75rem; }
.note { margin-top: 1rem; }
.verify { display: flex; gap: 1rem; align-items: center; flex-wrap: wrap; margin-bottom: 1rem; }
.verify p { margin: 0; }
.detail { display: block; max-width: 34rem; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--pq-steel); }
:deep(.p-tabpanels) { background: var(--pq-paper); border: 1px solid var(--pq-line); border-top: 0; border-radius: 0 0 6px 6px; }
:deep(.p-tablist-tab-list) { background: transparent; }
</style>
