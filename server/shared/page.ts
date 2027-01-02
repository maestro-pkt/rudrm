/**
 * @module shared/page
 * A document's page setup, shared by the server (api/content.post.ts), the editor and the viewer
 * (app/utils/paginate.ts). Sizes are CSS pixels at 96 per inch. A document without a page setup
 * (every item made before pages) is shown as one continuous column.
 */

export const PAGE_SIZES = { a4: [794, 1123], letter: [816, 1056] } as const;
export const PAGE_MARGINS = { normal: 96, narrow: 48, wide: 144 } as const;
/** The space drawn between two pages. */
export const PAGE_GAP = 24;
/** The longest header or footer. */
export const PAGE_TEXT_MAX = 200;

/** Word's line numbering: body lines counted in the left margin (app/utils/paginate.ts). */
export interface LineNumbering {
  restart: "continuous" | "page";
  /** The first number after each restart. */
  start: number;
  /** Only every Nth line shows its number. */
  countBy: number;
  /** Gap between number and text in centimetres; 0 = automatic. */
  distance: number;
}

export interface PageSetup {
  lines?: LineNumbering;
  size: keyof typeof PAGE_SIZES;
  landscape: boolean;
  margin: keyof typeof PAGE_MARGINS;
}
/** The header and footer: content, so stored encrypted (a "page_text" segment). */
export interface PageText {
  header: string;
  footer: string;
}
export type PageInput = PageSetup & PageText;

/**
 * Checks a request's `page` value. Called by: api/content.post.ts.
 * @returns the setup and the header and footer apart, or what is wrong with it.
 */
export function parsePage(
  v: unknown,
): { setup: PageSetup; text: PageText } | string {
  const p = v as Partial<PageInput> | null;
  if (!p || typeof p !== "object") return "page must be an object";
  if (!Object.hasOwn(PAGE_SIZES, p.size ?? ""))
    return "page.size must be a4 or letter";
  if (!Object.hasOwn(PAGE_MARGINS, p.margin ?? ""))
    return "page.margin must be normal, narrow or wide";
  if (typeof p.landscape !== "boolean")
    return "page.landscape must be true or false";
  const text = { header: p.header ?? "", footer: p.footer ?? "" };
  for (const [name, value] of Object.entries(text)) {
    if (typeof value !== "string" || value.length > PAGE_TEXT_MAX)
      return `page.${name} must be text of at most ${PAGE_TEXT_MAX} characters`;
  }
  const setup: PageSetup = {
    size: p.size!,
    landscape: p.landscape,
    margin: p.margin!,
  };
  if (p.lines !== undefined) {
    const l = p.lines as Partial<LineNumbering> | null;
    const whole = (n: unknown, max: number) =>
      Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max;
    if (
      !l ||
      !["continuous", "page"].includes(l.restart ?? "") ||
      !whole(l.start, 9999) ||
      !whole(l.countBy, 100) ||
      typeof l.distance !== "number" ||
      !(l.distance >= 0 && l.distance <= 2)
    )
      return "page.lines is not a line numbering";
    setup.lines = {
      restart: l.restart!,
      start: l.start!,
      countBy: l.countBy!,
      distance: l.distance,
    };
  }
  return { setup, text };
}

/** A page's measurements. Called by: app/utils/paginate.ts and the two places that use it. */
export function pageGeometry(s: PageSetup) {
  const [w, h] = PAGE_SIZES[s.size];
  const [width, height] = s.landscape ? [h, w] : [w, h];
  const margin = PAGE_MARGINS[s.margin];
  return {
    width,
    height,
    margin,
    contentWidth: width - 2 * margin,
    contentHeight: height - 2 * margin,
    lines: s.lines,
  };
}
export type PageGeometry = ReturnType<typeof pageGeometry>;
