<script setup lang="ts">
// Public landing page (no client cert needed - see PUBLIC_PATHS in
// server/middleware/mtls.ts). Every other page and API still requires one.
// The browser may still show its certificate picker here: the server asks
// for a cert during the TLS handshake, before it knows which page is
// wanted. Cancelling the picker is fine for this page.
const session = useSession();
const contentId = ref("");
const idError = ref("");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function openContent() {
  const id = contentId.value.trim();
  if (!UUID.test(id)) {
    idError.value = "That isn't a content ID. It looks like 9605cd8a-b6b3-4b72-be7d-8ad90a8974d7.";
    return;
  }
  idError.value = "";
  navigateTo(`/viewer/${id}`);
}
</script>

<template>
  <main class="pq-page landing">
    <BrandLogo class="hero-logo" />
    <h1>Protected text and images</h1>
    <p class="pq-lede">
      Content here is encrypted with post-quantum cryptography and opens only for the people it
      was sent to, on this deployment's certificates.
    </p>

    <section class="pq-band" aria-live="polite">
      <h2 class="first">Your certificate</h2>
      <p v-if="!session" class="pq-muted">Checking…</p>
      <template v-else-if="session.signedIn">
        <p class="pq-ok">Signed in as <strong>{{ session.displayName }}</strong> ({{ session.email }}).</p>
        <p class="next">
          <NuxtLink to="/content">My content</NuxtLink>
          <NuxtLink to="/content/new">Protect something new</NuxtLink>
          <NuxtLink to="/inbox">Shared with me</NuxtLink>
        </p>
      </template>
      <template v-else>
        <p class="pq-error">Not signed in: {{ session.reason }}.</p>
        <p class="pq-muted">
          You need a client certificate from this deployment's PKI, installed in Windows or your
          browser, and chosen when the browser asks. If you chose Cancel or the wrong one, close
          every browser window and open this page again. Setup steps are in <code>pki/README.md</code>.
        </p>
      </template>
    </section>

    <section class="pq-band">
      <h2 class="first">Open content</h2>
      <p class="pq-muted">Paste the content ID you were sent.</p>
      <div class="open-row">
        <InputText v-model="contentId" placeholder="9605cd8a-b6b3-4b72-be7d-8ad90a8974d7"
                   aria-label="Content ID" class="grow" @keydown.enter="openContent" />
        <Button label="Open" :disabled="!session?.signedIn" @click="openContent" />
      </div>
      <p v-if="idError" class="pq-error">{{ idError }}</p>
      <p v-else-if="session && !session.signedIn" class="pq-muted">Sign in with a certificate first.</p>
    </section>

    <p class="pq-muted footnote">
      Content is decrypted only inside your browser tab, watermarked with your identity, and can't
      be copied out. A web page can't block screenshots; managed devices add that.
    </p>
  </main>
</template>

<style scoped>
.landing { max-width: 46rem; }
.hero-logo { height: 4.5rem; margin-bottom: 1rem; }
h2.first { margin-top: 0; }
.open-row { display: flex; gap: 0.5rem; }
.grow { flex: 1; min-width: 0; }
.next { display: flex; gap: 1.25rem; flex-wrap: wrap; margin: 0.5rem 0 0; }
.next a { color: var(--pq-ink); font-weight: 700; text-decoration: underline; text-decoration-color: var(--pq-brand); text-decoration-thickness: 3px; text-underline-offset: 3px; }
.footnote { margin-top: 2rem; font-size: 0.9rem; max-width: 62ch; }
</style>
