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
const emit = defineEmits<{ images: [files: File[]]; score: [file: File] }>();
const review = ref<HTMLElement | null>(null);
defineExpose({ review });

const COLUMN_NAMES = ["One", "Two", "Three"];
/** The columns the cursor is in: 1 outside a column layout. */
const columnCount = computed(() => {
  const $from = props.editor?.state.selection.$from;
  return $from?.depth && $from.node(1).type.name === "columns"
    ? $from.node(1).childCount
    : 1;
});

/** Called by: the Line numbers choice. */
function setLines(restart: string) {
  const { lines, ...rest } = page.value!;
  page.value = restart
    ? {
        ...rest,
        lines: {
          start: 1,
          countBy: 1,
          distance: 0,
          ...lines,
          restart: restart as "continuous" | "page",
        },
      }
    : rest;
}

/**
 * Called by: the line numbering fields, as they are typed in. A redraw of the ribbon puts the
 * page's value back into a field, so a number must reach the page before the field is left: it
 * would otherwise be lost, with no change event. Anything not yet in range waits for setLine().
 */
function typeLine(
  key: "start" | "countBy" | "distance",
  value: string,
  min: number,
  max: number,
) {
  const n = Number(value);
  if (value !== "" && n >= min && n <= max) setLine(key, value, min, max);
}

/** Called by: the line numbering fields when left, and typeLine(). The value is kept inside what parsePage accepts. */
function setLine(
  key: "start" | "countBy" | "distance",
  value: string,
  min: number,
  max: number,
) {
  const n = Math.min(max, Math.max(min, Number(value) || min));
  page.value!.lines![key] = key === "distance" ? n : Math.round(n);
}

/** Whether the ribbon spans the window instead of the writing area: each person's choice, kept in this browser. */
const WIDE_KEY = "rudrm-ribbon-wide";
const wide = ref(false);
// After mounting, so the first client render matches the server's. Blocked storage means the default.
onMounted(() => {
  try {
    wide.value = localStorage.getItem(WIDE_KEY) === "1";
  } catch {
    /* the default */
  }
});
/** Called by: the full width button. */
function toggleWide() {
  wide.value = !wide.value;
  try {
    localStorage.setItem(WIDE_KEY, wide.value ? "1" : "0");
  } catch {
    /* lasts until the page is left */
  }
}

const inTable = computed(() => !!props.editor?.isActive("table"));
const tabs = computed(() => [
  "Home",
  "Insert",
  "Layout",
  ...(props.draft ? ["Review"] : []),
  ...(inTable.value ? ["Table"] : []),
]);
const chosen = ref("Home");
/** A tab that has gone (the cursor left the table) gives way to Home. */
const tab = computed(() =>
  tabs.value.includes(chosen.value) ? chosen.value : "Home",
);
watch(tab, (t) => (chosen.value = t));
/** Left and right arrows move between the tabs. Called by: the tab buttons. */
function move(event: KeyboardEvent, step: number) {
  const next =
    (tabs.value.indexOf(tab.value) + step + tabs.value.length) %
    tabs.value.length;
  chosen.value = tabs.value[next]!;
  (event.currentTarget as HTMLElement)
    .parentElement!.querySelectorAll<HTMLElement>('[role="tab"]')
    [next]!.focus();
}

