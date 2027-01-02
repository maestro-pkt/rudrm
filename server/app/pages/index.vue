<script setup lang="ts">
/**
 * @module pages/index
 * Landing page (`/`): the one public page. Shows a short sign-in explanation
 * when the visitor has no usable certificate, and the signed-in home
 * (identity, quick links, "open by content ID") otherwise.
 *
 * Access: reachable without a client certificate (see PUBLIC_PATHS in
 * `server/middleware/mtls.ts`). The browser may still show its certificate
 * picker because the server requests a cert during the TLS handshake, before
 * it knows which page is wanted; canceling is fine here.
 * Data flow: identity comes from `useSession()` (`GET /api/session`, which
 * reports the cert-or-reason on public paths). Neither variant renders until
 * that answers — SSR cannot fetch it (no browser cert), so drawing either
 * branch early would flash the wrong one at signed-in users.
 * Lifecycle: "Open content" validates the pasted UUID client-side and
 * navigates to the viewer; the viewer itself then enforces access.
 */
// Public landing page (no client cert needed - see PUBLIC_PATHS in
// server/middleware/mtls.ts). Every other page and API still requires one.
// The browser may still show its certificate picker here: the server asks
// for a cert during the TLS handshake, before it knows which page is
// wanted. Canceling the picker is fine for this page.
const session = useSession();
const contentId = ref("");
const idError = ref("");

/** The shape of a content ID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate the pasted content ID and navigate to its viewer. A malformed ID
 * is rejected here with an inline error; a well-formed but inaccessible ID
 * is left for the viewer/server to refuse.
 * Called by: Vue, on click of Open or Enter in the box.
 */
function openContent() {
  const id = contentId.value.trim();
  if (!UUID.test(id)) {
    idError.value =
      "That isn't a content ID. It looks like 9605cd8a-b6b3-4b72-be7d-8ad90a8974d7.";
    return;
  }
  idError.value = "";
  navigateTo(`/viewer/${id}`);
}
</script>

<template>
  <!-- No usable certificate: a short sign-in page. On a running deployment this
       visitor is usually someone who was sent a document, not a shopper; the
       product pitch is on /about and the docs site. Until /api/session answers
       (the browser asks, SSR can't) neither version is drawn, so a signed-in
       person never sees the other one flash by. -->
  <main v-if="session && !session.signedIn" class="pq-page landing">
    <BrandLogo class="hero-logo" />
    <h1>Sign in to open a protected document</h1>
    <p class="pq-lede">
      This site opens documents only for people who hold a certificate it
      issued.
    </p>
    <section class="pq-band" role="status">
      <h2 class="first">Sign in with your certificate to get in.</h2>
      <p v-if="session.reason">
        {{ session.reason.charAt(0).toUpperCase() + session.reason.slice(1) }}.
      </p>
      <p>
        If you were sent a certificate, install it, then close every browser
        window and open this page again.
      </p>
      <p class="pq-muted">
        If you weren't sent one, ask the person who sent you the document.
      </p>
    </section>
  </main>
  <main v-else-if="session" class="pq-page landing">
    <BrandLogo class="hero-logo" />
    <h1>Protected text and images</h1>
    <p class="pq-lede">
      Content here is encrypted with post-quantum cryptography and opens only
      for the people it was sent to, on this deployment's certificates.
    </p>

    <section class="pq-band" aria-live="polite">
      <h2 class="first">Your certificate</h2>
      <template v-if="session.signedIn">
        <p class="pq-ok">
          Signed in as <strong>{{ session.displayName }}</strong> ({{
            session.email
          }}).
        </p>
        <p class="next">
          <NuxtLink to="/content">My content</NuxtLink>
          <NuxtLink to="/content/new">Protect something new</NuxtLink>
          <NuxtLink to="/inbox">Shared with me</NuxtLink>
          <NuxtLink to="/about">About RUDRM</NuxtLink>
        </p>
      </template>
    </section>

    <section class="pq-band">
      <h2 class="first">Open content</h2>
      <p class="pq-muted">Paste the content ID you were sent.</p>
      <div class="open-row">
        <InputText
          v-model="contentId"
          placeholder="9605cd8a-b6b3-4b72-be7d-8ad90a8974d7"
          aria-label="Content ID"
          :aria-invalid="idError ? 'true' : undefined"
          :aria-describedby="idError ? 'content-id-error' : undefined"
          class="grow"
          @keydown.enter="openContent"
        />
        <Button label="Open" @click="openContent" />
      </div>
      <p v-if="idError" id="content-id-error" class="pq-error" role="alert">
        {{ idError }}
      </p>
    </section>

    <p class="pq-muted footnote">
      Content is decrypted only on your device and marked with your identity,
      and ordinary copying is blocked. A web page can't stop a screenshot;
      managed devices hide content from screen capture.
    </p>
  </main>
</template>

<style scoped>
.landing {
  max-width: 46rem;
}
.hero-logo {
  height: 4.5rem;
  margin-bottom: 1rem;
}
h2.first {
  margin-top: 0;
}
.open-row {
  display: flex;
  gap: 0.5rem;
}
.grow {
  flex: 1;
  min-width: 0;
}
.next {
  display: flex;
  gap: 1.25rem;
  flex-wrap: wrap;
  margin: 0.5rem 0 0;
}
.next a {
  color: var(--pq-ink);
  font-weight: 700;
  text-decoration: underline;
  text-decoration-color: var(--pq-brand);
  text-decoration-thickness: 3px;
  text-underline-offset: 3px;
}
.footnote {
  margin-top: 2rem;
  font-size: 0.9rem;
  max-width: 62ch;
}
</style>
