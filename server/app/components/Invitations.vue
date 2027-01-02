<script setup lang="ts">
/**
 * @module components/Invitations
 * Invitations to people who have a certificate but no account (`/api/invitations`). On an item's
 * page it invites someone to that item; on the admin page (`all`) it lists everyone's, to cancel.
 * Shows nothing where invitations are off.
 */
/** One invitation as GET /api/invitations lists it. */
type Invitation = {
  id: string;
  email: string;
  invitedBy: string;
  expiresAt: string;
  status: string;
};
const props = defineProps<{ contentId?: string; all?: boolean }>();
const toast = useToast();

const enabled = ref(false);
const domains = ref<string[]>([]);
const rows = ref<Invitation[]>([]);
const email = ref("");
const error = ref("");
const busy = ref(false);

/**
 * Read the invitations.
 * Called by: Vue, on mount; send() and cancel().
 */
async function load() {
  const query = props.all ? "?all=1" : `?contentId=${props.contentId}`;
  try {
    const r = await api<{
      enabled: boolean;
      domains: string[];
      invitations: Invitation[];
    }>(`/api/invitations${query}`);
    enabled.value = r.enabled;
    domains.value = r.domains;
    rows.value = r.invitations;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

/**
 * Invite the address in the box to this item.
 * Called by: Vue, on submit.
 */
async function send() {
  error.value = "";
  busy.value = true;
  try {
    const r = await api<{ mailSent: boolean }>("/api/invitations", {
      method: "POST",
      body: { email: email.value, contentId: props.contentId },
    });
    toast.add({
      severity: "success",
      summary: r.mailSent ? "Invitation sent" : "Added to their invitation",
      detail: r.mailSent
        ? "The item is theirs once they open RUDRM."
        : "They were mailed within the last hour.",
      life: 6000,
    });
    email.value = "";
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
/**
 * Cancel a waiting invitation.
 * Called by: Vue, on click of Cancel.
 */
async function cancel(row: Invitation) {
  try {
    await api(`/api/invitations/${row.id}`, { method: "DELETE" });
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <section v-if="enabled || rows.length" class="invitations">
    <template v-if="!all && enabled">
      <h3>Invite someone new</h3>
      <p class="pq-muted">
        For someone who has a certificate but has never used RUDRM, at
        {{ domains.join(", ") }}. They get a mail with a link; this item is
        theirs when they first open RUDRM with that certificate.
      </p>
      <form class="add" @submit.prevent="send">
        <InputText
          v-model="email"
          type="email"
          aria-label="Address to invite"
          placeholder="name@example.com"
        />
        <Button
          type="submit"
          label="Invite"
          severity="secondary"
          :disabled="!email.trim()"
          :loading="busy"
        />
      </form>
    </template>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
    <DataTable
      v-if="all || rows.length"
      :value="rows"
      data-key="id"
      size="small"
      paginator
      :rows="10"
      :always-show-paginator="false"
    >
      <template #empty><p class="pq-muted">No invitations.</p></template>
      <Column field="email" header="Invited" />
      <Column v-if="all" field="invitedBy" header="By" />
      <Column header="State"
        ><template #body="{ data }">{{ data.status }}</template></Column
      >
      <Column header="Until"
        ><template #body="{ data }">{{
          fmtDate(data.expiresAt)
        }}</template></Column
      >
      <Column header="">
        <template #body="{ data }">
          <Button
            v-if="data.status === 'waiting'"
            label="Cancel"
            text
            severity="danger"
            :aria-label="`Cancel the invitation to ${data.email}`"
            @click="cancel(data)"
          />
        </template>
      </Column>
    </DataTable>
  </section>
</template>

<style scoped>
.add {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
}
.add input {
  flex: 1;
  max-width: 24rem;
  min-width: 12rem;
}
</style>
