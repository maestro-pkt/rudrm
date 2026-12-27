<script setup lang="ts">
/**
 * @module components/EditorRibbon
 * The document editor's toolbar as a ribbon: tabs of named groups, after docen's layout
 * (github.com/DemoMacro/docen, MIT). Page setup is the Layout tab; a co-written draft adds Review,
 * whose controls DraftComments and DraftSuggestions put into `review`; a table adds Table.
 * Called by: components/DocumentEditor.vue.
 */
import type { Editor } from "@tiptap/vue-3";
import { openCreateHyperlink } from "@docs.plus/extension-hyperlink";
import { ICONS, type IconName } from "~/utils/ribbon-icons";
import { IMAGE_TYPES } from "~/utils/image-types";
import { PAGE_TEXT_MAX, type PageInput } from "../../shared/page";

const props = defineProps<{ editor: Editor | undefined; draft: boolean }>();
const page = defineModel<PageInput | null>("page", { default: null });
const emit = defineEmits<{ images: [files: File[]] }>();
const review = ref<HTMLElement | null>(null);
defineExpose({ review });

const inTable = computed(() => !!props.editor?.isActive("table"));
const tabs = computed(() => ["Home", "Insert", "Layout", ...(props.draft ? ["Review"] : []), ...(inTable.value ? ["Table"] : [])]);
const chosen = ref("Home");
/** A tab that has gone (the cursor left the table) gives way to Home. */
const tab = computed(() => (tabs.value.includes(chosen.value) ? chosen.value : "Home"));
watch(tab, (t) => (chosen.value = t));
/** Left and right arrows move between the tabs. Called by: the tab buttons. */
function move(event: KeyboardEvent, step: number) {
  const next = (tabs.value.indexOf(tab.value) + step + tabs.value.length) % tabs.value.length;
  chosen.value = tabs.value[next]!;
  (event.currentTarget as HTMLElement).parentElement!.querySelectorAll<HTMLElement>('[role="tab"]')[next]!.focus();
}

const STYLES = [[0, "Normal"], [1, "Heading 1"], [2, "Heading 2"], [3, "Heading 3"]] as const;
const level = computed(() => [1, 2, 3].find((l) => props.editor?.isActive("heading", { level: l })) ?? 0);
/** Called by: the style buttons. */
function setStyle(l: 0 | 1 | 2 | 3) {
  const chain = props.editor!.chain().focus();
  (l ? chain.setHeading({ level: l }) : chain.setParagraph()).run();
}

const FONTS = [["", "Sans"], ["'RUDRM Serif', serif", "Serif"], ["'RUDRM Mono', monospace", "Mono"]];
const SIZES = ["", "11px", "13px", "15px", "18px", "24px", "32px", "48px"];
const SPACINGS = ["", "1.15", "1.5", "2", "2.5"];
const textStyle = computed(() => props.editor?.getAttributes("textStyle") ?? {});
const spacing = computed(() => (props.editor?.getAttributes("paragraph").lineSpacing || props.editor?.getAttributes("heading").lineSpacing) ?? "");
/** The chosen value of a list or color box. Called by: the handlers in the template. */
const picked = (event: Event) => (event.target as HTMLInputElement).value;
/** Called by: the font and size lists; an empty value goes back to the default. */
function setTextStyle(key: "fontFamily" | "fontSize", value: string) {
  props.editor!.chain().focus().setMark("textStyle", { [key]: value || null }).removeEmptyTextStyle().run();
}

/** Called by: the page size list; no size means no pages. */
function setPageSize(size: string) {
  page.value = size
    ? { landscape: false, margin: "normal", header: "", footer: "", ...page.value, size: size as PageInput["size"] }
    : null;
}

const noting = ref(false);
const noteText = ref("");
/** Adds a footnote at the cursor, or changes the selected one (empty removes it). Called by: its form. */
function applyFootnote() {
  const e = props.editor!;
  const text = noteText.value.trim();
  const chain = e.chain().focus();
  if (e.isActive("footnote")) (text ? chain.updateAttributes("footnote", { text }) : chain.deleteSelection()).run();
  else if (text) chain.insertContentAt(e.state.selection.to, { type: "footnote", attrs: { text } }).run();
  noting.value = false;
}

const picker = ref<HTMLInputElement | null>(null);
/** Called by: the file picker's change event. */
function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files) emit("images", [...input.files]);
  input.value = ""; // so that the same file can be picked again
}

