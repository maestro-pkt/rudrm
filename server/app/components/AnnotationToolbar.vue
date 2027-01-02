<script setup lang="ts">
/**
 * @module components/AnnotationToolbar
 * AnnotationToolbar: the viewer's second row, shown while annotating. Only
 * buttons: everything happens in the annotator it is given
 * (utils/annotations/annotator.ts). Buttons keep the text selection, because
 * the text tools act on it (hence mousedown.prevent on the bar).
 *
 * Used by pages/viewer/[id].vue while the annotator is open. It emits
 * `deleteAll`; the page asks for confirmation and does the deletion.
 */
import type { Annotator, Tool } from "~/utils/annotations/annotator";
import { ANNOTATION_COLORS } from "../../shared/annotations";

const props = defineProps<{ annotator: Annotator }>();
const emit = defineEmits<{ deleteAll: [] }>();
const s = props.annotator.state;

/** The tool buttons in order. `path` is the icon, drawn in a 20 by 20 viewBox. */
const TOOLS: { tool: Tool; label: string; title: string; path: string }[] = [
  {
    tool: "select",
    label: "Select",
    title: "Select, move or edit an annotation (Esc)",
    path: "M5 3l12 8-5.5 1L9 18z",
  },
  {
    tool: "highlight",
    label: "Highlight",
    title: "Highlight the text you select",
    path: "M4 17h12M6 13l7-8 3 3-7 7H6z",
  },
  {
    tool: "underline",
    label: "Underline",
    title: "Underline the text you select",
    path: "M6 4v6a4 4 0 008 0V4M4 17q6-2 12 0",
  },
  {
    tool: "callout",
    label: "Callout",
    title: "A label with an arrow to the selected text, or to where you click",
    path: "M8 3h9v6H8zM8 9l-4 7M3 12l1 4 4-1",
  },
  {
    tool: "note-l",
    label: "Left note",
    title:
      "A note in the left margin, beside the selected text or where you click",
    path: "M3 4h5v8H3zM11 5h6M11 9h6M11 13h6",
  },
  {
    tool: "note-r",
    label: "Right note",
    title:
      "A note in the right margin, beside the selected text or where you click",
    path: "M12 4h5v8h-5zM3 5h6M3 9h6M3 13h6",
  },
  {
    tool: "space",
    label: "Insert space",
    title: "Click between two lines to open blank space there",
    path: "M3 4h14M3 16h14M10 7v6M8 9l2-2 2 2M8 11l2 2 2-2",
  },
  {
    tool: "pen",
    label: "Pen",
    title: "Draw freehand",
    path: "M4 16l1-4 9-9 3 3-9 9z",
  },
  {
    tool: "arrow",
    label: "Arrow",
    title: "Draw an arrow",
    path: "M4 16L16 4M9 4h7v7",
  },
  {
    tool: "circle",
    label: "Circle",
    title: "Draw a circle",
    path: "M10 4a7 6 0 100 12 7 6 0 000-12",
  },
  { tool: "box", label: "Box", title: "Draw a box", path: "M3 5h14v10H3z" },
  {
    tool: "eraser",
    label: "Eraser",
    title: "Remove whatever you touch",
    path: "M8 16l-5-5 7-7 6 6-6 6zM7 7l6 6M8 16h9",
  },
];
/** The save state in words. "Saved" only once there is something to save. */
const status = computed(
  () =>
    ({
      saved: s.count ? "Saved" : "",
      saving: "Saving…",
      retrying: "Not saved yet. Trying again…",
      failed: `Not saved: ${s.message}`,
    })[s.status],
);
</script>

