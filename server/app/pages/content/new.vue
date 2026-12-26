<script setup lang="ts">
/**
 * @module pages/content/new
 * "Protect something new" (`/content/new`): the create flow — a linear
 * stepper (Content → Rules → People → Check) ending in one
 * `POST /api/content` that encrypts, segments, stores, and addresses the item.
 *
 * Access: signed-in users with `canCreate`; the server re-checks that and all
 * policy validation on submit. This page is client-side validation only
 * (counts, limits, addressing rules) so obvious mistakes fail before upload.
 *
 * Data flow: the document is edited in the Quill `<Editor>`; images are
 * embedded as data URLs and never linked (the server refuses linked images
 * and never fetches a URL). `stats`/`contentProblems` count blocks/images the
 * way the server will split them, so the client-side limits (30 images,
 * 40 MB) match what the server enforces. No data is fetched on mount — the
 * people picker is loaded by `RecipientsEditor` in its own `onMounted`.
 * Lifecycle: on success the page navigates to the new item's page.
 */
// Create + address (plan.md §10): what it is, the rules, who it goes to,
// then one POST /api/content that encrypts and stores it. The content is a
// document: text and images together, written in the editor. Images are
// uploaded into it (embedded as base64), never linked.
const toast = useToast();

const step = ref("1");
const title = ref("");
const html = ref("");
const rules = ref<RulesForm>(defaultRules());
const metadata = ref<{ tag: string; value: string }[]>([]);
const recipients = ref<RecipientRow[]>([]);
const busy = ref(false);
const error = ref("");

