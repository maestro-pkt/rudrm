<script setup lang="ts">
/**
 * @module components/MetadataEditor
 * MetadataEditor: editable tag/value rows bound two-way (`v-model`) to the
 * parent's metadata array, e.g. on the create page (`pages/content/new.vue`).
 *
 * Data flow: purely local — no `/api` calls and no certificate involved here
 * (the parent owns persistence; the server drops blank rows on create).
 * Lifecycle: rows are mutated in place on the model array; at most {@link MAX}
 * rows are kept, mirroring the server-side cap.
 */
// Optional tag:value notes that travel with the item (shown to viewers in a
// collapsed panel). Blank rows are dropped when the item is created.
const rows = defineModel<{ tag: string; value: string }[]>({ required: true });
/** Most rows allowed. */
const MAX = 50;
/**
 * Append a blank tag/value row, up to {@link MAX}.
 * Called by: Vue, on click of Add.
 */
function add() {
  if (rows.value.length < MAX) rows.value.push({ tag: "", value: "" });
}
/**
 * Remove the row at index `i` from the bound array.
 * Called by: Vue, on click of a row's trash button.
 * @param i - the row's index
 */
function remove(i: number) {
  rows.value.splice(i, 1);
}
</script>

<template>
  <Accordion>
    <AccordionPanel value="metadata">
      <AccordionHeader
        >Metadata{{ rows.length ? ` (${rows.length})` : "" }}</AccordionHeader
      >
      <AccordionContent>
        <p class="pq-muted small">
          Optional tag and value notes, such as Author or Reference. Everyone
          who can open the item sees them.
        </p>
        <div v-for="(r, i) in rows" :key="i" class="meta-row">
          <InputText
            v-model="r.tag"
            maxlength="100"
            placeholder="Tag"
            :aria-label="`Tag ${i + 1}`"
          />
          <InputText
            v-model="r.value"
            maxlength="1000"
            placeholder="Value"
            :aria-label="`Value ${i + 1}`"
          />
          <Button
            icon="pi pi-times"
            severity="secondary"
            text
            :aria-label="`Remove ${i + 1}`"
            @click="remove(i)"
          />
        </div>
        <Button
          label="Add"
          icon="pi pi-plus"
          size="small"
          severity="secondary"
          :disabled="rows.length >= MAX"
          @click="add"
        />
      </AccordionContent>
    </AccordionPanel>
  </Accordion>
</template>

<style scoped>
.small {
  font-size: 0.85rem;
}
.meta-row {
  display: grid;
  grid-template-columns: 1fr 2fr auto;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}
</style>
