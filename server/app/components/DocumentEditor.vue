<script setup lang="ts">
/**
 * @module components/DocumentEditor
 * The document editor of pages/content/new.vue: Tiptap (MIT parts only) with a toolbar.
 * `v-model` is the editor's HTML, which server/utils/document.ts parses against its
 * allowlist, so anything added here needs support there, in the viewer and in the add-ins.
 * Pictures go in as data: URLs - the server never fetches a URL.
 * `injectCSS` is off because the Content-Security-Policy refuses injected styles; the
 * editor's own base rules are in this file.
 */
import { EditorContent, useEditor, type Editor } from "@tiptap/vue-3";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import FileHandler from "@tiptap/extension-file-handler";
import { TextStyleKit } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import TextAlign from "@tiptap/extension-text-align";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { DraftSession } from "~/utils/draft-sync";
import { Comment } from "~/utils/comment-mark";
import { Hyperlink, openCreateHyperlink } from "@docs.plus/extension-hyperlink";
import { Indent } from "@docs.plus/extension-indent";
import { InlineCode } from "@docs.plus/extension-inline-code";
import { Mermaid } from "@docs.plus/extension-mermaid";
import "@docs.plus/extension-hyperlink/styles.css";
import "@docs.plus/extension-mermaid/styles.css";
import { TrackChangesExtension } from "tiptap-track-changes";
import { BlockStyle, Footnote, PageBreak, Pages } from "~/utils/editor-extensions";
import { PAGE_STYLE } from "~/utils/paginate";
import { PAGE_TEXT_MAX, type PageInput } from "../../shared/page";

const model = defineModel<string>({ required: true });
/**
 * `draft`: a co-written document, whose text the editor shares; `seed` fills one just started;
 * `writer` is the name on this person's caret. A change of draft needs a new editor (`:key`).
 */
const props = defineProps<{ labelledby: string; draft?: DraftSession | null; seed?: string; writer?: string; writerId?: string }>();
const CARETS = ["#c0392b", "#2e86c1", "#1e8449", "#8e44ad", "#b9770e", "#117a65"];
/** The page setup with header and footer; null = one continuous column. */
const page = defineModel<PageInput | null>("page", { required: true });
// As an element, not a <style> block: scoped CSS would not reach ProseMirror's own DOM.
useHead({ style: [{ innerHTML: PAGE_STYLE }] });
// Without pages the marks are still numbered.


const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const picker = ref<HTMLInputElement | null>(null);

const editor = useEditor({
  content: props.draft ? undefined : model.value,
  injectCSS: false,
  extensions: [
    // A shared document has its own undo, which takes back only your own changes.
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, horizontalRule: false, link: false, code: false, ...(props.draft ? { undoRedo: false } : {}) }),
    Hyperlink,
    InlineCode,
    // A tab character at the start of a line, which the server keeps (utils/document.ts).
    Indent.configure({ indentChars: "\t" }),
    Mermaid,
    ...(props.draft ? [
      TrackChangesExtension.configure({ author: { id: props.writerId ?? "", name: props.writer ?? "", color: CARETS[props.draft.doc.clientID % CARETS.length]! } }),
      Collaboration.configure({ document: props.draft.doc }),
      CollaborationCaret.configure({ provider: props.draft, user: { name: props.writer ?? "", color: CARETS[props.draft.doc.clientID % CARETS.length] } }),
    ] : []),
    TextStyleKit.configure({ lineHeight: false }),
    Highlight.configure({ multicolor: true }),
    Subscript,
    Superscript,
    TextAlign.configure({ types: ["paragraph", "heading"] }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true } }),
    BlockStyle,
    PageBreak,
    Footnote,
    Comment,
    Pages.configure({ current: () => page.value }),
    Image.configure({ allowBase64: true }),
    FileHandler.configure({
      allowedMimeTypes: IMAGE_TYPES,
      onPaste: (e, files) => void addImages(e, files),
      onDrop: (e, files, pos) => void addImages(e, files, pos),
    }),
  ],
  onCreate: ({ editor: e }) => {
    if (!props.draft) return;
    if (props.seed && e.isEmpty) e.commands.setContent(props.seed, { parseOptions: { preserveWhitespace: "full" } });
    model.value = e.isEmpty ? "" : e.getHTML();
  },
  onUpdate: ({ editor: e }) => { model.value = e.isEmpty ? "" : e.getHTML(); },
});

