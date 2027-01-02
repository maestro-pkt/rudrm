<script setup lang="ts">
/**
 * @module components/DraftList
 * The drafts the person owns or was invited to, on "My content". Nothing is shown when there are
 * none. Each opens on pages/content/new.vue.
 */
type Draft = {
  id: string;
  title: string;
  updatedAt: string;
  owner: string;
  isOwner: boolean;
  unopened: boolean;
};
const drafts = ref<Draft[]>([]);
const load = async () => {
  drafts.value = await api<Draft[]>("/api/drafts").catch(() => drafts.value);
};
onMounted(load);
watch(useDraftInvites(), load); // invited while looking at the list
</script>

<template>
  <section v-if="drafts.length" class="pq-band">
    <h2>Drafts</h2>
    <ul>
      <li v-for="d in drafts" :key="d.id">
        <NuxtLink :to="`/content/new?draft=${d.id}`">{{ d.title }}</NuxtLink>
        <span v-if="d.unopened" class="new" data-testid="new-tag">New</span>
        <span class="pq-muted"
          >{{ d.isOwner ? "yours" : `by ${d.owner}` }}, changed
          {{ fmtDate(d.updatedAt) }}</span
        >
      </li>
    </ul>
  </section>
</template>

<style scoped>
h2 {
  margin-top: 0;
  font-size: 1.1rem;
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  gap: 0.8rem;
  padding: 0.25rem 0;
}
a {
  color: var(--pq-ink);
  font-weight: 600;
}
.new {
  padding: 0 0.45rem;
  border: 1px solid currentColor;
  border-radius: 1rem;
  font-size: 0.75rem;
}
</style>