// What the editor holds, counted the way the server will split it.
// DOMParser runs no scripts and loads no images, and exists only in the browser.
const stats = computed(() => {
  if (!import.meta.client || !html.value) return { blocks: 0, images: 0, linked: 0, bytes: 0 };
  const doc = new DOMParser().parseFromString(html.value, "text/html");
  const imgs = [...doc.querySelectorAll("img")];
  const textBlocks = [...doc.body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, .ql-code-block")]
    .filter((el) => el.textContent?.trim()).length;
  return {
    blocks: textBlocks,
    images: imgs.length,
    linked: imgs.filter((i) => !(i.getAttribute("src") ?? "").startsWith("data:image/")).length,
    bytes: new Blob([html.value]).size,
  };
});
/** Largest document, in MB of HTML with its images as base64. */
const MAX_MB = 40;
// What to fix before the next step, in the order a person meets it.
const contentProblems = computed(() => {
  const out: string[] = [];
  if (!title.value.trim()) out.push("Give it a title.");
  if (stats.value.blocks + stats.value.images === 0) out.push("Write something, or add an image.");
  if (stats.value.linked) out.push("Some images are links to other sites. Linked images can't be protected: download them and add them with the image button.");
  if (stats.value.images > 30) out.push(`Too many images: this document has ${stats.value.images}, but a document can hold at most 30 images. Remove ${stats.value.images - 30} and try again.`);
  if (stats.value.bytes > MAX_MB * 1024 * 1024) out.push(`The document is over ${MAX_MB} MB. Use smaller images.`);
  return out;
});
const problems = computed(() => rulesProblems(rules.value, recipients.value));
// "3 paragraphs and 1 image", for the editor's hint and the last step.
const describe = computed(() => {
  const s = stats.value;
  const parts = [];
  if (s.blocks) parts.push(`${s.blocks} paragraph${s.blocks === 1 ? "" : "s"}`);
  if (s.images) parts.push(`${s.images} image${s.images === 1 ? "" : "s"}`);
  return parts.join(" and ") || "empty";
});

/**
 * Submit the new document: one `POST /api/content` with title, HTML,
 * metadata (blank rows dropped), and the rules/addressing body from
 * `rulesBody`. On success, toast and navigate to the item page; on failure,
 * surface the server's error inline and in a toast.
 * Called by: Vue, on click of Encrypt and create.
 */
async function create() {
  busy.value = true;
  error.value = "";
  try {
    const body = {
      title: title.value.trim(),
      contentType: "document",
      html: html.value,
      metadata: metadata.value.filter((m) => m.tag.trim()),
      ...rulesBody(rules.value, recipients.value),
    };
    const res = await api<{ id: string }>("/api/content", { method: "POST", body });
    toast.add({ severity: "success", summary: "Protected", detail: `"${body.title}" is encrypted and stored.`, life: 5000 });
    await navigateTo(`/content/${res.id}`);
  } catch (e) {
    error.value = (e as Error).message;
    toast.add({ severity: "error", summary: "Not created", detail: error.value, life: 8000 });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="pq-page">
    <h1>Protect something new</h1>
    <p class="pq-lede">
      It's encrypted the moment you create it. Only you and the people you add can open it, and only
      on the devices and dates you allow.
    </p>

    <Stepper v-model:value="step" linear>
      <StepList>
        <Step value="1">Content</Step>
        <Step value="2">Rules</Step>
        <Step value="3">People</Step>
        <Step value="4">Check and create</Step>
      </StepList>
      <StepPanels>
        <StepPanel value="1">
          <div class="pq-band">
            <div class="pq-field">
              <label for="title">Title</label>
              <InputText id="title" v-model="title" placeholder="Q3 board pack, section 2" />
              <small>People see this in their list and in the viewer. It isn't encrypted.</small>
            </div>
            <div class="pq-field gap">
              <label id="body-label">Content</label>
              <Editor v-model="html" editor-style="min-height: 22rem" aria-labelledby="body-label" class="editor">
                <template #toolbar>
                  <span class="ql-formats">
                    <select class="ql-header" aria-label="Paragraph style">
                      <option value="1">Heading 1</option>
                      <option value="2">Heading 2</option>
                      <option value="3">Heading 3</option>
                      <option selected>Normal</option>
                    </select>
                  </span>
                  <span class="ql-formats">
                    <button class="ql-bold" aria-label="Bold"></button>
                    <button class="ql-italic" aria-label="Italic"></button>
                    <button class="ql-underline" aria-label="Underline"></button>
                    <button class="ql-strike" aria-label="Strikethrough"></button>
                    <button class="ql-code" aria-label="Inline code"></button>
                  </span>
                  <span class="ql-formats">
                    <button class="ql-list" value="bullet" aria-label="Bulleted list"></button>
                    <button class="ql-list" value="ordered" aria-label="Numbered list"></button>
                    <button class="ql-blockquote" aria-label="Quote"></button>
                    <button class="ql-code-block" aria-label="Code block"></button>
                  </span>
                  <span class="ql-formats">
                    <button class="ql-image" aria-label="Add an image"></button>
                    <button class="ql-clean" aria-label="Clear formatting"></button>
                  </span>
                </template>
              </Editor>
              <small>
                Write or paste text, and add pictures with the image button. Each paragraph and each
                image is encrypted on its own, so you can share single parts later. Now: {{ describe }}.
              </small>
            </div>
            <ul v-if="contentProblems.length" class="problems pq-error"><li v-for="p in contentProblems" :key="p">{{ p }}</li></ul>
            <MetadataEditor v-model="metadata" />
            <div class="pq-actions">
              <Button label="Next: rules" :disabled="contentProblems.length > 0" @click="step = '2'" />
            </div>
          </div>
        </StepPanel>

        <StepPanel value="2">
          <div class="pq-band">
            <RulesEditor v-model="rules" content-type="document" />
            <ul v-if="problems.length" class="problems pq-error"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
            <div class="pq-actions">
              <Button label="Back" severity="secondary" text @click="step = '1'" />
              <Button label="Next: people" :disabled="problems.length > 0" @click="step = '3'" />
            </div>
          </div>
        </StepPanel>

        <StepPanel value="3">
          <div class="pq-band">
            <RecipientsEditor v-model="recipients" :item-tiers="rules.allowedTiers" :default-ttl="rules.leaseTtlMinutes" />
            <ul v-if="problems.length" class="problems pq-error"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
            <div class="pq-actions">
              <Button label="Back" severity="secondary" text @click="step = '2'" />
              <Button label="Next: check" :disabled="problems.length > 0" @click="step = '4'" />
            </div>
          </div>
        </StepPanel>

        <StepPanel value="4">
          <div class="pq-band">
            <dl class="summary">
              <dt>Title</dt><dd>{{ title }}</dd>
              <dt>Content</dt><dd>{{ describe }}</dd>
              <dt>Viewable</dt><dd><ClientOnly>{{ fmtDate(rules.notBefore) }} to {{ fmtDate(rules.notAfter) }}</ClientOnly></dd>
              <dt>Devices</dt><dd>{{ rules.allowedTiers.map((t) => TIER_NAMES[t]).join(", ") }}</dd>
              <dt>Key lifetime</dt><dd>{{ rules.leaseTtlMinutes }} minutes</dd>
              <dt>Sent to</dt>
              <dd>{{ recipients.length ? recipients.map((r) => r.displayName).join(", ") : "Nobody yet (only you)" }}</dd>
            </dl>
            <Message v-if="error" severity="error" icon="pi pi-exclamation-circle" closable @close="error = ''">
              Not created: {{ error }}
            </Message>
            <div class="pq-actions">
              <Button label="Back" severity="secondary" text :disabled="busy" @click="step = '3'" />
              <Button label="Encrypt and create" :loading="busy" @click="create" />
            </div>
          </div>
        </StepPanel>
      </StepPanels>
    </Stepper>
  </main>
</template>

<style scoped>
.gap { margin-top: 1.25rem; }
.problems { margin: 1rem 0 0; padding-left: 1.25rem; }
.summary { display: grid; grid-template-columns: max-content 1fr; gap: 0.5rem 1.5rem; margin: 0; }
.summary dt { font-weight: 600; }
.summary dd { margin: 0; }
.editor :deep(.ql-editor) { font-family: var(--pq-sans); font-size: 15px; line-height: 1.6; }
.editor :deep(.ql-editor img) { max-width: 100%; }
:deep(.p-stepper) { background: transparent; }
:deep(.p-steppanels) { padding: 1rem 0 0; background: transparent; }
:deep(.p-steppanel) { background: transparent; }
</style>
