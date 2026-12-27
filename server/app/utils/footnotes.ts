/**
 * @module utils/footnotes
 * How footnotes look, the same in the editor and the viewer. A mark is an empty element with
 * `data-footnote`: its number is a CSS counter, so it adds no characters to the paragraph
 * (snippet offsets, clips and annotations count them). utils/paginate.ts puts the notes at the
 * foot of their pages.
 */
export const FOOTNOTE_STYLE = `
.pg-flow, .has-footnotes { counter-reset: footnote; }
[data-footnote] { counter-increment: footnote; vertical-align: super; font: 10px/0 sans-serif; }
[data-footnote]::after { content: counter(footnote); }
.pg-notes { box-sizing: border-box; border-top: 1px solid var(--pq-line); font-size: 12px; white-space: pre-wrap; overflow: hidden; }
/* A line height in pixels, and a number that adds none: the box is then as tall in either font. */
.pg-notes p::before { content: attr(data-number) ". "; font-family: sans-serif; line-height: 0; }
.pg-notes p, .pg-flow .pg-notes p { margin: 0; line-height: 22px; }
`;

/** The notes as a list, numbered from `first`. Called by: paginate() and the unpaged viewer. */
export function footnoteList(notes: string[], first: number): HTMLElement {
  const box = document.createElement("div");
  box.className = "pg-notes";
  notes.forEach((text, i) => {
    const p = document.createElement("p");
    // The number is drawn by CSS too: the viewer's session font has no real digits.
    p.dataset.number = String(first + i);
    p.textContent = text;
    box.append(p);
  });
  return box;
}
