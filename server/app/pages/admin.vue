<script setup lang="ts">
/**
 * @module pages/admin
 * Admin console (`/admin`, plan.md §10): tabs for People, Devices,
 * Revocations, and the audit log. Every route behind it checks the admin role
 * server-side (`requireAdmin()`); hiding the nav link is only a convenience.
 *
 * Access: admins only (mTLS + `users.is_admin`). Certificates are issued and
 * revoked in the PKI (the certificate portal), never by this server — the console
 * creates accounts and enrolls already-issued certificates; it never sees a
 * private key.
 *
 * Data flow (all browser-only, in `onMounted` — SSR has no client cert):
 * `GET /api/admin/users`, `GET /api/admin/revocations`, `GET /api/admin/audit`
 * (paged by cursor via `loadAudit(more)`), `GET /api/admin/rekey`; and, on
 * request, `GET /api/admin/audit/verify`.
 * Mutations: `POST /api/admin/users` (add), `PATCH /api/admin/users/:id`
 * (role/status toggles), `DELETE /api/admin/users/:id` (remove),
 * `POST /api/admin/users/:id/certs` (enroll certificate).
 * Lifecycle: disabled/removed people stay in the DB (content and audit refer
 * to them) and are hidden unless the toggle is on; the Devices tab is the
 * separate `DeviceAdmin` component.
 */
// Admin (plan.md §10): people, revocations, the audit log. Every route
// behind it checks the admin role itself; hiding the nav link is only
// a convenience.
const session = useSession();
const toast = useToast();
const confirm = useConfirm();
// The tab is in the URL (?tab=), so it can be linked to and Back moves between tabs.
const TABS = [
  "people",
  "devices",
  "invitations",
  "services",
  "revocations",
  "leaks",
  "audit",
];
const route = useRoute();
const router = useRouter();
const tab = computed({
  get: () =>
    TABS.includes(route.query.tab as string)
      ? (route.query.tab as string)
      : "people",
  set: (v) => void router.push({ query: { ...route.query, tab: v } }),
});

const devicesWaiting = usePendingDevices();
const users = ref<any[] | null>(null);
const revs = ref<any[] | null>(null);
// User CAs being replaced, and who has yet to move (GET /api/admin/rekey).
const rekey = ref<{ issuer: string; moved: number; waiting: string[] }[]>([]);
const audit = ref<any[]>([]);
const nextBefore = ref<number | null>(null);
const verify = ref<{
  ok: boolean;
  rowsChecked: number;
  brokenAtId?: number;
  reason?: string;
} | null>(null);
const error = ref("");
const busyUser = ref<string | null>(null);
// Removed and disabled people stay in the database (their content and the
// audit log refer to them); the list hides them unless asked.
const showDisabled = ref(false);
const shownUsers = computed(
  () =>
    users.value?.filter((u) => showDisabled.value || u.status === "active") ??
    null,
);
const disabledCount = computed(
  () => users.value?.filter((u) => u.status !== "active").length ?? 0,
);

/**
 * Reload the people list (`GET /api/admin/users`) and who has yet to move to
 * a new CA (`GET /api/admin/rekey`).
 * Called by: Vue, on mount; and after every change to a person.
 */
async function loadUsers() {
  users.value = await api("/api/admin/users");
  rekey.value = await api("/api/admin/rekey");
}
/**
 * Reload the revocations list (`GET /api/admin/revocations`).
 * Called by: Vue, on mount; setUser() and remove().
 */
async function loadRevs() {
  revs.value = await api("/api/admin/revocations");
}
/**
 * Load one audit page (`GET /api/admin/audit?limit=50[&before=<cursor>]`).
 * Called by: Vue, on mount and on click of Load older entries.
 * @param more false = first page (replaces rows); true = append the next
 *   older page using the `nextBefore` cursor from the previous response
 */
