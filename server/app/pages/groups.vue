<script setup lang="ts">
/**
 * @module pages/groups
 * "Groups" (`/groups`): the caller's personal lists of people, used to address many at once
 * (components/RecipientsEditor.vue, and `{ groupId }` in the API). Only their owner sees them.
 * Changing or deleting one changes no item already sent.
 *
 * Data flow: `GET /api/groups` and the people picker (`GET /api/users/directory`), both from the
 * browser; changes go to `POST/PATCH/DELETE /api/groups`, then the list is read again.
 */
/** One group as GET /api/groups lists it. */
type Group = {
  id: string;
  name: string;
  members: { email: string; displayName: string; canReceive: boolean }[];
};
/** A person who can be picked. */
type Person = { email: string; displayName: string };

const confirm = useConfirm();
const groups = ref<Group[]>([]);
const directory = ref<Person[]>([]);
const loaded = ref(false);
const loadError = ref("");
/** The group being edited: no id for a new one. */
const editing = ref<{ id?: string; name: string; members: string[] } | null>(
  null,
);
const error = ref("");
const busy = ref(false);

/** People who can be picked: the directory, plus members who are no longer in it. */
const options = computed(() => {
  const all = new Map<string, Person>(directory.value.map((p) => [p.email, p]));
  for (const g of groups.value)
    for (const m of g.members) if (!all.has(m.email)) all.set(m.email, m);
  return [...all.values()];
});

/**
 * Read the groups.
 * Called by: Vue, on mount; save() and remove().
 */
async function load() {
  try {
    groups.value = await api<Group[]>("/api/groups");
    loaded.value = true;
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(async () => {
  await load();
  directory.value = await api<Person[]>("/api/users/directory").catch(() => []);
});

/**
 * Open the dialog for a new group or an existing one.
 * Called by: Vue, on click of New group or Edit.
 */
function open(group?: Group) {
  error.value = "";
  editing.value = {
    id: group?.id,
    name: group?.name ?? "",
    members: group?.members.map((m) => m.email) ?? [],
  };
}
/**
 * Create or change the group in the dialog. A refusal is shown in it.
 * Called by: Vue, on the dialog's Save.
 */
async function save() {
  const { id, name, members } = editing.value!;
  busy.value = true;
  error.value = "";
  try {
    await api(id ? `/api/groups/${id}` : "/api/groups", {
      method: id ? "PATCH" : "POST",
      body: { name, members },
    });
    editing.value = null;
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
/**
 * Delete a group after asking.
 * Called by: Vue, on click of Delete.
 */
function remove(group: Group) {
  confirm.require({
    header: "Delete group",
    message: `Delete "${group.name}"? Items you already sent keep their people.`,
    acceptProps: { label: "Delete", severity: "danger" },
    rejectProps: { label: "Keep", severity: "secondary", text: true },
    accept: async () => {
      try {
        await api(`/api/groups/${group.id}`, { method: "DELETE" });
        await load();
      } catch (e) {
        loadError.value = (e as Error).message;
      }
    },
  });
}
</script>

<template>
  <main class="pq-page">
    <h1>Groups</h1>
    <p class="pq-lede">
      Lists of people you often send to. Adding a group to an item copies its
      people there and then, so changing a group later changes nothing already
      sent.
    </p>
    <div class="pq-actions"><Button label="New group" @click="open()" /></div>
    <p v-if="loadError" class="pq-error" role="alert">{{ loadError }}</p>
    <p v-if="loaded && !groups.length" class="pq-muted">No groups yet.</p>

    <ul class="groups" aria-label="Your groups">
      <li v-for="g in groups" :key="g.id">
        <div class="head">
          <h2>{{ g.name }}</h2>
          <Button
            label="Edit"
            text
            :aria-label="`Edit ${g.name}`"
            @click="open(g)"
          />
          <Button
            label="Delete"
            text
            severity="danger"
            :aria-label="`Delete ${g.name}`"
            @click="remove(g)"
          />
        </div>
        <p v-if="!g.members.length" class="pq-muted">Nobody.</p>
        <p v-else>
          <span v-for="(m, i) in g.members" :key="m.email">
            {{ i ? ", " : "" }}{{ m.displayName
            }}<span v-if="!m.canReceive" class="pq-muted">
              (can't receive now)</span
            >
          </span>
        </p>
      </li>
    </ul>

    <Dialog
      :visible="!!editing"
      modal
      :header="editing?.id ? 'Edit group' : 'New group'"
      class="group-dialog"
      @update:visible="
        (v: boolean) => {
          if (!v) editing = null;
        }
      "
    >
      <template v-if="editing">
        <label for="group-name">Name</label>
        <InputText
          id="group-name"
          v-model="editing.name"
          maxlength="100"
          fluid
        />
        <span id="group-members">People</span>
        <MultiSelect
          v-model="editing.members"
          aria-labelledby="group-members"
          :options="options"
          option-label="displayName"
          option-value="email"
          filter
          :filter-fields="['displayName', 'email']"
          display="chip"
          placeholder="Choose people"
          fluid
        />
        <p v-if="error" class="pq-error" role="alert">{{ error }}</p>
      </template>
      <template #footer>
        <Button
          label="Cancel"
          text
          severity="secondary"
          @click="editing = null"
        />
        <Button
          label="Save"
          :disabled="!editing?.name.trim()"
          :loading="busy"
          @click="save"
        />
      </template>
    </Dialog>
  </main>
</template>

<style scoped>
.groups {
  list-style: none;
  padding: 0;
}
.groups li {
  padding: 0.5rem 0;
}
.head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.head h2 {
  margin: 0;
  font-size: 1.1rem;
}
label,
#group-members {
  display: block;
  margin: 0.75rem 0 0.25rem;
  font-weight: 600;
}
</style>
<style>
.group-dialog {
  width: min(32rem, 95vw);
}
</style>