/** A button: its icon, name, what it marks as active, and what it does. `label` shows under large ones. */
type Action = { icon: IconName; name: string; label?: string; key?: string; is?: string | Record<string, string>; run: (e: Editor) => void };
const HISTORY: Action[] = [
  { icon: "undo", name: "Undo", key: "Ctrl+Z", run: (e) => e.chain().focus().undo().run() },
  { icon: "redo", name: "Redo", key: "Ctrl+Y", run: (e) => e.chain().focus().redo().run() },
];
const MARKS: Action[] = [
  { icon: "bold", name: "Bold", key: "Ctrl+B", is: "bold", run: (e) => e.chain().focus().toggleBold().run() },
  { icon: "italic", name: "Italic", key: "Ctrl+I", is: "italic", run: (e) => e.chain().focus().toggleItalic().run() },
  { icon: "underline", name: "Underline", key: "Ctrl+U", is: "underline", run: (e) => e.chain().focus().toggleUnderline().run() },
  { icon: "strike", name: "Strikethrough", is: "strike", run: (e) => e.chain().focus().toggleStrike().run() },
  { icon: "subscript", name: "Subscript", is: "subscript", run: (e) => e.chain().focus().toggleSubscript().run() },
  { icon: "superscript", name: "Superscript", is: "superscript", run: (e) => e.chain().focus().toggleSuperscript().run() },
  { icon: "code", name: "Inline code", is: "inlineCode", run: (e) => e.chain().focus().toggleInlineCode().run() },
  { icon: "clear", name: "Clear formatting", run: (e) => e.chain().focus().unsetAllMarks().clearNodes().run() },
];
const LISTS: Action[] = [
  { icon: "bullets", name: "Bulleted list", is: "bulletList", run: (e) => e.chain().focus().toggleBulletList().run() },
  { icon: "numbers", name: "Numbered list", is: "orderedList", run: (e) => e.chain().focus().toggleOrderedList().run() },
  { icon: "tasks", name: "Task list", is: "taskList", run: (e) => e.chain().focus().toggleTaskList().run() },
  { icon: "outdent", name: "Indent less", run: (e) => e.chain().focus().indentBy(-1).run() },
  { icon: "indent", name: "Indent more", run: (e) => e.chain().focus().indentBy(1).run() },
  { icon: "quote", name: "Quote", is: "blockquote", run: (e) => e.chain().focus().toggleBlockquote().run() },
  { icon: "codeBlock", name: "Code block", is: "codeBlock", run: (e) => e.chain().focus().toggleCodeBlock().run() },
];
const ALIGNMENTS: Action[] = (["left", "center", "right", "justify"] as const).map((al) => ({
  icon: al, name: `Align ${al}`, is: { textAlign: al }, run: (e: Editor) => e.chain().focus().setTextAlign(al).run(),
}));
const INSERTS: { title: string; actions: Action[] }[] = [
  { title: "Tables", actions: [{ icon: "table", label: "Table", name: "Add a table", run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }] },
  { title: "Illustrations", actions: [
    { icon: "image", label: "Picture", name: "Add an image", run: () => picker.value?.click() },
    { icon: "diagram", label: "Diagram", name: "Diagram", run: (e) => e.chain().focus().insertMermaid("flowchart LR\n  A[Start] --> B[End]").run() },
  ] },
  { title: "Links and notes", actions: [
    { icon: "link", label: "Link", name: "Link", is: "hyperlink", run: (e) => { openCreateHyperlink(e); } },
    { icon: "footnote", label: "Footnote", name: "Footnote", run: (e) => { noteText.value = e.getAttributes("footnote").text ?? ""; noting.value = !noting.value; } },
  ] },
  { title: "Pages", actions: [{ icon: "pageBreak", label: "Page break", name: "Page break", run: (e) => e.chain().focus().setPageBreak().run() }] },
];
const TABLE: { title: string; actions: Action[] }[] = [
  { title: "Rows and columns", actions: [
    { icon: "rowAdd", label: "Row below", name: "Add a row below", run: (e) => e.chain().focus().addRowAfter().run() },
    { icon: "columnAdd", label: "Column right", name: "Add a column to the right", run: (e) => e.chain().focus().addColumnAfter().run() },
    { icon: "rowDelete", label: "Delete row", name: "Delete the row", run: (e) => e.chain().focus().deleteRow().run() },
    { icon: "columnDelete", label: "Delete column", name: "Delete the column", run: (e) => e.chain().focus().deleteColumn().run() },
  ] },
  { title: "Table", actions: [
    { icon: "merge", label: "Merge / split", name: "Merge or split cells", run: (e) => e.chain().focus().mergeOrSplit().run() },
    { icon: "tableDelete", label: "Delete table", name: "Delete the table", run: (e) => e.chain().focus().deleteTable().run() },
  ] },
];
const pressed = (a: Action) => (a.is ? !!props.editor?.isActive(a.is as string) : undefined);
const tooltip = (a: Action) => (a.key ? `${a.name} (${a.key})` : a.name);
/** A click on a button must not take the selection out of the text. Called by: the mousedown handler. */
function keepSelection(event: MouseEvent) {
  if ((event.target as Element).closest("button")) event.preventDefault();
}
</script>

