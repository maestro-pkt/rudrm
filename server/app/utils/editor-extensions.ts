/**
 * @module utils/editor-extensions
 * The document editor's own Tiptap parts (components/DocumentEditor.vue): indent and line spacing
 * on a block, and a page break. server/utils/document.ts reads the HTML they produce.
 */
import { Extension, Node } from "@tiptap/core";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockStyle: {
      /** Indent the paragraph or heading one step more (1) or less (-1). */
      indentBy: (step: 1 | -1) => ReturnType;
      setLineSpacing: (spacing: string | null) => ReturnType;
    };
    pageBreak: { setPageBreak: () => ReturnType };
  }
}

const BLOCKS = ["paragraph", "heading"];

export const BlockStyle = Extension.create({
  name: "blockStyle",
  addGlobalAttributes: () => [{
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
        renderHTML: (a) => (a.lineSpacing ? { style: `line-height: ${a.lineSpacing}` } : {}),
      },
    },
  }],
  addCommands() {
    return {
      indentBy: (step) => ({ state, tr }) => {
        const { from, to } = state.selection;
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (BLOCKS.includes(node.type.name)) tr.setNodeAttribute(pos, "indent", Math.min(8, Math.max(0, node.attrs.indent + step)));
        });
        return true;
      },
      setLineSpacing: (lineSpacing) => ({ commands }) => BLOCKS.map((t) => commands.updateAttributes(t, { lineSpacing })).some(Boolean),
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
    return { setPageBreak: () => ({ commands }) => commands.insertContent({ type: this.name }) };
  },
});
