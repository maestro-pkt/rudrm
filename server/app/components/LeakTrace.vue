<script setup lang="ts">
/**
 * @module components/LeakTrace
 * LeakTrace: the "Trace a leak" tab of the admin console (`pages/admin.vue`). An admin gives a
 * picture of leaked content, and optionally the item and the part of the picture to look at; the
 * server says whose copy it shows (`POST /api/admin/leaks/trace`), from the hidden mark, the Morse
 * code and the numbers at the sides.
 *
 * Access: admin-only; the server re-checks the role on both routes. The picture is sent once and
 * kept nowhere. Every trace is in the audit log ("leak.traced").
 */
import { api } from "~/composables/useSession";

interface Person {
  id: string;
  displayName: string;
  email: string;
  userNumber: string;
}
interface Mark {
  status: "issued" | "not-issued" | "number-only" | "none";
  userNumber: string | null;
  viewCode: string | null;
  person: Person | null;
}
/** The answer of POST /api/admin/leaks/trace. */
interface Result {
  verdict:
    | "strong"
    | "good"
    | "weak"
    | "altered-or-fake"
    | "conflicting"
    | "inconclusive";
  person: Person | null;
  altered: boolean;
  item: { id: string; title: string; deleted: boolean } | null;
  otherItem: boolean;
  openedAt: string | null;
  hidden: {
    checked: boolean;
    person: Person | null;
    chance: number | null;
    letters: number;
    pictures: number;
    notCompared: number;
  };
  morse: Mark;
  sides: Mark;
  suggestions: Item[];
}
interface Item {
  id: string;
  title: string;
  creator?: string;
  createdAt?: string;
}

const MAX_BYTES = 20 * 1024 * 1024;

const file = ref<File | null>(null);
const preview = ref("");
/** The part of the picture to trace, in shares of its size; null for all of it. */
const crop = ref<{
  left: number;
  top: number;
  width: number;
  height: number;
} | null>(null);
const item = ref<Item | string | null>(null);
const items = ref<Item[]>([]);
const busy = ref(false);
const error = ref("");
const result = ref<Result | null>(null);

/** Takes a picture to trace. Called by: the file box. */
function choose(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  error.value = "";
  result.value = null;
  crop.value = null;
  if (f.size > MAX_BYTES) {
    error.value = "The picture is over 20 MB.";
    return;
  }
  file.value = f;
  const reader = new FileReader();
  reader.onload = () => (preview.value = String(reader.result));
  reader.readAsDataURL(f);
}

let from: { x: number; y: number } | null = null;
/** Where the pointer is on the picture, as shares of its size. */
function point(e: PointerEvent) {
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const share = (v: number) => Math.max(0, Math.min(1, v));
  return {
    x: share((e.clientX - box.left) / box.width),
    y: share((e.clientY - box.top) / box.height),
  };
}
function dragStart(e: PointerEvent) {
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  from = point(e);
  crop.value = null;
}
function drag(e: PointerEvent) {
  if (!from) return;
  const to = point(e);
  const box = {
    left: Math.min(from.x, to.x),
    top: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  };
  crop.value = box.width > 0.02 && box.height > 0.02 ? box : null; // a click clears the box
}

/** Called by: the item box, as the admin types. */
async function search(e: { query: string }) {
  try {
    items.value = (
      await api<{ rows: Item[] }>(
        `/api/admin/leaks/items?q=${encodeURIComponent(e.query)}`,
      )
    ).rows;
  } catch (err) {
    error.value = (err as Error).message;
  }
}

/** Sends the picture. Called by: the Trace button, and a suggested item. */
async function trace(withItem?: Item) {
  if (!preview.value) return;
  if (withItem) item.value = withItem;
  if (typeof item.value === "string" && item.value.trim()) {
    error.value = "Pick the item from the list, or clear the box.";
    return;
  }
  busy.value = true;
  error.value = "";
  result.value = null;
  try {
    result.value = await api<Result>("/api/admin/leaks/trace", {
      method: "POST",
      body: {
        imageBase64: preview.value.slice(preview.value.indexOf(",") + 1),
        ...(item.value && typeof item.value === "object"
          ? { contentId: item.value.id }
          : {}),
        ...(crop.value ? { crop: crop.value } : {}),
      },
    });
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    busy.value = false;
  }
}

const name = (p: Person) => `${p.displayName} (${p.email}, ${p.userNumber})`;
const when = (d: string) => new Date(d).toLocaleString();

const HEAD: Record<
  Result["verdict"],
  { label: string; severity: string; text: string }
> = {
  strong: {
    label: "Strong evidence",
    severity: "danger",
    text: "The hidden mark in the picture is this person's.",
  },
  good: {
    label: "Good evidence",
    severity: "warn",
    text: "The number and code match one opening by this person. They can be copied from a screen, so look for more before acting.",
  },
  weak: {
    label: "Weak evidence",
    severity: "secondary",
    text: "Only a user number was found, and anyone could have drawn that.",
  },
  "altered-or-fake": {
    label: "Altered or fake",
    severity: "warn",
    text: "This server never issued these marks. That doesn't clear the person whose number it is: they could have changed their own marks.",
  },
  conflicting: {
    label: "Conflicting",
    severity: "warn",
    text: "The marks don't agree with each other, so none of them can be relied on.",
  },
  inconclusive: {
    label: "Inconclusive",
    severity: "secondary",
    text: "No mark could be read. This doesn't mean that the picture didn't come from a viewer.",
  },
};