async function loadAudit(more = false) {
  const q =
    more && nextBefore.value
      ? `?limit=50&before=${nextBefore.value}`
      : "?limit=50";
  const r = await api<{ rows: any[]; nextBefore: number | null }>(
    `/api/admin/audit${q}`,
  );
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

/**
 * Apply one people change (`PATCH /api/admin/users/:id`) — role toggles and
 * disable/enable go through here. The response may report licenses the server
 * revoked as a knock-on effect; people and revocations lists are reloaded.
 * Called by: disable(); Vue, on a role switch or on click of Enable.
 * @param u user row being changed
 * @param change partial user fields to set
 * @param done success toast summary
 */
async function setUser(u: any, change: Record<string, unknown>, done: string) {
  busyUser.value = u.id;
  try {
    const r = await api(`/api/admin/users/${u.id}`, {
      method: "PATCH",
      body: change,
    });
    const n = r.revokedLicenses?.length ?? 0;
    toast.add({
      severity: "success",
      summary: done,
      detail: n ? `${n} open license${n > 1 ? "s" : ""} revoked.` : undefined,
      life: 4000,
    });
    await Promise.all([loadUsers(), loadRevs()]);
  } catch (e) {
    toast.add({
      severity: "error",
      summary: "Not changed",
      detail: (e as Error).message,
      life: 6000,
    });
    await loadUsers(); // puts the switch back where the server has it
  } finally {
    busyUser.value = null;
  }
}
/**
 * Confirm, then disable a user (`setUser` with `status: "disabled"`): their
 * certificate stops working on the next request and every license they hold
 * is revoked now.
 * Called by: Vue, on click of Disable.
 * @param u user row to disable
 */
function disable(u: any) {
  confirm.require({
    header: `Disable ${u.displayName}?`,
    message:
      "Their certificate stops working on the next request, and every license they hold is revoked now.",
    acceptProps: { label: "Disable", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: () =>
      setUser(u, { status: "disabled" }, `${u.displayName} disabled`),
  });
}
/**
 * Confirm, then remove a user (`DELETE /api/admin/users/:id`): account
 * disabled with every role off, certificates revoked in the DB, licenses
 * revoked now. The portal's address is shown afterwards so an operator
 * also revokes the certificate at the CA (which reissues the CRL) — this
 * server revoking alone doesn't refuse the cert at the TLS layer.
 * Called by: Vue, on click of Remove.
 * @param u user row to remove
 */
function remove(u: any) {
  confirm.require({
    header: `Remove ${u.displayName}?`,
    message:
      "They're signed out for good: account disabled with every role off, their certificates revoked, every license they hold revoked now. Their content and the audit history stay. Afterwards, revoke the certificate at the CA too (the command is shown next).",
    acceptProps: { label: "Remove", severity: "danger" },
    rejectProps: { label: "Cancel", severity: "secondary", text: true },
    accept: async () => {
      busyUser.value = u.id;
      try {
        const r = await api<{
          revokedCerts: number;
          revokedLicenses: string[];
          portalUrl: string | null;
        }>(`/api/admin/users/${u.id}`, { method: "DELETE" });
        removed.value = {
          name: u.displayName,
          portalUrl: r.portalUrl,
          email: u.email,
          detail: `${r.revokedCerts} certificate(s), and ${r.revokedLicenses.length} license(s) revoked.`,
        };
        await Promise.all([loadUsers(), loadRevs()]);
      } catch (e) {
        toast.add({
          severity: "error",
          summary: "Not removed",
          detail: (e as Error).message,
          life: 6000,
        });
      } finally {
        busyUser.value = null;
      }
    },
  });
}
/** The person just removed, for the band that says to revoke their certificate at the CA too. */
const removed = ref<{
  name: string;
  email: string;
  portalUrl: string | null;
  detail: string;
} | null>(null);

// Adding a person (site/configure/people.md): the console creates the account
// and its user number; the certificate is issued outside the server by
// the certificate portal and enrolled here. The server never sees a private key.
const adding = ref(false);
const addForm = reactive({
  email: "",
  displayName: "",
  canCreate: true,
  canReceive: true,
  isAdmin: false,
});
const addError = ref("");
const addBusy = ref(false);
/**
 * Open the "Add person" dialog with a fresh, empty form.
 * Called by: Vue, on click of Add person.
 */
function openAdd() {
  Object.assign(addForm, {
    email: "",
    displayName: "",
    canCreate: true,
    canReceive: true,
    isAdmin: false,
  });
  addError.value = "";
  adding.value = true;
}
/**
 * Create the account (`POST /api/admin/users`), then immediately open the
 * enroll-certificate dialog with the portal's address — the normal flow is
 * add → invite them in the portal → enroll their .crt here.
 * Called by: Vue, on submit of the Add a person dialog.
 */
async function submitAdd() {
  addError.value = "";
  addBusy.value = true;
  try {
    const u = await api<any>("/api/admin/users", {
      method: "POST",
      body: { ...addForm },
    });
    adding.value = false;
    await loadUsers();
    openEnroll({ ...u, certs: [] }, u.portalUrl);
  } catch (e) {
    addError.value = (e as Error).message;
  } finally {
    addBusy.value = false;
  }
}

const enrollFor = ref<any | null>(null);
const portalUrl = ref<string | null>(null);
const enrollPem = ref("");
const enrollError = ref("");
const enrollBusy = ref(false);
/**
 * Open the enroll-certificate dialog for a user.
 * Called by: submitAdd(); Vue, on click of Enroll certificate.
 * @param u user row
 * @param url the certificate portal's address, when the server knows it; left
 *   out, the last known one is kept (only adding a person returns it)
 */
function openEnroll(u: any, url?: string | null) {
  enrollFor.value = u;
  portalUrl.value = url ?? portalUrl.value;
  enrollPem.value = "";
  enrollError.value = "";
}
/**
 * Read a chosen certificate file into the PEM textarea (never a key — the server rejects key material).
 * Called by: Vue, on a file being chosen.
 * @param ev the file input's change event
 */
async function pickCertFile(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) enrollPem.value = await f.text();
}
/**
 * Enroll the pasted/chosen certificate (`POST /api/admin/users/:id/certs`).
 * The server validates it (our CA, CN = email, clientAuth, in date, not on
 * the CRL) — only the public certificate crosses the wire, never a key.
 * Called by: Vue, on click of Enroll certificate in the dialog.
 */
async function submitEnroll() {
  enrollError.value = "";
  enrollBusy.value = true;
  try {
    const u = enrollFor.value;
    await api(`/api/admin/users/${u.id}/certs`, {
      method: "POST",
      body: { certificate: enrollPem.value },
    });
    enrollFor.value = null;
    toast.add({
      severity: "success",
      summary: `Certificate enrolled for ${u.displayName}`,
      detail: u.canReceive
        ? "They can sign in now, and appear in the recipient picker."
        : "They can sign in now.",
      life: 6000,
    });
    await loadUsers();
  } catch (e) {
    enrollError.value = (e as Error).message;
  } finally {
    enrollBusy.value = false;
  }
}
/**
 * Copy text to the clipboard, swallowing denial (e.g. no focus permission).
 * Not called at present.
 */
async function copy(text: string) {
  await navigator.clipboard?.writeText(text).catch(() => {});
  toast.add({ severity: "info", summary: "Copied", life: 1500 });
}
/**
 * True when user row `u` is the signed-in admin (self-disable/remove/admin-toggle are blocked).
 * Called by: the template, for each person's row.
 */
const isSelf = (u: any) =>
  session.value?.signedIn && session.value.email === u.email;

/**
 * Walk the audit hash chain server-side (`GET /api/admin/audit/verify`) and
 * show whether it is intact or where it first broke.
 * Called by: Vue, on click of Verify audit log integrity.
 */
async function runVerify() {
  verify.value = null;
  try {
    verify.value = await api("/api/admin/audit/verify");
  } catch (e) {
    toast.add({
      severity: "error",
      summary: "Check failed",
      detail: (e as Error).message,
      life: 6000,
    });
  }
}
/**
 * Compact per-user certificate summary, e.g. "Classical, active; PQ, revoked".
 * Called by: the template, for each person's row.
 */
const certSummary = (certs: any[]) =>
  certs.length
    ? certs
        .map((c) => `${c.hierarchy === "pq" ? "PQ" : "Classical"}, ${c.state}`)
        .join("; ")
    : "none";
/**
 * Audit detail is a JSONB blob; shown verbatim (keys may be reordered by Postgres).
 * Called by: the template, for each audit entry.
 */
const detailText = (d: unknown) => JSON.stringify(d);
</script>

<template>
  <main class="pq-page">
    <h1>Admin</h1>
    <p class="pq-lede">
      People and their certificates, everything that has been revoked, and the
      tamper-evident audit log. Anyone can be a creator, a recipient, or both:
      turn each on or off below.
    </p>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>

    <Tabs v-model:value="tab">
      <TabList>
        <Tab value="people">People</Tab>
        <Tab value="devices">
          Devices
          <span
            v-if="devicesWaiting > 0"
            class="pq-count"
            data-testid="devices-badge"
            :aria-label="`${devicesWaiting} waiting`"
            >{{ devicesWaiting }}</span
          >
        </Tab>
        <Tab value="invitations">Invitations</Tab>
        <Tab value="services">Services</Tab>
        <Tab value="revocations">Revocations</Tab>
        <Tab value="leaks">Trace a leak</Tab>
        <Tab value="audit">Audit log</Tab>
      </TabList>
      <TabPanels>
        <TabPanel value="people">
          <div class="people-bar">
            <label v-if="disabledCount" class="show-disabled">
              <Checkbox v-model="showDisabled" binary /> Show disabled and
              removed people ({{ disabledCount }})
            </label>
            <Button
              label="Add person…"
              icon="pi pi-user-plus"
              @click="openAdd"
              data-testid="add-person"
            />
          </div>
          <div v-if="removed" class="pq-band removed" role="status">
            <p>
              <strong>{{ removed.name }} removed.</strong> {{ removed.detail }}
            </p>
            <p>
              Now disable {{ removed.email }} in the certificate portal, which
              revokes their certificates at the CA<template
                v-if="removed.portalUrl"
                >:
                <a
                  :href="`${removed.portalUrl}/admin`"
                  target="_blank"
                  rel="noopener"
                  >open the portal</a
                ></template
              >.
            </p>
            <Button label="Done" text size="small" @click="removed = null" />
          </div>
          <div
            v-for="move in rekey"
            :key="move.issuer"
            class="pq-band rekey"
            role="status"
          >
            <p>
              <strong>Moving from {{ move.issuer }}:</strong>
              {{ move.moved }} moved, {{ move.waiting.length }} still to go.
            </p>
            <p v-if="move.waiting.length" class="small">
              {{ move.waiting.join(", ") }}
            </p>
          </div>
          <p v-if="!users" class="pq-muted">Loading…</p>
          <DataTable v-else :value="shownUsers" data-key="id" size="small">
            <Column header="Person">
              <template #body="{ data }">
                <strong>{{ data.displayName }}</strong>
                <div class="pq-muted small">{{ data.email }}</div>
                <div class="pq-muted small">
                  User no.
                  <span class="user-number">{{ data.userNumber }}</span>
                </div>
              </template>
            </Column>
            <Column header="Certificate">
              <template #body="{ data }">
                <span class="small">{{ certSummary(data.certs) }}</span>
                <div v-if="data.status === 'active'">
                  <Button
                    label="Enroll certificate…"
                    text
                    size="small"
                    :disabled="busyUser === data.id"
                    :data-testid="`enroll-${data.email}`"
                    @click="openEnroll(data)"
                  />
                </div>
              </template>
            </Column>
            <Column header="Can create">
              <template #body="{ data }">
                <ToggleSwitch
                  :model-value="data.canCreate"
                  :disabled="busyUser === data.id"
                  :aria-label="`${data.displayName} can create content`"
                  @update:model-value="
                    (v: boolean) =>
                      setUser(
                        data,
                        { canCreate: v },
                        v
                          ? 'Can create content'
                          : 'Can no longer create content',
                      )
                  "
                />
              </template>
            </Column>
            <Column header="Can receive">
              <template #body="{ data }">
                <ToggleSwitch
                  :model-value="data.canReceive"
                  :disabled="busyUser === data.id"
                  :aria-label="`${data.displayName} can receive content`"
                  @update:model-value="
                    (v: boolean) =>
                      setUser(
                        data,
                        { canReceive: v },
                        v
                          ? 'Can receive content'
                          : 'Can no longer receive content',
                      )
                  "
                />
              </template>
            </Column>
            <Column header="Admin">
              <template #body="{ data }">
                <ToggleSwitch
                  :model-value="data.isAdmin"
                  :disabled="busyUser === data.id || isSelf(data)"
                  :aria-label="`${data.displayName} is an admin`"
                  @update:model-value="
                    (v: boolean) =>
                      setUser(
                        data,
                        { isAdmin: v },
                        v ? 'Made an admin' : 'No longer an admin',
                      )
                  "
                />
              </template>
            </Column>
            <Column header="Account">
              <template #body="{ data }">
                <span
                  class="pq-state"
                  :data-state="data.status === 'active' ? 'live' : 'disabled'"
                  >{{ data.status }}</span
                >
              </template>
            </Column>
            <Column header="">
              <template #body="{ data }">
                <Button
                  v-if="data.status === 'active'"
                  label="Disable…"
                  text
                  severity="danger"
                  :disabled="isSelf(data) || busyUser === data.id"
                  @click="disable(data)"
                />
                <Button
                  v-else
                  label="Enable"
                  text
                  :disabled="busyUser === data.id"
                  @click="
                    setUser(
                      data,
                      { status: 'active' },
                      `${data.displayName} enabled`,
                    )
                  "
                />
                <Button
                  label="Remove…"
                  text
                  severity="danger"
                  :disabled="isSelf(data) || busyUser === data.id"
                  :data-testid="`remove-${data.email}`"
                  @click="remove(data)"
                />
              </template>
            </Column>
          </DataTable>
          <p class="pq-muted small note">
            Certificates are issued and revoked in the certificate portal, never
            by this server. Disabling or removing a person stops their
            certificate working here at once.
          </p>
        </TabPanel>

        <TabPanel value="devices">
          <DeviceAdmin />
        </TabPanel>
        <TabPanel value="invitations">
          <Invitations all />
          <p class="pq-muted">
            Invitations are on when the server has mail settings and a list of
            domains.
          </p>
        </TabPanel>
        <TabPanel value="services">
          <ServiceAdmin />
        </TabPanel>
        <TabPanel value="revocations">
          <p v-if="!revs" class="pq-muted">Loading…</p>
          <DataTable
            v-else
            :value="revs"
            data-key="id"
            size="small"
            paginator
            :rows="20"
            :always-show-paginator="false"
          >
            <template #empty
              ><p class="pq-muted">Nothing has been revoked.</p></template
            >
            <Column header="When"
              ><template #body="{ data }">{{
                fmtDate(data.createdAt)
              }}</template></Column
            >
            <Column field="targetType" header="What" />
            <Column header="Reason"
              ><template #body="{ data }">{{
                data.reason || "-"
              }}</template></Column
            >
            <Column header="By"
              ><template #body="{ data }">{{
                data.revokedBy || "-"
              }}</template></Column
            >
            <Column header="ID"
              ><template #body="{ data }"
                ><span class="pq-id">{{ data.targetId }}</span></template
              ></Column
            >
          </DataTable>
        </TabPanel>

        <TabPanel value="leaks">
          <LeakTrace />
        </TabPanel>

        <TabPanel value="audit">
          <div class="verify">
            <Button
              label="Verify audit log integrity"
              severity="secondary"
              @click="runVerify"
            />
            <p v-if="verify && verify.ok" class="pq-ok" role="status">
              Intact: all {{ verify.rowsChecked }} entries link up and match
              their hashes.
            </p>
            <p v-else-if="verify" class="pq-error" role="alert">
              Broken at entry {{ verify.brokenAtId }}: {{ verify.reason }}.
              Someone changed or removed audit history.
            </p>
          </div>
          <DataTable :value="audit" data-key="id" size="small">
            <Column field="id" header="#" />
            <Column header="When"
              ><template #body="{ data }">{{
                fmtDate(data.createdAt)
              }}</template></Column
            >
            <Column field="eventType" header="Event" />
            <Column header="By"
              ><template #body="{ data }">{{
                data.actor || "-"
              }}</template></Column
            >
            <Column header="Item"
              ><template #body="{ data }">{{
                data.contentTitle || "-"
              }}</template></Column
            >
            <Column header="Details"
              ><template #body="{ data }"
                ><code class="detail">{{
                  detailText(data.detail)
                }}</code></template
              ></Column
            >
          </DataTable>
          <div class="pq-actions">
            <Button
              v-if="nextBefore"
              label="Load older entries"
              severity="secondary"
              text
              @click="loadAudit(true)"
            />
          </div>
        </TabPanel>
      </TabPanels>
    </Tabs>

    <Dialog
      v-model:visible="adding"
      modal
      header="Add a person"
      :style="{ width: '32rem' }"
    >
      <form class="dlg" @submit.prevent="submitAdd">
        <div class="pq-field">
          <label for="add-email">Email</label>
          <InputText
            id="add-email"
            v-model="addForm.email"
            autocomplete="off"
            required
          />
          <small>Becomes the name on their certificate.</small>
        </div>
        <div class="pq-field">
          <label for="add-name">Display name</label>
          <InputText
            id="add-name"
            v-model="addForm.displayName"
            required
            maxlength="100"
          />
        </div>
        <div class="checks">
          <label
            ><Checkbox v-model="addForm.canCreate" binary /> Can create</label
          >
          <label
            ><Checkbox v-model="addForm.canReceive" binary /> Can receive</label
          >
          <label><Checkbox v-model="addForm.isAdmin" binary /> Admin</label>
        </div>
        <p v-if="addError" class="pq-error" role="alert">{{ addError }}</p>
        <div class="pq-actions">
          <Button type="submit" label="Add person" :loading="addBusy" />
          <Button
            label="Cancel"
            text
            severity="secondary"
            @click="adding = false"
          />
        </div>
      </form>
    </Dialog>

    <Dialog
      :visible="!!enrollFor"
      modal
      :header="`Enroll a certificate for ${enrollFor?.displayName ?? ''}`"
      :style="{ width: '38rem' }"
      @update:visible="
        (v: boolean) => {
          if (!v) enrollFor = null;
        }
      "
    >
      <div v-if="enrollFor" class="dlg">
        <p v-if="enrollFor.userNumber" class="small">
          User no. <span class="user-number">{{ enrollFor.userNumber }}</span>,
          {{ enrollFor.email }}
        </p>
        <ol class="steps">
          <li>
            Invite {{ enrollFor.email }} in the certificate portal<template
              v-if="portalUrl"
            >
              (<a :href="`${portalUrl}/admin`" target="_blank" rel="noopener"
                >open it</a
              >)</template
            >. They get their certificate there; its key never leaves their
            browser. Then download their <code>.crt</code> from the portal.
          </li>
          <li>
            Choose the <code>.crt</code> (or paste it). Never the key or the
            <code>.p12</code>.
            <input
              type="file"
              accept=".crt,.pem,.cer"
              class="file"
              aria-label="Certificate file"
              @change="pickCertFile"
            />
            <Textarea
              v-model="enrollPem"
              rows="6"
              class="pem"
              aria-label="Certificate PEM"
              placeholder="-----BEGIN CERTIFICATE-----"
            />
          </li>
          <li>
            They import their own <code>.p12</code>. Later replacements they add
            themselves, on <strong>My certificate</strong>.
          </li>
        </ol>
        <p v-if="enrollError" class="pq-error" role="alert">
          {{ enrollError }}
        </p>
        <div class="pq-actions">
          <Button
            label="Enroll certificate"
            :disabled="!enrollPem.trim()"
            :loading="enrollBusy"
            @click="submitEnroll"
          />
          <Button
            label="Later"
            text
            severity="secondary"
            @click="enrollFor = null"
          />
        </div>
      </div>
    </Dialog>
  </main>
