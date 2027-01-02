<script setup lang="ts">
/**
 * @module components/DraftBar
 * Above the editor on pages/content/new.vue: start a co-written draft, and for one, who is on it.
 * Only the owner invites, removes and deletes (api/drafts).
 */
import type { DraftSession } from "~/utils/draft-sync";

const props = defineProps<{ draft: DraftSession | null; error: string }>();
const emit = defineEmits<{ start: []; deleted: [] }>();
const confirm = useConfirm();
const toast = useToast();

type Person = { id: string; email: string; displayName: string };
const people = ref<Person[]>([]);
const pick = ref<Person | null>(null);
const info = shallowRef(props.draft?.info());
const members = computed(() => info.value?.members ?? []);
const uninvited = computed(() =>
  people.value.filter((p) => !members.value.some((m) => m.userId === p.id)),
);

watch(
  () => props.draft,
  async (draft) => {
    info.value = draft?.info();
    if (draft?.info().isOwner)
      people.value = await api<Person[]>("/api/users/directory").catch(
        () => [],
      );
  },
  { immediate: true },
);

/** Runs a member change, then reads the draft again. */
async function change(path: string, method: string, body?: unknown) {
  try {
    await api(`/api/drafts/${props.draft!.id}${path}`, { method, body });
    await props.draft!.reload();
    info.value = { ...props.draft!.info() };
  } catch (e) {
    toast.add({
      severity: "error",
      summary: "Not done",
      detail: (e as Error).message,
      life: 6000,
    });
  }
}
async function invite() {
  if (!pick.value) return;
  await change("/members", "POST", { email: pick.value.email });
  pick.value = null;
}

/** Called by: Delete draft. */
function remove() {
  confirm.require({
    header: "Delete this draft?",
    message: "It is removed for everyone writing it. This can't be undone.",
    acceptProps: { label: "Delete draft", severity: "danger" },
    rejectProps: { label: "Keep", severity: "secondary", text: true },
    accept: async () => {
      await api(`/api/drafts/${props.draft!.id}`, { method: "DELETE" });
      emit("deleted");
    },
  });
}
</script>

<template>
  <div class="draft">
    <p v-if="error" class="pq-error">Draft: {{ error }}</p>
    <div v-if="!draft" class="row">
      <Button
        label="Co-write as a draft"
        severity="secondary"
        outlined
        @click="emit('start')"
      />
      <small class="pq-muted"
        >Invite others to write this with you before you protect it. The server
        can read a draft until then.</small
      >
    </div>
    <template v-else-if="info">
      <p class="pq-muted">
        Draft, saved as you type. The server can read it until it is protected.
        <template v-if="!info.isOwner">Only its owner can protect it.</template>
      </p>
      <ul v-if="members.length" aria-label="Co-writers" class="row">
        <li v-for="m in members" :key="m.userId">
          {{ m.displayName }}
          <Button
            v-if="info.isOwner"
            :aria-label="`Remove ${m.displayName}`"
            :title="`Remove ${m.displayName}`"
            icon="pi pi-times"
            text
            size="small"
            @click="change(`/members/${m.userId}`, 'DELETE')"
          />
        </li>
      </ul>
      <div v-if="info.isOwner" class="row">
        <Select
          v-model="pick"
          :options="uninvited"
          option-label="displayName"
          filter
          :filter-fields="['displayName', 'email']"
          placeholder="Person to invite"
          aria-label="Person to invite"
          class="pick"
        >
          <template #option="{ option }"
            >{{ option.displayName }} ({{ option.email }})</template
          >
        </Select>
        <Button label="Invite" :disabled="!pick" @click="invite" />
        <Button label="Delete draft" severity="danger" text @click="remove" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.draft {
  margin-bottom: 1rem;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: center;
  margin: 0;
  padding: 0;
  list-style: none;
}
ul.row {
  margin-bottom: 0.6rem;
}
.pick {
  min-width: 16rem;
}
</style>
