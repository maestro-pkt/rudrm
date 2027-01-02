/**
 * @module utils/editor-extensions
 * The document editor's own Tiptap parts (components/DocumentEditor.vue): indent and line spacing
 * on a block, and a page break. server/utils/document.ts reads the HTML they produce.
 */
import { Extension, Node } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Fragment } from "@tiptap/pm/model";
import { Plugin, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { paginate } from "./paginate";
import { pageGeometry, type PageInput } from "../../shared/page";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockStyle: {
      /** Indent the paragraph or heading one step more (1) or less (-1). */
      indentBy: (step: 1 | -1) => ReturnType;
      setLineSpacing: (spacing: string | null) => ReturnType;
    };
    pageBreak: { setPageBreak: () => ReturnType };
    pages: { repaginate: () => ReturnType };
  }
}

const BLOCKS = ["paragraph", "heading"];

export const BlockStyle = Extension.create({
  name: "blockStyle",
  // In a script, a character's name is followed by what they say, and lyrics by more lyrics. Enter on
  // an empty line of either goes back to plain text, as in a list.
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const variant =
          $from.parent.type.name === "paragraph"
            ? $from.parent.attrs.variant
            : null;
        if (
          !empty ||
          (variant !== "character" && variant !== "lyric") ||
          $from.parentOffset !== $from.parent.content.size
        )
          return false;
        if (!$from.parent.content.size)
          return editor.commands.updateAttributes("paragraph", {
            variant: null,
          });
        return editor
          .chain()
          .splitBlock()
          .updateAttributes("paragraph", {
            variant: variant === "character" ? "dialogue" : "lyric",
          })
          .run();
      },
    };
  },
  // The title, subtitle and script paragraphs and the intense quote (the style list). Not kept by Enter,
  // except as below.
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "blockquote"],
      attributes: {
        variant: {
          default: null,
          keepOnSplit: false,
          parseHTML: (el) => el.getAttribute("data-style"),
          renderHTML: (a) => (a.variant ? { "data-style": a.variant } : {}),
        },
      },
    },
    {
      types: BLOCKS,
      attributes: {
        indent: {
          default: 0,
          parseHTML: (el) => Number(el.getAttribute("data-indent")) || 0,
          renderHTML: (a) => (a.indent ? { "data-indent": a.indent } : {}),
        },
        lineSpacing: {
          default: null,
          parseHTML: (el) => el.style.lineHeight || null,
          renderHTML: (a) =>
            a.lineSpacing ? { style: `line-height: ${a.lineSpacing}` } : {},
        },
      },
    },
  ],
  addCommands() {
    return {
      indentBy:
        (step) =>
        ({ state, tr }) => {
          const { from, to } = state.selection;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (BLOCKS.includes(node.type.name))
              tr.setNodeAttribute(
                pos,
                "indent",
                Math.min(8, Math.max(0, node.attrs.indent + step)),
              );
          });
          return true;
        },
      setLineSpacing:
        (lineSpacing) =>
        ({ commands }) =>
          BLOCKS.map((t) => commands.updateAttributes(t, { lineSpacing })).some(
            Boolean,
          ),
    };
  },
});

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  parseHTML: () => [{ tag: "div[data-page-break]" }],
  renderHTML: () => ["div", { "data-page-break": "" }],
  addCommands() {
    // With a paragraph after it for the cursor: a break left selected would be typed over.
    return {
      setPageBreak:
        () =>
        ({ commands }) =>
          commands.insertContent([{ type: this.name }, { type: "paragraph" }]),
    };
  },
});

/**
 * Pages in the editor (utils/paginate.ts): a widget at the top of the document holds the page
 * gaps. `current` is the page setup to draw, or null for no pages; call
 * `editor.commands.repaginate()` when it changes.
 */