<template>
  <div class="ribbon" role="toolbar" aria-label="Formatting" @mousedown="keepSelection">
    <div class="strip">
      <span class="history">
        <button v-for="a in HISTORY" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" @click="editor && a.run(editor)">
          <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
        </button>
      </span>
      <div role="tablist" aria-label="Ribbon">
        <button v-for="t in tabs" :id="`ribbon-${t}`" :key="t" type="button" role="tab" :title="t" :aria-selected="tab === t" :aria-controls="`panel-${t}`"
                :tabindex="tab === t ? 0 : -1" @click="chosen = t" @keydown.right.prevent="move($event, 1)" @keydown.left.prevent="move($event, -1)">{{ t }}</button>
      </div>
    </div>

    <div v-show="tab === 'Home'" id="panel-Home" class="panel" role="tabpanel" aria-labelledby="ribbon-Home">
      <div class="group" role="group" aria-label="Font">
        <div class="rows">
          <div class="row">
            <select aria-label="Font" title="Font" :value="textStyle.fontFamily ?? ''" :disabled="!editor" @change="setTextStyle('fontFamily', picked($event))">
              <option v-for="[value, label] in FONTS" :key="label" :value="value">{{ label }}</option>
            </select>
            <select aria-label="Font size" title="Font size" :value="textStyle.fontSize ?? ''" :disabled="!editor" @change="setTextStyle('fontSize', picked($event))">
              <option v-for="size in SIZES" :key="size" :value="size">{{ size ? size.replace("px", "") : "Size" }}</option>
            </select>
            <label class="swatch" title="Text color"><span class="icon" aria-hidden="true" v-html="ICONS.textColor" />
              <input type="color" aria-label="Text color" :disabled="!editor" @input="editor!.chain().focus().setColor(picked($event)).run()">
            </label>
            <label class="swatch" title="Highlight color"><span class="icon" aria-hidden="true" v-html="ICONS.highlight" />
              <input type="color" aria-label="Highlight color" value="#ffe08a" :disabled="!editor" @input="editor!.chain().focus().setHighlight({ color: picked($event) }).run()">
            </label>
          </div>
          <div class="row">
            <button v-for="a in MARKS" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" :aria-pressed="pressed(a)" @click="editor && a.run(editor)">
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
          </div>
        </div>
        <span class="caption">Font</span>
      </div>
      <div class="group" role="group" aria-label="Paragraph">
        <div class="rows">
          <div class="row">
            <button v-for="a in LISTS" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" :aria-pressed="pressed(a)" @click="editor && a.run(editor)">
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
          </div>
          <div class="row">
            <button v-for="a in ALIGNMENTS" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" :aria-pressed="pressed(a)" @click="editor && a.run(editor)">
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
            <select aria-label="Line spacing" title="Line spacing" :value="spacing" :disabled="!editor" @change="editor!.chain().focus().setLineSpacing(picked($event) || null).run()">
              <option v-for="s in SPACINGS" :key="s" :value="s">{{ s || "Spacing" }}</option>
            </select>
          </div>
        </div>
        <span class="caption">Paragraph</span>
      </div>
      <div class="group" role="group" aria-label="Styles">
        <div class="rows gallery">
          <button v-for="[l, name] in STYLES" :key="l" type="button" :class="`h${l}`" :title="name" :disabled="!editor" :aria-pressed="!!editor && level === l" @click="setStyle(l)">{{ name }}</button>
        </div>
        <span class="caption">Styles</span>
      </div>
    </div>

    <div v-show="tab === 'Insert'" id="panel-Insert" class="panel" role="tabpanel" aria-labelledby="ribbon-Insert">
      <div v-for="group in INSERTS" :key="group.title" class="group" role="group" :aria-label="group.title">
        <div class="rows large">
          <button v-for="a in group.actions" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" :aria-pressed="pressed(a)" @click="editor && a.run(editor)">
            <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />{{ a.label }}
          </button>
        </div>
        <span class="caption">{{ group.title }}</span>
      </div>
      <form v-if="noting" class="group note" @submit.prevent="applyFootnote">
        <div class="rows row">
          <input v-model="noteText" maxlength="1000" aria-label="Footnote text" placeholder="Footnote">
          <button type="submit" title="Add the footnote (empty removes a selected one)">Add</button>
        </div>
        <span class="caption">Footnote</span>
      </form>
    </div>

    <div v-show="tab === 'Layout'" id="panel-Layout" class="panel" role="tabpanel" aria-labelledby="ribbon-Layout">
      <div class="group" role="group" aria-label="Page setup">
        <div class="rows row">
          <select aria-label="Page size" title="Page size" :value="page?.size ?? ''" @change="setPageSize(picked($event))">
            <option value="">No pages</option>
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
          </select>
          <template v-if="page">
            <select v-model="page.landscape" aria-label="Orientation" title="Orientation">
              <option :value="false">Portrait</option>
              <option :value="true">Landscape</option>
            </select>
            <select v-model="page.margin" aria-label="Margins" title="Margins">
              <option value="normal">Normal margins</option>
              <option value="narrow">Narrow margins</option>
              <option value="wide">Wide margins</option>
            </select>
          </template>
        </div>
        <span class="caption">Page setup</span>
      </div>
      <div v-if="page" class="group" role="group" aria-label="Page text">
        <div class="rows">
          <input v-model="page.header" :maxlength="PAGE_TEXT_MAX" aria-label="Header" title="Header on every page" placeholder="Header">
          <input v-model="page.footer" :maxlength="PAGE_TEXT_MAX" aria-label="Footer" title="Footer on every page" placeholder="Footer">
        </div>
        <span class="caption">Page text</span>
      </div>
    </div>

    <div v-if="draft" v-show="tab === 'Review'" id="panel-Review" class="panel" role="tabpanel" aria-labelledby="ribbon-Review">
      <div ref="review" class="review" />
    </div>

    <div v-if="inTable" v-show="tab === 'Table'" id="panel-Table" class="panel" role="tabpanel" aria-labelledby="ribbon-Table">
      <div v-for="group in TABLE" :key="group.title" class="group" role="group" :aria-label="group.title">
        <div class="rows large">
          <button v-for="a in group.actions" :key="a.name" type="button" :aria-label="a.name" :title="tooltip(a)" :disabled="!editor" @click="editor && a.run(editor)">
            <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />{{ a.label }}
          </button>
        </div>
        <span class="caption">{{ group.title }}</span>
      </div>
    </div>

    <input ref="picker" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="onPicked">
  </div>
