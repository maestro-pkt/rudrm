<script setup lang="ts">
/**
 * @module components/RecipientsEditor
 * RecipientsEditor: the addressing table — who an item is sent to, on which
 * tiers, with an optional per-person lease-TTL override. Bound two-way
 * (`v-model`) to `RecipientRow[]` owned by the create page
 * (`pages/content/new.vue`) or the item page (`pages/content/[id].vue`).
 *
 * Addressing vs sharing (CLAUDE.md): this is the creator's initial grant at
 * creation time, distinct from recipient-to-recipient sharing, which happens
 * in the viewer. A recipient's tiers must be a subset of the item's tiers
 * (`itemTiers`); the server re-checks this on submit.
 *
 * Data flow: loads the people picker from `GET /api/users/directory` in
 * `onMounted` (browser-only fetch — SSR has no client cert, so a server-side
 * fetch would 401). All other edits are local until the parent submits.
 * Lifecycle: `add` starts each new recipient with all of the item's tiers and
 * no TTL override (null = item default). Picking a group (GET /api/groups,
 * managed on /groups) adds its members as ordinary rows, so the sender sees
 * and can change each one before sending.
 */
// The addressing table: who the item is sent to, on which devices, and
// (optionally) a shorter or longer key lifetime for them.
const rows = defineModel<RecipientRow[]>({ required: true });
const props = defineProps<{ itemTiers: Tier[]; defaultTtl: number }>();

/** One person in GET /api/users/directory. */
type DirUser = {
  id: string;
  email: string;
  displayName: string;
  userNumber?: string;
};
const directory = ref<DirUser[]>([]);
const loadError = ref("");
const pick = ref<DirUser | null>(null);

/** One group in GET /api/groups. */
type Group = {
  id: string;
  name: string;
  members: { email: string; displayName: string; canReceive: boolean }[];
};
const groups = ref<Group[]>([]);
const pickedGroup = ref<Group | null>(null);
const leftOut = ref<string[]>([]);

// Browser-only fetch: SSR runs without a client certificate, so loading the
// directory during setup would fail mTLS. Same reason every page fetches in
// onMounted rather than at setup time.
onMounted(async () => {
  try {
    directory.value = await api<DirUser[]>("/api/users/directory");
  } catch (e) {
    loadError.value = (e as Error).message;
  }
  // Groups are a shortcut: without them the table still works.
  groups.value = await api<Group[]>("/api/groups").catch(() => []);
});

// People not already addressed: prevents the same person being added twice
// (the table is keyed by email).
const available = computed(() =>
  directory.value.filter((u) => !rows.value.some((r) => r.email === u.email)),
);

/**
 * Address the picked person with all of the item's tiers and no TTL override
 * (`ttlMinutes: null` = fall back to the item default on the server).
 * Called by: Vue, on click of Add.
 */
function add() {
  if (!pick.value) return;
  rows.value = [
    ...rows.value,
    {
      email: pick.value.email,
      displayName: pick.value.displayName,
      allowedTiers: [...props.itemTiers],
      ttlMinutes: null,
    },
  ];
  pick.value = null;
}
/**
 * Add everyone on the picked group who can receive and isn't listed yet; name the others.
 * Called by: Vue, on click of Add group.
 */
function addGroup() {
  const members = (pickedGroup.value?.members ?? []).filter(
    (m) => !rows.value.some((r) => r.email === m.email),
  );
  leftOut.value = members
    .filter((m) => !m.canReceive)
    .map((m) => m.displayName);
  rows.value = [
    ...rows.value,
    ...members
      .filter((m) => m.canReceive)
      .map((m) => ({
        email: m.email,
        displayName: m.displayName,
        allowedTiers: [...props.itemTiers],
        ttlMinutes: null,
      })),
  ];
  pickedGroup.value = null;
}
/**
 * Remove the recipient row for `email` (identity is the email address).
 * Called by: Vue, on click of Remove.
 * @param email - the person's address
 */
