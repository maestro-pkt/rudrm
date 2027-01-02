/**
 * @module utils/comment-mark
 * The words a comment thread is about, in a draft's text. Only the thread's id is in the
 * document; the remarks are rows (api/drafts/[id]/comments). The server's parser drops the mark,
 * so it never reaches a protected item.
 */
import { Mark } from "@tiptap/core";

export const Comment = Mark.create({
  name: "comment",
  inclusive: false,
  // threads may overlap
  excludes: "",
  addAttributes: () => ({
    id: {
      default: "",
      parseHTML: (el) => el.getAttribute("data-comment"),
      renderHTML: (a) => ({ "data-comment": a.id }),
    },
  }),
  parseHTML: () => [{ tag: "span[data-comment]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});