watch(page, () => editor.value?.commands.repaginate(), { deep: true });

/** Called by: the page size list; no size means no pages. */
function setPageSize(size: string) {
  page.value = size
    ? { landscape: false, margin: "normal", header: "", footer: "", ...page.value, size: size as PageInput["size"] }
    : null;
}

/** Puts picture files into the document. Called by: the toolbar's file picker, paste and drop. */
async function addImages(e: Editor, files: File[], at?: number) {
  for (const file of files) {
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    e.chain().focus().insertContentAt(at ?? e.state.selection, { type: "image", attrs: { src } }).run();
  }
}

/** Called by: the file picker's change event. */
function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  if (editor.value && input.files) void addImages(editor.value, [...input.files]);
  input.value = ""; // so that the same file can be picked again
}

const STYLES = [["0", "Normal"], ["1", "Heading 1"], ["2", "Heading 2"], ["3", "Heading 3"]];
const style = computed(() => String([1, 2, 3].find((level) => editor.value?.isActive("heading", { level })) ?? 0));
/** Called by: the paragraph style list. */
function setStyle(event: Event) {
  const level = Number((event.target as HTMLSelectElement).value) as 0 | 1 | 2 | 3;
  const chain = editor.value!.chain().focus();
  (level ? chain.setHeading({ level }) : chain.setParagraph()).run();
}

const FONTS = [["", "Sans"], ["'RUDRM Serif', serif", "Serif"], ["'RUDRM Mono', monospace", "Mono"]];
const SIZES = ["", "11px", "13px", "15px", "18px", "24px", "32px", "48px"];
const SPACINGS = ["", "1.15", "1.5", "2", "2.5"];
const textStyle = computed(() => editor.value?.getAttributes("textStyle") ?? {});
const spacing = computed(() => (editor.value?.getAttributes("paragraph").lineSpacing || editor.value?.getAttributes("heading").lineSpacing) ?? "");
/** The chosen value of a toolbar list or color box. Called by: the handlers in the template. */
const picked = (event: Event) => (event.target as HTMLInputElement).value;
/** Called by: the font and size lists; an empty value goes back to the default. */
function setTextStyle(key: "fontFamily" | "fontSize", value: string) {
  editor.value!.chain().focus().setMark("textStyle", { [key]: value || null }).removeEmptyTextStyle().run();
}
const noting = ref(false);
const noteText = ref("");
/** Adds a footnote at the cursor, or changes the selected one (empty removes it). Called by: its form. */
function applyFootnote() {
  const e = editor.value!;
  const text = noteText.value.trim();
  const chain = e.chain().focus();
  if (e.isActive("footnote")) (text ? chain.updateAttributes("footnote", { text }) : chain.deleteSelection()).run();
  else if (text) chain.insertContentAt(e.state.selection.to, { type: "footnote", attrs: { text } }).run();
  noting.value = false;
}