/** The style list, commonest first: the gallery shows the first row until it is opened. */
const STYLES = [
  ["p", "Normal"],
  ["h1", "Heading 1"],
  ["h2", "Heading 2"],
  ["h3", "Heading 3"],
  ["title", "Title"],
  ["subtitle", "Subtitle"],
  ["h4", "Heading 4"],
  ["h5", "Heading 5"],
  ["h6", "Heading 6"],
  ["quote", "Quote"],
  ["intense", "Intense quote"],
  ["scene", "Scene"],
  ["song", "Song"],
  ["character", "Character"],
  ["dialogue", "Dialogue"],
  ["direction", "Stage direction"],
  ["lyric", "Lyric"],
] as const;
type StyleId = (typeof STYLES)[number][0];
const current = computed<StyleId>(() => {
  const e = props.editor;
  if (e?.isActive("blockquote"))
    return e.getAttributes("blockquote").variant === "intense"
      ? "intense"
      : "quote";
  const level = ([1, 2, 3, 4, 5, 6] as const).find((l) =>
    e?.isActive("heading", { level: l }),
  );
  return level
    ? `h${level}`
    : ((e?.getAttributes("paragraph").variant as StyleId | null) ?? "p");
});
const styleList = ref<HTMLElement>();
const stylesOpen = ref(false);
/** Closes the opened style list, back to its first row. Called by: setStyle(), Escape, a click outside. */
function closeStyles() {
  stylesOpen.value = false;
  if (styleList.value) styleList.value.scrollTop = 0; // focusing a hidden style scrolls it into view
}
/** Called by: a pointerdown anywhere while the style list is open. */
function outside(event: PointerEvent) {
  if (!styleList.value?.parentElement?.contains(event.target as Element))
    closeStyles();
}
watch(stylesOpen, (open) =>
  document[open ? "addEventListener" : "removeEventListener"](
    "pointerdown",
    outside as EventListener,
  ),
);
onBeforeUnmount(() => document.removeEventListener("pointerdown", outside));
/** A block has one style: a quote is lifted first, and a list item becomes a paragraph for a quote or title. Called by: the style buttons. */
function setStyle(id: StyleId) {
  const e = props.editor!;
  const chain = e.chain().focus();
  if (e.isActive("blockquote")) chain.unsetBlockquote();
  if (id[0] === "h") chain.setHeading({ level: Number(id[1]) as 1 });
  else {
    if (id !== "p") {
      if (e.isActive("taskList")) chain.liftListItem("taskItem");
      else if (e.isActive("bulletList") || e.isActive("orderedList"))
        chain.liftListItem("listItem");
    }
    chain.setParagraph().updateAttributes("paragraph", {
      variant: id === "p" || id === "quote" || id === "intense" ? null : id,
    });
    if (id === "quote" || id === "intense")
      chain.setBlockquote().updateAttributes("blockquote", {
        variant: id === "intense" ? id : null,
      });
  }
  chain.run();
  closeStyles();
}

const FONTS = [
  ["", "Sans"],
  ["'RUDRM Serif', serif", "Serif"],
  ["'RUDRM Mono', monospace", "Mono"],
];
/** Point sizes, stored as the nearest whole pixel (document.ts keeps px, 8 to 96). */
const SIZES = [
  8, 9, 10, 11, 12, 14, 16, 17, 18, 20, 22, 24, 28, 36, 48, 72,
].map((pt) => ({ pt, px: `${Math.round((pt * 4) / 3)}px` }));
const SPACINGS = ["", "1.15", "1.5", "2", "2.5"];
const textStyle = computed(
  () => props.editor?.getAttributes("textStyle") ?? {},
);
const spacing = computed(
  () =>
    (props.editor?.getAttributes("paragraph").lineSpacing ||
      props.editor?.getAttributes("heading").lineSpacing) ??
    "",
);
/** The chosen value of a list or color box. Called by: the handlers in the template. */
const picked = (event: Event) => (event.target as HTMLInputElement).value;
/** Called by: the font and size lists; an empty value goes back to the default. */
function setTextStyle(key: "fontFamily" | "fontSize", value: string) {
  props
    .editor!.chain()
    .focus()
    .setMark("textStyle", { [key]: value || null })
    .removeEmptyTextStyle()
    .run();
}

/** Called by: the page size list; no size means no pages. */
function setPageSize(size: string) {
  page.value = size
    ? {
        landscape: false,
        margin: "normal",
        header: "",
        footer: "",
        ...page.value,
        size: size as PageInput["size"],
      }
    : null;
}

