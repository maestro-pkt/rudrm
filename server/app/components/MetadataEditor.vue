<script setup lang="ts">
// Optional tag:value notes that travel with the item (shown to viewers in a
// collapsed panel). Blank rows are dropped when the item is created.
const rows = defineModel<{ tag: string; value: string }[]>({ required: true });
const MAX = 50;
function add() { if (rows.value.length < MAX) rows.value.push({ tag: "", value: "" }); }
function remove(i: number) { rows.value.splice(i, 1); }
</script>

<template>
  <Accordion>
    <AccordionPanel value="metadata">
      <AccordionHeader>Metadata{{ rows.length ? ` (${rows.length})` : "" }}</AccordionHeader>
      <AccordionContent>
        <p class="pq-muted small">Optional tag and value notes, such as Author or Reference. Everyone who can open the item sees them.</p>
        <div v-for="(r, i) in rows" :key="i" class="meta-row">
          <InputText v-model="r.tag" maxlength="100" placeholder="Tag" :aria-label="`Tag ${i + 1}`" />
          <InputText v-model="r.value" maxlength="1000" placeholder="Value" :aria-label="`Value ${i + 1}`" />
          <Button icon="pi pi-trash" severity="secondary" text :aria-label="`Remove ${i + 1}`" @click="remove(i)" />
        </div>
        <Button label="Add" icon="pi pi-plus" size="small" severity="secondary" :disabled="rows.length >= MAX" @click="add" />
      </AccordionContent>
    </AccordionPanel>
  </Accordion>
</template>

<style scoped>
.small { font-size: 0.85rem; }
.meta-row { display: grid; grid-template-columns: 1fr 2fr auto; gap: 0.5rem; margin-bottom: 0.5rem; }
</style>
