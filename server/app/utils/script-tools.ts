/**
 * @module utils/script-tools
 * For a script in the viewer: a contents list of its headings, scenes and songs, and "My part", which
 * marks one character's speeches and the line before each. Built from the decrypted blocks, inside a
 * closed shadow root and drawn with the session font, so names and titles are never text in the page.
 * Highlighting is by class alone: annotations and shares count the characters of a block.
 * Used by pages/viewer/[id].vue.
 */

export interface ScriptBlock {
  el: HTMLElement;
  /** The block's text as written (not scrambled). */
  text: string;
  /** Its paragraph style (server/utils/document.ts BlockType), or its tag for a heading. */
  style: string;
}

const HEADINGS = new Set(["h1", "h2", "h3", "scene", "song"]);
const SPOKEN = new Set(["dialogue", "lyric"]);

/** "ELSA, ANNA (cont'd):" is ELSA and ANNA. */
function names(text: string): string[] {
  return text.replace(/\([^)]*\)/g, "").replace(/:/g, "").split(/[,&/+]|\band\b/i)
    .map((n) => n.trim().toUpperCase()).filter(Boolean);
}

/** Who says each block: the character named before it, until a heading or other text. */
function speakers(blocks: ScriptBlock[]): string[][] {
  let current: string[] = [];
  return blocks.map((b) => {
    if (b.style === "character") current = names(b.text);
    // a direction or a picture (a line of music) doesn't end a speech
    else if (!SPOKEN.has(b.style) && b.style !== "direction" && b.style !== "pic") current = [];
    return b.style === "character" || SPOKEN.has(b.style) ? current : [];
  });
}

/**
 * Mark `part`'s speeches "mine" and, before each, the last line someone else speaks "cue".
 * `part` null clears the marks.
 */
function markPart(blocks: ScriptBlock[], who: string[][], part: string | null) {
  let cue: HTMLElement | null = null;
  let mine = false;
  blocks.forEach((b, i) => {
    const own = !!part && who[i]!.includes(part);
    b.el.classList.toggle("mine", own);
    b.el.classList.remove("cue");
    if (b.style === "scene" || b.style === "song") cue = null;
    if (b.style === "character") {
      if (own && !mine) cue?.classList.add("cue");
      mine = own;
    } else if (SPOKEN.has(b.style) && !own) cue = b.el;
  });
}

/**
 * Fill `root` with the two lists; leaves it empty for a document with neither headings nor characters.
 * @param scramble the text as the session font shows it
 * @param chosen the part marked before the page was last drawn
 * @param choose told when a part is picked or dropped
 */
export function scriptTools(root: ShadowRoot, blocks: ScriptBlock[], scramble: (s: string) => string,
  chosen: string | null, choose: (part: string | null) => void) {
  root.innerHTML = "";
  const headings = blocks.filter((b) => HEADINGS.has(b.style) && b.text.trim());
  const parts = [...new Set(blocks.filter((b) => b.style === "character").flatMap((b) => names(b.text)))];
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

  const list = (title: string, kind: string, labels: string[], pick: (i: number) => void) => {
    const details = root.appendChild(document.createElement("details"));
    details.className = kind;
    details.appendChild(document.createElement("summary")).textContent = title;
    const ul = details.appendChild(document.createElement("ul"));
    return labels.map((label, i) => {
      const button = ul.appendChild(document.createElement("li")).appendChild(document.createElement("button"));
      button.type = "button";
      button.textContent = scramble(label);
      button.addEventListener("click", () => pick(i));
      return button;
    });
  };

  if (headings.length) {
    list("Contents", "contents", headings.map((h) => h.text), (i) => headings[i]!.el.scrollIntoView({ block: "start" }));
  }
  if (!parts.length) return;
  const who = speakers(blocks);
  let part = chosen && parts.includes(chosen) ? chosen : null;
  const buttons = list("My part", "part", parts, (i) => {
    part = part === parts[i] ? null : parts[i]!;
    show();
    choose(part);
  });
  const show = () => {
    markPart(blocks, who, part);
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(parts[i] === part)));
  };
  const note = buttons[0]!.closest("details")!.appendChild(document.createElement("p"));
  note.textContent = "Your lines are shaded. A grey bar marks your cue: the line before yours.";
  show();
}