const noting = ref(false);
const noteText = ref("");
/** Adds a footnote at the cursor, or changes the selected one (empty removes it). Called by: its form. */
function applyFootnote() {
  const e = props.editor!;
  const text = noteText.value.trim();
  const chain = e.chain().focus();
  if (e.isActive("footnote"))
    (text
      ? chain.updateAttributes("footnote", { text })
      : chain.deleteSelection()
    ).run();
  else if (text)
    chain
      .insertContentAt(e.state.selection.to, {
        type: "footnote",
        attrs: { text },
      })
      .run();
  noting.value = false;
}

const picker = ref<HTMLInputElement | null>(null);
const scorePicker = ref<HTMLInputElement | null>(null);
/** Called by: the score picker's change event. */
function onScore(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files?.[0]) emit("score", input.files[0]);
  input.value = "";
}
/** Called by: the file picker's change event. */
function onPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files) emit("images", [...input.files]);
  input.value = ""; // so that the same file can be picked again
}

/** A button: its icon, name, what it marks as active, and what it does. `label` shows under large ones. */
type Action = {
  icon: IconName;
  name: string;
  label?: string;
  key?: string;
  is?: string | Record<string, string>;
  run: (e: Editor) => void;
};
const HISTORY: Action[] = [
  {
    icon: "undo",
    name: "Undo",
    key: "Ctrl+Z",
    run: (e) => e.chain().focus().undo().run(),
  },
  {
    icon: "redo",
    name: "Redo",
    key: "Ctrl+Y",
    run: (e) => e.chain().focus().redo().run(),
  },
];
const MARKS: Action[] = [
  {
    icon: "bold",
    name: "Bold",
    key: "Ctrl+B",
    is: "bold",
    run: (e) => e.chain().focus().toggleBold().run(),
  },
  {
    icon: "italic",
    name: "Italic",
    key: "Ctrl+I",
    is: "italic",
    run: (e) => e.chain().focus().toggleItalic().run(),
  },
  {
    icon: "underline",
    name: "Underline",
    key: "Ctrl+U",
    is: "underline",
    run: (e) => e.chain().focus().toggleUnderline().run(),
  },
  {
    icon: "strike",
    name: "Strikethrough",
    is: "strike",
    run: (e) => e.chain().focus().toggleStrike().run(),
  },
  {
    icon: "subscript",
    name: "Subscript",
    is: "subscript",
    run: (e) => e.chain().focus().toggleSubscript().run(),
  },
  {
    icon: "superscript",
    name: "Superscript",
    is: "superscript",
    run: (e) => e.chain().focus().toggleSuperscript().run(),
  },
  {
    icon: "code",
    name: "Inline code",
    is: "inlineCode",
    run: (e) => e.chain().focus().toggleInlineCode().run(),
  },
  {
    icon: "clear",
    name: "Clear formatting",
    run: (e) => e.chain().focus().unsetAllMarks().clearNodes().run(),
  },
];
const LISTS: Action[] = [
  {
    icon: "bullets",
    name: "Bulleted list",
    is: "bulletList",
    run: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    icon: "numbers",
    name: "Numbered list",
    is: "orderedList",
    run: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    icon: "tasks",
    name: "Task list",
    is: "taskList",
    run: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    icon: "outdent",
    name: "Indent less",
    run: (e) => e.chain().focus().indentBy(-1).run(),
  },
  {
    icon: "indent",
    name: "Indent more",
    run: (e) => e.chain().focus().indentBy(1).run(),
  },
  {
    icon: "codeBlock",
    name: "Code block",
    is: "codeBlock",
    run: (e) => e.chain().focus().toggleCodeBlock().run(),
  },
];
const ALIGNMENTS: Action[] = (
  ["left", "center", "right", "justify"] as const
).map((al) => ({
  icon: al,
  name: `Align ${al}`,
  is: { textAlign: al },
  run: (e: Editor) => e.chain().focus().setTextAlign(al).run(),
}));
const INSERTS: { title: string; actions: Action[] }[] = [
  {
    title: "Tables",
    actions: [
      {
        icon: "table",
        label: "Table",
        name: "Add a table",
        run: (e) =>
          e
            .chain()
            .focus()
            .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
            .run(),
      },
    ],
  },
  {
    title: "Illustrations",
    actions: [
      {
        icon: "image",
        label: "Picture",
        name: "Add an image",
        run: () => picker.value?.click(),
      },
      {
        icon: "music",
        label: "Music",
        name: "Add music from a score",
        run: () => scorePicker.value?.click(),
      },
      {
        icon: "diagram",
        label: "Diagram",
        name: "Diagram",
        run: (e) =>
          e
            .chain()
            .focus()
            .insertMermaid("flowchart LR\n  A[Start] --> B[End]")
            .run(),
      },
    ],
  },
  {
    title: "Links and notes",
    actions: [
      {
        icon: "link",
        label: "Link",
        name: "Link",
        is: "hyperlink",
        run: (e) => {
          openCreateHyperlink(e);
        },
      },
      {
        icon: "footnote",
        label: "Footnote",
        name: "Footnote",
        run: (e) => {
          noteText.value = e.getAttributes("footnote").text ?? "";
          noting.value = !noting.value;
        },
      },
    ],
  },
  {
    title: "Pages",
    actions: [
      {
        icon: "pageBreak",
        label: "Page break",
        name: "Page break",
        run: (e) => e.chain().focus().setPageBreak().run(),
      },
    ],
  },
];
const TABLE: { title: string; actions: Action[] }[] = [
  {
    title: "Rows and columns",
    actions: [
      {
        icon: "rowAdd",
        label: "Row below",
        name: "Add a row below",
        run: (e) => e.chain().focus().addRowAfter().run(),
      },
      {
        icon: "columnAdd",
        label: "Column right",
        name: "Add a column to the right",
        run: (e) => e.chain().focus().addColumnAfter().run(),
      },
      {
        icon: "rowDelete",
        label: "Delete row",
        name: "Delete the row",
        run: (e) => e.chain().focus().deleteRow().run(),
      },
      {
        icon: "columnDelete",
        label: "Delete column",
        name: "Delete the column",
        run: (e) => e.chain().focus().deleteColumn().run(),
      },
    ],
  },
  {
    title: "Table",
    actions: [
      {
        icon: "merge",
        label: "Merge / split",
        name: "Merge or split cells",
        run: (e) => e.chain().focus().mergeOrSplit().run(),
      },
      {
        icon: "tableDelete",
        label: "Delete table",
        name: "Delete the table",
        run: (e) => e.chain().focus().deleteTable().run(),
      },
    ],
  },
];
const pressed = (a: Action) =>
  a.is ? !!props.editor?.isActive(a.is as string) : undefined;
