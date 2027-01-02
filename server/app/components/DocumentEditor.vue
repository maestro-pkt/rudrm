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
import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Indent } from "@docs.plus/extension-indent";
import { InlineCode } from "@docs.plus/extension-inline-code";
import { Mermaid } from "@docs.plus/extension-mermaid";
import "@docs.plus/extension-hyperlink/styles.css";
import "@docs.plus/extension-mermaid/styles.css";
import { TrackChangesExtension } from "tiptap-track-changes";
import {
  BlockStyle,
  Column,
  Columns,
  Doc,
  Footnote,
  MusicImage,
  PageBreak,
  Pages,
} from "~/utils/editor-extensions";
import type { MusicLine } from "~/utils/score";
import { PAGE_STYLE } from "~/utils/paginate";
import { IMAGE_TYPES } from "~/utils/image-types";
import type { PageInput } from "../../shared/page";

const model = defineModel<string>({ required: true });
/**
 * `draft`: a co-written document, whose text the editor shares; `seed` fills one just started;
 * `writer` is the name on this person's caret. A change of draft needs a new editor (`:key`).
 */
const props = defineProps<{
  labelledby: string;
  draft?: DraftSession | null;
  seed?: string;
  writer?: string;
  writerId?: string;
}>();
const CARETS = [
  "#c0392b",
  "#2e86c1",
  "#1e8449",
  "#8e44ad",
  "#b9770e",
  "#117a65",
];
/** The page setup with header and footer; null = one continuous column. */
const page = defineModel<PageInput | null>("page", { required: true });
// As an element, not a <style> block: scoped CSS would not reach ProseMirror's own DOM.
useHead({ style: [{ innerHTML: PAGE_STYLE }] });
// Without pages the marks are still numbered.

const ribbon = ref<{ review: HTMLElement | null } | null>(null);

const editor = useEditor({
  content: props.draft ? undefined : model.value,
  injectCSS: false,
  extensions: [
    // A shared document has its own undo, which takes back only your own changes.
    StarterKit.configure({
      document: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      horizontalRule: false,
      link: false,
      code: false,
      ...(props.draft ? { undoRedo: false } : {}),
    }),
    Doc,
    Columns,
    Column,
    Hyperlink,
    InlineCode,
    // A tab character at the start of a line, which the server keeps (utils/document.ts).
    Indent.configure({ indentChars: "\t" }),
    Mermaid,
    ...(props.draft
      ? [
          TrackChangesExtension.configure({
            author: {
              id: props.writerId ?? "",
              name: props.writer ?? "",
              color: CARETS[props.draft.doc.clientID % CARETS.length]!,
            },
          }),
          Collaboration.configure({ document: props.draft.doc }),
          CollaborationCaret.configure({
            provider: props.draft,
            user: {
              name: props.writer ?? "",
              color: CARETS[props.draft.doc.clientID % CARETS.length],
            },
          }),
        ]
      : []),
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
    MusicImage.configure({ allowBase64: true }),
    FileHandler.configure({
      allowedMimeTypes: IMAGE_TYPES,
      onPaste: (e, files) => void addImages(e, files),
      onDrop: (e, files, pos) => void addImages(e, files, pos),
    }),
  ],
  onCreate: ({ editor: e }) => {
    if (!props.draft) return;
    if (props.seed && e.isEmpty)
      e.commands.setContent(props.seed, {
        parseOptions: { preserveWhitespace: "full" },
      });
    model.value = e.isEmpty ? "" : e.getHTML();
  },
  onUpdate: ({ editor: e }) => {
    model.value = e.isEmpty ? "" : e.getHTML();
  },
});

watch(page, () => editor.value?.commands.repaginate(), { deep: true });

/** Puts picture files into the document. Called by: the toolbar's file picker, paste and drop. */
async function addImages(e: Editor, files: File[], at?: number) {
  for (const file of files) {
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    e.chain()
      .focus()
      .insertContentAt(at ?? e.state.selection, {
        type: "image",
        attrs: { src },
      })
      .run();
  }
}

const scoreFile = ref<File | null>(null);
/** Puts music into the document, a picture per line. Called by: ScoreDialog, on Insert. */
function addMusic(lines: MusicLine[]) {
  editor.value
    ?.chain()
    .focus()
    .insertContent(
      lines.map(({ src, sung }, i) => ({
        type: "image",
        attrs: {
          src,
          alt: `Line ${i + 1} of the music`,
          sung: sung.length ? JSON.stringify(sung) : null,
        },
      })),
    )
    .run();
}
</script>

<template>
  <div class="doc-editor">
    <EditorRibbon
      ref="ribbon"
      v-model:page="page"
      :editor="editor"
      :draft="!!draft"
      @images="editor && addImages(editor, $event)"
      @score="scoreFile = $event"
    />
    <ScoreDialog v-model:file="scoreFile" @insert="addMusic" />
    <EditorContent
      :editor="editor"
      class="page"
      :aria-labelledby="labelledby"
      role="group"
    />
    <DraftSuggestions
      v-if="draft && editor"
      :editor="editor"
      :controls="ribbon?.review ?? null"
    />
    <DraftComments
      v-if="draft && editor"
      :draft="draft"
      :editor="editor"
      :controls="ribbon?.review ?? null"
    />
  </div>