function remove(email: string) {
  rows.value = rows.value.filter((r) => r.email !== email);
}
/**
 * Add/remove tier `t` in one recipient's allowed tiers, kept in `TIER_ORDER`
 * order for a stable stored list (same convention as `RulesEditor`).
 * Called by: Vue, on a tier checkbox changing.
 * @param r recipient row to edit
 * @param t tier being toggled
 * @param on true to allow, false to remove
 */
function toggle(r: RecipientRow, t: Tier, on: boolean) {
  const set = new Set(r.allowedTiers);
  if (on) set.add(t);
  else set.delete(t);
  r.allowedTiers = TIER_ORDER.filter((x) => set.has(x));
}
</script>

<template>
  <div>
    <div class="add">
      <Select
        v-model="pick"
        :options="available"
        option-label="displayName"
        filter
        :filter-fields="['displayName', 'email', 'userNumber']"
        placeholder="Choose a person"
        aria-label="Person to send to"
        class="who"
      >
        <template #option="{ option }">
          <span>{{ option.displayName }}</span>
          <span class="pq-muted email"
            >{{ option.email
            }}<template v-if="option.userNumber">
              · no. {{ option.userNumber }}</template
            ></span
          >
        </template>
      </Select>
      <Button label="Add" severity="secondary" :disabled="!pick" @click="add" />
    </div>
    <div v-if="groups.length" class="add">
      <Select
        v-model="pickedGroup"
        :options="groups"
        option-label="name"
        filter
        placeholder="Choose a group"
        aria-label="Group to send to"
        class="who"
      >
        <template #option="{ option }">
          <span>{{ option.name }}</span>
          <span class="pq-muted email">{{ option.members.length }} people</span>
        </template>
      </Select>
      <Button
        label="Add group"
        severity="secondary"
        :disabled="!pickedGroup"
        @click="addGroup"
      />
    </div>
    <p v-if="leftOut.length" class="pq-error" role="status">
      Not added, because they can't receive now: {{ leftOut.join(", ") }}
    </p>
    <p v-if="loadError" class="pq-error">
      Couldn't load people: {{ loadError }}
    </p>

    <DataTable :value="rows" data-key="email" class="table" size="small">
      <template #empty>
        <p class="pq-muted">
          Nobody yet. Only you can open it until you add someone.
        </p>
      </template>
      <Column header="Person">
        <template #body="{ data }">
          <div>{{ data.displayName }}</div>
          <div class="pq-muted email">{{ data.email }}</div>
        </template>
      </Column>
      <Column v-for="t in itemTiers" :key="t" :header="TIER_NAMES[t]">
        <template #body="{ data }">
          <Checkbox
            binary
            :model-value="data.allowedTiers.includes(t)"
            :aria-label="`${data.displayName}: ${TIER_NAMES[t]}`"
            @update:model-value="(v: boolean) => toggle(data, t, v)"
          />
        </template>
      </Column>
      <Column header="Key lifetime">
        <template #body="{ data }">
          <InputNumber
            v-model="data.ttlMinutes"
            :min="1"
            :max="60"
            suffix=" min"
            :placeholder="`${defaultTtl} min (default)`"
            :aria-label="`Key lifetime for ${data.displayName}`"
            input-class="ttl"
          />
        </template>
      </Column>
      <Column header="">
        <template #body="{ data }">
          <Button
            label="Remove"
            text
            severity="danger"
            @click="remove(data.email)"
          />
        </template>
      </Column>
    </DataTable>
  </div>
</template>

<style scoped>
.add {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
  max-width: 34rem;
}
.who {
  flex: 1;
  min-width: 0;
}
.email {
  font-size: 0.85rem;
  margin-left: 0.5rem;
}
.table :deep(.email) {
  margin-left: 0;
}
:deep(.ttl) {
  width: 9rem;
}
</style>