</template>

<style scoped>
.ribbon { position: sticky; top: 0; z-index: 1; background: var(--pq-paper); border-bottom: 1px solid var(--pq-line); border-radius: 6px 6px 0 0; }
.strip { display: flex; align-items: center; gap: 0.75rem; padding: 0 0.6rem; background: var(--pq-wash); border-radius: 6px 6px 0 0; }
[role="tablist"] { display: flex; }
[role="tab"] { height: 2.4rem; padding: 0 0.9rem; border-radius: 0; border-width: 0 0 3px; }
[role="tab"][aria-selected="true"] { border-bottom-color: var(--pq-brand); font-weight: 700; }
.history { display: flex; }
.panel { display: flex; flex-wrap: wrap; min-height: 6.4rem; }
.group { display: flex; flex-direction: column; justify-content: space-between; gap: 0.2rem; padding: 0.4rem 0.6rem 0.2rem; border-right: 1px solid var(--pq-line); }
.rows { display: flex; flex-direction: column; justify-content: center; gap: 0.25rem; flex: 1; }
.row, .rows.row, .rows.large { display: flex; flex-direction: row; align-items: center; gap: 0.15rem; }
.caption { text-align: center; font-size: 0.7rem; color: var(--pq-steel); }
button, select, input:not([type="color"]) {
  height: 2rem; border: 1px solid transparent; border-radius: 4px; background: none; color: inherit; font: inherit; font-size: 0.875rem;
}
button { min-width: 2rem; padding: 0 0.3rem; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
select, input:not([type="color"]) { border-color: var(--pq-line); }
input:not([type="color"]) { padding: 0 0.5rem; min-width: 16rem; }
select { cursor: pointer; }
option { background: var(--pq-paper); }
button:hover:not(:disabled) { background: var(--pq-wash); }
button:disabled { opacity: 0.45; cursor: default; }
.panel button[aria-pressed="true"] { background: color-mix(in srgb, var(--pq-brand) 30%, transparent); border-color: var(--pq-brand); }
.large button { flex-direction: column; height: 4.2rem; min-width: 4rem; gap: 0.3rem; font-size: 0.75rem; }
.gallery { flex-direction: row; align-items: center; }
.gallery button { height: 3.4rem; min-width: 5.5rem; border-color: var(--pq-line); }
.gallery .h1 { font-size: 1.15rem; font-weight: 700; }
.gallery .h2 { font-size: 1rem; font-weight: 700; }
.gallery .h3 { font-weight: 700; }
.icon { display: inline-flex; }
.icon :deep(svg) { fill: currentColor; }
.swatch { display: inline-flex; align-items: center; gap: 0.2rem; padding-left: 0.3rem; }
.swatch input { width: 1.4rem; height: 1.4rem; padding: 0; border: 0; background: none; }
.review { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; padding: 0.6rem; flex: 1; }
.review :deep(form) { display: flex; gap: 0.5rem; flex: 1; min-width: 20rem; }
.review :deep(.row) { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
</style>