</template>

<style scoped>
.page :deep(ins[data-change-id]) {
  color: #1e8449;
  text-decoration: underline;
}
.page :deep(del[data-change-id]) {
  color: #c0392b;
  text-decoration: line-through;
}
.page :deep([data-format-change]) {
  border-bottom: 2px dotted #8e44ad;
}
.page :deep([data-comment]) {
  background: color-mix(in srgb, var(--pq-gold) 35%, transparent);
}
.page :deep(.ProseMirror) {
  counter-reset: footnote;
}
.page :deep([data-footnote].ProseMirror-selectednode) {
  outline: 2px solid var(--pq-gold);
}
.page :deep(.collaboration-carets__caret) {
  border-left: 2px solid;
  margin: 0 -1px;
  position: relative;
  pointer-events: none;
}
.page :deep(.collaboration-carets__label) {
  position: absolute;
  left: -1px;
  bottom: 100%;
  padding: 0 4px;
  border-radius: 3px 3px 3px 0;
  color: #fff;
  font: 600 11px/1.5 sans-serif;
  white-space: nowrap;
  user-select: none;
}
.page {
  overflow-x: auto;
  margin-top: 1.25rem;
  border: 1px solid var(--pq-steel);
  border-radius: 6px;
  background: var(--pq-paper);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.15);
}
.page :deep(.ProseMirror.pg-flow) {
  margin: 0 auto;
  line-height: 1.9;
}
/* The same glyphs the viewer scrambles (api/fonts/[family].get.ts), so lines break alike. */
@font-face {
  font-family: "RUDRM Sans";
  src: url("/api/fonts/sans");
}
@font-face {
  font-family: "RUDRM Serif";
  src: url("/api/fonts/serif");
}
@font-face {
  font-family: "RUDRM Mono";
  src: url("/api/fonts/mono");
}
.page :deep(table) {
  border-collapse: collapse;
  table-layout: fixed;
  width: 100%;
}
.page :deep(td),
.page :deep(th) {
  border: 1px solid var(--pq-line);
  padding: 0.3em 0.5em;
  vertical-align: top;
  position: relative;
}
.page :deep(th) {
  background: var(--pq-wash);
  text-align: left;
}
.page :deep(.selectedCell) {
  background: var(--pq-wash);
}
.page :deep(.column-resize-handle) {
  position: absolute;
  right: -2px;
  top: 0;
  bottom: 0;
  width: 4px;
  background: var(--pq-amber);
  pointer-events: none;
}
.page :deep(.ProseMirror.resize-cursor) {
  cursor: col-resize;
}
.page :deep(ul[data-type="taskList"]) {
  list-style: none;
  padding-left: 0.5em;
}
.page :deep(ul[data-type="taskList"] li) {
  display: flex;
  gap: 0.5em;
}
.page :deep(ul[data-type="taskList"] li > div) {
  flex: 1;
}
.page :deep(sub),
.page :deep(sup) {
  line-height: 0;
}
.page :deep([data-indent="1"]) {
  margin-left: 2em;
}
.page :deep([data-indent="2"]) {
  margin-left: 4em;
}
.page :deep([data-indent="3"]) {
  margin-left: 6em;
}
.page :deep([data-indent="4"]) {
  margin-left: 8em;
}
.page :deep([data-indent="5"]) {
  margin-left: 10em;
}
.page :deep([data-indent="6"]) {
  margin-left: 12em;
}
.page :deep([data-indent="7"]) {
  margin-left: 14em;
}
.page :deep([data-indent="8"]) {
  margin-left: 16em;
}
/* Drawn as a shadow, which takes no room: the viewer has no line there. */
.page :deep([data-page-break]) {
  box-shadow: 0 0 0 1px var(--pq-line);
  margin: 1em 0;
}
.page :deep(.ProseMirror) {
  min-height: 22rem;
  padding: 0.75rem 1rem;
  font-family: "RUDRM Sans", var(--pq-sans);
  font-size: 15px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  position: relative;
}
.page :deep(.ProseMirror img) {
  max-width: 100%;
}
.page :deep(.ProseMirror-selectednode) {
  outline: 2px solid var(--pq-amber);
}
.page :deep(blockquote) {
  margin-left: 0;
  padding-left: 1rem;
  border-left: 3px solid var(--pq-line);
}
.page :deep(pre) {
  padding: 0.5rem 0.75rem;
  background: var(--pq-wash);
  border-radius: 4px;
}
.page :deep(.ProseMirror-gapcursor) {
  position: relative;
  display: block;
  height: 1.2rem;
  border-left: 1px solid currentColor;
}
</style>