<template>
  <div
    class="ann-bar"
    role="toolbar"
    aria-label="Annotation tools"
    @mousedown.prevent
  >
    <template v-if="!s.readOnly">
      <div class="group">
        <button
          v-for="t in TOOLS"
          :key="t.tool"
          type="button"
          :title="t.title"
          :aria-label="t.label"
          :aria-pressed="s.tool === t.tool"
          :disabled="!s.visible"
          @click="annotator.setTool(t.tool)"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true"><path :d="t.path" /></svg>
        </button>
      </div>
      <div class="group" role="group" aria-label="Color">
        <button
          v-for="c in ANNOTATION_COLORS"
          :key="c"
          type="button"
          class="color"
          :data-color="c"
          :title="c === 'mono' ? 'black and white' : c"
          :aria-label="c === 'mono' ? 'black and white' : c"
          :aria-pressed="s.color === c"
          @click="annotator.setColor(c)"
        />
      </div>
      <div class="group">
        <button
          type="button"
          class="wide"
          :aria-pressed="!!s.marginL"
          title="Add or remove space on the left"
          @click="annotator.toggleMargin('l')"
        >
          Left margin
        </button>
        <button
          type="button"
          class="wide"
          :aria-pressed="!!s.marginR"
          title="Add or remove space on the right"
          @click="annotator.toggleMargin('r')"
        >
          Right margin
        </button>
      </div>
      <div class="group">
        <button
          type="button"
          class="wide"
          :disabled="!s.canUndo"
          title="Undo (Ctrl+Z)"
          @click="annotator.undo()"
        >
          Undo
        </button>
        <button
          type="button"
          class="wide"
          :disabled="!s.canRedo"
          title="Redo (Ctrl+Y)"
          @click="annotator.redo()"
        >
          Redo
        </button>
        <button
          type="button"
          class="wide"
          :disabled="!s.selected"
          title="Delete the selected annotation (Del)"
          @click="annotator.remove()"
        >
          Delete
        </button>
      </div>
    </template>
    <p v-else class="status">
      The owner has turned off annotating. You can still see yours.
    </p>
    <div class="group">
      <button
        type="button"
        class="wide"
        :aria-pressed="!s.visible"
        :title="s.visible ? 'Hide your annotations' : 'Show your annotations'"
        @click="annotator.setVisible(!s.visible)"
      >
        {{ s.visible ? "Hide" : "Show" }}
      </button>
      <button
        type="button"
        class="wide"
        :aria-pressed="s.listed"
        title="List all your annotations"
        @click="annotator.toggleList()"
      >
        List ({{ s.count }})
      </button>
      <button
        type="button"
        class="wide"
        :disabled="!s.count"
        title="Delete all your annotations on this item"
        @click="emit('deleteAll')"
      >
        Delete all…
      </button>
    </div>
    <p class="status" role="status" :data-status="s.status">{{ status }}</p>
  </div>
</template>

<style scoped>
.ann-bar {
  position: sticky;
  top: var(--pinned-top, 0);
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 1rem;
  padding: 0.4rem 1.5rem;
  background: var(--pq-paper);
  border-bottom: 1px solid var(--pq-line);
  font-family: var(--pq-sans);
}
.group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.2rem;
}
button {
  display: inline-grid;
  place-items: center;
  min-width: 2.1rem;
  height: 2.1rem;
  padding: 0 0.3rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--pq-ink);
  font: 600 0.85rem/1 var(--pq-sans);
  cursor: pointer;
}
button.wide {
  padding: 0 0.6rem;
}
button:hover:not(:disabled) {
  background: var(--pq-wash);
}
button[aria-pressed="true"] {
  border-color: var(--pq-ink);
  background: var(--pq-wash);
}
button:disabled {
  opacity: 0.4;
  cursor: default;
}
svg {
  width: 1.25rem;
  height: 1.25rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* The same colors as utils/annotations/render.ts. */
.color::before {
  content: "";
  width: 1.1rem;
  height: 1.1rem;
  border-radius: 50%;
  background: var(--c);
}
.color[data-color="amber"] {
  --c: light-dark(#e09a1a, #f0b45a);
}
.color[data-color="blue"] {
  --c: light-dark(#3b72c4, #78a9ef);
}
.color[data-color="green"] {
  --c: light-dark(#2f8f5b, #67c792);
}
.color[data-color="red"] {
  --c: light-dark(#c45a38, #ee8a6e);
}
.color[data-color="purple"] {
  --c: light-dark(#8657c8, #b998ef);
}
.color[data-color="mono"] {
  --c: light-dark(#000, #fff);
}
.status {
  margin: 0;
  font-size: 0.85rem;
  color: var(--pq-steel);
}
.status[data-status="failed"],
.status[data-status="retrying"] {
  color: var(--pq-danger);
}
/* Screen controls only: never on a printout. */
@media print {
  .ann-bar {
    display: none;
  }
}
</style>
