<script setup lang="ts">
/**
 * @module pages/oauth/authorize
 * Consent (`/oauth/authorize`): an outside service asks to act for the person. Nothing is
 * pre-approved and an earlier permission doesn't skip the page. An unknown service or address is
 * shown as an error and never redirected to (utils/oauth.ts authorizationRequest).
 * Data flow: `GET /api/oauth/request`, then `POST /api/oauth/consent`, both from the browser.
 */
import { SCOPES, type Scope } from "../../../shared/oauth";

type Request = {
  redirect?: string;
  service: { name: string; description: string; contact: string };
  redirectHost: string;
  scopes: Scope[];
  defaultDays: number;
  maxDays: number;
};

const query = useRoute().query;
const request = ref<Request | null>(null);
const chosen = ref<Scope[]>([]);
const days = ref(90);
const busy = ref(false);
const error = ref("");

onMounted(async () => {
  try {
    const found = await api<Request>(
      `/api/oauth/request?${new URLSearchParams(query as Record<string, string>)}`,
    );
    if (found.redirect) return window.location.assign(found.redirect);
    request.value = found;
    days.value = found.defaultDays;
  } catch (e) {
    error.value = (e as Error).message;
  }
});

/** The person's answer. Called by: Vue, on Allow and Deny. */
async function answer(allow: boolean) {
  busy.value = true;
  error.value = "";
  try {
    const { redirect } = await api<{ redirect: string }>("/api/oauth/consent", {
      method: "POST",
      body: { params: query, allow, scopes: chosen.value, days: days.value },
    });
    window.location.assign(redirect);
  } catch (e) {
    error.value = (e as Error).message;
    busy.value = false;
  }
}
</script>

<template>
  <main class="pq-page">
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
    <p v-else-if="!request" class="pq-muted">Loading…</p>
    <template v-if="request">
      <h1>Let {{ request.service.name }} act for you?</h1>
      <p class="pq-lede">{{ request.service.description }}</p>
      <p>
        You will go back to <strong>{{ request.redirectHost }}</strong>.
        <span v-if="request.service.contact"
          >Contact: {{ request.service.contact }}.</span
        >
      </p>
      <fieldset>
        <legend>It asks to</legend>
        <label v-for="s in request.scopes" :key="s" class="scope">
          <Checkbox v-model="chosen" :value="s" :input-id="s" /> {{ SCOPES[s] }}
        </label>
      </fieldset>
      <p v-if="chosen.some((s) => s !== 'recipients:check')">
        With what you have ticked, it can also list your items and see their
        titles, rules and who they are for.
      </p>
      <p>It can never open your content or release an item.</p>
      <label for="days">For how many days</label>
      <InputNumber
        v-model="days"
        input-id="days"
        :min="1"
        :max="request.maxDays"
      />
      <p class="pq-muted">
        You can withdraw this at any time under Connected services.
      </p>
      <div class="pq-actions">
        <Button
          label="Allow"
          :disabled="!chosen.length || !days"
          :loading="busy"
          @click="answer(true)"
        />
        <Button
          label="Deny"
          severity="secondary"
          text
          :disabled="busy"
          @click="answer(false)"
        />
      </div>
    </template>
  </main>
</template>

<style scoped>
fieldset {
  border: 0;
  padding: 0;
  margin: 1rem 0;
}
legend {
  font-weight: 600;
}
.scope {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0.5rem 0;
}
label[for="days"] {
  display: block;
  font-weight: 600;
  margin-bottom: 0.25rem;
}
</style>
