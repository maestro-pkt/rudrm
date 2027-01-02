<script setup lang="ts">
/**
 * @module pages/certificate
 * `/certificate`: your own certificates, and adding the replacement for one
 * that is about to expire or has a new issuer. Signed-in people only.
 *
 * Data flow: `GET /api/me/certs` lists them; `POST /api/me/certs` takes the
 * new public certificate (.crt). No key and no .p12 ever goes to this server.
 * The server checks the certificate and takes one per person in 24 hours.
 */
const toast = useToast();
const session = useSession();
const certs = ref<any[]>([]);
const loadError = ref("");
const pem = ref("");
const error = ref("");
const busy = ref(false);

/**
 * Load the caller's certificates (`GET /api/me/certs`).
 * Called by: Vue, on mount; add(), after a certificate is added.
 */
async function load() {
  try {
    certs.value = await api("/api/me/certs");
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);

/**
 * Read a chosen certificate file into the text box.
 * Called by: Vue, on a file being chosen.
 * @param ev - the file input's change event
 */
async function pickFile(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) pem.value = await f.text();
}
/**
 * Send the certificate in the text box (`POST /api/me/certs`) and list it. A refusal is shown under
 * the box, which keeps its text.
 * Called by: Vue, on click of Add certificate.
 */
async function add() {
  error.value = "";
  busy.value = true;
  try {
    await api("/api/me/certs", {
      method: "POST",
      body: { certificate: pem.value },
    });
    pem.value = "";
    toast.add({
      severity: "success",
      summary: "Certificate added",
      detail: "You can sign in with it now.",
      life: 6000,
    });
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="pq-page">
    <h1>My certificate</h1>
    <p class="pq-lede">
      The certificates you can sign in with. Before the one you use expires, add
      its replacement here.
    </p>
    <p v-if="loadError" class="pq-error" role="alert">{{ loadError }}</p>
    <ul class="certs" aria-label="Your certificates">
      <li v-for="c in certs" :key="c.fingerprint">
        <strong>{{ c.subject }}</strong>
        <span
          >{{ c.state }}, until
          <ClientOnly>{{ fmtDate(c.notAfter) }}</ClientOnly></span
        >
        <span v-if="c.current">in use now</span>
      </li>
    </ul>

    <section class="pq-band">
      <h2 class="first">Add a replacement</h2>
      <ol>
        <li>
          Get the new certificate from the certificate portal, and import its
          <code>.p12</code> into this computer.
        </li>
        <li>
          Choose its <code>.crt</code> file, or paste it. Never the
          <code>.p12</code> or a key. It must be for
          {{ session?.signedIn ? session.email : "you" }}.
          <input
            type="file"
            accept=".crt,.pem,.cer"
            aria-label="Certificate file"
            @change="pickFile"
          />
          <Textarea
            v-model="pem"
            rows="6"
            class="pem"
            aria-label="Certificate PEM"
            placeholder="-----BEGIN CERTIFICATE-----"
          />
        </li>
        <li>
          Close every browser window, open this site again and choose the new
          certificate.
        </li>
      </ol>
      <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
      <div class="pq-actions">
        <Button
          label="Add certificate"
          :disabled="!pem.trim()"
          :loading="busy"
          @click="add"
        />
      </div>
      <p class="pq-muted">You can add one a day.</p>
    </section>
  </main>
</template>

<style scoped>
.certs {
  list-style: none;
  padding: 0;
}
.certs li {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.5rem;
  padding: 0.4rem 0;
}
.pem {
  display: block;
  width: 100%;
  margin-top: 0.5rem;
  font-family: monospace;
}
input[type="file"] {
  display: block;
  margin-top: 0.5rem;
}
</style>
