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

const model = defineModel<string>({ required: true });
defineProps<{ labelledby: string }>();

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const picker = ref<HTMLInputElement | null>(null);

const editor = useEditor({
  content: model.value,
  injectCSS: false,
  extensions: [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: false, horizontalRule: false }),
    Image.configure({ allowBase64: true }),
    FileHandler.configure({
      allowedMimeTypes: IMAGE_TYPES,
      onPaste: (e, files) => void addImages(e, files),
      onDrop: (e, files, pos) => void addImages(e, files, pos),
    }),
  ],
  onUpdate: ({ editor: e }) => { model.value = e.isEmpty ? "" : e.getHTML(); },
});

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

/** The toolbar's buttons, grouped: icon or letter, name, what it marks as active, what it does. */
const GROUPS = [
  [
    { text: "B", name: "Bold", key: "Ctrl+B", is: "bold", run: (e: Editor) => e.chain().focus().toggleBold().run() },
    { text: "I", name: "Italic", key: "Ctrl+I", is: "italic", run: (e: Editor) => e.chain().focus().toggleItalic().run() },
    { text: "U", name: "Underline", key: "Ctrl+U", is: "underline", run: (e: Editor) => e.chain().focus().toggleUnderline().run() },
    { text: "S", name: "Strikethrough", is: "strike", run: (e: Editor) => e.chain().focus().toggleStrike().run() },
    { text: "<>", name: "Inline code", is: "code", run: (e: Editor) => e.chain().focus().toggleCode().run() },
  ],
  [
    { text: "• List", name: "Bulleted list", is: "bulletList", run: (e: Editor) => e.chain().focus().toggleBulletList().run() },
    { text: "1. List", name: "Numbered list", is: "orderedList", run: (e: Editor) => e.chain().focus().toggleOrderedList().run() },
    { text: "Quote", name: "Quote", is: "blockquote", run: (e: Editor) => e.chain().focus().toggleBlockquote().run() },
    { text: "Code", name: "Code block", is: "codeBlock", run: (e: Editor) => e.chain().focus().toggleCodeBlock().run() },
  ],
  [
    { text: "Image", name: "Add an image", run: () => picker.value?.click() },
    { text: "Clear", name: "Clear formatting", run: (e: Editor) => e.chain().focus().unsetAllMarks().clearNodes().run() },
  ],
];
</script>

<template>
  <div class="doc-editor">
    <div class="bar" role="toolbar" aria-label="Formatting" @mousedown="($event.target as HTMLElement).tagName === 'BUTTON' && $event.preventDefault()">
      <select aria-label="Paragraph style" title="Paragraph style" :value="style" :disabled="!editor" @change="setStyle">
        <option v-for="[value, label] in STYLES" :key="value" :value="value">{{ label }}</option>
      </select>
      <span v-for="(group, i) in GROUPS" :key="i" class="group">
        <button v-for="b in group" :key="b.name" type="button" :data-mark="b.is" :aria-label="b.name"
                :title="b.key ? `${b.name} (${b.key})` : b.name" :disabled="!editor"
                :aria-pressed="b.is ? !!editor?.isActive(b.is) : undefined" @click="editor && b.run(editor)">{{ b.text }}</button>
      </span>
      <input ref="picker" type="file" :accept="IMAGE_TYPES.join(',')" multiple hidden @change="onPicked">
    </div>
    <EditorContent :editor="editor" class="page" :aria-labelledby="labelledby" role="group" />
  </div>
</template>

<style scoped>
.doc-editor { border: 1px solid var(--pq-line); border-radius: 6px; background: var(--pq-paper); }
.bar {
  position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem;
  padding: 0.4rem 0.6rem; border-bottom: 1px solid var(--pq-line); background: var(--pq-paper);
}
.group { display: flex; gap: 0.2rem; }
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
.page :deep(.ProseMirror) {
  min-height: 22rem; padding: 0.75rem 1rem; font-family: var(--pq-sans); font-size: 15px; line-height: 1.6;
  white-space: pre-wrap; overflow-wrap: break-word; position: relative;
}
.page :deep(.ProseMirror img) { max-width: 100%; }
.page :deep(.ProseMirror-selectednode) { outline: 2px solid var(--pq-amber); }
.page :deep(blockquote) { margin-left: 0; padding-left: 1rem; border-left: 3px solid var(--pq-line); }
.page :deep(pre) { padding: 0.5rem 0.75rem; background: var(--pq-wash); border-radius: 4px; }
.page :deep(.ProseMirror-gapcursor) { position: relative; display: block; height: 1.2rem; border-left: 1px solid currentColor; }
</style>