</template>

<style scoped>
.small {
  font-size: 0.85rem;
}
.people-bar {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 1.5rem;
  margin-bottom: 0.75rem;
}
.show-disabled {
  display: flex;
  gap: 0.4rem;
  align-items: center;
  font-size: 0.9rem;
  color: var(--pq-steel);
}
.user-number {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--pq-ink);
}
.removed {
  margin-bottom: 1rem;
}
.removed p {
  margin: 0 0 0.5rem;
}
.cmd {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  background: var(--pq-ground);
  border: 1px solid var(--pq-line);
  border-radius: 4px;
  padding: 0.35rem 0.6rem;
  margin: 0.4rem 0;
  overflow-x: auto;
}
.cmd code {
  white-space: nowrap;
}
.dlg {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.checks {
  display: flex;
  gap: 1.25rem;
  flex-wrap: wrap;
}
.checks label {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
.steps {
  margin: 0;
  padding-left: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}
.file {
  display: block;
  margin: 0.5rem 0;
}
.pem {
  width: 100%;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.75rem;
}
.note {
  margin-top: 1rem;
}
.verify {
  display: flex;
  gap: 1rem;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 1rem;
}
.verify p {
  margin: 0;
}
.detail {
  display: block;
  max-width: 34rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--pq-steel);
}
:deep(.p-tabpanels) {
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-top: 0;
  border-radius: 0 0 6px 6px;
}
:deep(.p-tablist-tab-list) {
  background: transparent;
}
</style>
