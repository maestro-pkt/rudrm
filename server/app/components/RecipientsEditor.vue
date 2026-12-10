<script setup lang="ts">
// The addressing table: who the item is sent to, on which devices, and
// (optionally) a shorter or longer key lifetime for them.
const rows = defineModel<RecipientRow[]>({ required: true });
const props = defineProps<{ itemTiers: Tier[]; defaultTtl: number }>();

type DirUser = { id: string; email: string; displayName: string; userNumber?: string };
const directory = ref<DirUser[]>([]);
const loadError = ref("");
const pick = ref<DirUser | null>(null);

onMounted(async () => {
  try {
    directory.value = await api<DirUser[]>("/api/users/directory");
  } catch (e) {
    loadError.value = (e as Error).message;
  }
});

const available = computed(() => directory.value.filter((u) => !rows.value.some((r) => r.email === u.email)));

function add() {
  if (!pick.value) return;
  rows.value = [
    ...rows.value,
    { email: pick.value.email, displayName: pick.value.displayName, allowedTiers: [...props.itemTiers], ttlMinutes: null },
  ];
  pick.value = null;
}
function remove(email: string) {
  rows.value = rows.value.filter((r) => r.email !== email);
}
function toggle(r: RecipientRow, t: Tier, on: boolean) {
  const set = new Set(r.allowedTiers);
  on ? set.add(t) : set.delete(t);
  r.allowedTiers = TIER_ORDER.filter((x) => set.has(x));
}
</script>

<template>
  <div>
    <div class="add">
      <Select v-model="pick" :options="available" option-label="displayName" filter :filter-fields="['displayName', 'email', 'userNumber']"
              placeholder="Choose a person" aria-label="Person to send to" class="who">
        <template #option="{ option }">
          <span>{{ option.displayName }}</span>
          <span class="pq-muted email">{{ option.email }}<template v-if="option.userNumber"> · no. {{ option.userNumber }}</template></span>
        </template>
      </Select>
      <Button label="Add" severity="secondary" :disabled="!pick" @click="add" />
    </div>
    <p v-if="loadError" class="pq-error">Couldn't load people: {{ loadError }}</p>

    <DataTable :value="rows" data-key="email" class="table" size="small">
      <template #empty>
        <p class="pq-muted">Nobody yet. Only you can open it until you add someone.</p>
      </template>
      <Column header="Person">
        <template #body="{ data }">
          <div>{{ data.displayName }}</div>
          <div class="pq-muted email">{{ data.email }}</div>
        </template>
      </Column>
      <Column v-for="t in itemTiers" :key="t" :header="TIER_NAMES[t]">
        <template #body="{ data }">
          <Checkbox binary :model-value="data.allowedTiers.includes(t)"
                    :aria-label="`${data.displayName}: ${TIER_NAMES[t]}`"
                    @update:model-value="(v: boolean) => toggle(data, t, v)" />
        </template>
      </Column>
      <Column header="Key lifetime">
        <template #body="{ data }">
          <InputNumber v-model="data.ttlMinutes" :min="1" :max="60" suffix=" min"
                       :placeholder="`${defaultTtl} min (default)`" :aria-label="`Key lifetime for ${data.displayName}`"
                       input-class="ttl" />
        </template>
      </Column>
      <Column header="">
        <template #body="{ data }">
          <Button label="Remove" text severity="danger" @click="remove(data.email)" />
        </template>
      </Column>
    </DataTable>
  </div>
</template>

<style scoped>
.add { display: flex; gap: 0.5rem; margin-bottom: 0.75rem; max-width: 34rem; }
.who { flex: 1; min-width: 0; }
.email { font-size: 0.85rem; margin-left: 0.5rem; }
.table :deep(.email) { margin-left: 0; }
:deep(.ttl) { width: 9rem; }
</style>
