<script setup lang="ts">
/**
 * @module components/DraftComments
 * Under the editor of a co-written draft: comment on selected words, answer, resolve, delete.
 * Called by: components/DocumentEditor.vue.
 */
import type { Editor } from "@tiptap/vue-3";
import { draftListeners, type DraftPush } from "~/composables/useDrmEvents";
import type { DraftSession } from "~/utils/draft-sync";

const props = defineProps<{
  draft: DraftSession;
  editor: Editor;
  controls: HTMLElement | null;
}>();
const toast = useToast();

type Remark = {
  id: string;
  threadId: string;
  author: string;
  text: string;
  resolved: boolean;
  mine: boolean;
  createdAt: string;
};
const remarks = ref<Remark[]>([]);
const url = `/api/drafts/${props.draft.id}/comments`;
const fresh = ref("");
const replies = ref<Record<string, string>>({});
const selected = computed(() => !props.editor.state.selection.empty);

const threads = computed(() => {
  const byThread = new Map<string, Remark[]>();
  for (const r of remarks.value)
    byThread.set(r.threadId, [...(byThread.get(r.threadId) ?? []), r]);
  return [...byThread].map(([id, list]) => ({
    id,
    list,
    resolved: list.every((r) => r.resolved),
  }));
});

// A resolved thread's words are no longer highlighted.
useHead({
  style: [
    {
      innerHTML: () =>
        threads.value
          .filter((t) => t.resolved)
          .map(
            (t) =>
              `.ProseMirror [data-comment="${t.id}"] { background: none; }`,
          )
          .join("\n"),
    },
  ],
});

async function load() {
  remarks.value = await api<Remark[]>(url).catch(() => remarks.value);
}
const listen = (e: DraftPush | "reconnected") => {
  if (e === "reconnected" || (e.draftId === props.draft.id && e.comments))
    void load();
};
onMounted(() => {
  draftListeners.add(listen);
  void load();
});
onBeforeUnmount(() => draftListeners.delete(listen));

/** Calls the server, then reads the list again. */
async function change(path: string, method: string, body?: unknown) {
  try {
    await api(`${url}${path}`, { method, body });
    await load();
    return true;
  } catch (e) {
    toast.add({
      severity: "error",
      summary: "Not done",
      detail: (e as Error).message,
      life: 6000,
    });
    return false;
  }
}

/** Called by: the new-comment form. */
async function start() {
  const text = fresh.value.trim();
  const { from, to } = props.editor.state.selection;
  if (!text || from === to) return;
  const id = crypto.randomUUID();
  // the mark first: the editor's positions may move while the server answers
  props.editor
    .chain()
    .setTextSelection({ from, to })
    .setMark("comment", { id })
    .run();
  if (await change("", "POST", { threadId: id, text })) fresh.value = "";
}
async function reply(threadId: string) {
  const text = replies.value[threadId]?.trim();
  if (text && (await change("", "POST", { threadId, text })))
    replies.value[threadId] = "";
}
/** Deletes a remark, and with the last one of a thread its highlight. */
async function remove(r: Remark) {
  if (
    !(await change(`/${r.id}`, "DELETE")) ||
    remarks.value.some((x) => x.threadId === r.threadId)
  )
    return;
  const { state, view } = props.editor;
  const tr = state.tr;
  state.doc.descendants((node, pos) => {
    for (const mark of node.marks)
      if (mark.type.name === "comment" && mark.attrs.id === r.threadId)
        tr.removeMark(pos, pos + node.nodeSize, mark);
  });
  view.dispatch(tr);
}
</script>

<template>
  <div class="comments">
    <Teleport v-if="controls" :to="controls">
      <form @submit.prevent="start">
        <InputText
          v-model="fresh"
          maxlength="2000"
          aria-label="New comment"
          placeholder="Select some words, then comment on them"
          fluid
        />
        <Button
          type="submit"
          label="Comment on selection"
          severity="secondary"
          outlined
          :disabled="!selected || !fresh.trim()"
        />
      </form>
    </Teleport>
    <ul v-if="threads.length" aria-label="Comments">
      <li v-for="t in threads" :key="t.id" :class="{ resolved: t.resolved }">
        <p v-for="r in t.list" :key="r.id">
          <strong>{{ r.author }}</strong> <span class="pq-muted">{{
            fmtDate(r.createdAt)
          }}</span>
          <Button
            v-if="r.mine || draft.info().isOwner"
            aria-label="Delete comment"
            title="Delete comment"
            icon="pi pi-times"
            text
            size="small"
            @click="remove(r)"
          />
          <br />{{ r.text }}
        </p>
        <div v-if="t.resolved" class="row">
          <span class="pq-muted">Resolved</span>
          <Button
            label="Reopen"
            text
            size="small"
            @click="change(`/${t.id}`, 'PATCH', { resolved: false })"
          />
        </div>
        <form v-else @submit.prevent="reply(t.id)">
          <InputText
            v-model="replies[t.id]"
            maxlength="2000"
            aria-label="Reply"
            placeholder="Reply"
            fluid
          />
          <Button type="submit" label="Send reply" text size="small" />
          <Button
            label="Resolve"
            text
            size="small"
            @click="change(`/${t.id}`, 'PATCH', { resolved: true })"
          />
        </form>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.comments {
  border-top: 1px solid var(--pq-line);
  padding: 0.6rem;
}
form,
.row {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
ul {
  list-style: none;
  margin: 0.6rem 0 0;
  padding: 0;
}
li {
  border-left: 3px solid var(--pq-gold);
  padding: 0 0 0.4rem 0.6rem;
  margin-bottom: 0.6rem;
}
li.resolved {
  border-color: var(--pq-line);
  opacity: 0.7;
}
p {
  margin: 0 0 0.4rem;
  white-space: pre-wrap;
}
</style>