/** The toolbar's buttons, grouped: icon or letter, name, what it marks as active, what it does. */
const GROUPS = [
  [
    { text: "B", name: "Bold", key: "Ctrl+B", is: "bold", run: (e: Editor) => e.chain().focus().toggleBold().run() },
    { text: "I", name: "Italic", key: "Ctrl+I", is: "italic", run: (e: Editor) => e.chain().focus().toggleItalic().run() },
    { text: "U", name: "Underline", key: "Ctrl+U", is: "underline", run: (e: Editor) => e.chain().focus().toggleUnderline().run() },
    { text: "S", name: "Strikethrough", is: "strike", run: (e: Editor) => e.chain().focus().toggleStrike().run() },
    { text: "<>", name: "Inline code", is: "inlineCode", run: (e: Editor) => e.chain().focus().toggleInlineCode().run() },
    { text: "x₂", name: "Subscript", is: "subscript", run: (e: Editor) => e.chain().focus().toggleSubscript().run() },
    { text: "x²", name: "Superscript", is: "superscript", run: (e: Editor) => e.chain().focus().toggleSuperscript().run() },
    { text: "Link", name: "Link", is: "hyperlink", run: (e: Editor) => { openCreateHyperlink(e); } },
  ],
  [
    ...["left", "center", "right", "justify"].map((al) => ({
      text: { left: "⇤", center: "↔", right: "⇥", justify: "≡" }[al]!, name: `Align ${al}`, is: { textAlign: al },
      run: (e: Editor) => e.chain().focus().setTextAlign(al).run(),
    })),
    { text: "⇽", name: "Indent less", run: (e: Editor) => e.chain().focus().indentBy(-1).run() },
    { text: "⇾", name: "Indent more", run: (e: Editor) => e.chain().focus().indentBy(1).run() },
  ],
  [
    { text: "• List", name: "Bulleted list", is: "bulletList", run: (e: Editor) => e.chain().focus().toggleBulletList().run() },
    { text: "1. List", name: "Numbered list", is: "orderedList", run: (e: Editor) => e.chain().focus().toggleOrderedList().run() },
    { text: "☑ List", name: "Task list", is: "taskList", run: (e: Editor) => e.chain().focus().toggleTaskList().run() },
    { text: "Quote", name: "Quote", is: "blockquote", run: (e: Editor) => e.chain().focus().toggleBlockquote().run() },
    { text: "Code", name: "Code block", is: "codeBlock", run: (e: Editor) => e.chain().focus().toggleCodeBlock().run() },
  ],
  [
    { text: "Image", name: "Add an image", run: () => picker.value?.click() },
    { text: "Table", name: "Add a table", run: (e: Editor) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { text: "Footnote", name: "Footnote", run: (e: Editor) => { noteText.value = e.getAttributes("footnote").text ?? ""; noting.value = !noting.value; } },
    { text: "Diagram", name: "Diagram", run: (e: Editor) => e.chain().focus().insertMermaid("flowchart LR\n  A[Start] --> B[End]").run() },
    { text: "Page break", name: "Page break", run: (e: Editor) => e.chain().focus().setPageBreak().run() },
    { text: "Undo", name: "Undo", run: (e: Editor) => e.chain().focus().undo().run() },
    { text: "Redo", name: "Redo", run: (e: Editor) => e.chain().focus().redo().run() },
    { text: "Clear", name: "Clear formatting", run: (e: Editor) => e.chain().focus().unsetAllMarks().clearNodes().run() },
  ],
];
const TABLE_ACTIONS = [
  ["+ Row", "Add a row below", "addRowAfter"], ["− Row", "Delete the row", "deleteRow"],
  ["+ Column", "Add a column to the right", "addColumnAfter"], ["− Column", "Delete the column", "deleteColumn"],
  ["Merge", "Merge or split cells", "mergeOrSplit"], ["− Table", "Delete the table", "deleteTable"],
] as const;
</script>

<template>
  <div class="doc-editor">
    <div class="bar" role="toolbar" aria-label="Formatting" @mousedown="($event.target as HTMLElement).tagName === 'BUTTON' && $event.preventDefault()">
      <select aria-label="Paragraph style" title="Paragraph style" :value="style" :disabled="!editor" @change="setStyle">
        <option v-for="[value, label] in STYLES" :key="value" :value="value">{{ label }}</option>
      </select>
      <select aria-label="Font" title="Font" :value="textStyle.fontFamily ?? ''" :disabled="!editor" @change="setTextStyle('fontFamily', picked($event))">
        <option v-for="[value, label] in FONTS" :key="label" :value="value">{{ label }}</option>
      </select>
      <select aria-label="Font size" title="Font size" :value="textStyle.fontSize ?? ''" :disabled="!editor" @change="setTextStyle('fontSize', picked($event))">
        <option v-for="size in SIZES" :key="size" :value="size">{{ size ? size.replace("px", "") : "Size" }}</option>
      </select>
      <select aria-label="Line spacing" title="Line spacing" :value="spacing" :disabled="!editor" @change="editor!.chain().focus().setLineSpacing(picked($event) || null).run()">
        <option v-for="s in SPACINGS" :key="s" :value="s">{{ s || "Spacing" }}</option>
      </select>
      <label class="swatch" title="Text color">A
        <input type="color" aria-label="Text color" :disabled="!editor" @input="editor!.chain().focus().setColor(picked($event)).run()">
      </label>
      <label class="swatch" title="Highlight color">▮
        <input type="color" aria-label="Highlight color" value="#ffe08a" :disabled="!editor" @input="editor!.chain().focus().setHighlight({ color: picked($event) }).run()">
      </label>
      <span v-for="(group, i) in GROUPS" :key="i" class="group">
        <button v-for="b in group" :key="b.name" type="button" :data-mark="typeof b.is === 'string' ? b.is : undefined" :aria-label="b.name"
                :title="b.key ? `${b.name} (${b.key})` : b.name" :disabled="!editor"
                :aria-pressed="b.is ? !!editor?.isActive(b.is as string) : undefined" @click="editor && b.run(editor)">{{ b.text }}</button>
      </span>
      <span v-if="editor?.isActive('table')" class="group">
        <button v-for="[text, name, command] in TABLE_ACTIONS" :key="command" type="button" :aria-label="name" :title="name"
                @click="editor.chain().focus()[command]().run()">{{ text }}</button>
      </span>
      <form v-if="noting" class="group" @submit.prevent="applyFootnote">
        <input v-model="noteText" maxlength="1000" class="link" aria-label="Footnote text" placeholder="Footnote">
        <button type="submit" title="Add the footnote (empty removes a selected one)">Add</button>
      </form>
      <input ref="picker" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="onPicked">
    </div>
    <div class="bar setup" role="group" aria-label="Page setup">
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
        <input v-model="page.header" :maxlength="PAGE_TEXT_MAX" aria-label="Header" title="Header on every page" placeholder="Header">
        <input v-model="page.footer" :maxlength="PAGE_TEXT_MAX" aria-label="Footer" title="Footer on every page" placeholder="Footer">
      </template>
    </div>
    <EditorContent :editor="editor" class="page" :aria-labelledby="labelledby" role="group" />
    <DraftSuggestions v-if="draft && editor" :editor="editor" />
    <DraftComments v-if="draft && editor" :draft="draft" :editor="editor" />
  </div>
</template>

<style scoped>
.doc-editor { border: 1px solid var(--pq-line); border-radius: 6px; background: var(--pq-paper); }
.bar {
  position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
  padding: 0.4rem 0.6rem; border-bottom: 1px solid var(--pq-line); background: var(--pq-paper);
}
.group { display: flex; gap: 0.2rem; }
.page :deep(ins[data-change-id]) { color: #1e8449; text-decoration: underline; }
.page :deep(del[data-change-id]) { color: #c0392b; text-decoration: line-through; }
.page :deep([data-format-change]) { border-bottom: 2px dotted #8e44ad; }
.page :deep([data-comment]) { background: color-mix(in srgb, var(--pq-gold) 35%, transparent); }
.page :deep(.ProseMirror) { counter-reset: footnote; }
.page :deep([data-footnote].ProseMirror-selectednode) { outline: 2px solid var(--pq-gold); }
.page :deep(.collaboration-carets__caret) { border-left: 2px solid; margin: 0 -1px; position: relative; pointer-events: none; }
.page :deep(.collaboration-carets__label) { position: absolute; left: -1px; bottom: 100%; padding: 0 4px; border-radius: 3px 3px 3px 0; color: #fff; font: 600 11px/1.5 sans-serif; white-space: nowrap; user-select: none; }
.setup { position: static; }
.setup input { height: 2rem; border: 1px solid var(--pq-line); border-radius: 4px; background: none; color: inherit; font: inherit; font-size: 0.875rem; padding: 0 0.5rem; }
.page { overflow-x: auto; }
.page :deep(.ProseMirror.pg-flow) { margin: 0 auto; line-height: 1.9; }
button, select {
  min-width: 2rem; height: 2rem; border: 1px solid transparent; border-radius: 4px; background: none;
  color: inherit; font: inherit; font-size: 0.875rem; cursor: pointer;
}
select { border-color: var(--pq-line); }
option { background: var(--pq-paper); }
button:hover:not(:disabled) { background: var(--pq-wash); }
button[aria-pressed="true"] { border-color: currentColor; background: var(--pq-wash); }
button[data-mark="bold"] { font-weight: 700; }
button[data-mark="italic"] { font-style: italic; }
button[data-mark="underline"] { text-decoration: underline; }
button[data-mark="strike"] { text-decoration: line-through; }
.swatch { display: inline-flex; align-items: center; gap: 0.2rem; font-size: 0.875rem; }
.swatch input { width: 1.6rem; height: 1.6rem; padding: 0; border: 0; background: none; }
.link { min-width: 16rem; }
/* The same glyphs the viewer scrambles (api/fonts/[family].get.ts), so lines break alike. */
@font-face { font-family: "RUDRM Sans"; src: url("/api/fonts/sans"); }
@font-face { font-family: "RUDRM Serif"; src: url("/api/fonts/serif"); }
@font-face { font-family: "RUDRM Mono"; src: url("/api/fonts/mono"); }
.page :deep(table) { border-collapse: collapse; table-layout: fixed; width: 100%; }
.page :deep(td), .page :deep(th) { border: 1px solid var(--pq-line); padding: 0.3em 0.5em; vertical-align: top; position: relative; }
.page :deep(th) { background: var(--pq-wash); text-align: left; }
.page :deep(.selectedCell) { background: var(--pq-wash); }
.page :deep(.column-resize-handle) { position: absolute; right: -2px; top: 0; bottom: 0; width: 4px; background: var(--pq-amber); pointer-events: none; }
.page :deep(.ProseMirror.resize-cursor) { cursor: col-resize; }
.page :deep(ul[data-type="taskList"]) { list-style: none; padding-left: 0.5em; }
.page :deep(ul[data-type="taskList"] li) { display: flex; gap: 0.5em; }
.page :deep(ul[data-type="taskList"] li > div) { flex: 1; }
.page :deep(sub), .page :deep(sup) { line-height: 0; }
.page :deep([data-indent="1"]) { margin-left: 2em; } .page :deep([data-indent="2"]) { margin-left: 4em; }
.page :deep([data-indent="3"]) { margin-left: 6em; } .page :deep([data-indent="4"]) { margin-left: 8em; }
.page :deep([data-indent="5"]) { margin-left: 10em; } .page :deep([data-indent="6"]) { margin-left: 12em; }
.page :deep([data-indent="7"]) { margin-left: 14em; } .page :deep([data-indent="8"]) { margin-left: 16em; }
/* Drawn as a shadow, which takes no room: the viewer has no line there. */
.page :deep([data-page-break]) { box-shadow: 0 0 0 1px var(--pq-line); margin: 1em 0; }
.page :deep(.ProseMirror) {
  min-height: 22rem; padding: 0.75rem 1rem; font-family: "RUDRM Sans", var(--pq-sans); font-size: 15px; line-height: 1.6;
  white-space: pre-wrap; overflow-wrap: break-word; position: relative;
}
.page :deep(.ProseMirror img) { max-width: 100%; }
.page :deep(.ProseMirror-selectednode) { outline: 2px solid var(--pq-amber); }
.page :deep(blockquote) { margin-left: 0; padding-left: 1rem; border-left: 3px solid var(--pq-line); }
.page :deep(pre) { padding: 0.5rem 0.75rem; background: var(--pq-wash); border-radius: 4px; }
.page :deep(.ProseMirror-gapcursor) { position: relative; display: block; height: 1.2rem; border-left: 1px solid currentColor; }
</style>
