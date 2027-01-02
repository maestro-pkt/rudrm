/**
 * @module utils/script-tools
 * For a script in the viewer: a contents list of its headings, scenes and songs, and "My part", which
 * marks one or more characters' speeches and the line before each, and where they sing in a picture
 * of music (shared/sung.ts). Built from the decrypted blocks, inside a
 * closed shadow root and drawn with the session font, so names and titles are never text in the page.
 * Highlighting is by class alone (plus the colour variables below): annotations and shares count the
 * characters of a block.
 * Used by pages/viewer/[id].vue.
 */

import type { Sung } from "../../shared/sung";

export interface ScriptBlock {
  el: HTMLElement;
  /** The block's text as written (not scrambled). */
  text: string;
  /** Its paragraph style (server/utils/document.ts BlockType), or its tag for a heading. */
  style: string;
  /** Of a picture of music: who sings where in it. */
  sung?: Sung[];
}

const HEADINGS = new Set(["h1", "h2", "h3", "scene", "song"]);
const SPOKEN = new Set(["dialogue", "lyric"]);

/**
 * One colour per picked part, in the order they were picked: a translucent wash for the lines
 * (the viewer's `.doc .mine` reads `--part-bg`) and a solid for a music picture's outline and the
 * button. Cycles if more parts are picked than there are colours.
 */
export const PART_COLORS = [
  { bg: "rgba(255, 212, 0, 0.35)", solid: "rgb(196, 154, 0)" },
  { bg: "rgba(74, 222, 128, 0.35)", solid: "rgb(22, 163, 74)" },
  { bg: "rgba(244, 114, 182, 0.35)", solid: "rgb(219, 39, 119)" },
  { bg: "rgba(96, 165, 250, 0.35)", solid: "rgb(37, 99, 235)" },
  { bg: "rgba(192, 132, 252, 0.35)", solid: "rgb(147, 51, 234)" },
  { bg: "rgba(251, 146, 60, 0.35)", solid: "rgb(234, 88, 12)" },
] as const;

/** "ELSA, ANNA (cont'd):" is ELSA and ANNA. */
function names(text: string): string[] {
  return text
    .replace(/\([^)]*\)/g, "")
    .replace(/:/g, "")
    .split(/[,&/+]|\band\b/i)
    .map((n) => n.trim().toUpperCase())
    .filter(Boolean);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The known characters a song heading names ("Song: ELSA" sings ELSA), as whole names. */
function songNames(heading: string, known: string[]): string[] {
  const upper = heading.toUpperCase();
  return known.filter((n) =>
    new RegExp(`(?<![A-Z])${escapeRegExp(n)}(?![A-Z])`).test(upper),
  );
}

/**
 * Who a song heading gives the following lyrics and music to: the known characters it names, plus
 * an all-caps name after its colon ("Song: ELSA") even if that singer has no character line anywhere.
 */
function songSingers(heading: string, known: string[]): string[] {
  const after = heading.split(":").slice(1).join(":").trim();
  const extra =
    after && after === after.toUpperCase()
      ? names(after).filter((n) => n.split(" ").length <= 3)
      : [];
  return [...new Set([...songNames(heading, known), ...extra])];
}

/**
 * Who says each block: the character named before it, until a heading or other text. A song heading
 * that names a singer ("Song: ELSA") gives the lyrics and music that follow to them, and a music
 * picture inside a speech belongs to whoever is speaking (so a singing part in the score pictures
 * between the name line and the next heading is marked too).
 */
function speakers(blocks: ScriptBlock[]): string[][] {
  const allNames = [
    ...new Set(
      blocks
        .filter((b) => b.style === "character")
        .flatMap((b) => names(b.text)),
    ),
  ];
  let current: string[] = [];
  return blocks.map((b) => {
    if (b.style === "character") current = names(b.text);
    else if (b.style === "song") current = songSingers(b.text, allNames);
    // a direction or a picture (a line of music) doesn't end a speech
    else if (
      !SPOKEN.has(b.style) &&
      b.style !== "direction" &&
      b.style !== "pic"
    )
      current = [];
    return b.style === "character" || SPOKEN.has(b.style) || b.style === "pic"
      ? current
      : [];
  });
}

/**
 * Mark the picked parts' speeches "mine" (each in its own colour) and, before each, the last line
 * someone else speaks "cue". An empty pick clears the marks.
 */
function markPart(blocks: ScriptBlock[], who: string[][], picked: string[]) {
  // "ALL" is everyone, so its lines are each picked part's too, in the first one's colour.
  const pickOf = (said: string[]) => {
    const at = picked.findIndex((p) => said.includes(p));
    return at < 0 && picked.length && said.includes("ALL") ? 0 : at;
  };
  let cue: HTMLElement | null = null;
  let mine = false;
  blocks.forEach((b, i) => {
    // A picture that says who sings is shaded there, not as a whole.
    const at = b.sung ? -1 : pickOf(who[i]!);
    const own = at >= 0;
    if (b.sung) shadeSung(b.el, b.sung, pickOf);
    b.el.classList.toggle("mine", own);
    if (own) {
      const colour = PART_COLORS[at % PART_COLORS.length]!;
      b.el.style.setProperty("--part-bg", colour.bg);
      b.el.style.setProperty("--part-solid", colour.solid);
    } else {
      b.el.style.removeProperty("--part-bg");
      b.el.style.removeProperty("--part-solid");
    }
    b.el.classList.remove("cue");
    if (b.style === "scene" || b.style === "song") cue = null;
    if (b.style === "character") {
      if (own && !mine) cue?.classList.add("cue");
      mine = own;
    } else if (SPOKEN.has(b.style) && !own) cue = b.el;
  });
}