export const Pages = Extension.create<{ current: () => PageInput | null }>({
  name: "pages",
  addOptions: () => ({ current: () => null }),
  addStorage: () => ({ repage: () => {} }),
  addCommands() {
    return { repaginate: () => () => (this.storage.repage(), true) };
  },
  addProseMirrorPlugins() {
    const { options, storage } = this;
    const pages = document.createElement("div");
    pages.contentEditable = "false";
    return [
      new Plugin({
        props: {
          decorations: (state) =>
            DecorationSet.create(state.doc, [
              Decoration.widget(0, pages, { side: -1, key: "pages" }),
            ]),
        },
        view: (view) => {
          let frame = 0;
          const draw = () => {
            frame = 0;
            const page = options.current();
            const flow = view.dom as HTMLElement;
            flow.classList.toggle("pg-flow", !!page);
            if (page) paginate(flow, pages, pageGeometry(page), page);
            else {
              pages.replaceChildren();
              flow.style.width = flow.style.padding = flow.style.minHeight = "";
            }
          };
          const later = () => {
            frame ||= requestAnimationFrame(draw);
          };
          storage.repage = later;
          // A picture's height is only known once it has loaded.
          view.dom.addEventListener("load", later, true);
          document.fonts.ready.then(later);
          later();
          return {
            update: later,
            destroy: () => {
              cancelAnimationFrame(frame);
              view.dom.removeEventListener("load", later, true);
            },
          };
        },
      }),
    ];
  },
});

/** A footnote's mark: an empty inline element that carries the note (utils/footnotes.ts). */
export const Footnote = Node.create({
  name: "footnote",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    text: {
      default: "",
      parseHTML: (el) => el.getAttribute("data-footnote"),
      renderHTML: (a) => ({ "data-footnote": a.text, title: a.text }),
    },
  }),
  // before Superscript, which would take any <sup>
  parseHTML: () => [{ tag: "sup[data-footnote]", priority: 100 }],
  renderHTML: ({ HTMLAttributes }) => ["sup", HTMLAttributes],
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    columns: {
      /** 2 or 3 columns around the current blocks, or a change to the layout the cursor is in; 1 removes it. */
      setColumns: (count: 1 | 2 | 3) => ReturnType;
    };
  }
}

/** The document: column layouts only sit at its top level, never inside one another or a table. */
export const Doc = Node.create({
  name: "doc",
  topNode: true,
  content: "(block | columns)+",
});

export const Column = Node.create({
  name: "column",
  content:
    "(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | image)+",
  isolating: true,
  parseHTML: () => [{ tag: "div[data-column]" }],
  renderHTML: () => ["div", { "data-column": "", class: "pg-col" }, 0],
});

/** Two or three side-by-side columns (server/utils/document.ts gives each block its column). */
export const Columns = Node.create({
  name: "columns",
  group: "columns",
  content: "column{2,3}",
  isolating: true,
  defining: true,
  parseHTML: () => [{ tag: "div[data-columns]" }],
  renderHTML: ({ node }) => [
    "div",
    { "data-columns": node.childCount, class: "pg-cols" },
    0,
  ],
  addCommands() {
    return {
      setColumns:
        (count) =>
        ({ state, tr }) => {
          const { $from, $to, from, to } = state.selection;
          const { column, columns } = state.schema.nodes;
          const layout =
            $from.depth && $from.node(1).type === columns
              ? $from.node(1)
              : null;
          const start = $from.depth ? $from.before(1) : from;
          if (layout) {
            const cols = [...layout.content.content];
            const blocks = (some: typeof cols) =>
              Fragment.from(some.flatMap((c) => c.content.content));
            while (cols.length < count) cols.push(column!.createAndFill()!);
            // Fewer columns: what was in the ones that go joins the last that stays.
            if (count > 1 && cols.length > count)
              cols.splice(
                count - 1,
                cols.length,
                column!.create(null, blocks(cols.slice(count - 1))),
              );
            tr.replaceWith(
              start,
              start + layout.nodeSize,
              count === 1 ? blocks(cols) : columns!.create(null, cols),
            );
          } else {
            if (count === 1) return true;
            const end = $to.depth ? $to.after(1) : to;
            const inside = state.doc.slice(start, end).content;
            if (!column!.validContent(inside)) return false; // a table or a page break
            const empty = Array.from({ length: count - 1 }, () =>
              column!.createAndFill()!,
            );
            tr.replaceWith(
              start,
              end,
              columns!.create(null, [column!.create(null, inside), ...empty]),
            );
          }
          tr.setSelection(
            Selection.near(
              tr.doc.resolve(Math.min(start + 2, tr.doc.content.size)),
            ),
          );
          return true;
        },
    };
  },
});

/** An image that remembers who sings where in it, when it is a line of music (shared/sung.ts). */
export const MusicImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      sung: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-sung"),
        renderHTML: (a) => (a.sung ? { "data-sung": a.sung as string } : {}),
      },
    };
  },
});
