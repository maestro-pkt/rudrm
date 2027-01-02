/**
 * @module shared/sung
 * Who sings where in a line of music. A document holds music as pictures, so the editor records,
 * per picture, the stretches of its width each singer has (read from the engraved score's "NAME:"
 * labels, by bar), and the viewer's "My part" shades them. Used by app/utils/score.ts,
 * server/utils/document.ts, app/utils/script-tools.ts and docs/examples/unicorn-musical.
 */

/** [from, to, names]: fractions of the picture's width, and the label's names ("ELSA, ANNA"). */
export type Sung = [number, number, string];

const MAX_REGIONS = 64;
const MAX_NAMES = 200;

/** A singer label ("GRANDMA EDNA: (quietly)") as its names, else null. */
export function singerLabel(text: string): string | null {
  return (
    /^\s*(\p{Lu}[\p{Lu}\p{M}0-9 ,&/+'’.-]*):/u.exec(text)?.[1]!.trim() ?? null
  );
}

const decode = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, e: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e]!,
  );

/**
 * The stretches of each engraved line (one Verovio SVG each, in order).
 * @param carried who is singing when the first line starts, "" if nobody is named yet
 */
export function sungLines(svgs: string[], carried = ""): Sung[][] {
  let singing = carried;
  return svgs.map((svg) => {
    const width = Number(
      /class="definition-scale"[^>]*viewBox="0 0 ([\d.]+)/.exec(svg)?.[1],
    );
    const margin = Number(
      /class="page-margin"[^>]*translate\(([\d.]+)/.exec(svg)?.[1] ?? 0,
    );
    const out: Sung[] = [];
    for (const bar of svg.split(/class="measure"/).slice(1)) {
      const labels = [...bar.matchAll(/class="dir"[^>]*>([\s\S]*?)<\/g>/g)]
        .map((d) => singerLabel(decode(d[1]!.replace(/<[^>]*>/g, "").trim())))
        .filter((n) => n !== null);
      if (labels.length) singing = [...new Set(labels)].join(", ");
      // The bar runs as far as its staff lines (its horizontal strokes).
      const xs = [
        ...bar.matchAll(/d="M([\d.]+) ([\d.]+) L([\d.]+) \2"/g),
      ].flatMap((l) => [Number(l[1]), Number(l[3])]);
      if (!singing || !xs.length || !width) continue;
      const at = (x: number) =>
        Math.round(Math.min(1, Math.max(0, (margin + x) / width)) * 1e4) / 1e4;
      const [from, to] = [at(Math.min(...xs)), at(Math.max(...xs))];
      const last = out.at(-1);
      if (last && last[2] === singing) last[1] = to;
      else if (out.length < MAX_REGIONS)
        out.push([from, to, singing.slice(0, MAX_NAMES)]);
    }
    return out;
  });
}

/** The stretches in a picture's `data-sung` attribute; anything malformed is left out. */
export function parseSung(value: string | undefined): Sung[] {
  if (!value || value.length > MAX_REGIONS * (MAX_NAMES + 40)) return [];
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const fraction = (n: unknown): n is number =>
    typeof n === "number" && n >= 0 && n <= 1;
  return data
    .slice(0, MAX_REGIONS)
    .filter(
      (r): r is Sung =>
        Array.isArray(r) &&
        r.length === 3 &&
        fraction(r[0]) &&
        fraction(r[1]) &&
        r[0] < r[1] &&
        typeof r[2] === "string" &&
        r[2].length > 0 &&
        r[2].length <= MAX_NAMES,
    );
}
