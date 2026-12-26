/**
 * @module shared/annotations
 * What an annotation is, and the check that a stored one is well-formed. Used
 * by the viewer (app/utils/annotations) and the server (utils/annotations.ts).
 *
 * Places are a segment id and a character offset in its text (UTF-16 units);
 * lengths are sheet pixels (app/utils/annotations/sheet.ts). On a picture the
 * offset is 0 and points are measured from the picture's top left.
 */
export const ANNOTATION_COLORS = ["amber", "blue", "green", "red", "purple"] as const;
export const ANNOTATION_SHAPES = ["pen", "arrow", "circle", "box"] as const;
export type AnnotationColor = (typeof ANNOTATION_COLORS)[number];
export type AnnotationShape = (typeof ANNOTATION_SHAPES)[number];

export const ANNOTATION_LIMITS = {
  /** Characters of text in one note. */
  text: 5000,
  /** Numbers in one drawing: x and y for each point. */
  points: 4000,
  /** Bytes of JSON in one annotation. */
  bytes: 64 * 1024,
  /** Annotations in a layer. */
  count: 5000,
  /** Stored bytes in a layer. */
  layerBytes: 5 * 1024 * 1024,
  /** Changes in one save. */
  batch: 500,
  spaceLines: 40,
  margin: 400,
};

/** The one annotation that holds the margin widths. Its id is fixed, so two tabs can't make two. */
export const MARGINS_ID = "00000000-0000-4000-8000-000000000001";

export interface Place { s: string; o: number }
export interface Point extends Place { x: number; y: number }

export type Annotation =
  | { k: "mark"; style: "highlight" | "underline"; color: AnnotationColor; from: Place; to: Place }
  /** A label with an arrow to a piece of text, or to a point. dx, dy: the label's middle, from the target's. */
  | { k: "callout"; color: AnnotationColor; text: string; from: Place; to: Place; at?: Point; dx: number; dy: number }
  /** A note in a margin, level with its line and moved by dy. */
  | { k: "note"; side: "l" | "r"; color: AnnotationColor; text: string; at: Place; dy: number }
  /** A drawing: points relative to the column's left edge and the top of the line at `at`. */
  | { k: "ink"; shape: AnnotationShape; color: AnnotationColor; w: number; at: Place; pts: number[] }
  /** Blank lines before the line starting at `at`, or after the block. */
  | { k: "space"; color: AnnotationColor; text: string; at: Place; lines: number }
  | { k: "margins"; l: number; r: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Farther than anything can be drawn from its line. */
const FAR = 100_000;

const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const int = (v: unknown, min: number, max: number) => num(v, min, max) && Number.isInteger(v);
const place = (v: any) => !!v && typeof v === "object" && typeof v.s === "string" && UUID.test(v.s) && int(v.o, 0, 10_000_000);
const text = (v: unknown) => typeof v === "string" && v.length <= ANNOTATION_LIMITS.text;
const color = (v: any) => ANNOTATION_COLORS.includes(v);
const far = (v: unknown) => num(v, -FAR, FAR);

/** The fields of each kind and their checks. Anything not listed is refused. */
const FIELDS: Record<Annotation["k"], Record<string, (v: any) => boolean>> = {
  mark: { style: (v) => v === "highlight" || v === "underline", color, from: place, to: place },
  callout: {
    color, text, from: place, to: place, dx: far, dy: far,
    at: (v) => v === undefined || (place(v) && far(v.x) && far(v.y)),
  },
  note: { side: (v) => v === "l" || v === "r", color, text, at: place, dy: far },
  ink: {
    shape: (v) => ANNOTATION_SHAPES.includes(v), color, w: (v) => num(v, 1, 6), at: place,
    pts: (v) => Array.isArray(v) && v.length >= 4 && v.length % 2 === 0 && v.length <= ANNOTATION_LIMITS.points && v.every(far),
  },
  space: { color, text, at: place, lines: (v) => int(v, 1, ANNOTATION_LIMITS.spaceLines) },
  margins: { l: (v) => int(v, 0, ANNOTATION_LIMITS.margin), r: (v) => int(v, 0, ANNOTATION_LIMITS.margin) },
};

/** Why `value` isn't an annotation, or undefined if it is one. */
export function annotationProblem(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "an annotation must be an object";
  const v = value as Record<string, unknown>;
  const kind = v.k;
  if (typeof kind !== "string" || !Object.hasOwn(FIELDS, kind)) return "unknown kind of annotation";
  const fields = FIELDS[kind as Annotation["k"]];
  const extra = Object.keys(v).find((k) => k !== "k" && !Object.hasOwn(fields, k));
  if (extra !== undefined) return `unexpected field in a ${kind}`;
  const wrong = Object.keys(fields).find((k) => !fields[k]!(v[k]));
  return wrong && `bad ${wrong} in a ${kind}`;
}

/** The segments an annotation is about: whoever can't open them all doesn't get it. */
export function annotationSegments(a: Annotation): string[] {
  switch (a.k) {
    case "margins": return [];
    case "mark": return [a.from.s, a.to.s];
    case "callout": return a.at ? [a.from.s, a.to.s, a.at.s] : [a.from.s, a.to.s];
    default: return [a.at.s];
  }
}