/** One line about a visible mark. */
function markText(m: Mark): string {
  if (m.status === "none") return "Not found";
  const read = m.viewCode ? `${m.userNumber}-${m.viewCode}` : `${m.userNumber}`;
  if (m.status === "issued")
    return `${read}: issued to ${m.person?.displayName}`;
  if (m.status === "number-only")
    return `${read}: ${m.person?.displayName}'s number, without a code`;
  return `${read}: not issued by this server`;
}
const hiddenText = computed(() => {
  const h = result.value?.hidden;
  if (!h) return "";
  if (!h.checked)
    return result.value?.item?.deleted
      ? "Can't be checked: the item was deleted"
      : "Not checked: choose the item";
  const left = h.notCompared
    ? ` ${h.notCompared} of the item's pictures weren't compared; drag a box around one picture.`
    : "";
  if (h.person)
    return `Matches ${h.person.displayName}. The chance of a false match is under 1 in ${Math.floor(1 / Math.max(h.chance ?? 1, 1e-9) + 0.5).toLocaleString()}.${left}`;
  if (!h.letters && !h.pictures)
    return `None of this item was recognised in the picture.${left}`;
  return `No match in ${h.letters} letters and ${h.pictures} pictures.${left}`;
});
</script>

<template>
  <div class="trace">
    <p class="pq-muted small">
      Upload a screenshot of leaked content to see whose copy it is. The picture
      isn't kept; the result goes into the audit log.
    </p>
    <div class="pq-field">
      <label for="leak-file">Picture</label>
      <input
        id="leak-file"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        @change="choose"
      />
      <small
        >PNG, JPEG or WebP, up to 20 MB. A photo of a screen may not be
        readable.</small
      >
    </div>
    <template v-if="preview">
      <p class="pq-muted small">
        Drag a box to look at one picture or passage only.
      </p>
      <div
        class="shot"
        @pointerdown.prevent="dragStart"
        @pointermove="drag"
        @pointerup="from = null"
        @pointercancel="from = null"
      >
        <img :src="preview" alt="The picture to trace" draggable="false" />
        <div
          v-if="crop"
          class="box"
          :style="{
            left: `${crop.left * 100}%`,
            top: `${crop.top * 100}%`,
            width: `${crop.width * 100}%`,
            height: `${crop.height * 100}%`,
          }"
        />
      </div>
    </template>
    <div class="pq-field">
      <label for="leak-item">Item (optional)</label>
      <AutoComplete
        v-model="item"
        input-id="leak-item"
        :suggestions="items"
        option-label="title"
        placeholder="Search by title"
        @complete="search"
      >
        <template #option="{ option }">
          <span
            >{{ option.title }}
            <span class="pq-muted small"
              >{{ option.creator }}, {{ when(option.createdAt) }}</span
            ></span
          >
        </template>
      </AutoComplete>
      <small
        >Found by itself if the code around the text can be read. The hidden
        mark needs it.</small
      >
    </div>
    <div class="pq-actions">
      <Button
        label="Trace"
        :loading="busy"
        :disabled="!preview"
        @click="trace()"
      />
      <span v-if="busy" class="pq-muted small" role="status"
        >Comparing. This can take up to two minutes.</span
      >
    </div>
    <p v-if="error" class="pq-error" role="alert">{{ error }}</p>

    <section
      v-if="result"
      class="result"
      aria-live="polite"
      data-testid="leak-result"
    >
      <h3>
        {{
          result.person
            ? `Shown to: ${name(result.person)}`
            : "Nobody can be named"
        }}
        <Tag
          :value="HEAD[result.verdict].label"
          :severity="HEAD[result.verdict].severity"
        />
      </h3>
      <p>{{ HEAD[result.verdict].text }}</p>
      <p v-if="result.verdict === 'strong' && result.altered">
        The visible marks were changed: this server never issued them.
      </p>
      <dl>
        <dt>Hidden mark</dt>
        <dd>{{ hiddenText }}</dd>
        <dt>Morse code</dt>
        <dd>{{ markText(result.morse) }}</dd>
        <dt>Side numbers</dt>
        <dd>{{ markText(result.sides) }}</dd>
        <template v-if="result.item">
          <dt>Item</dt>
          <dd>
            {{ result.item.title
            }}<template v-if="result.otherItem">
              (from the code; not the item you chose)</template
            >
          </dd>
        </template>
        <template v-if="result.openedAt"
          ><dt>Opened</dt>
          <dd>{{ when(result.openedAt) }}</dd></template
        >
      </dl>
      <div v-if="result.suggestions.length">
        <p>Check the hidden mark against an item this person opened:</p>
        <Button
          v-for="s in result.suggestions"
          :key="s.id"
          :label="s.title"
          size="small"
          severity="secondary"
          text
          @click="trace(s)"
        />
      </div>
      <p class="pq-muted small">
        This shows whose copy leaked, not who leaked it.
      </p>
    </section>
  </div>
</template>

<style scoped>
.trace {
  display: grid;
  gap: 1rem;
  max-width: 52rem;
}
.shot {
  position: relative;
  justify-self: start;
  border: 1px solid var(--pq-line);
  cursor: crosshair;
  touch-action: none;
}
.shot img {
  display: block;
  max-width: 100%;
  max-height: 28rem;
  user-select: none;
}
.box {
  position: absolute;
  border: 2px solid var(--pq-brand);
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}
.shot:has(.box) {
  overflow: hidden;
}
.result {
  border-top: 1px solid var(--pq-line);
}
.result h3 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}
dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0.35rem 1.25rem;
  margin: 0;
}
dt {
  color: var(--pq-steel);
}
dd {
  margin: 0;
}
.small {
  font-size: 0.9rem;
}
</style>