const tooltip = (a: Action) => (a.key ? `${a.name} (${a.key})` : a.name);
/** A click on a button must not take the selection out of the text. Called by: the mousedown handler. */
function keepSelection(event: MouseEvent) {
  if ((event.target as Element).closest("button")) event.preventDefault();
}
</script>

<template>
  <div
    class="ribbon"
    :class="{ wide }"
    role="toolbar"
    aria-label="Formatting"
    @mousedown="keepSelection"
  >
    <div class="strip">
      <span class="history">
        <button
          v-for="a in HISTORY"
          :key="a.name"
          type="button"
          :aria-label="a.name"
          :title="tooltip(a)"
          :disabled="!editor"
          @click="editor && a.run(editor)"
        >
          <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
        </button>
      </span>
      <div role="tablist" aria-label="Ribbon">
        <button
          v-for="t in tabs"
          :id="`ribbon-${t}`"
          :key="t"
          type="button"
          role="tab"
          :title="t"
          :aria-selected="tab === t"
          :aria-controls="`panel-${t}`"
          :tabindex="tab === t ? 0 : -1"
          @click="chosen = t"
          @keydown.right.prevent="move($event, 1)"
          @keydown.left.prevent="move($event, -1)"
        >
          {{ t }}
        </button>
      </div>
      <button
        type="button"
        class="widen"
        aria-label="Full width ribbon"
        :aria-pressed="wide"
        :title="
          wide
            ? 'Fit the ribbon to the content'
            : 'Widen the ribbon to the full window'
        "
        @click="toggleWide"
      >
        <span
          class="icon"
          aria-hidden="true"
          v-html="ICONS[wide ? 'narrow' : 'widen']"
        />
      </button>
    </div>

    <div
      v-show="tab === 'Home'"
      id="panel-Home"
      class="panel"
      role="tabpanel"
      aria-labelledby="ribbon-Home"
    >
      <div class="group" role="group" aria-label="Font">
        <div class="rows">
          <div class="row">
            <select
              aria-label="Font"
              title="Font"
              :value="textStyle.fontFamily ?? ''"
              :disabled="!editor"
              @change="setTextStyle('fontFamily', picked($event))"
            >
              <option
                v-for="[value, label] in FONTS"
                :key="label"
                :value="value"
              >
                {{ label }}
              </option>
            </select>
            <select
              aria-label="Font size"
              title="Font size"
              :value="textStyle.fontSize ?? ''"
              :disabled="!editor"
              @change="setTextStyle('fontSize', picked($event))"
            >
              <option value="">Size</option>
              <!-- A size from before the list, or pasted: shown in points rather than as nothing. -->
              <option
                v-if="
                  textStyle.fontSize &&
                  !SIZES.some((s) => s.px === textStyle.fontSize)
                "
                :value="textStyle.fontSize"
              >
                {{ Math.round(parseFloat(textStyle.fontSize) * 7.5) / 10 }}
              </option>
              <option v-for="s in SIZES" :key="s.pt" :value="s.px">
                {{ s.pt }}
              </option>
            </select>
            <label class="swatch" title="Text color"
              ><span class="icon" aria-hidden="true" v-html="ICONS.textColor" />
              <input
                type="color"
                aria-label="Text color"
                :disabled="!editor"
                @input="editor!.chain().focus().setColor(picked($event)).run()"
              />
            </label>
            <label class="swatch" title="Highlight color"
              ><span class="icon" aria-hidden="true" v-html="ICONS.highlight" />
              <input
                type="color"
                aria-label="Highlight color"
                value="#ffe08a"
                :disabled="!editor"
                @input="
                  editor!
                    .chain()
                    .focus()
                    .setHighlight({ color: picked($event) })
                    .run()
                "
              />
            </label>
          </div>
          <div class="row">
            <button
              v-for="a in MARKS"
              :key="a.name"
              type="button"
              :aria-label="a.name"
              :title="tooltip(a)"
              :disabled="!editor"
              :aria-pressed="pressed(a)"
              @click="editor && a.run(editor)"
            >
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
          </div>
        </div>
        <span class="caption">Font</span>
      </div>
      <div class="group" role="group" aria-label="Paragraph">
        <div class="rows">
          <div class="row">
            <button
              v-for="a in LISTS"
              :key="a.name"
              type="button"
              :aria-label="a.name"
              :title="tooltip(a)"
              :disabled="!editor"
              :aria-pressed="pressed(a)"
              @click="editor && a.run(editor)"
            >
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
          </div>
          <div class="row">
            <button
              v-for="a in ALIGNMENTS"
              :key="a.name"
              type="button"
              :aria-label="a.name"
              :title="tooltip(a)"
              :disabled="!editor"
              :aria-pressed="pressed(a)"
              @click="editor && a.run(editor)"
            >
              <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />
            </button>
            <select
              aria-label="Line spacing"
              title="Line spacing"
              :value="spacing"
              :disabled="!editor"
              @change="
                editor!
                  .chain()
                  .focus()
                  .setLineSpacing(picked($event) || null)
                  .run()
              "
            >
              <option v-for="s in SPACINGS" :key="s" :value="s">
                {{ s || "Spacing" }}
              </option>
            </select>
          </div>
        </div>
        <span class="caption">Paragraph</span>
      </div>
      <div
        class="group styles"
        role="group"
        aria-label="Styles"
        @keydown.esc="closeStyles"
      >
        <div class="gallery">
          <div class="tiles" :class="{ open: stylesOpen }">
            <div ref="styleList" class="list">
              <button
                v-for="[id, name] in STYLES"
                :key="id"
                type="button"
                :class="id"
                :title="name"
                :disabled="!editor"
                :aria-pressed="!!editor && current === id"
                @click="setStyle(id)"
              >
                {{ name }}
              </button>
            </div>
          </div>
          <button
            type="button"
            class="more"
            aria-label="More styles"
            title="More styles"
            :aria-expanded="stylesOpen"
            :disabled="!editor"
            @click="stylesOpen ? closeStyles() : (stylesOpen = true)"
          >
            &#9662;
          </button>
        </div>
        <span class="caption">Styles</span>
      </div>
    </div>

    <div
      v-show="tab === 'Insert'"
      id="panel-Insert"
      class="panel"
      role="tabpanel"
      aria-labelledby="ribbon-Insert"
    >
      <div
        v-for="group in INSERTS"
        :key="group.title"
        class="group"
        role="group"
        :aria-label="group.title"
      >
        <div class="rows large">
          <button
            v-for="a in group.actions"
            :key="a.name"
            type="button"
            :aria-label="a.name"
            :title="tooltip(a)"
            :disabled="!editor"
            :aria-pressed="pressed(a)"
            @click="editor && a.run(editor)"
          >
            <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />{{
              a.label
            }}
          </button>
        </div>
        <span class="caption">{{ group.title }}</span>
      </div>
      <form v-if="noting" class="group note" @submit.prevent="applyFootnote">
        <div class="rows row">
          <input
            v-model="noteText"
            maxlength="1000"
            aria-label="Footnote text"
            placeholder="Footnote"
          />
          <button
            type="submit"
            title="Add the footnote (empty removes a selected one)"
          >
            Add
          </button>
        </div>
        <span class="caption">Footnote</span>
      </form>
    </div>

    <div
      v-show="tab === 'Layout'"
      id="panel-Layout"
      class="panel"
      role="tabpanel"
      aria-labelledby="ribbon-Layout"
    >
      <div class="group" role="group" aria-label="Page setup">
        <div class="rows row">
          <select
            aria-label="Page size"
            title="Page size"
            :value="page?.size ?? ''"
            @change="setPageSize(picked($event))"
          >
            <option value="">No pages</option>
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
          </select>
          <template v-if="page">
            <select
              v-model="page.landscape"
              aria-label="Orientation"
              title="Orientation"
            >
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
      <div class="group" role="group" aria-label="Columns">
        <div class="rows row">
          <button
            v-for="n in [1, 2, 3] as const"
            :key="n"
            type="button"
            :aria-label="`${COLUMN_NAMES[n - 1]} column${n > 1 ? 's' : ''}`"
            :title="
              n > 1
                ? `${COLUMN_NAMES[n - 1]} columns side by side`
                : 'Back to one column'
            "
            :aria-pressed="columnCount === n"
            :disabled="!editor || inTable"
            @click="editor!.chain().focus().setColumns(n).run()"
          >
            {{ COLUMN_NAMES[n - 1] }}
          </button>
        </div>
        <span class="caption">Columns</span>
      </div>
      <div v-if="page" class="group" role="group" aria-label="Line numbering">
        <div class="rows">
          <select
            aria-label="Line numbers"
            title="Line numbers"
            :value="page.lines?.restart ?? ''"
            @change="setLines(picked($event))"
          >
            <option value="">No line numbers</option>
            <option value="continuous">Continuous</option>
            <option value="page">Restart each page</option>
          </select>
          <div v-if="page.lines" class="row">
            <label class="number"
              >Start at
              <input
                type="number"
                min="1"
                max="9999"
                :value="page.lines.start"
                @input="typeLine('start', picked($event), 1, 9999)"
                @change="setLine('start', picked($event), 1, 9999)"
            /></label>
            <label class="number"
              >Count by
              <input
                type="number"
                min="1"
                max="100"
                :value="page.lines.countBy"
                @input="typeLine('countBy', picked($event), 1, 100)"
                @change="setLine('countBy', picked($event), 1, 100)"
            /></label>
            <label
              class="number"
              title="Gap from the text in centimetres; 0 is automatic"
              >From text
              <input
                type="number"
                min="0"
                max="2"
                step="0.1"
                :value="page.lines.distance"
                @input="typeLine('distance', picked($event), 0, 2)"
                @change="setLine('distance', picked($event), 0, 2)"
            /></label>
          </div>
        </div>
        <span class="caption">Line numbers</span>
      </div>
      <div v-if="page" class="group" role="group" aria-label="Page text">
        <div class="rows">
          <input
            v-model="page.header"
            :maxlength="PAGE_TEXT_MAX"
            aria-label="Header"
            title="Header on every page"
            placeholder="Header"
          />
          <input
            v-model="page.footer"
            :maxlength="PAGE_TEXT_MAX"
            aria-label="Footer"
            title="Footer on every page"
            placeholder="Footer"
          />
        </div>
        <span class="caption">Page text</span>
      </div>
    </div>

    <div
      v-if="draft"
      v-show="tab === 'Review'"
      id="panel-Review"
      class="panel"
      role="tabpanel"
      aria-labelledby="ribbon-Review"
    >
      <div ref="review" class="review" />
    </div>

    <div
      v-if="inTable"
      v-show="tab === 'Table'"
      id="panel-Table"
      class="panel"
      role="tabpanel"
      aria-labelledby="ribbon-Table"
    >
      <div
        v-for="group in TABLE"
        :key="group.title"
        class="group"
        role="group"
        :aria-label="group.title"
      >
        <div class="rows large">
          <button
            v-for="a in group.actions"
            :key="a.name"
            type="button"
            :aria-label="a.name"
            :title="tooltip(a)"
            :disabled="!editor"
            @click="editor && a.run(editor)"
          >
            <span class="icon" aria-hidden="true" v-html="ICONS[a.icon]" />{{
              a.label
            }}
          </button>
        </div>
        <span class="caption">{{ group.title }}</span>
      </div>
    </div>

    <input
      ref="picker"
      type="file"
      :accept="IMAGE_TYPES.join(',')"
      multiple
      hidden
      @change="onPicked"
    />
    <input
      ref="scorePicker"
      type="file"
      accept=".mxl,.musicxml,.xml,.mei"
      hidden
      aria-label="Score file"
      @change="onScore"
    />
  </div>
