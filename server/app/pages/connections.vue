<script setup lang="ts">
/**
 * @module pages/connections
 * "Connected services" (`/connections`): the outside services that may act for the person, and
 * Withdraw. Data flow: `GET /api/oauth/grants`, `DELETE /api/oauth/grants/:id`, from the browser.
 */
import { SCOPES, type Scope } from "../../shared/oauth";

type Connection = {
  id: string;
  service: string;
  serviceStatus: string;
  scopes: Scope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
};

const confirm = useConfirm();
const rows = ref<Connection[]>([]);
const loaded = ref(false);
const error = ref("");

async function load() {
  try {
    rows.value = await api<Connection[]>("/api/oauth/grants");
    loaded.value = true;
    error.value = "";
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

/** Called by: Vue, on Withdraw. */
function withdraw(c: Connection) {
  confirm.require({
    header: "Withdraw permission",
    message: `"${c.service}" will stop being able to act for you. Items it already sent stay yours.`,
    acceptProps: { label: "Withdraw", severity: "danger" },
    rejectProps: { label: "Cancel", text: true, severity: "secondary" },
    accept: async () => {
      try {
        await api(`/api/oauth/grants/${c.id}`, { method: "DELETE" });
        await load();
      } catch (e) {
        error.value = (e as Error).message;
      }
    },
  });
}
</script>

<template>
  <main class="pq-page">
    <h1>Connected services</h1>
    <p class="pq-lede">
      Outside services you have let act for you. None of them can open your
      content or release an item.
    </p>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
    <p v-if="loaded && !rows.length" class="pq-muted">
      No services are connected.
    </p>
    <ul class="connections" aria-label="Connected services">
      <li v-for="c in rows" :key="c.id">
        <div class="head">
          <h2>{{ c.service }}</h2>
          <Button
            label="Withdraw"
            text
            severity="danger"
            :aria-label="`Withdraw ${c.service}`"
            @click="withdraw(c)"
          />
        </div>
        <p v-if="c.serviceStatus !== 'active'">Disabled by an administrator.</p>
        <ul>
          <li v-for="s in c.scopes" :key="s">{{ SCOPES[s] }}</li>
        </ul>
        <ClientOnly>
          <p class="pq-muted">
            Last used {{ fmtDate(c.lastUsedAt) }}. Ends
            {{ fmtDate(c.expiresAt) }}.
          </p>
        </ClientOnly>
      </li>
    </ul>
  </main>
</template>

<style scoped>
.connections {
  list-style: none;
  padding: 0;
}
.connections > li {
  padding: 0.5rem 0;
}
.head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.head h2 {
  margin: 0;
  font-size: 1.1rem;
}
</style>
