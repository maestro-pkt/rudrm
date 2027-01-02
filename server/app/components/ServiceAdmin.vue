<script setup lang="ts">
/**
 * @module components/ServiceAdmin
 * Admin → Services: register an outside service, pin its certificate, change its addresses and
 * allowed scopes, disable it (`/api/admin/services`). Used by: pages/admin.vue.
 */
import { SCOPE_NAMES, SCOPES, type Scope } from "../../shared/oauth";

type Service = {
  id: string;
  name: string;
  description: string;
  contact: string;
  redirectUris: string[];
  allowedScopes: Scope[];
  status: "active" | "disabled";
  connections: number;
  certs: { subject: string; fingerprint: string; notAfter: string }[];
};
type Form = {
  id?: string;
  name: string;
  description: string;
  contact: string;
  redirects: string;
  allowedScopes: Scope[];
};

const confirm = useConfirm();
const services = ref<Service[]>([]);
const loaded = ref(false);
const error = ref("");
const editing = ref<Form | null>(null);
const certFor = ref<Service | null>(null);
const pem = ref("");
const formError = ref("");
const busy = ref(false);

async function load() {
  try {
    services.value = await api<Service[]>("/api/admin/services");
    loaded.value = true;
    error.value = "";
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

function open(s?: Service) {
  formError.value = "";
  editing.value = s
    ? {
        id: s.id,
        name: s.name,
        description: s.description,
        contact: s.contact,
        redirects: s.redirectUris.join("\n"),
        allowedScopes: [...s.allowedScopes],
      }
    : {
        name: "",
        description: "",
        contact: "",
        redirects: "",
        allowedScopes: [],
      };
}

function openCert(s: Service) {
  formError.value = "";
  pem.value = "";
  certFor.value = s;
}

/** One request from a dialog: its error stays in the dialog, success closes it. */
async function send(path: string, method: string, body: unknown) {
  busy.value = true;
  formError.value = "";
  try {
    await api(path, { method, body });
    editing.value = certFor.value = null;
    await load();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

function save() {
  const { id, redirects, ...fields } = editing.value!;
  const redirectUris = redirects
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return send(
    id ? `/api/admin/services/${id}` : "/api/admin/services",
    id ? "PATCH" : "POST",
    { ...fields, redirectUris },
  );
}

async function pickCert(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (file) pem.value = await file.text();
}

async function setStatus(s: Service, status: Service["status"]) {
  try {
    await api(`/api/admin/services/${s.id}`, {
      method: "PATCH",
      body: { status },
    });
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function disable(s: Service) {
  confirm.require({
    header: "Disable service",
    message: `"${s.name}" stops at once, and every permission people gave it ends. Items it sent stay theirs.`,
    acceptProps: { label: "Disable", severity: "danger" },
    rejectProps: { label: "Cancel", text: true, severity: "secondary" },
    accept: () => setStatus(s, "disabled"),
  });
}
</script>

<template>
  <div>
    <div class="bar">
      <Button label="Register service…" icon="pi pi-plus" @click="open()" />
    </div>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
    <p v-if="loaded && !services.length" class="pq-muted">
      No outside services are registered.
    </p>
    <ul class="services" aria-label="Services">
      <li v-for="s in services" :key="s.id">
        <div class="head">
          <h2>{{ s.name }}</h2>
          <Tag
            v-if="s.status === 'disabled'"
            value="Disabled"
            severity="secondary"
          />
          <Button
            label="Edit"
            text
            :aria-label="`Edit ${s.name}`"
            @click="open(s)"
          />
          <Button
            label="Add certificate"
            text
            :aria-label="`Add certificate to ${s.name}`"
            @click="openCert(s)"
          />
          <Button
            v-if="s.status === 'active'"
            label="Disable"
            text
            severity="danger"
            :aria-label="`Disable ${s.name}`"
            @click="disable(s)"
          />
          <Button
            v-else
            label="Enable"
            text
            :aria-label="`Enable ${s.name}`"
            @click="setStatus(s, 'active')"
          />
        </div>
        <p class="small">
          Client ID <code>{{ s.id }}</code>. Connected by {{ s.connections }}.
        </p>
        <p class="small">
          Returns to {{ s.redirectUris.join(", ") }}. May ask for
          {{ s.allowedScopes.join(", ") }}.
        </p>
        <p v-if="!s.certs.length" class="small">
          No certificate yet, so it can't sign in.
        </p>
        <ClientOnly>
          <p v-for="c in s.certs" :key="c.fingerprint" class="pq-muted small">
            Certificate {{ c.fingerprint.slice(0, 16) }}…, until
            {{ fmtDate(c.notAfter) }}
          </p>
        </ClientOnly>
      </li>
    </ul>

    <Dialog
      :visible="!!editing"
      modal
      :header="editing?.id ? 'Edit service' : 'Register service'"
      class="service-dialog"
      @update:visible="
        (v: boolean) => {
          if (!v) editing = null;
        }
      "
    >
      <template v-if="editing">
        <label for="service-name">Name</label>
        <InputText
          id="service-name"
          v-model="editing.name"
          maxlength="100"
          fluid
        />
        <label for="service-description"
          >Description, shown to people who are asked</label
        >
        <Textarea
          id="service-description"
          v-model="editing.description"
          maxlength="500"
          rows="2"
          fluid
        />
        <label for="service-contact">Contact</label>
        <InputText
          id="service-contact"
          v-model="editing.contact"
          maxlength="200"
          fluid
        />
        <label for="service-redirects">Redirect addresses, one a line</label>
        <Textarea
          id="service-redirects"
          v-model="editing.redirects"
          rows="3"
          fluid
        />
        <fieldset>
          <legend>May ask for</legend>
          <label v-for="scope in SCOPE_NAMES" :key="scope" class="scope">
            <Checkbox v-model="editing.allowedScopes" :value="scope" />
            {{ SCOPES[scope] }}
          </label>
        </fieldset>
        <p v-if="formError" class="pq-error" role="alert">{{ formError }}</p>
      </template>
      <template #footer>
        <Button
          label="Cancel"
          text
          severity="secondary"
          @click="editing = null"
        />
        <Button label="Save" :loading="busy" @click="save" />
      </template>
    </Dialog>

    <Dialog
      :visible="!!certFor"
      modal
      :header="`Certificate for ${certFor?.name}`"
      class="service-dialog"
      @update:visible="
        (v: boolean) => {
          if (!v) certFor = null;
        }
      "
    >
      <p>
        The service's certificate (<code>.crt</code>), from your users CA. Never
        its key.
      </p>
      <label for="service-cert">Certificate file</label>
      <input
        id="service-cert"
        type="file"
        accept=".crt,.pem"
        @change="pickCert"
      />
      <p v-if="formError" class="pq-error" role="alert">{{ formError }}</p>
      <template #footer>
        <Button
          label="Cancel"
          text
          severity="secondary"
          @click="certFor = null"
        />
        <Button
          label="Add"
          :disabled="!pem"
          :loading="busy"
          @click="
            send(`/api/admin/services/${certFor!.id}/certs`, 'POST', {
              certificate: pem,
            })
          "
        />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.bar {
  display: flex;
  justify-content: flex-end;
}
.services {
  list-style: none;
  padding: 0;
}
.services li {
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
.small {
  font-size: 0.85rem;
  margin: 0.25rem 0;
  overflow-wrap: anywhere;
}
label,
legend {
  display: block;
  margin: 0.75rem 0 0.25rem;
  font-weight: 600;
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0;
}
.scope {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 400;
  margin: 0.35rem 0;
}
</style>
<style>
.service-dialog {
  width: min(34rem, 95vw);
}
</style>
