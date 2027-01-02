<script setup lang="ts">
/**
 * @module components/DraftSuggestions
 * Under the editor of a co-written draft: switch between editing and suggesting, and accept or
 * reject what was suggested (tiptap-track-changes). Protect is refused while any is undecided
 * (server/utils/document.ts). Co-writers share one document, so who suggested what is not
 * tamper-proof. Called by: components/DocumentEditor.vue.
 */
import type { Editor } from "@tiptap/vue-3";
import { getTrackedChanges } from "tiptap-track-changes";

const props = defineProps<{ editor: Editor; controls: HTMLElement | null }>();
const suggesting = ref(false);

/**
 * What there is to decide. The package gives every keystroke its own change, so neighbours of one
 * kind by one person are shown, accepted and rejected as one.
 */
const changes = computed(() => {
  void props.editor.state.doc; // recompute when the document changes
  const out: {
    ids: Set<string>;
    author: string;
    authorId: string;
    type: string;
    to: number;
    text: string;
  }[] = [];
  for (const c of getTrackedChanges(props.editor).sort(
    (a, b) => a.from - b.from,
  )) {
    const last = out.at(-1);
    if (
      last &&
      last.type === c.type &&
      last.authorId === c.authorId &&
      last.to === c.from
    ) {
      last.ids.add(c.changeId);
      last.to = c.to;
      last.text += c.text;
    } else {
      out.push({
        ids: new Set([c.changeId]),
        author: c.authorName,
        authorId: c.authorId,
        type: c.type,
        to: c.to,
        text: c.text,
      });
    }
  }
  return out;
});
const VERBS: Record<string, string> = { insertion: "add", deletion: "delete" };

function decide(ids: Set<string>, accept: boolean) {
  for (const id of ids)
    props.editor.commands[accept ? "acceptChange" : "rejectChange"](id);
}

function toggle() {
  suggesting.value = !suggesting.value;
  props.editor.commands.setTrackChangesMode(
    suggesting.value ? "suggest" : "edit",
  );
}
</script>

<template>
  <div class="suggestions">
    <Teleport v-if="controls" :to="controls">
      <div class="row">
        <Button
          label="Suggest changes"
          :severity="suggesting ? undefined : 'secondary'"
          :outlined="!suggesting"
          :aria-pressed="suggesting"
          @click="toggle"
        />
        <template v-if="changes.length">
          <Button
            label="Accept all"
            text
            size="small"
            @click="editor.commands.acceptAll()"
          />
          <Button
            label="Reject all"
            text
            size="small"
            @click="editor.commands.rejectAll()"
          />
        </template>
      </div>
    </Teleport>
    <ul v-if="changes.length" aria-label="Suggested changes">
      <li v-for="(c, i) in changes" :key="i" class="row">
        <span
          ><strong>{{ c.author }}</strong>:
          {{ VERBS[c.type] ?? "reformat" }} “{{ c.text }}”</span
        >
        <Button label="Accept" text size="small" @click="decide(c.ids, true)" />
        <Button
          label="Reject"
          text
          size="small"
          @click="decide(c.ids, false)"
        />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.suggestions {
  border-top: 1px solid var(--pq-line);
  padding: 0.6rem;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
ul {
  list-style: none;
  margin: 0.6rem 0 0;
  padding: 0;
}
</style>