</template>

<style scoped>
.ribbon {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-radius: 6px;
  box-sizing: border-box;
  box-shadow: 0 3px 6px rgba(0, 0, 0, 0.12);
}
/* Widened, it spans the window while the writing area below keeps the page's width. 100vw includes
   the scrollbar, so its half each side is clipped off the page and kept clear inside the ribbon. */
:global(html:has(.ribbon.wide)) {
  overflow-x: clip;
}
.ribbon.wide {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  padding-inline: 10px;
  border-inline: 0;
  border-radius: 0;
}
.widen {
  margin-left: auto;
}
.strip {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0 0.6rem;
  background: var(--pq-wash);
  border-radius: 6px 6px 0 0;
}
[role="tablist"] {
  display: flex;
}
[role="tab"] {
  height: 2.4rem;
  padding: 0 0.9rem;
  border-radius: 0;
  border-width: 0 0 3px;
}
[role="tab"][aria-selected="true"] {
  border-bottom-color: var(--pq-brand);
  font-weight: 700;
}
.history {
  display: flex;
}
.panel {
  display: flex;
  flex-wrap: wrap;
  min-height: 6.4rem;
}
.group {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.2rem;
  padding: 0.4rem 0.6rem 0.2rem;
  border-right: 1px solid var(--pq-line);
}
.rows {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.25rem;
  flex: 1;
}
.row,
.rows.row,
.rows.large {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 0.15rem;
}
.caption {
  text-align: center;
  font-size: 0.7rem;
  color: var(--pq-steel);
}
button,
select,
input:not([type="color"]) {
  height: 2rem;
  border: 1px solid transparent;
  border-radius: 4px;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 0.875rem;
}
button {
  min-width: 2rem;
  padding: 0 0.3rem;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
select,
input:not([type="color"]) {
  border-color: var(--pq-line);
}
input:not([type="color"]) {
  padding: 0 0.5rem;
  min-width: 16rem;
}
.number {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.8rem;
}
.number input:not([type="color"]) {
  min-width: 0;
  width: 4.2rem;
}
select {
  cursor: pointer;
}
option {
  background: var(--pq-paper);
}
button:hover:not(:disabled) {
  background: var(--pq-wash);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
.panel button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--pq-brand) 30%, transparent);
  border-color: var(--pq-brand);
}
.large button {
  flex-direction: column;
  height: 4.2rem;
  min-width: 4rem;
  gap: 0.3rem;
  font-size: 0.75rem;
}
/* The first row of styles, and the whole list dropped over the page when opened. */
.styles {
  flex: 1 1 26rem;
  min-width: 0;
}
.gallery {
  display: flex;
  gap: 0.15rem;
  flex: 1;
  align-items: center;
}
.tiles {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 3.4rem;
}
.list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.15rem;
  height: 3.4rem;
  overflow: hidden;
}
.tiles.open .list {
  position: absolute;
  z-index: 20;
  top: 0;
  left: 0;
  right: 0;
  height: auto;
  max-height: 18rem;
  overflow: auto;
  padding: 0.25rem;
  margin: -0.25rem;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
  border-radius: 6px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
}
.list button {
  height: 3.4rem;
  width: 6rem;
  border-color: var(--pq-line);
  line-height: 1.1;
}
.more {
  height: 3.4rem;
  border-color: var(--pq-line);
}
.list .title {
  font-size: 1.35rem;
}
.list .subtitle {
  color: var(--pq-steel);
}
.list .h1 {
  font-size: 1.15rem;
  font-weight: 700;
}
.list .h2 {
  font-size: 1rem;
  font-weight: 700;
}
.list .h3,
.list .h4,
.list .h5 {
  font-weight: 700;
}
.list .h6 {
  font-weight: 700;
  color: var(--pq-steel);
  font-size: 0.8rem;
}
.list .quote {
  font-style: italic;
}
.list .intense {
  font-style: italic;
  font-weight: 700;
}
.list .scene,
.list .song,
.list .character {
  font-weight: 700;
}
.list .direction {
  font-style: italic;
}
.icon {
  display: inline-flex;
}
.icon :deep(svg) {
  fill: currentColor;
}
.swatch {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  padding-left: 0.3rem;
}
.swatch input {
  width: 1.4rem;
  height: 1.4rem;
  padding: 0;
  border: 0;
  background: none;
}
.review {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  padding: 0.6rem;
  flex: 1;
}
.review :deep(form) {
  display: flex;
  gap: 0.5rem;
  flex: 1;
  min-width: 20rem;
}
.review :deep(.row) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
</style>