/** Lays a wash over each stretch of a music picture that a picked part sings. */
function shadeSung(
  el: HTMLElement,
  sung: Sung[],
  pickOf: (said: string[]) => number,
) {
  el.querySelectorAll(".sung").forEach((old) => old.remove());
  const picture = el.querySelector("canvas");
  for (const [from, to, said] of sung) {
    const at = pickOf(names(said));
    if (at < 0) continue;
    const wash = el.appendChild(document.createElement("div"));
    wash.className = "sung";
    wash.style.left = `${from * 100}%`;
    wash.style.width = `${(to - from) * 100}%`;
    // As high as the picture, not as its element: that also covers the page break a paginator
    // puts above a picture it moves on (utils/paginate.ts).
    if (picture)
      wash.style.aspectRatio = `${(to - from) * picture.width} / ${picture.height}`;
    wash.style.setProperty(
      "--part-bg",
      PART_COLORS[at % PART_COLORS.length]!.bg,
    );
  }
}

/**
 * Fill `root` with the two lists; leaves it empty for a document with neither headings nor characters.
 * @param scramble the text as the session font shows it
 * @param chosen the parts marked before the page was last drawn, in pick order
 * @param choose told when the pick changes
 */
export function scriptTools(
  root: ShadowRoot,
  blocks: ScriptBlock[],
  scramble: (s: string) => string,
  chosen: string[],
  choose: (parts: string[]) => void,
) {
  root.innerHTML = "";
  const headings = blocks.filter((b) => HEADINGS.has(b.style) && b.text.trim());
  const parts = [
    ...new Set(
      blocks
        .filter((b) => b.style === "character")
        .flatMap((b) => names(b.text)),
    ),
  ];
  // A singer named only in song headings or in the music is a part too, with no character line of their own.
  const sung = blocks.flatMap((b) =>
    b.style === "song"
      ? songSingers(b.text, parts)
      : (b.sung ?? []).flatMap((r) => names(r[2])),
  );
  for (const n of sung) if (!parts.includes(n)) parts.push(n);
  if (!headings.length && !parts.length) return;

  const style = document.createElement("style");
  style.textContent = `
details { background: var(--pq-surface, #fff); color: rgb(var(--pq-ink-rgb, 0 0 0)); border: 1px solid var(--pq-line, #ccc); border-radius: 4px; }
summary { padding: 0.35rem 0.75rem; cursor: pointer; }
ul { list-style: none; margin: 0; padding: 0 0.25rem 0.25rem; max-height: 50vh; overflow: auto; max-width: 20rem; }
button { display: block; width: 100%; text-align: left; font: inherit; font-family: RUDRMSession, sans-serif; color: inherit;
  background: none; border: 0; padding: 0.25rem 0.5rem; cursor: pointer; }
button[aria-pressed="true"] { background-color: rgba(255, 212, 0, 0.4); }
p { margin: 0; padding: 0 0.75rem 0.5rem; max-width: 18rem; font: 0.8rem/1.4 var(--pq-sans, sans-serif); color: var(--pq-steel, #555); }`;
  root.append(style);

  const list = (
    title: string,
    kind: string,
    labels: string[],
    pick: (i: number) => void,
  ) => {
    const details = root.appendChild(document.createElement("details"));
    details.className = kind;
    details.appendChild(document.createElement("summary")).textContent = title;
    const ul = details.appendChild(document.createElement("ul"));
    return labels.map((label, i) => {
      const button = ul
        .appendChild(document.createElement("li"))
        .appendChild(document.createElement("button"));
      button.type = "button";
      button.textContent = scramble(label);
      button.addEventListener("click", () => pick(i));
      return button;
    });
  };

  if (headings.length) {
    list(
      "Contents",
      "contents",
      headings.map((h) => h.text),
      (i) => headings[i]!.el.scrollIntoView({ block: "start" }),
    );
  }
  if (!parts.length) return;
  const who = speakers(blocks);
  let picked = chosen.filter((p) => parts.includes(p));
  const buttons = list("My part", "part", parts, (i) => {
    const name = parts[i]!;
    picked = picked.includes(name)
      ? picked.filter((p) => p !== name)
      : [...picked, name];
    show();
    choose([...picked]);
  });
  const show = () => {
    markPart(blocks, who, picked);
    buttons.forEach((b, i) => {
      const at = picked.indexOf(parts[i]!);
      b.setAttribute("aria-pressed", String(at >= 0));
      b.style.backgroundColor =
        at >= 0 ? PART_COLORS[at % PART_COLORS.length]!.bg : "";
    });
  };
  const note = buttons[0]!
    .closest("details")!
    .appendChild(document.createElement("p"));
  note.textContent =
    "Your lines are shaded, each character you pick in its own colour. A grey bar marks your cue: the line before yours.";
  show();
}
