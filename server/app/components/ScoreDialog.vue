<!--
  @module components/ScoreDialog
  Choose which parts and bars of an imported score go into the document, see them, and insert them
  as pictures (utils/score.ts). Open while `file` is set. Used by DocumentEditor.vue.
-->
<script setup lang="ts">
import {
  readScore,
  scoreEngraver,
  type MusicLine,
  type Score,
} from "~/utils/score";

const file = defineModel<File | null>("file", { required: true });
const emit = defineEmits<{ insert: [pictures: MusicLine[]] }>();

const score = shallowRef<Score | null>(null);
const from = ref(1);
const to = ref(1);
const parts = ref<string[]>([]);
const pictures = ref<MusicLine[]>([]);
const busy = ref(false);
const error = ref("");
let engraver: ReturnType<typeof scoreEngraver> | undefined;
let latest = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function close() {
  latest++;
  clearTimeout(timer);
  engraver?.close();
  engraver = undefined;
  score.value = null;
  pictures.value = [];
  file.value = null;
}

watch(file, async (picked) => {
  if (!picked) return;
  error.value = "";
  busy.value = true;
  try {
    const read = await readScore(picked);
    from.value = 1;
    to.value = read.bars;
    parts.value = read.parts.map((p) => p.id);
    score.value = read;
  } catch (e) {
    error.value = (e as Error).message;
    busy.value = false;
  }
});

watch([score, from, to, parts], () => {
  clearTimeout(timer);
  const current = score.value;
  if (!current) return;
  const mine = ++latest;
  busy.value = true;
  pictures.value = [];
  error.value = "";
  if (
    (current.parts.length && !parts.value.length) ||
    !(from.value >= 1 && from.value <= to.value && to.value <= current.bars)
  ) {
    error.value = "Choose at least one part and a range of bars.";
    busy.value = false;
    return;
  }
  timer = setTimeout(async () => {
    try {
      engraver ??= scoreEngraver();
      const drawn = await engraver.pictures(current, {
        from: from.value,
        to: to.value,
        parts: parts.value,
      });
      if (mine === latest) pictures.value = drawn;
    } catch (e) {
      if (mine === latest) error.value = (e as Error).message;
    }
    if (mine === latest) busy.value = false;
  }, 300);
});

onBeforeUnmount(close);

function insert() {
  emit("insert", pictures.value);
  close();
}
</script>

<template>
  <Dialog
    :visible="!!file"
    modal
    header="Add music"
    :style="{ width: 'min(46rem, 95vw)' }"
    @update:visible="close"
  >
    <div v-if="score" class="choice">
      <fieldset v-if="score.parts.length > 1">
        <legend>Parts</legend>
        <label v-for="p in score.parts" :key="p.id"
          ><input v-model="parts" type="checkbox" :value="p.id" />
          {{ p.name }}</label
        >
      </fieldset>
      <fieldset>
        <legend>Bars (of {{ score.bars }})</legend>
        <label
          >From
          <input v-model.number="from" type="number" min="1" :max="score.bars"
        /></label>
        <label
          >to
          <input v-model.number="to" type="number" min="1" :max="score.bars"
        /></label>
      </fieldset>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="busy" role="status">Drawing the music…</p>
    <div class="preview">
      <img
        v-for="(line, i) in pictures"
        :key="i"
        :src="line.src"
        :alt="`Line ${i + 1} of the music`"
      />
    </div>
    <template #footer>
      <Button label="Cancel" severity="secondary" text @click="close" />
      <Button
        :label="
          pictures.length > 1 ? `Insert ${pictures.length} lines` : 'Insert'
        "
        :disabled="busy || !pictures.length"
        @click="insert"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.choice {
  display: flex;
  flex-wrap: wrap;
  gap: 1rem;
}
fieldset {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  border: 1px solid var(--pq-line);
  border-radius: 4px;
}
input[type="number"] {
  width: 5rem;
}
.preview {
  max-height: 50vh;
  overflow: auto;
  background: #fff;
}
.preview img {
  display: block;
  width: 100%;
}
.error {
  color: var(--p-red-600, #b00020);
}
</style>
