/**
 * @module docs/presentation/build
 *
 * Builds site/public/rudrm.pptx, which the docs site offers for download: an animated walk through RUDRM,
 * ending with an assessment of its strengths and of what is still open.
 *
 *   cd docs/presentation && npm install && npm run build
 *
 * pptxgenjs lays out the slides; a post-processing pass then writes what it
 * can't: theme colors, slide transitions, and the animations (entrance, exit
 * and motion paths) as PowerPoint <p:timing> XML. Facts come from CLAUDE.md,
 * site/security/threat-model.md and site/verify/test-plan.md: update the slides when those
 * change, then rebuild. The Grafana and alert screenshots (assets/mon-*.png) are 1600x900 captures of the
 * dashboards and monitors on a test stack after a test run. The OpenSearch dashboard pictures
 * (assets/osd-*.png) are 1600-wide cuts of those dashboards filled with generated sample data.
 *
 * Environment: DECK_OUT, another output path; DECK_RAW, stop before post-processing; and the
 * debug switches at DBG below. Positions and sizes are in inches, animation times in milliseconds.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pptxgen from "pptxgenjs";
import sharp from "sharp";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as Lu from "react-icons/lu";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// pptxgenjs's own copy of JSZip, which isn't a dependency of ours and may not be hoisted.
const JSZip = require(
  require.resolve("jszip", { paths: [require.resolve("pptxgenjs")] }),
);
const OUT =
  process.env.DECK_OUT ??
  join(HERE, "..", "..", "site", "public", "rudrm.pptx");
// Debug switches: DECK_NO_ANIM=1, DECK_NO_TRANS=1, DECK_NO_THEME=1, DECK_ONLY=<slide numbers to animate>.
const DBG = {
  anim: !process.env.DECK_NO_ANIM,
  trans: !process.env.DECK_NO_TRANS,
  theme: !process.env.DECK_NO_THEME,
  only: process.env.DECK_ONLY?.split(",").map(Number),
};
/**
 * Absolute path of a file in assets/.
 * Called by: crop().
 *
 * @param {string} f - the file's name.
 * @returns {string}
 */
const asset = (f) => join(HERE, "assets", f);

// ------------------------------------------------------------------ theme
// The brand is yellow and black (docs/brand/logo/theme.md; the app's server/app/assets/console.css).
// Color carries meaning throughout: yellow is post-quantum, steel classical, black symmetric, amber a
// key or a warning, green verified or a strength, red revocation or an open finding. Yellow is never
// text or a thin line on white: it is unreadable there.
/** The palette as RRGGBB, for SVG, icons and the theme. Slides use COL instead. */
const HEX = {
  ink: "111111",
  paper: "FFFFFF",
  night: "111111",
  mist: "F0F0EC",
  brand: "FFD400",
  amber: "8A5A12",
  green: "24643F",
  red: "B3261E",
  steel: "5F5F5A",
  muted: "63635E",
};
/** The palette in the slots of a PowerPoint theme; written in by the post-processing pass. */
const THEME = {
  name: "RUDRM",
  colors: {
    dk1: HEX.ink,
    lt1: HEX.paper,
    dk2: HEX.night,
    lt2: HEX.mist,
    accent1: HEX.brand,
    accent2: HEX.amber,
    accent3: HEX.green,
    accent4: HEX.red,
    accent5: HEX.steel,
    accent6: HEX.muted,
    hlink: HEX.ink,
    folHlink: HEX.steel,
  },
};
/** Slide width and height (LAYOUT_WIDE). */
const W = 13.333;
const H = 7.5;

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";
pres.title = "RUDRM: how it works, and how strong it is";
pres.author = "RUDRM project";
pres.theme = { headFontFace: "Cambria", bodyFontFace: "Calibri" };
const C = pres.SchemeColor;
/**
 * The palette as references to theme colors, so recoloring the theme in PowerPoint recolors the
 * deck.
 */
const COL = {
  ink: C.text1,
  paper: C.background1,
  night: C.text2,
  mist: C.background2,
  brand: C.accent1,
  amber: C.accent2,
  green: C.accent3,
  red: C.accent4,
  steel: C.accent5,
  muted: C.accent6,
};
const MONO = "Consolas";

/**
 * Draws the dark backdrop: a lattice of points, the structure ML-KEM and ML-DSA are built on, with
 * one short vector picked out in yellow.
 * Called by: the layouts below.
 *
 * @param {boolean} [withVector] - false leaves out the vector.
 * @returns {Promise<string>} a PNG as pptxgenjs data.
 */
async function latticePng(withVector = true) {
  const dots = [];
  for (let y = 30; y < 1080; y += 54)
    for (let x = 30; x < 1920; x += 54) {
      dots.push(
        `<circle cx="${x}" cy="${y}" r="2.4" fill="#FFFFFF" fill-opacity="0.10"/>`,
      );
    }
  const ox = 1488,
    oy = 840;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080">
    <rect width="1920" height="1080" fill="#${HEX.night}"/>${dots.join("")}${
      withVector
        ? `
    <line x1="${ox}" y1="${oy}" x2="${ox + 108}" y2="${oy - 54}" stroke="#${HEX.brand}" stroke-width="3" stroke-opacity="0.75"/>
    <line x1="${ox}" y1="${oy}" x2="${ox - 54}" y2="${oy - 162}" stroke="#${HEX.brand}" stroke-width="3" stroke-opacity="0.45"/>
    <circle cx="${ox}" cy="${oy}" r="6" fill="#${HEX.brand}"/>
    <circle cx="${ox + 108}" cy="${oy - 54}" r="6" fill="#${HEX.brand}"/>
    <circle cx="${ox - 54}" cy="${oy - 162}" r="5" fill="#${HEX.brand}" fill-opacity="0.6"/>`
        : ""
    }</svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return "image/png;base64," + png.toString("base64");
}

/**
 * Renders a Lucide icon to a PNG.
 * Called by: icon().
 *
 * @param {string} name - its export name in react-icons/lu.
 * @param {string} hex - RRGGBB.
 * @param {number} [size] - pixels.
 * @returns {Promise<string>} a PNG as pptxgenjs data.
 * @throws {Error} there is no such icon.
 */
async function iconData(name, hex, size = 256) {
  const Comp = Lu[name];
  if (!Comp) throw new Error(`no icon ${name}`);
  const svg = renderToStaticMarkup(
    React.createElement(Comp, { size }),
  ).replaceAll("currentColor", `#${hex}`);
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return "image/png;base64," + png.toString("base64");
}

/**
 * Cuts a rectangle, in pixels, out of an image in assets/.
 * Called by: the slides that show screenshots.
 *
 * @param {string} file - name in assets/.
 * @param {number} left
 * @param {number} top
 * @param {number} width
 * @param {number} height
 * @returns {Promise<string>} a PNG as pptxgenjs data.
 */
async function crop(file, left, top, width, height) {
  const png = await sharp(asset(file))
    .extract({ left, top, width, height })
    .png()
    .toBuffer();
  return "image/png;base64," + png.toString("base64");
}

/**
 * The RUDRM symbol as a PNG.
 * Called by: the layouts below.
 *
 * @param {string} file - an SVG in docs/brand/logo.
 * @returns {Promise<string>} a PNG as pptxgenjs data.
 */
async function logoPng(file) {
  const png = await sharp(join(HERE, "..", "brand", "logo", file), {
    density: 300,
  })
    .resize(644, 512)
    .png()
    .toBuffer();
  return "image/png;base64," + png.toString("base64");
}
/** The symbol's width for a height, in the logo files' shape. */
const logoW = (h) => (h * 322) / 256;
/** A master's object that places the symbol. Called by: the layouts below. */
const logo = (data, x, y, h) => ({ image: { data, x, y, w: logoW(h), h } });

// ------------------------------------------------------------------ layouts
const lattice = await latticePng();
const latticePlain = await latticePng(false);
const logoOnDark = await logoPng("symbol-on-black.svg");
const logoOnLight = await logoPng("symbol-black.svg");
pres.defineSlideMaster({
  title: "TITLE",
  background: { data: lattice },
  objects: [
    logo(logoOnDark, 0.72, 0.6, 1.35),
    {
      placeholder: {
        options: {
          name: "title",
          type: "title",
          x: 0.8,
          y: 2.05,
          w: 11.5,
          h: 1.3,
          fontFace: "Cambria",
          fontSize: 66,
          bold: true,
          color: COL.paper,
          margin: 0,
          valign: "bottom",
          align: "left",
        },
        text: "",
      },
    },
    {
      placeholder: {
        options: {
          name: "body",
          type: "body",
          x: 0.8,
          y: 3.55,
          w: 9.0,
          h: 1.0,
          fontFace: "Calibri",
          fontSize: 24,
          color: COL.mist,
          margin: 0,
          valign: "top",
        },
        text: "",
      },
    },
  ],
});
pres.defineSlideMaster({
  title: "DIVIDER",
  background: { data: lattice },
  objects: [
    logo(logoOnDark, 11.55, 0.55, 0.85),
    {
      placeholder: {
        options: {
          name: "title",
          type: "title",
          x: 0.8,
          y: 3.25,
          w: 11.5,
          h: 1.1,
          fontFace: "Cambria",
          fontSize: 44,
          bold: true,
          color: COL.paper,
          margin: 0,
          valign: "top",
          align: "left",
        },
        text: "",
      },
    },
    {
      placeholder: {
        options: {
          name: "body",
          type: "body",
          x: 0.8,
          y: 4.45,
          w: 9.5,
          h: 1.0,
          fontFace: "Calibri",
          fontSize: 20,
          color: COL.mist,
          margin: 0,
          valign: "top",
        },
        text: "",
      },
    },
  ],
});
pres.defineSlideMaster({
  title: "CONTENT",
  background: { color: HEX.paper },
  objects: [
    {
      placeholder: {
        options: {
          name: "title",
          type: "title",
          x: 0.6,
          y: 0.4,
          w: 12.1,
          h: 0.75,
          fontFace: "Cambria",
          fontSize: 30,
          bold: true,
          color: COL.ink,
          margin: 0,
          valign: "top",
          align: "left",
        },
        text: "",
      },
    },
    logo(logoOnLight, 0.6, 7.0, 0.32),
    {
      text: {
        text: "RUDRM",
        options: {
          x: 1.08,
          y: 7.02,
          w: 3,
          h: 0.28,
          fontSize: 10,
          color: COL.muted,
          margin: 0,
        },
      },
    },
  ],
  slideNumber: {
    x: 12.23,
    y: 7.02,
    w: 0.5,
    h: 0.28,
    fontSize: 10,
    color: HEX.muted,
    align: "right",
    margin: 0,
  },
});
pres.defineSlideMaster({
  title: "CLOSING",
  background: { data: latticePlain },
  objects: [
    logo(logoOnDark, 11.55, 0.45, 0.85),
    {
      placeholder: {
        options: {
          name: "title",
          type: "title",
          x: 0.8,
          y: 0.6,
          w: 11.7,
          h: 0.8,
          fontFace: "Cambria",
          fontSize: 34,
          bold: true,
          color: COL.paper,
          margin: 0,
          valign: "top",
          align: "left",
        },
        text: "",
      },
    },
  ],
});

// ------------------------------------------------------------------ helpers
/** One entry per slide in order; the post-processing pass turns `steps` into animations. */
const slides = [];
let section = "";
/**
 * Adds a slide to the current section.
 * Called by: every slide, and divider().
 *
 * @param {string} master - TITLE, DIVIDER, CONTENT or CLOSING.
 * @param {string|null} title - null when the caller fills in the title placeholder.
 * @param {string} notes - speaker notes.
 * @param {string} [transition] - a key of TRANSITIONS.
 * @returns {{s: object, steps: object[], n: number, transition: string}} the context every helper
 *   takes: the pptxgenjs slide, its animation steps and the counter behind nm().
 */
function newSlide(master, title, notes, transition = "fade") {
  const s = pres.addSlide({ masterName: master, sectionTitle: section });
  const ctx = { s, steps: [], n: 0, transition };
  if (title) s.addText(title, { placeholder: "title" });
  if (notes) s.addNotes(notes);
  slides.push(ctx);
  return ctx;
}
/**
 * Starts a section; later slides belong to it.
 * Called by: the top level, before each part.
 *
 * @param {string} title - the section's name.
 */
function startSection(title) {
  section = title;
  pres.addSection({ title });
}
/**
 * A shape name unique on the slide. Animations find their targets by it, so every shape gets one.
 * Called by: the drawing helpers below.
 *
 * @param {object} ctx - from newSlide().
 * @param {string} base - what the shape is.
 * @returns {string}
 */
const nm = (ctx, base) => `${base}-${++ctx.n}`;

/**
 * Adds a text box in the deck's default style.
 * Called by: most slides, and divider().
 *
 * @param {object} ctx - from newSlide().
 * @param {string|object[]} str - text, or pptxgenjs text runs.
 * @param {object} [o] - pptxgenjs options that override the defaults, plus `name`.
 * @returns {string} the shape's name, for anim().
 */
function text(ctx, str, o = {}) {
  const { name, ...rest } = o;
  const id = name ?? nm(ctx, "text");
  ctx.s.addText(str, {
    isTextBox: true,
    margin: 0,
    fontSize: 15,
    color: COL.ink,
    valign: "top",
    fontFace: "Calibri",
    ...rest,
    objectName: id,
  });
  return id;
}
/**
 * A rounded panel; with `str`, the text sits inside it.
 * Called by: most slides, and picture().
 *
 * @param {object} ctx - from newSlide().
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {object} [o] - `fill`, `fillT` (transparency in percent), `line`, `lineW`, `r` (corner
 *   radius), `name`, and any pptxgenjs text option.
 * @param {string|object[]} [str] - text, or pptxgenjs text runs.
 * @returns {string} the shape's name, for anim().
 */
function panel(ctx, x, y, w, h, o = {}, str = "") {
  const { name, fill = COL.mist, fillT, line, lineW = 1, r = 0.1, ...rest } = o;
  const id = name ?? nm(ctx, "panel");
  ctx.s.addText(str, {
    shape: pres.ShapeType.roundRect,
    rectRadius: r,
    x,
    y,
    w,
    h,
    fill: { color: fill, ...(fillT ? { transparency: fillT } : {}) },
    line: line ? { color: line, width: lineW } : { type: "none" },
    margin: 8,
    fontSize: 14,
    color: COL.ink,
    valign: "middle",
    align: "center",
    fontFace: "Calibri",
    ...rest,
    objectName: id,
  });
  return id;
}
/**
 * Draws an arrow from (x1,y1) to (x2,y2).
 * Called by: the diagram slides.
 *
 * @param {object} ctx - from newSlide().
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {object} [o] - `color`, `width`, `dash`, `both` (a head at each end), `noHead`, `name`.
 * @returns {string} the shape's name, for anim().
 */
function arrow(ctx, x1, y1, x2, y2, o = {}) {
  const id = o.name ?? nm(ctx, "arrow");
  ctx.s.addShape(pres.ShapeType.line, {
    // A line shape is a box with a diagonal; the flips choose which one and its direction.
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
    flipH: x2 < x1,
    flipV: y2 < y1,
    line: {
      color: o.color ?? COL.muted,
      width: o.width ?? 1.75,
      endArrowType: o.noHead ? undefined : "triangle",
      beginArrowType: o.both ? "triangle" : undefined,
      dashType: o.dash,
    },
    objectName: id,
  });
  return id;
}
/**
 * Adds an icon.
 * Called by: badge(), and slides that show a bare icon.
 *
 * @param {object} ctx - from newSlide().
 * @param {string} name - a react-icons/lu export.
 * @param {number} x
 * @param {number} y
 * @param {number} size
 * @param {string} hex - RRGGBB.
 * @returns {Promise<string>} the shape's name, for anim().
 */
async function icon(ctx, name, x, y, size, hex) {
  const id = nm(ctx, "icon");
  ctx.s.addImage({
    data: await iconData(name, hex),
    x,
    y,
    w: size,
    h: size,
    objectName: id,
    altText: name.replace(/^Lu/, "") + " icon",
  });
  return id;
}
/**
 * An icon in a filled circle: the deck's recurring marker.
 * Called by: many slides.
 *
 * @param {object} ctx - from newSlide().
 * @param {string} name - a react-icons/lu export.
 * @param {number} x
 * @param {number} y
 * @param {number} d - diameter.
 * @param {string} [fill] - the circle, from COL.
 * @param {string} [fg] - the icon, RRGGBB; black on yellow and white on the rest.
 * @returns {Promise<string[]>} the names of circle and icon, to animate together.
 */
async function badge(
  ctx,
  name,
  x,
  y,
  d,
  fill = COL.brand,
  fg = fill === COL.brand ? HEX.ink : HEX.paper,
) {
  const id = nm(ctx, "badge");
  ctx.s.addShape(pres.ShapeType.ellipse, {
    x,
    y,
    w: d,
    h: d,
    fill: { color: fill },
    line: { type: "none" },
    objectName: id,
  });
  const ic = await icon(ctx, name, x + d * 0.24, y + d * 0.24, d * 0.52, fg);
  return [id, ic];
}
/**
 * A screenshot on a framed panel, so white pages don't melt into the slide.
 * Called by: the slides with screenshots.
 *
 * @param {object} ctx - from newSlide().
 * @param {string} data - from crop().
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {string} alt - alternative text.
 * @param {boolean} [frame] - false leaves out the panel.
 * @returns {Promise<string[]>} the shapes' names, to animate together.
 */
async function picture(ctx, data, x, y, w, h, alt, frame = true) {
  const parts = [];
  if (frame)
    parts.push(
      panel(ctx, x - 0.1, y - 0.1, w + 0.2, h + 0.2, {
        fill: COL.paper,
        line: COL.muted,
        lineW: 0.75,
        r: 0.06,
      }),
    );
  const id = nm(ctx, "pic");
  ctx.s.addImage({ data, x, y, w, h, objectName: id, altText: alt });
  parts.push(id);
  return parts;
}

/**
 * Records an animation step; timingXml() writes it.
 * Called by: every slide, and move().
 *
 * @param {object} ctx - from newSlide().
 * @param {"click"|"after"|"with"} on - wait for a click, follow the previous step, or run with it.
 * @param {string} fx - fade, wipeL, wipeR, wipeU, wipeD, zoom, exit or move.
 * @param {string|Array} targets - shape names, nested as the helpers return them; all animate at
 *   once.
 * @param {object} [o] - `dur` and `delay` in ms, and `path` for a move.
 */
function anim(ctx, on, fx, targets, o = {}) {
  ctx.steps.push({
    on,
    fx,
    targets: [targets].flat(Infinity),
    dur: o.dur ?? (fx === "move" ? 1400 : 500),
    delay: o.delay ?? 0,
    path: o.path,
  });
}
/**
 * Motion path moving a shape's top-left from (x1,y1) to (x2,y2), in inches.
 * Called by: the slides where something travels.
 *
 * @param {object} ctx - from newSlide().
 * @param {string} on - as for anim().
 * @param {string|Array} target - as for anim().
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {object} [o] - as for anim().
 */
function move(ctx, on, target, x1, y1, x2, y2, o = {}) {
  // PowerPoint's paths are relative to the shape and in fractions of the slide.
  const dx = ((x2 - x1) / W).toFixed(4);
  const dy = ((y2 - y1) / H).toFixed(4);
  anim(ctx, on, "move", target, { ...o, path: `M 0 0 L ${dx} ${dy} E` });
}

// ================================================================== slides
// ---- 1 title
startSection("Introduction");
{
  const ctx = newSlide(
    "TITLE",
    null,
    "RUDRM lets readers do their work with protected text and images — read, ask for more time, share a part, clip, or ask to print — inside rules the creator sets, and keeps the creator aware of every ask. Anything that crosses the network is protected with post-quantum cryptography. This deck covers how it works, how it was tested, what it does well and what is still open.",
  );
  ctx.s.addText("RUDRM", { placeholder: "title" });
  ctx.s.addText(
    "Reasonable Use Digital Rights Management (roo dee-ar-em): text and images, built for the post-quantum era",
    { placeholder: "body" },
  );
  const t = text(
    ctx,
    "How it works, how it was tested, and what is still open",
    { x: 0.8, y: 4.75, w: 9, h: 0.45, fontSize: 18, color: COL.brand },
  );
  const d = text(ctx, "December 2026", {
    x: 0.8,
    y: 6.55,
    w: 4,
    h: 0.35,
    fontSize: 14,
    color: COL.mist,
  });
  anim(ctx, "after", "fade", t, { delay: 300, dur: 700 });
  anim(ctx, "with", "fade", d, { delay: 300, dur: 700 });
}

// ---- 2 what it does
{
  const ctx = newSlide(
    "CONTENT",
    "What RUDRM does",
    "Four moves, going both ways. A creator writes something: text, an image, or a document mixing both. They address it to specific people and choose, per person, which devices it may open on and how long keys last. Recipients read it in Chrome or Edge, or clip it into Word or PowerPoint — and they can ask for more time, share a part, or ask to print. The creator sees each ask and decides. Revocation is there when it's needed: open copies go blank within seconds. Licensed scripts are the pattern it fits best: a licensor addresses a script to a theatre for the run, cast, crew and stage managers are addressed for their dates, people joining mid-run are added and people leaving lose access at once, and when the run closes the script closes for everyone — nothing to return, nothing to lose.",
  );
  const items = [
    [
      "LuPenLine",
      "Write",
      "A creator writes text, uploads an image, or builds a document with both.",
    ],
    [
      "LuUsers",
      "Address",
      "They pick who may open it, on which kind of device, and for how long.",
    ],
    [
      "LuEye",
      "Use and ask",
      "Recipients read in Chrome or Edge, clip into Word or PowerPoint, ask for more time, share a part, or ask to print.",
    ],
    [
      "LuBan",
      "Decide",
      "The creator sees each ask and decides. When they have to, revocation blanks open copies.",
    ],
  ];
  const w = 2.7,
    gap = 0.45,
    y = 1.75,
    h = 3.55;
  for (let i = 0; i < items.length; i++) {
    const x = 0.6 + i * (w + gap);
    const [ic, head, body] = items[i];
    const p = panel(ctx, x, y, w, h);
    const b = await badge(
      ctx,
      ic,
      x + 0.3,
      y + 0.35,
      0.8,
      i === 3 ? COL.red : COL.brand,
    );
    const t = text(
      ctx,
      [
        {
          text: head,
          options: {
            bold: true,
            fontSize: 22,
            fontFace: "Cambria",
            breakLine: true,
          },
        },
        { text: body, options: { fontSize: 16 } },
      ],
      { x: x + 0.3, y: y + 1.4, w: w - 0.6, h: 2.0, paraSpaceAfter: 6 },
    );
    const parts = [p, b, t];
    if (i > 0)
      parts.push(arrow(ctx, x - gap + 0.07, y + h / 2, x - 0.07, y + h / 2));
    anim(ctx, i === 0 ? "after" : "after", "wipeL", parts, {
      delay: i === 0 ? 200 : 150,
    });
  }
  const note = text(
    ctx,
    "A licensed script that must come back, a board pack for the week of the meeting, a draft for outside counsel: named people, bounded dates, and a copy that stops opening when the dates do. No Microsoft Purview, no outside rights service.",
    {
      x: 0.6,
      y: 5.85,
      w: 12.1,
      h: 0.5,
      fontSize: 17,
      italic: true,
      color: COL.night,
    },
  );
  anim(ctx, "after", "fade", note, { delay: 200 });
}

// ---- 3 two tiers
{
  const ctx = newSlide(
    "CONTENT",
    "Two kinds of endpoint, chosen per item",
    "The creator picks, per item and per recipient, which endpoint tiers may open it. Tier E, Enforced, is a managed Windows machine with the rudrm-agent and its device service installed, and usually the browser extension: the device proves itself with its own post-quantum key, and protected windows are kept out of screenshots and recordings: Word and PowerPoint holding protected clips, and the agent's own protected viewer, which is where Tier E content opens instead of a browser tab. Tier D, Deterrence, is any Chrome or Edge with nothing installed: it can't stop a screenshot, so it deters and attributes instead.",
  );
  const rows = [
    [
      "Needs",
      "Managed Windows with rudrm-agent installed",
      "Any Chrome or Edge, nothing installed",
    ],
    [
      "Screenshots and recording",
      "Blocked: protected viewer, Word, PowerPoint",
      "Can't be blocked, only deterred",
    ],
    ["Device proof", "ML-DSA device key, fresh 5-minute token", "None"],
    [
      "Visible watermark",
      "Images and text, per viewer",
      "Images and text, per viewer",
    ],
    ["Scrambled font, copy blocking", "Yes", "Yes"],
  ];
  const x0 = 0.6,
    lw = 3.4,
    cw = 4.25,
    gap = 0.1;
  const hy = 1.55;
  const he = panel(ctx, x0 + lw + gap, hy, cw, 0.75, { fill: COL.brand }, [
    {
      text: "Tier E",
      options: {
        bold: true,
        fontSize: 20,
        color: COL.ink,
        fontFace: "Cambria",
      },
    },
    { text: "   Enforced", options: { fontSize: 16, color: COL.ink } },
  ]);
  const hd = panel(
    ctx,
    x0 + lw + cw + 2 * gap,
    hy,
    cw,
    0.75,
    { fill: COL.steel },
    [
      {
        text: "Tier D",
        options: {
          bold: true,
          fontSize: 20,
          color: COL.paper,
          fontFace: "Cambria",
        },
      },
      { text: "   Deterrence", options: { fontSize: 16, color: COL.paper } },
    ],
  );
  anim(ctx, "after", "fade", [he, hd], { delay: 200 });
  for (let i = 0; i < rows.length; i++) {
    const y = 2.45 + i * 0.78;
    const [label, e, d] = rows[i];
    const parts = [
      text(ctx, label, {
        x: x0,
        y,
        w: lw,
        h: 0.68,
        bold: true,
        fontSize: 16,
        valign: "middle",
      }),
      panel(
        ctx,
        x0 + lw + gap,
        y,
        cw,
        0.68,
        { fill: COL.brand, fillT: 88, align: "left", margin: 10 },
        e,
      ),
      panel(
        ctx,
        x0 + lw + cw + 2 * gap,
        y,
        cw,
        0.68,
        {
          fill: COL.steel,
          fillT: 88,
          align: "left",
          margin: 10,
          color: i === 1 || i === 2 ? COL.red : COL.ink,
        },
        d,
      ),
    ];
    anim(ctx, "click", "wipeL", parts);
  }
  const n = text(
    ctx,
    "Per recipient the creator allows E, D or both. A recipient's tiers can only be a subset of the item's.",
    { x: x0, y: 6.45, w: 12.1, h: 0.4, fontSize: 14, color: COL.muted },
  );
  anim(ctx, "after", "fade", n);
}

// ---- 4 architecture
{
  const ctx = newSlide(
    "CONTENT",
    "The parts and how they connect",
    "Every client reaches RUDRM through one front door, nginx on port 443. For the app it only passes the encrypted connection through, so TLS, client certificates and the post-quantum key exchange still end at the server, whose own port isn't published. The server is a Nuxt 4 and Nitro application on Node 24, and holds the policy engine, key wrapping, watermarking, the per-session font generator and the audit log. Postgres holds metadata and wrapped keys; the RustFS object store holds only ciphertext. The key-encryption key lives in a key server, OpenBao or a KMIP server, or in a file for development. On the endpoint side: the Chrome or Edge viewer; the MV3 extension, whose only job is to open the agent's protected viewer; one Rust rudrm-agent, which runs that viewer and serves the Office add-ins over a named pipe; and a Windows service that holds the device key.",
  );
  const L = 0.6,
    LW = 3.0;
  /** One endpoint box in the left column. Called by: this slide. */
  const ep = (y, h, head, sub, fill = COL.mist, x = L, w = LW) =>
    panel(ctx, x, y, w, h, { fill, align: "left", margin: 10 }, [
      { text: head, options: { bold: true, fontSize: 16, breakLine: true } },
      { text: sub, options: { fontSize: 13, color: COL.muted } },
    ]);
  // front door and server
  const fd = panel(
    ctx,
    4.95,
    1.5,
    1.35,
    3.65,
    { fill: COL.steel, fillT: 85, margin: 4 },
    [
      {
        text: "Front door",
        options: { bold: true, fontSize: 14, breakLine: true },
      },
      {
        text: "nginx :443 passes TLS through",
        options: { fontSize: 12, color: COL.muted },
      },
    ],
  );
  const SX = 6.85,
    SY = 1.5,
    SW = 3.2,
    SH = 3.65;
  const srv = panel(
    ctx,
    SX,
    SY,
    SW,
    SH,
    { fill: COL.brand, fillT: 86, valign: "top", align: "left", margin: 10 },
    [
      {
        text: "RUDRM server",
        options: {
          bold: true,
          fontSize: 18,
          fontFace: "Cambria",
          breakLine: true,
        },
      },
      {
        text: "Nuxt 4 / Nitro on Node 24, mTLS",
        options: { fontSize: 12, color: COL.muted },
      },
    ],
  );
  const chips = [
    "Policy and access",
    "Licenses and leases",
    "Key wrapping",
    "Watermarking",
    "Session fonts",
    "Audit log",
  ];
  const chipIds = chips.map((c, i) =>
    panel(
      ctx,
      SX + 0.12 + (i % 2) * 1.52,
      SY + 1.05 + Math.floor(i / 2) * 0.82,
      1.44,
      0.64,
      { fill: COL.paper, fontSize: 12, margin: 2 },
      c,
    ),
  );
  const pass = [2.0, 4.65].map((y) =>
    arrow(ctx, 6.3, y, SX, y, { color: COL.ink, both: true }),
  );
  anim(ctx, "after", "fade", [fd, ...pass, srv, ...chipIds], { delay: 200 });
  // stores and key server
  const store = (y, head, sub) =>
    panel(
      ctx,
      10.5,
      y,
      2.25,
      0.95,
      { fill: COL.mist, align: "left", margin: 8 },
      [
        { text: head, options: { bold: true, fontSize: 16, breakLine: true } },
        { text: sub, options: { fontSize: 12, color: COL.muted } },
      ],
    );
  const stores = [
    store(1.5, "Postgres", "metadata, wrapped keys"),
    store(2.85, "RustFS (S3)", "ciphertext only"),
    store(4.2, "Key server", "OpenBao or KMIP (dev: a file)"),
  ];
  anim(ctx, "click", "fade", [
    ...stores,
    ...[1.975, 3.325, 4.675].map((y) =>
      arrow(ctx, SX + SW, y, 10.5, y, { both: true }),
    ),
  ]);
  /** A 10 pt label above an arrow into the front door. Called by: this slide. */
  const via = (y, str) =>
    text(ctx, str, {
      x: L + LW + 0.02,
      y,
      w: 1.31,
      h: 0.45,
      fontSize: 10,
      color: COL.ink,
      align: "center",
      valign: "bottom",
    });
  // browser
  const br = ep(1.5, 1.0, "Chrome / Edge viewer", "decrypts in a Web Worker");
  const a1 = arrow(ctx, L + LW, 2.0, 4.95, 2.0, { color: COL.ink, both: true });
  anim(ctx, "click", "wipeL", [br, a1, via(1.5, "mTLS, PQ hybrid")]);
  // extension + agent
  const ex = ep(2.95, 0.75, "MV3 extension", "opens the protected viewer");
  const ag = ep(
    4.15,
    1.0,
    "rudrm-agent (Rust)",
    "protected viewer, named pipe",
  );
  const a2 = arrow(ctx, L + 1.5, 2.5, L + 1.5, 2.95, { both: true });
  const a3 = arrow(ctx, L + 1.5, 3.7, L + 1.5, 4.15, { both: true });
  const l3 = text(ctx, "native messaging", {
    x: L + 1.6,
    y: 3.77,
    w: 1.4,
    h: 0.3,
    fontSize: 11,
    color: COL.muted,
  });
  const a4 = arrow(ctx, L + LW, 4.65, 4.95, 4.65, {
    color: COL.ink,
    both: true,
  });
  anim(ctx, "click", "wipeU", [ex, a2]);
  anim(ctx, "after", "wipeU", [
    ag,
    a3,
    l3,
    a4,
    via(4.1, "mTLS, device signatures"),
  ]);
  // office and device service
  const of = ep(5.75, 0.95, "Office add-ins", "Word, PowerPoint, Outlook");
  const a5 = arrow(ctx, L + 1.5, 5.15, L + 1.5, 5.75, { both: true });
  const l5 = text(ctx, "named pipe", {
    x: L + 1.6,
    y: 5.3,
    w: 1.0,
    h: 0.3,
    fontSize: 11,
    color: COL.muted,
  });
  anim(ctx, "click", "wipeU", [of, a5, l5]);
  const ds = ep(
    5.75,
    0.95,
    "Device service",
    "runs as SYSTEM, holds the device key",
    COL.mist,
    4.3,
    3.0,
  );
  const a6 = arrow(ctx, L + LW, 5.05, 4.3, 5.95, { both: true });
  const l6 = text(ctx, "named pipe", {
    x: 4.1,
    y: 5.3,
    w: 1.2,
    h: 0.3,
    fontSize: 11,
    color: COL.muted,
  });
  const a7 = arrow(ctx, 5.6, 5.75, 5.6, 5.15, { color: COL.ink, both: true });
  const l7 = text(ctx, "enrolls, reports boot", {
    x: 5.7,
    y: 5.3,
    w: 1.6,
    h: 0.3,
    fontSize: 11,
    color: COL.muted,
  });
  anim(ctx, "click", "wipeU", [ds, a6, l6, a7, l7]);
  const cap = text(
    ctx,
    "One agent serves the protected viewer and the Office add-ins, so device proof and key handling are written once.",
    {
      x: 7.6,
      y: 5.75,
      w: 5.15,
      h: 0.95,
      fontSize: 14,
      color: COL.night,
      italic: true,
    },
  );
  anim(ctx, "after", "fade", cap);
}

// ---- 4b networks
{
  const ctx = newSlide(
    "CONTENT",
    "Inside the server: one network per tier",
    "Each colour is one Docker network. A container reaches only the containers it is joined to by a line, so the front door can't reach the database. Each line says what travels on it and, below, how it is protected; an arrow points the way the information goes. Postgres and the object store refuse plaintext. The server signs in to the database as an account that can't change tables or edit the audit log, whether the key server is OpenBao or KMIP. This limits what a compromised container can reach; whoever controls the Docker host still controls everything. Not drawn: Vector reaches the Docker API, for container logs, over a seventh network to a small proxy that holds the socket and allows only reads of containers and their logs. The plain-HTTP dev server starts only when asked for.",
  );
  // One colour per network, far enough apart to tell them apart in the legend.
  const NET = {
    front: "222222",
    store: "2E7D32",
    keys: "8E24AA",
    db: "1565C0",
    audit: "E65100",
    metrics: "00838F",
    search: "C62828",
  };
  /** One container. Called by: this slide. */
  const node = (x, y, w, h, head) =>
    panel(
      ctx,
      x,
      y,
      w,
      h,
      { fill: COL.mist, fontSize: 15, bold: true, margin: 4 },
      head,
    );
  /** A link in its network's colour. Called by: this slide. */
  const link = (net, x1, y1, x2, y2, both) =>
    arrow(ctx, x1, y1, x2, y2, { color: NET[net], width: 3.5, both });
  /** What travels on a link, above the line, and how it is protected, below. Called by: this slide. */
  const tag = (x, y, w, what, how, align = "center") => [
    text(ctx, what, {
      x,
      y: y - 0.29,
      w,
      h: 0.25,
      fontSize: 12,
      bold: true,
      align,
      valign: "bottom",
    }),
    text(ctx, how, {
      x,
      y: y + 0.05,
      w,
      h: 0.22,
      fontSize: 11,
      color: COL.muted,
      align,
    }),
  ];
  const front = node(0.6, 2.5, 1.6, 0.8, "Front door");
  const srv = node(3.8, 1.4, 1.9, 4.5, "RUDRM server");
  anim(
    ctx,
    "after",
    "fade",
    [
      front,
      srv,
      link("front", 2.2, 2.9, 3.8, 2.9, true),
      ...tag(2.2, 2.9, 1.6, "requests", "mTLS, PQ hybrid"),
    ],
    { delay: 200 },
  );
  anim(ctx, "click", "fade", [
    node(8.5, 1.45, 1.8, 0.7, "RustFS"),
    link("store", 5.7, 1.8, 8.5, 1.8, true),
    ...tag(5.7, 1.8, 2.8, "encrypted content", "TLS + storage key"),
    node(8.5, 2.55, 1.8, 0.7, "Key server"),
    link("keys", 5.7, 2.9, 8.5, 2.9, true),
    ...tag(5.7, 2.9, 2.8, "keys to wrap, licenses to sign", "mutual TLS"),
    node(8.5, 3.7, 1.8, 0.7, "Postgres"),
    link("db", 5.7, 4.05, 8.5, 4.05, true),
    ...tag(5.7, 4.05, 2.8, "metadata, wrapped keys", "TLS + password"),
    node(11.2, 3.7, 1.6, 0.7, "Audit shipper"),
    link("db", 10.3, 4.05, 11.2, 4.05),
    ...tag(10.3, 4.05, 0.9, "audit rows", "TLS"),
  ]);
  anim(ctx, "click", "wipeL", [
    node(11.2, 4.95, 1.6, 0.7, "Vector"),
    link("audit", 12.0, 4.4, 12.0, 4.95),
    ...tag(9.9, 4.67, 2.0, "audit rows", "TLS + password", "right"),
    link("metrics", 5.7, 5.45, 11.2, 5.45),
    ...tag(5.7, 5.45, 2.8, "server metrics", "mutual TLS"),
    node(11.2, 6.2, 1.6, 0.6, "OpenSearch"),
    link("search", 12.0, 5.65, 12.0, 6.2),
    ...tag(9.9, 5.93, 2.0, "logs, events", "TLS + password", "right"),
  ]);
  const legend = [
    text(ctx, "Network:", {
      x: 0.6,
      y: 6.42,
      w: 0.85,
      h: 0.25,
      fontSize: 12,
      bold: true,
    }),
  ];
  Object.entries(NET).forEach(([name, color], i) => {
    const x = 1.5 + i * 1.15;
    legend.push(
      arrow(ctx, x, 6.55, x + 0.35, 6.55, { color, width: 3.5, noHead: true }),
      text(ctx, name, { x: x + 0.43, y: 6.42, w: 0.65, h: 0.25, fontSize: 12 }),
    );
  });
  anim(ctx, "after", "fade", legend);
}

// ---- divider 1
startSection("How it protects content");
/**
 * Adds the title slide of a part, with its number.
 * Called by: the top level, before parts 1 to 3.
 *
 * @param {string} num
 * @param {string} title
 * @param {string} sub - the line below the title.
 * @param {string} notes - speaker notes.
 * @returns {object} the slide's context.
 */
function divider(num, title, sub, notes) {
  const ctx = newSlide("DIVIDER", null, notes, "push");
  const n = text(ctx, num, {
    x: 0.8,
    y: 1.55,
    w: 2,
    h: 1.5,
    fontFace: "Cambria",
    fontSize: 96,
    bold: true,
    color: COL.brand,
    valign: "bottom",
  });
  ctx.s.addText(title, { placeholder: "title" });
  ctx.s.addText(sub, { placeholder: "body" });
  anim(ctx, "after", "zoom", n, { delay: 150, dur: 600 });
  return ctx;
}
divider(
  "1",
  "How it protects content",
  "Cryptography, identity, and the life of one item from upload to revocation",
  "First, the core: which algorithms protect what, how every request is tied to a person, and what happens to one item from the moment it is uploaded to the moment it is revoked.",
);

// ---- 5 crypto map
{
  const ctx = newSlide(
    "CONTENT",
    "Post-quantum wherever a key crosses the network",
    "A future quantum computer breaks today's public-key cryptography, so traffic recorded now could be decrypted later: harvest now, decrypt later. Every public-key step that protects content between a client and RUDRM is post-quantum: the TLS key exchange is the hybrid X25519 plus ML-KEM-1024 group and nothing else; lease keys are delivered under ML-KEM-1024; licenses and device identities use ML-DSA-87. Certificates are the classical piece: the browser's client certificate and the server's TLS certificate are ECDSA, because browsers can't use ML-DSA ones yet; the license is bound to the client certificate. A TPM, where there is one, signs with ECDSA beside the ML-DSA device key. Traffic between the server and its own stores, inside the Docker network, is a separate matter and an open finding. AES-256 already holds up against quantum attacks at this key size.",
  );
  const rows = [
    [
      "TLS key exchange, every client",
      "X25519MLKEM768",
      "pq",
      "the only group the server accepts",
    ],
    [
      "Browser and server certificates",
      "ECDSA P-384",
      "classical",
      "browsers can't use ML-DSA certificates",
    ],
    [
      "Device keys and license signing",
      "ML-DSA-87",
      "pq",
      "devices enroll their own keys; the signing key is certified",
    ],
    ["Content", "AES-256-GCM", "sym", "a fresh key for every segment"],
    [
      "Keys at rest",
      "DEK wrapped by a KEK",
      "sym",
      "file in dev, or a key server (KMIP or OpenBao)",
    ],
    [
      "Lease key delivery",
      "ML-KEM-1024 + HKDF-SHA-384",
      "pq",
      "per lease, to a key made in the client",
    ],
    [
      "Licenses, clip grants, tokens",
      "ML-DSA-87",
      "pq",
      "compact signed tokens",
    ],
  ];
  const fills = { pq: COL.brand, classical: COL.steel, sym: COL.night };
  for (let i = 0; i < rows.length; i++) {
    const y = 1.5 + i * 0.64;
    const [what, alg, kind, why] = rows[i];
    anim(
      ctx,
      i === 0 ? "click" : "after",
      "wipeL",
      [
        text(ctx, what, {
          x: 0.6,
          y,
          w: 3.7,
          h: 0.52,
          fontSize: 16,
          bold: true,
          valign: "middle",
        }),
        panel(
          ctx,
          4.4,
          y + 0.04,
          3.55,
          0.46,
          {
            fill: fills[kind],
            color: kind === "pq" ? COL.ink : COL.paper,
            fontFace: MONO,
            fontSize: 14,
            r: 0.23,
          },
          alg,
        ),
        text(ctx, why, {
          x: 8.2,
          y,
          w: 4.55,
          h: 0.52,
          fontSize: 15,
          color: COL.muted,
          valign: "middle",
        }),
      ],
      { delay: i === 0 ? 0 : 60, dur: 400 },
    );
  }
  const legend = [
    ["post-quantum", COL.brand],
    ["classical", COL.steel],
    ["symmetric", COL.night],
  ];
  const lg = legend.flatMap(([label, fill], i) => [
    panel(ctx, 0.6 + i * 2.2, 6.25, 0.28, 0.28, { fill, r: 0.14 }),
    text(ctx, label, {
      x: 0.98 + i * 2.2,
      y: 6.22,
      w: 1.7,
      h: 0.34,
      fontSize: 14,
      color: COL.muted,
      valign: "middle",
    }),
  ]);
  anim(ctx, "after", "fade", lg);
}

// ---- CNSA 2.0
{
  const ctx = newSlide(
    "CONTENT",
    "CNSA 2.0 algorithms, wrapped inside the browser's connection",
    "The National Security Agency's CNSA 2.0 recommends ML-KEM-1024, ML-DSA-87 and AES-256. RUDRM uses them for the encryption it adds itself. Browsers' TLS key exchange is X25519MLKEM768, below that level, so the content keys are wrapped a second time with ML-KEM-1024 inside the connection. This is not a certification or a claim of full compliance: sign-in and server certificates are ECDSA P-384, uploads and drafts rely on TLS alone, some hashes are SHA-256, and TPM keys are P-256 and RSA.",
  );
  const boxes = [
    [
      "Outer layer: the browser's TLS, X25519MLKEM768",
      COL.steel,
      COL.paper,
      0.6,
      1.5,
      7.4,
      3.9,
    ],
    [
      "Inner layer: content keys wrapped with ML-KEM-1024",
      COL.brand,
      COL.ink,
      1.0,
      2.35,
      6.6,
      2.6,
    ],
    ["Content: AES-256-GCM", COL.night, COL.paper, 1.4, 3.25, 5.8, 1.2],
  ];
  for (const [label, fill, color, x, y, w, h] of boxes) {
    anim(
      ctx,
      "after",
      "fade",
      [
        panel(ctx, x, y, w, h, { fill, r: 0.12 }),
        text(ctx, label, {
          x: x + 0.25,
          y: y + 0.18,
          w: w - 0.5,
          h: 0.5,
          fontSize: 16,
          bold: true,
          color,
        }),
      ],
      { dur: 400 },
    );
  }
  anim(ctx, "after", "fade", [
    text(ctx, "Outside CNSA 2.0", {
      x: 8.4,
      y: 1.5,
      w: 4.4,
      h: 0.5,
      fontSize: 18,
      bold: true,
    }),
    text(
      ctx,
      "Sign-in and server certificates: ECDSA P-384\n\nUploads and drafts: TLS only\n\nFingerprints, audit chain, marks: SHA-256\n\nTPM keys: P-256 and RSA-2048",
      {
        x: 8.4,
        y: 2.1,
        w: 4.4,
        h: 3.3,
        fontSize: 15,
        color: COL.muted,
        valign: "top",
      },
    ),
  ]);
  const link = text(
    ctx,
    [
      {
        text: "National Security Agency CNSA 2.0 recommendations",
        options: {
          hyperlink: {
            url: "https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF",
          },
        },
      },
    ],
    { x: 0.6, y: 5.9, w: 7.4, h: 0.45, fontSize: 16 },
  );
  anim(ctx, "after", "fade", link);
}

// ---- 6 identity
{
  const ctx = newSlide(
    "CONTENT",
    "Every request is tied to a person",
    "Certificates come from the RUDRM PKI, which lives in its own repository: its portal issues people's classical ECDSA P-384 browser certificates, and a post-quantum ML-DSA-87 hierarchy certifies the license-signing key. Devices have no certificate at all; they enroll their own keys. Every request for content passes the same middleware before any route runs. It checks the TLS client certificate, checks its serial against the CRL, looks up its fingerprint among enrolled certificates, and checks the person is active. Anything that fails gets a 401. And because the browser presents the certificate by itself, like a cookie, any change must come from this site's own pages, as JSON: a form on another website is refused. That hole was found and closed in December. A handful of public paths, like the landing page, work without a certificate but carry no content, and a device that is enrolling or proving itself signs its request instead.",
  );
  /**
   * Draws one CA hierarchy: root, intermediate, and a row of leaves.
   * Called by: this slide, once per hierarchy.
   *
   * @param {number} x - left edge.
   * @param {string} label - the root's name.
   * @param {string} fill - from COL.
   * @param {string[]} leaves - the leaf labels.
   * @returns {string[]} the shapes' names.
   */
  const tree = (x, label, fill, leaves) => {
    const root = panel(
      ctx,
      x,
      1.6,
      2.6,
      0.6,
      { fill, color: COL.paper, fontSize: 15, bold: true },
      label,
    );
    const mid = panel(
      ctx,
      x,
      2.6,
      2.6,
      0.5,
      { fill, fillT: 80, fontSize: 14 },
      "Issuing CAs",
    );
    const a = arrow(ctx, x + 1.3, 2.2, x + 1.3, 2.6, { noHead: true });
    const ls = leaves.map((l, i) =>
      panel(
        ctx,
        x + i * 0.9,
        3.55,
        0.82,
        0.48,
        { fill: COL.mist, fontSize: 12, margin: 2 },
        l,
      ),
    );
    const lines = leaves.map((_, i) =>
      arrow(ctx, x + 1.3, 3.1, x + i * 0.9 + 0.41, 3.55, {
        noHead: true,
        width: 1,
      }),
    );
    return [root, a, mid, ...lines, ...ls];
  };
  anim(
    ctx,
    "after",
    "fade",
    tree(0.6, "Classical root", COL.steel, ["alice", "bob", "server"]),
    { delay: 200 },
  );
  anim(
    ctx,
    "after",
    "fade",
    tree(3.55, "Post-quantum root", COL.brand, ["license", "OCSP"]),
  );
  const cap = text(
    ctx,
    "ECDSA P-384 for browsers; ML-DSA-87 for license signing. Both issue CRLs.",
    { x: 0.6, y: 4.3, w: 5.6, h: 0.7, fontSize: 14, color: COL.muted },
  );
  anim(ctx, "with", "fade", cap);
  const checks = [
    "Hybrid post-quantum TLS handshake",
    "Client certificate chains to the CA",
    "Serial not on the revocation list",
    "Fingerprint enrolled to a person",
    "That person is active",
    "A change comes from this site, as JSON",
  ];
  const hdr = text(ctx, "Before any route sees a person's request", {
    x: 7.0,
    y: 1.55,
    w: 5.7,
    h: 0.4,
    fontSize: 18,
    bold: true,
    fontFace: "Cambria",
  });
  anim(ctx, "click", "fade", hdr);
  for (let i = 0; i < checks.length; i++) {
    const y = 2.15 + i * 0.58;
    anim(
      ctx,
      "after",
      "wipeL",
      [
        await badge(ctx, "LuCheck", 7.0, y, 0.46, COL.green),
        text(ctx, checks[i], {
          x: 7.65,
          y,
          w: 5.1,
          h: 0.46,
          fontSize: 16,
          valign: "middle",
        }),
      ],
      { delay: 80, dur: 350 },
    );
  }
  const fail = panel(
    ctx,
    7.0,
    5.65,
    5.7,
    0.6,
    { fill: COL.red, fillT: 85, align: "left", margin: 10, fontSize: 15 },
    "Any check fails: 401 (403 from another site), and nothing else runs.",
  );
  anim(ctx, "after", "fade", fail);
}

// ---- 7 creating an item
{
  const ctx = newSlide(
    "CONTENT",
    "Uploading an item: split, encrypt, wrap",
    "When a creator uploads, the server first validates everything: window, tiers, recipients. Only then does it write anything. It splits the content into segments: paragraphs for text, 512-pixel tiles for images, blocks for documents. Each segment gets its own fresh AES-256-GCM key. The ciphertext goes to the object store; the segment key is wrapped by the key-encryption key and only the wrapped form is stored in Postgres. Segment keys are never stored in plaintext.",
  );
  const doc = panel(
    ctx,
    0.6,
    2.0,
    2.3,
    2.9,
    { fill: COL.mist, valign: "top", margin: 10 },
    [
      {
        text: "Upload",
        options: {
          bold: true,
          fontSize: 17,
          fontFace: "Cambria",
          breakLine: true,
        },
      },
      {
        text: "text, image, or a document with both",
        options: { fontSize: 14, color: COL.muted },
      },
    ],
  );
  const docIcon = await icon(ctx, "LuFileText", 1.3, 3.45, 0.9, HEX.ink);
  anim(ctx, "after", "fade", [doc, docIcon], { delay: 200 });
  const segs = ["Paragraph 1", "Paragraph 2", "Image tile 1", "Image tile 2"];
  /** Top of row i. Called by: this slide. */
  const sy = (i) => 1.85 + i * 0.8;
  const a0 = arrow(ctx, 3.0, 3.45, 3.55, 3.45);
  const segIds = segs.map((s, i) =>
    panel(
      ctx,
      3.65,
      sy(i),
      2.1,
      0.6,
      { fill: COL.paper, line: COL.muted, fontSize: 14 },
      s,
    ),
  );
  anim(ctx, "click", "wipeL", a0);
  segIds.forEach((id, i) =>
    anim(ctx, "after", "wipeL", id, { delay: 40, dur: 300 }),
  );
  const splitNote = text(ctx, "Split into segments", {
    x: 3.65,
    y: 5.12,
    w: 2.4,
    h: 0.3,
    fontSize: 13,
    color: COL.muted,
  });
  anim(ctx, "with", "fade", splitNote);
  // encrypt: a key per segment, ciphertext over each segment
  const keyIds = [];
  for (let i = 0; i < segs.length; i++)
    keyIds.push(
      await badge(ctx, "LuKeyRound", 5.9, sy(i) + 0.05, 0.5, COL.amber),
    );
  const ctIds = segs.map((s, i) =>
    panel(
      ctx,
      3.65,
      sy(i),
      2.1,
      0.6,
      { fill: COL.night, color: COL.paper, fontFace: MONO, fontSize: 13 },
      "AES-256-GCM",
    ),
  );
  anim(ctx, "click", "zoom", keyIds, { dur: 400 });
  anim(ctx, "after", "fade", ctIds, { dur: 400 });
  const encNote = text(ctx, "A fresh key for each one", {
    x: 5.9,
    y: 5.12,
    w: 2.4,
    h: 0.3,
    fontSize: 13,
    color: COL.muted,
  });
  anim(ctx, "with", "fade", encNote);
  // destinations
  const kek = panel(
    ctx,
    8.2,
    1.7,
    2.2,
    1.25,
    { fill: COL.amber, fillT: 75, margin: 8 },
    [
      { text: "KMS", options: { bold: true, fontSize: 16, breakLine: true } },
      { text: "wraps each key with the KEK", options: { fontSize: 13 } },
    ],
  );
  const pgB = panel(ctx, 10.75, 1.7, 2.0, 1.25, { fill: COL.mist, margin: 8 }, [
    {
      text: "Postgres",
      options: { bold: true, fontSize: 16, breakLine: true },
    },
    { text: "wrapped keys only", options: { fontSize: 13, color: COL.muted } },
  ]);
  const rfB = panel(ctx, 10.75, 3.9, 2.0, 1.25, { fill: COL.mist, margin: 8 }, [
    { text: "RustFS", options: { bold: true, fontSize: 16, breakLine: true } },
    { text: "ciphertext only", options: { fontSize: 13, color: COL.muted } },
  ]);
  const toKms = arrow(ctx, 6.5, 2.15, 8.15, 2.15, {
    color: COL.amber,
    dash: "dash",
  });
  const toFs = arrow(ctx, 6.5, 4.55, 10.7, 4.55, {
    color: COL.night,
    dash: "dash",
  });
  anim(ctx, "click", "fade", [kek, pgB, rfB, toKms, toFs]);
  keyIds.forEach(([circle, ic], i) => {
    move(
      ctx,
      i === 0 ? "after" : "with",
      [circle, ic],
      5.9,
      sy(i) + 0.05,
      9.05,
      2.05,
      { delay: i * 120 },
    );
  });
  ctIds.forEach((id, i) =>
    move(ctx, "with", id, 3.65, sy(i), 10.7, 4.2, { delay: 300 + i * 120 }),
  );
  anim(ctx, "after", "exit", [...keyIds, ...ctIds], { dur: 300 });
  const a2 = arrow(ctx, 10.4, 2.33, 10.75, 2.33);
  anim(ctx, "with", "wipeL", a2);
  const cap = text(
    ctx,
    "Everything is validated before anything is written. Segment keys are never stored unwrapped.",
    {
      x: 0.6,
      y: 5.85,
      w: 12.1,
      h: 0.45,
      fontSize: 16,
      italic: true,
      color: COL.night,
    },
  );
  anim(ctx, "after", "fade", cap);
}

// ---- 8 license
{
  const ctx = newSlide(
    "CONTENT",
    "A license is a signed promise, bound to a certificate",
    "To open an item, the viewer first asks for a license. It's a compact token, signed by the server's ML-DSA-87 license key. It names the person, the item, the tier and the rights for that tier, and it carries the SHA-256 fingerprint of the certificate that asked for it. Every later lease request must come over a connection presenting that same certificate, so a stolen license is useless. For Tier E, the request must also carry a fresh attestation token from an enrolled, active device. Devices belong to no one: any enrolled person can use any enrolled device.",
  );
  const parts = [
    ["header", COL.muted, 2.0],
    ["payload", COL.brand, 6.6],
    ["ML-DSA-87 signature", COL.night, 3.3],
  ];
  let x = 0.6;
  const chipIds = [];
  for (const [label, fill, w] of parts) {
    chipIds.push(
      panel(
        ctx,
        x,
        1.55,
        w,
        0.6,
        { fill, color: COL.paper, fontFace: MONO, fontSize: 15, r: 0.08 },
        label,
      ),
    );
    x += w + 0.1;
  }
  anim(ctx, "after", "wipeL", chipIds, { delay: 200, dur: 700 });
  const fields = [
    ["who", "bob's user id"],
    ["what", "the item, tier D"],
    ["rights", "view, share a part, copy to Word"],
    ["bound to", "SHA-256 of bob's certificate (cnf x5t#S256)"],
    ["expires", "when bob's access ends, or sooner"],
  ];
  const fp = panel(ctx, 2.7, 2.45, 6.6, 3.15, { fill: COL.brand, fillT: 90 });
  anim(ctx, "click", "fade", fp);
  for (let i = 0; i < fields.length; i++) {
    const y = 2.65 + i * 0.56;
    anim(
      ctx,
      "after",
      "fade",
      [
        text(ctx, fields[i][0], {
          x: 2.95,
          y,
          w: 1.4,
          h: 0.45,
          fontFace: MONO,
          fontSize: 14,
          color: COL.ink,
          bold: true,
        }),
        text(ctx, fields[i][1], {
          x: 4.4,
          y,
          w: 4.8,
          h: 0.45,
          fontSize: 15,
          color: i === 3 ? COL.night : COL.ink,
          bold: i === 3,
        }),
      ],
      { delay: 50, dur: 300 },
    );
  }
  const cards = [
    [
      "LuStamp",
      "Signed with ML-DSA-87",
      "Nobody without the license key can forge or alter one.",
    ],
    [
      "LuFingerprint",
      "Bound to a certificate",
      "Leases need the same certificate. A copied license is useless.",
    ],
    [
      "LuShieldCheck",
      "Tier E needs proof",
      "A fresh token from an enrolled device.",
    ],
  ];
  for (let i = 0; i < cards.length; i++) {
    const y = 2.45 + i * 1.08;
    anim(
      ctx,
      i === 0 ? "click" : "after",
      "wipeR",
      [
        await badge(
          ctx,
          cards[i][0],
          9.6,
          y + 0.1,
          0.6,
          i === 2 ? COL.green : COL.brand,
        ),
        text(
          ctx,
          [
            {
              text: cards[i][1],
              options: { bold: true, fontSize: 16, breakLine: true },
            },
            { text: cards[i][2], options: { fontSize: 13, color: COL.muted } },
          ],
          { x: 10.35, y, w: 2.4, h: 1.0 },
        ),
      ],
      { delay: 100 },
    );
  }
  const left = text(
    ctx,
    "The tier and rights are re-checked on every lease, so a policy change takes effect at the next renewal.",
    { x: 0.6, y: 2.45, w: 1.9, h: 3.1, fontSize: 14, color: COL.muted },
  );
  anim(ctx, "after", "fade", left);
}

// ---- 9 lease
{
  const ctx = newSlide(
    "CONTENT",
    "Keys arrive under ML-KEM and never leave the Worker",
    "A license alone holds no keys. The keys come in a lease. The viewer's Web Worker generates a fresh ML-KEM-1024 key pair and sends the public key with the lease request. The server re-checks everything, encapsulates to that key, derives a wrapping key with HKDF-SHA-384 bound to the lease id, and wraps each segment key with AES-GCM. Only the Worker can decapsulate. Keys and plaintext stay in the Worker's memory, never on disk. Leases last minutes; the viewer renews at 80% of the lease, and each renewal re-checks everything from the database. A Tier D lease never lasts more than five minutes. In Tier E the agent takes the Worker's place, and the device signs each lease request.",
  );
  const wl = panel(
    ctx,
    0.6,
    1.5,
    4.0,
    0.55,
    { fill: COL.night, color: COL.paper, bold: true, fontSize: 16 },
    "Decrypt Worker, in the browser",
  );
  const sl = panel(
    ctx,
    8.73,
    1.5,
    4.0,
    0.55,
    { fill: COL.brand, color: COL.ink, bold: true, fontSize: 16 },
    "Server",
  );
  const lifeW = arrow(ctx, 2.6, 2.05, 2.6, 6.3, {
    noHead: true,
    dash: "dash",
    width: 1,
  });
  const lifeS = arrow(ctx, 10.73, 2.05, 10.73, 6.3, {
    noHead: true,
    dash: "dash",
    width: 1,
  });
  anim(ctx, "after", "fade", [wl, sl, lifeW, lifeS], { delay: 200 });
  /** One box of the lease exchange. Called by: this slide. */
  const step = (x, y, w, str, fill = COL.mist) =>
    panel(ctx, x, y, w, 0.58, { fill, fontSize: 14, margin: 6 }, str);
  anim(
    ctx,
    "click",
    "fade",
    step(0.6, 2.3, 4.0, "Generate an ML-KEM-1024 key pair"),
  );
  const r1 = arrow(ctx, 2.6, 3.25, 10.73, 3.25, { color: COL.ink, width: 2 });
  const r1l = text(ctx, "POST /api/lease: public key, segment ids", {
    x: 4.8,
    y: 2.88,
    w: 4.0,
    h: 0.32,
    fontFace: MONO,
    fontSize: 13,
    align: "center",
  });
  anim(ctx, "click", "wipeL", [r1, r1l]);
  anim(
    ctx,
    "click",
    "fade",
    step(8.73, 3.5, 4.0, "Re-check license, certificate, window, access"),
  );
  anim(
    ctx,
    "after",
    "fade",
    step(
      8.73,
      4.18,
      4.0,
      "Encapsulate, then HKDF-SHA-384 (lease id)",
      COL.mist,
    ),
  );
  anim(
    ctx,
    "after",
    "fade",
    step(8.73, 4.86, 4.0, "Wrap each segment key with AES-GCM", COL.mist),
  );
  const r2 = arrow(ctx, 10.73, 5.75, 2.6, 5.75, { color: COL.amber, width: 2 });
  const r2l = text(ctx, "KEM ciphertext + wrapped keys", {
    x: 4.8,
    y: 5.38,
    w: 4.0,
    h: 0.32,
    fontFace: MONO,
    fontSize: 13,
    align: "center",
  });
  const k = await badge(ctx, "LuKeyRound", 10.5, 5.5, 0.5, COL.amber);
  anim(ctx, "click", "wipeR", [r2, r2l]);
  anim(ctx, "with", "fade", k);
  move(ctx, "with", k, 10.5, 5.5, 2.35, 5.5, { dur: 1600 });
  const fin = step(
    0.6,
    6.12,
    4.0,
    "Decapsulate and unwrap: keys stay here",
    COL.amber,
  );
  anim(ctx, "after", "fade", fin);
  anim(ctx, "with", "exit", k, { dur: 300 });
  const renew = text(
    ctx,
    "Renewed at 80%, re-checking everything. In Tier E the agent holds the keys instead.",
    {
      x: 4.85,
      y: 6.2,
      w: 3.7,
      h: 0.6,
      fontSize: 13,
      color: COL.muted,
      italic: true,
    },
  );
  anim(ctx, "after", "fade", renew);
}

// ---- 10 Tier D viewer
{
  const ctx = newSlide(
    "CONTENT",
    "Tier D: deterrence in an ordinary browser",
    "In Tier D nothing is installed, so the protections are what a web page can do. Decryption happens in a Web Worker. Text is rendered through a font generated for this lease alone: the page holds scrambled private-use code points (only spaces stay real, so lines wrap between words), and only the font draws them as real letters, so copying or scraping the page yields gibberish. Image tiles carry a visible watermark with the viewer's email, the time and the lease id. Text carries the viewer's seven-digit user number and a six-digit code for this opening, repeated around the page and, in Morse, as a faint dotted line under every line of text. Copy, cut, drag, the context menu and the save and print shortcuts are blocked. The page blanks when it loses focus and redraws by itself, from the Worker's memory, when it's in front again. A strict content security policy allows no third-party or inline scripts. Pictures and session fonts also carry a hidden mark for the person they are shown to, so an admin can trace a screenshot back to them. None of this stops a screenshot; it raises the cost and attributes a leak.",
  );
  const pic = await picture(
    ctx,
    await crop("viewer-document.png", 236, 281, 808, 684),
    0.6,
    1.45,
    5.75,
    4.87,
    "The Tier D viewer showing a document: text and a watermarked image",
  );
  anim(ctx, "after", "fade", pic, { delay: 200, dur: 700 });
  const items = [
    [
      "LuCpu",
      "Decryption in a Web Worker",
      "The page itself never holds a key.",
    ],
    [
      "LuTypeOutline",
      "A scrambled font for each lease",
      "The page's text is gibberish; only the font draws real letters.",
    ],
    [
      "LuImage",
      "Watermarks on images and text",
      "Email on images; user number, code and Morse on text.",
    ],
    [
      "LuCopyX",
      "Copy, drag, save and print blocked",
      "Shortcuts and the context menu too.",
    ],
    [
      "LuEyeOff",
      "Blank when you look away",
      "Back by itself when the window is in front again.",
    ],
    [
      "LuShieldCheck",
      "A strict content security policy",
      "No third-party or inline scripts.",
    ],
  ];
  for (let i = 0; i < items.length; i++) {
    const y = 1.45 + i * 0.82;
    anim(
      ctx,
      i === 0 ? "click" : "after",
      "wipeL",
      [
        await badge(ctx, items[i][0], 6.8, y + 0.04, 0.56, COL.steel),
        text(
          ctx,
          [
            {
              text: items[i][1],
              options: { bold: true, fontSize: 16, breakLine: true },
            },
            { text: items[i][2], options: { fontSize: 13, color: COL.muted } },
          ],
          { x: 7.55, y, w: 5.2, h: 0.75 },
        ),
      ],
      { delay: 80, dur: 350 },
    );
  }
}

// ---- 11 revocation
{
  const ctx = newSlide(
    "CONTENT",
    "Revocation reaches screens that are already open",
    "Revoking isn't only about refusing the next request; it has to reach a page someone is reading right now. The viewer keeps an event stream open to the server. When the creator revokes, the server pushes a revoke event, and the page blanks, the Worker drops every key and plaintext it holds and is shut down. In Chrome tests that took between 43 milliseconds and 1.5 seconds. If the push is missed, the next lease renewal is refused and the page closes the same way; if the lease simply runs out, the page closes on its own. Policy edits cascade: shares and licenses that lose their basis are revoked too.",
  );
  const open = await picture(
    ctx,
    await crop("viewer-open.png", 230, 281, 820, 293),
    0.7,
    1.6,
    6.2,
    2.21,
    "The viewer showing four paragraphs, before revocation",
  );
  const closed = await picture(
    ctx,
    await crop("viewer-closed.png", 230, 70, 820, 293),
    0.7,
    1.6,
    6.2,
    2.21,
    "The viewer after revocation: This item is closed",
    false,
  );
  anim(ctx, "after", "fade", open, { delay: 200 });
  const steps = [
    ["LuBan", COL.red, "The creator revokes", "One click in the console."],
    [
      "LuRadio",
      COL.brand,
      "The server pushes it",
      "Over the event stream the page already has open.",
    ],
    [
      "LuEyeOff",
      COL.night,
      "The page blanks",
      "The Worker drops every key and plaintext, then stops.",
    ],
  ];
  for (let i = 0; i < steps.length; i++) {
    const y = 1.5 + i * 1.05;
    anim(ctx, "click", "wipeL", [
      await badge(ctx, steps[i][0], 7.4, y, 0.62, steps[i][1]),
      text(
        ctx,
        [
          {
            text: steps[i][2],
            options: { bold: true, fontSize: 17, breakLine: true },
          },
          { text: steps[i][3], options: { fontSize: 14, color: COL.muted } },
        ],
        { x: 8.2, y: y - 0.02, w: 4.55, h: 0.95 },
      ),
    ]);
    if (i === 2) anim(ctx, "with", "fade", closed, { dur: 700 });
  }
  const stat = text(
    ctx,
    [
      {
        text: "43 ms to 1.5 s",
        options: {
          bold: true,
          fontSize: 30,
          color: COL.red,
          fontFace: "Cambria",
          breakLine: true,
        },
      },
      {
        text: "from revoke to a blank page, in Chrome tests",
        options: { fontSize: 14, color: COL.muted },
      },
    ],
    { x: 7.4, y: 4.75, w: 5.3, h: 1.0 },
  );
  anim(ctx, "after", "fade", stat);
  const other = text(
    ctx,
    "Missed the push? The next renewal is refused and the page closes. Lease ran out? It closes on its own. Policy edits cascade to every share and license that loses its basis.",
    { x: 0.6, y: 4.3, w: 6.4, h: 1.3, fontSize: 16 },
  );
  anim(ctx, "click", "fade", other);
}

// ---- 12 sharing
{
  const ctx = newSlide(
    "CONTENT",
    "A share can never be wider than its source",
    "Two different grants exist. Addressing is the creator's own: at creation they pick recipients and, per recipient, tiers and key lifetime. Sharing is a recipient passing access on, and it is always bounded by the sharer's own access: their tiers, their range of segments, their window. So bob, who was addressed for tier D, can share paragraphs one and two with carol until Friday, but never more than he has. And when bob loses access, carol's share is revoked with it, automatically. When access simply times out, the person can ask the item's creator for more time from their inbox; the creator approves a new end date for that one person on the Requests page, and nobody else's access changes.",
  );
  const outer = panel(
    ctx,
    0.6,
    1.5,
    6.6,
    4.65,
    { fill: COL.brand, fillT: 90, valign: "top", align: "left", margin: 12 },
    [
      {
        text: "The item",
        options: { bold: true, fontSize: 17, breakLine: true },
      },
      {
        text: "creator's rules: tiers E and D, viewable until Jan 7",
        options: { fontSize: 13, color: COL.muted },
      },
    ],
  );
  const mid = panel(
    ctx,
    1.1,
    2.55,
    5.6,
    3.1,
    { fill: COL.steel, fillT: 85, valign: "top", align: "left", margin: 12 },
    [
      {
        text: "Bob, addressed by the creator",
        options: { bold: true, fontSize: 17, breakLine: true },
      },
      {
        text: "tier D, 5-minute keys",
        options: { fontSize: 13, color: COL.muted },
      },
    ],
  );
  const inner = panel(
    ctx,
    1.6,
    3.6,
    4.6,
    1.4,
    {
      fill: COL.paper,
      line: COL.steel,
      valign: "top",
      align: "left",
      margin: 12,
    },
    [
      {
        text: "Carol, through bob's share",
        options: { bold: true, fontSize: 17, breakLine: true },
      },
      {
        text: "paragraphs 1 and 2, tier D, until Friday",
        options: { fontSize: 13, color: COL.muted },
      },
    ],
  );
  anim(ctx, "after", "zoom", outer, { delay: 200 });
  anim(ctx, "click", "zoom", mid);
  anim(ctx, "click", "zoom", inner);
  const rules = [
    "Bounded by the sharer's own tiers, segment range and window",
    "Addressing (the creator's grant) and sharing (a recipient's) stay separate",
    "Checked again at every lease, not only when the share is made",
  ];
  for (let i = 0; i < rules.length; i++) {
    anim(
      ctx,
      i === 0 ? "click" : "after",
      "wipeL",
      [
        await badge(ctx, "LuCheck", 7.65, 1.6 + i * 0.95, 0.46, COL.green),
        text(ctx, rules[i], {
          x: 8.3,
          y: 1.55 + i * 0.95,
          w: 4.45,
          h: 0.8,
          fontSize: 16,
        }),
      ],
      { delay: 100 },
    );
  }
  const rv1 = panel(
    ctx,
    5.0,
    5.12,
    1.5,
    0.38,
    { fill: COL.red, color: COL.paper, fontSize: 13, bold: true, r: 0.21 },
    "revoked",
  );
  const rv2 = panel(
    ctx,
    4.55,
    4.5,
    1.5,
    0.38,
    { fill: COL.red, color: COL.paper, fontSize: 13, bold: true, r: 0.21 },
    "revoked",
  );
  const casc = text(
    ctx,
    "Take bob's access away and carol's share goes with it: revocation cascades.",
    {
      x: 7.65,
      y: 4.6,
      w: 5.1,
      h: 0.9,
      fontSize: 16,
      color: COL.red,
      bold: true,
    },
  );
  anim(ctx, "click", "zoom", rv1);
  anim(ctx, "after", "zoom", rv2, { delay: 200 });
  anim(ctx, "with", "fade", casc);
}

// ---- 13 audit
{
  const ctx = newSlide(
    "CONTENT",
    "An audit log that shows tampering",
    "Every upload, license, lease, share and revocation appends one entry to the audit log. Each entry stores a hash over its own content and the previous entry's hash, so the entries form a chain. Change a past entry and its hash no longer matches; patch that hash and the next link breaks. Someone who can write the whole table could recompute the whole chain, which is why the entries are also shipped to OpenSearch and why anchoring the chain outside the database is an open finding. Admins can verify the whole chain from the console. Appends are serialized with a database lock: concurrent appends once forked the chain during testing, which is how that lock came about.",
  );
  const n = 6,
    w = 1.7,
    gap = 0.42,
    y = 2.2;
  const ids = [];
  for (let i = 0; i < n; i++) {
    const x = 0.6 + i * (w + gap);
    const b = panel(
      ctx,
      x,
      y,
      w,
      1.5,
      { fill: COL.mist, line: COL.muted, valign: "top", margin: 8 },
      [
        {
          text: `Entry ${i + 1}`,
          options: { bold: true, fontSize: 15, breakLine: true },
        },
        {
          text: "event + hash of previous",
          options: { fontSize: 12, color: COL.muted },
        },
      ],
    );
    const parts = [b];
    if (i > 0)
      parts.push(
        arrow(ctx, x - gap, y + 0.75, x, y + 0.75, {
          color: COL.green,
          width: 2.25,
        }),
      );
    ids.push(parts);
    anim(ctx, i === 0 ? "after" : "after", "wipeL", parts, {
      delay: i === 0 ? 200 : 60,
      dur: 300,
    });
  }
  const ok = panel(
    ctx,
    0.6,
    4.2,
    3.2,
    0.55,
    { fill: COL.green, color: COL.paper, bold: true, fontSize: 15, r: 0.27 },
    "Chain intact",
  );
  anim(ctx, "after", "fade", ok);
  const x3 = 0.6 + 2 * (w + gap);
  const edited = panel(
    ctx,
    x3,
    y,
    w,
    1.5,
    { fill: COL.red, color: COL.paper, valign: "top", margin: 8 },
    [
      {
        text: "Entry 3",
        options: { bold: true, fontSize: 15, breakLine: true },
      },
      { text: "edited in the database", options: { fontSize: 12 } },
    ],
  );
  const broken = [];
  for (let i = 3; i < n; i++) {
    const x = 0.6 + i * (w + gap);
    broken.push(
      arrow(ctx, x - gap, y + 0.75, x, y + 0.75, {
        color: COL.red,
        width: 2.25,
      }),
    );
  }
  const bad = panel(
    ctx,
    0.6,
    4.2,
    3.2,
    0.55,
    { fill: COL.red, color: COL.paper, bold: true, fontSize: 15, r: 0.27 },
    "Broken at entry 3",
  );
  anim(ctx, "click", "fade", edited);
  anim(ctx, "after", "wipeL", broken, { dur: 400 });
  anim(ctx, "with", "exit", ok);
  anim(ctx, "after", "fade", bad);
  const cap = text(
    ctx,
    "Every upload, license, lease, share and revocation is an entry. It catches edits, not someone who rewrites the whole chain (open, T-36).",
    { x: 4.2, y: 4.15, w: 8.5, h: 0.8, fontSize: 15, color: COL.muted },
  );
  anim(ctx, "after", "fade", cap);
}

// ---- divider 2
startSection("Endpoints and operations");
divider(
  "2",
  "Endpoints and operations",
  "Managed devices, Office, the console, deployment and monitoring",
  "Second: the endpoint side. How a managed device proves itself and blocks capture, how content gets into Word and PowerPoint, the console creators and admins use, how all of it is deployed to managed machines, and how it is monitored.",
);

// ---- 14 Tier E
{
  const ctx = newSlide(
    "CONTENT",
    "Tier E: the device proves itself, Windows blocks capture",
    "On a managed machine, a Windows service holds the ML-DSA-87 device key, sealed by the machine's TPM, and signs beside it with a key that never leaves the TPM. To prove itself, rudrm-agent gets a single-use nonce from the server, signs it, and receives a signed attestation token that lasts five minutes. A Tier E license needs such a token for an enrolled device. With TPM attestation, required by default, the server also verifies the TPM maker's certificate chain and a quote of how the machine booted. Every Tier E lease to the viewer is then signed by that same device over a fresh ML-KEM key whose private half stays in the agent, so the page only ever receives plaintext, never a key. Device authentication happens at the application layer because the Rust TLS library can't present an ML-DSA client certificate yet. On screen, protected windows are marked with Windows' exclude-from-capture display affinity, so screenshots and recordings leave them out. Windows only lets a process do this to its own windows, which a browser tab isn't. So Tier E content opens in rudrm-agent's protected viewer: the agent's own window, hosting the same viewer page in WebView2. In the browser, the extension's only job is to open that window. Word and PowerPoint protect their own windows. A phone camera still works.",
  );
  const ag = panel(
    ctx,
    0.6,
    1.5,
    2.6,
    0.55,
    { fill: COL.night, color: COL.paper, bold: true, fontSize: 15 },
    "rudrm-agent",
  );
  const sv = panel(
    ctx,
    4.4,
    1.5,
    2.6,
    0.55,
    { fill: COL.brand, color: COL.ink, bold: true, fontSize: 15 },
    "Server",
  );
  const l1 = arrow(ctx, 1.9, 2.05, 1.9, 5.6, {
    noHead: true,
    dash: "dash",
    width: 1,
  });
  const l2 = arrow(ctx, 5.7, 2.05, 5.7, 5.6, {
    noHead: true,
    dash: "dash",
    width: 1,
  });
  anim(ctx, "after", "fade", [ag, sv, l1, l2], { delay: 200 });
  const msgs = [
    [5.7, 1.9, "single-use nonce, 60 s", COL.muted],
    [1.9, 5.7, "nonce signed by the device: ML-DSA + TPM key", COL.brand],
    [5.7, 1.9, "attestation token, 5 minutes", COL.green],
  ];
  for (let i = 0; i < msgs.length; i++) {
    const y = 2.75 + i * 0.95;
    const [x1, x2, label, color] = msgs[i];
    anim(ctx, "click", x2 > x1 ? "wipeL" : "wipeR", [
      arrow(ctx, x1, y, x2, y, { color, width: 2 }),
      text(ctx, label, {
        x: 1.95,
        y: y - 0.4,
        w: 3.7,
        h: 0.34,
        fontSize: 13,
        align: "center",
      }),
    ]);
  }
  const use = text(
    ctx,
    "Every Tier E lease needs the device's signature; the agent keeps the lease keys.",
    { x: 0.6, y: 5.75, w: 6.4, h: 0.7, fontSize: 15, bold: true },
  );
  anim(ctx, "after", "fade", use);
  // capture exclusion
  const win = panel(ctx, 7.6, 1.6, 2.4, 2.0, {
    fill: COL.paper,
    line: COL.muted,
    valign: "top",
    margin: 0,
  });
  const bar = panel(ctx, 7.6, 1.6, 2.4, 0.3, {
    fill: COL.muted,
    fillT: 60,
    r: 0.05,
  });
  const lines = [0, 1, 2, 3].map((i) =>
    panel(ctx, 7.8, 2.1 + i * 0.33, 2.0 - (i % 2) * 0.5, 0.14, {
      fill: COL.ink,
      fillT: 70,
      r: 0.04,
    }),
  );
  const lab1 = text(ctx, "On screen", {
    x: 7.6,
    y: 3.7,
    w: 2.4,
    h: 0.3,
    fontSize: 13,
    color: COL.muted,
    align: "center",
  });
  anim(ctx, "click", "fade", [win, bar, ...lines, lab1]);
  const cam = await badge(ctx, "LuCamera", 10.15, 2.25, 0.6, COL.muted);
  const shot = panel(ctx, 10.9, 1.6, 2.4 - 0.6, 2.0, { fill: COL.ink, r: 0.1 });
  const lab2 = text(ctx, "In a screenshot", {
    x: 10.6,
    y: 3.7,
    w: 2.4,
    h: 0.3,
    fontSize: 13,
    color: COL.muted,
    align: "center",
  });
  anim(ctx, "after", "zoom", cam);
  anim(ctx, "after", "fade", [shot, lab2], { dur: 700 });
  const capTxt = text(
    ctx,
    [
      {
        text: "SetWindowDisplayAffinity",
        options: { fontFace: MONO, fontSize: 14, bold: true, breakLine: true },
      },
      {
        text: "with exclude-from-capture: screenshots and recordings leave the window out. Only a window's own process may set it, so Tier E opens in the agent's protected viewer, and the add-ins protect Word and PowerPoint.",
        options: { fontSize: 14 },
      },
    ],
    { x: 7.6, y: 4.25, w: 5.15, h: 1.9 },
  );
  anim(ctx, "after", "fade", capTxt);
}

// ---- 15 Office
{
  const ctx = newSlide(
    "CONTENT",
    "Clipping into Word and PowerPoint",
    "From the viewer, a recipient can copy a paragraph range or the whole item into Word or PowerPoint, if the tier's rules allow it. The server issues a signed, single-use clip grant valid for ten minutes. The add-in's pane lists pending grants and asks the agent, over a private per-user named pipe, to redeem one. The agent redeems it with the person's certificate and the device's signature, gets a clip license bound to that certificate and naming the device, leases, and decrypts in memory. The add-in renders the content into locked regions: a content control in Word, shapes whose text can't be edited in PowerPoint. Saving strips the plaintext: the saved file holds only a key-free package. The clip renews at 80% and reverts to a placeholder if access is revoked. This was verified in real Word and PowerPoint. Clips keep formatting and pictures, and say on the page who they were shown to. There is also an Outlook path, where an email carries only a reference and the reader opens the content in a protected window; it is built and unit-tested but not yet run in real Outlook.",
  );
  const steps = [
    [
      "LuMonitor",
      "Copy to… Word",
      "in the viewer, for a range or the whole item",
    ],
    [
      "LuStamp",
      "Signed clip grant",
      "single use, 10 minutes, rules re-checked",
    ],
    ["LuPuzzle", "Add-in pane", "asks rudrm-agent over a private named pipe"],
    ["LuFingerprint", "Agent redeems", "as the person, on an enrolled device"],
    [
      "LuKeyRound",
      "Agent leases, decrypts",
      "in memory; keys dropped before returning text",
    ],
    ["LuFileLock", "Locked region", "saving strips plaintext; renews at 80%"],
  ];
  // Second row runs right to left, so the flow snakes down from step 3.
  /** Place of box i: three across, then three back below, right to left. Called by: this slide. */
  const pos = (i) => ({
    x: 0.6 + (i < 3 ? i : 5 - i) * 4.15,
    y: i < 3 ? 1.55 : 3.75,
  });
  for (let i = 0; i < steps.length; i++) {
    const { x, y } = pos(i);
    const parts = [
      panel(ctx, x, y, 3.75, 1.6, {
        fill: i >= 3 ? COL.brand : COL.steel,
        fillT: 88,
      }),
      await badge(
        ctx,
        steps[i][0],
        x + 0.25,
        y + 0.3,
        0.62,
        i >= 3 ? COL.brand : COL.steel,
      ),
      text(
        ctx,
        [
          {
            text: steps[i][1],
            options: { bold: true, fontSize: 17, breakLine: true },
          },
          { text: steps[i][2], options: { fontSize: 14, color: COL.muted } },
        ],
        { x: x + 1.05, y: y + 0.28, w: 2.55, h: 1.45 },
      ),
    ];
    if (i === 1 || i === 2)
      parts.push(arrow(ctx, x - 0.36, y + 0.8, x - 0.04, y + 0.8));
    if (i === 4 || i === 5)
      parts.push(arrow(ctx, x + 4.11, y + 0.8, x + 3.79, y + 0.8));
    if (i === 3) parts.push(arrow(ctx, x + 1.87, 3.19, x + 1.87, 3.71));
    anim(ctx, i === 0 ? "after" : "click", "wipeL", parts, {
      delay: i === 0 ? 200 : 0,
    });
  }
  const res = text(
    ctx,
    "Checked in real Word and PowerPoint: no plaintext in the saved .docx or .pptx, and a revoked clip reverts to a placeholder.",
    {
      x: 0.6,
      y: 5.75,
      w: 12.1,
      h: 0.6,
      fontSize: 16,
      italic: true,
      color: COL.night,
    },
  );
  anim(ctx, "click", "fade", res);
}

// ---- 16 console
{
  const ctx = newSlide(
    "CONTENT",
    "The creator and admin console",
    "Creators work in a web console. They write documents with text and images in one editor, address people and choose per person which devices and how long keys last, and see who has opened an item, with a one-click revoke for any license, share or the whole item. Admins add and remove people, decide who may create content, see every revocation, and can verify the audit chain. Each person gets a random seven-digit user number. Their certificate comes from the PKI portal, never from the server, which holds no CA key; the admin enrolls it in the console, and the server checks it against the CA and its revocation list. Anyone can be a creator, a recipient, or both.",
  );
  const pic = await picture(
    ctx,
    await crop("console-item.png", 90, 292, 1110, 860),
    0.6,
    1.45,
    6.45,
    5.0,
    "The console's item page: rules, devices and per-device rights",
  );
  anim(ctx, "after", "fade", pic, { delay: 200, dur: 700 });
  const items = [
    ["LuPenLine", "Write", "Documents with text and images in one editor."],
    ["LuUsers", "Address", "Per person: which devices, how long keys last."],
    [
      "LuEye",
      "Watch and revoke",
      "Who has opened it; revoke one license, a share, or the item.",
    ],
    [
      "LuSettings",
      "Administer",
      "People and devices, revocations, audit chain. Certificates come from the PKI portal.",
    ],
  ];
  for (let i = 0; i < items.length; i++) {
    const y = 1.55 + i * 1.2;
    anim(ctx, "click", "wipeL", [
      await badge(ctx, items[i][0], 7.5, y, 0.62, COL.brand),
      text(
        ctx,
        [
          {
            text: items[i][1],
            options: { bold: true, fontSize: 18, breakLine: true },
          },
          { text: items[i][2], options: { fontSize: 15, color: COL.muted } },
        ],
        { x: 8.3, y: y - 0.04, w: 4.45, h: 1.05 },
      ),
    ]);
  }
}

// ---- 17 deployment
{
  const ctx = newSlide(
    "CONTENT",
    "Deploying and running it",
    "Managed machines get three things. An MSI installs the agent and its device service, registers the agent as the native-messaging host for Chrome and Edge, installs the Word, PowerPoint and Outlook add-ins for all users, and starts the agent's named-pipe server at sign-in. A Group Policy template sets the agent's server and CA bundle; the device service makes its keys in the TPM and enrolls the machine itself. Browser policies force-install the extension and lock the browser down. On the server side, metrics, logs and the audit log are collected for dashboards and alerts; the next slides show them. The nginx front door puts the app and the logs dashboard behind one port; for the app it only passes the encrypted connection through, so certificates and the post-quantum key exchange still end at the server. The MSI has been installed on a Windows 11 test machine, but its full set of installer checks has not been recorded, and neither it nor the agent is code-signed yet.",
  );
  const tiles = [
    [
      "LuPackage",
      "MSI installer",
      [
        "rudrm-agent and its device service",
        "Native host for Chrome and Edge",
        "Word, PowerPoint and Outlook add-ins",
        "Settings as msiexec properties",
      ],
      "Installed on a test VM; not yet code-signed",
    ],
    [
      "LuSettings",
      "Group Policy",
      ["Server address", "CA bundle", "Machine certificate issuer"],
      "ADMX and ADML template; registry fallback",
    ],
    [
      "LuGlobe",
      "Browser policies",
      [
        "Force-install the extension",
        "No DevTools, no printing",
        "No screen-capture API",
        "Auto-select the client certificate",
      ],
      "As a .reg file or applied directly",
    ],
    [
      "LuActivity",
      "Monitoring",
      [
        "OpenSearch: logs, audit, metrics",
        "Grafana: percentiles, Postgres",
        "Alerts in both",
        "Audit shipping acknowledged end to end",
      ],
      "Server side; not yet the agent",
    ],
  ];
  for (let i = 0; i < tiles.length; i++) {
    const x = 0.6 + i * 3.1;
    const [ic, head, lines, foot] = tiles[i];
    anim(
      ctx,
      i === 0 ? "after" : "click",
      "wipeU",
      [
        panel(ctx, x, 1.5, 2.9, 4.75, { fill: COL.mist }),
        await badge(ctx, ic, x + 0.25, 1.8, 0.75, COL.brand),
        text(ctx, head, {
          x: x + 0.25,
          y: 2.75,
          w: 2.5,
          h: 0.55,
          fontSize: 18,
          bold: true,
          fontFace: "Cambria",
        }),
        text(
          ctx,
          lines.map((l, j) => ({
            text: l,
            options: { bullet: true, breakLine: j < lines.length - 1 },
          })),
          {
            x: x + 0.25,
            y: 3.35,
            w: 2.5,
            h: 1.95,
            fontSize: 13,
            paraSpaceAfter: 6,
          },
        ),
        text(ctx, foot, {
          x: x + 0.25,
          y: 5.4,
          w: 2.5,
          h: 0.75,
          fontSize: 12,
          color: COL.muted,
          italic: true,
        }),
      ],
      { delay: i === 0 ? 200 : 0 },
    );
  }
}

// ---- monitoring: how the signals travel
{
  const ctx = newSlide(
    "CONTENT",
    "How it is monitored",
    "Three kinds of signal leave the server. Metrics come from a separate mutual-TLS port that is never published: counts, timings and refusal reasons, with no names, emails or content ids in any label. The audit log is shipped by a small job that only advances when OpenSearch has confirmed it stored the batch. Container logs are read through Docker. Vector carries all three into OpenSearch, which holds the dashboards and the alert monitors. An independent, optional profile has Prometheus scrape the same metrics, so Grafana can show percentiles and Postgres health. Postgres stays the record; the search copy can be rebuilt from it.",
  );
  const box = (x, y, head, sub, fill) =>
    panel(
      ctx,
      x,
      y,
      3.0,
      0.95,
      { fill, fillT: 85, align: "left", margin: 10 },
      [
        { text: head, options: { bold: true, fontSize: 16, breakLine: true } },
        { text: sub, options: { fontSize: 12, color: COL.muted } },
      ],
    );
  const metrics = box(
    0.6,
    1.7,
    "Server metrics",
    "Own port, never published; no names",
    COL.brand,
  );
  const audit = box(
    0.6,
    3.25,
    "Audit log",
    "Hash-chained rows in Postgres",
    COL.steel,
  );
  const logs = box(
    0.6,
    4.8,
    "Container logs",
    "Server and services",
    COL.night,
  );
  const vector = box(
    5.0,
    3.25,
    "Vector",
    "Collects; audit only when acknowledged",
    COL.amber,
  );
  const os = box(
    9.4,
    3.25,
    "OpenSearch",
    "Dashboards and 13 alert monitors",
    COL.green,
  );
  const prom = box(
    5.0,
    1.7,
    "Prometheus",
    "Scrapes every 15 s (optional)",
    COL.amber,
  );
  const graf = box(
    9.4,
    1.7,
    "Grafana",
    "Percentiles, Postgres, 11 alert rules",
    COL.green,
  );
  anim(ctx, "after", "fade", [metrics, audit, logs], { delay: 200 });
  anim(ctx, "click", "wipeL", [
    arrow(ctx, 3.6, 2.45, 5.0, 3.45),
    arrow(ctx, 3.6, 3.72, 5.0, 3.72),
    arrow(ctx, 3.6, 5.27, 5.0, 3.99),
    vector,
    arrow(ctx, 8.0, 3.72, 9.4, 3.72),
    os,
  ]);
  anim(ctx, "click", "wipeL", [
    arrow(ctx, 3.6, 2.17, 5.0, 2.17),
    prom,
    arrow(ctx, 8.0, 2.17, 9.4, 2.17),
    graf,
  ]);
  const n = text(
    ctx,
    "Covers the server, its containers and the audit log. The agent on managed PCs is not monitored yet.",
    { x: 0.6, y: 6.25, w: 12.1, h: 0.4, fontSize: 14, color: COL.muted },
  );
  anim(ctx, "after", "fade", n);
}

/**
 * A monitoring slide: a dashboard screenshot with up to four short callouts beside it.
 * Called by: the slides below.
 *
 * @param {string} title - the slide's title.
 * @param {string} notes - speaker notes.
 * @param {Array} shot - [file, left, top, width, height] for crop().
 * @param {string} alt - the picture's description.
 * @param {Array<[string, string]>} points - [heading, sentence] pairs.
 */
async function screenshotSlide(title, notes, shot, alt, points) {
  const ctx = newSlide("CONTENT", title, notes);
  const [file, left, top, width, height] = shot;
  // 9 inches wide, narrower for a tall capture so it stays on the slide.
  const w = Math.min(9.0, (5.4 * width) / height);
  const pic = await picture(
    ctx,
    await crop(file, left, top, width, height),
    0.6 + (9.0 - w) / 2,
    1.45,
    w,
    (w * height) / width,
    alt,
  );
  anim(ctx, "after", "fade", pic, { delay: 200, dur: 700 });
  points.forEach(([head, body], i) => {
    anim(
      ctx,
      i === 0 ? "click" : "after",
      "fade",
      text(
        ctx,
        [
          {
            text: head,
            options: {
              bold: true,
              fontSize: 16,
              fontFace: "Cambria",
              breakLine: true,
            },
          },
          { text: body, options: { fontSize: 13, color: COL.muted } },
        ],
        { x: 9.95, y: 1.45 + i * 1.3, w: 2.8, h: 1.2 },
      ),
    );
  });
}

await screenshotSlide(
  "Grafana: the service at a glance",
  "The overview dashboard answers the first questions: is it up, is it slow, is it erroring. Request rate, server errors, the 95th percentile of lease time, open viewers and event-loop lag, then traffic by status class, latency by route and the refusals. The data shown is from the automated test suite running against a local test stack.",
  ["mon-overview.png", 0, 64, 1600, 806],
  "Grafana overview dashboard: request rate, errors, lease latency, traffic and refusals",
  [
    ["Now", "Request rate, 5xx errors, lease p95, open viewers."],
    ["Traffic", "Status classes and p95 latency for each route."],
    ["Refusals", "401, 403 and 429 by route."],
  ],
);

await screenshotSlide(
  "Grafana: security signals",
  "A dashboard just for refusals: cross-site requests, certificate refusals by reason, rate limiting, revocations and 403s by route. The numbers here come from the test suite deliberately attempting things it should not be allowed to do.",
  ["mon-security.png", 0, 64, 1600, 806],
  "Grafana security dashboard: cross-site, certificate and permission refusals",
  [
    [
      "Cross-site attempts",
      "Another website trying to act through a signed-in browser.",
    ],
    ["Certificate refusals", "Broken down by reason."],
    ["Revocations", "Licenses and shares ended."],
  ],
);

await screenshotSlide(
  "Grafana: the cost of each step",
  "Every expensive step is timed: signing, encapsulation, key wrapping, watermarking, font generation, object storage and the audit append, including the wait for the audit chain's lock. That shows where a slow request spends its time.",
  ["mon-pipeline.png", 0, 64, 1600, 806],
  "Grafana pipeline dashboard: latency per cryptographic and storage operation",
  [
    ["Per operation", "p95 and p50 for crypto, storage and audit."],
    ["Hot spots", "Fonts, watermarking and the audit lock."],
    ["Postgres", "A second dashboard covers connections, locks and cache."],
  ],
);

await screenshotSlide(
  "OpenSearch: usage at a glance",
  "The usage dashboard shows what people do with protected items: how many were protected and opened, shares, clips into Office and email, prints and refused attempts, then usage per day. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-usage-1.png", 0, 0, 1600, 788],
  "OpenSearch usage dashboard: totals and usage per day (sample data)",
  [
    ["Totals", "Protected, opened, shared, clipped, printed."],
    ["Per day", "Weekdays and weekends stand apart."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: how items are used",
  "The rest of the usage dashboard breaks openings down by tier and access, follows clips, print requests and extension requests step by step, lists the most used items by id, and shows how long owners take to answer. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-usage-2.png", 0, 0, 1600, 1064],
  "OpenSearch usage dashboard: openings, clips, print and extension requests (sample data)",
  [
    ["Tier and access", "Recipient, creator or share."],
    ["Requests", "Asked, approved, declined, used."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: who did what",
  "The audit log is searchable. This dashboard counts audited events, active people, shares and revocations, checks that the hash chain has no broken links, and charts events by type, by hour and by person. Unlike the metrics, the audit log does name people: it is the record. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-audit-1.png", 0, 0, 1600, 978],
  "OpenSearch audit dashboard: event counts, chain breaks, events by type and by person (sample data)",
  [
    ["Integrity", "Chain link breaks should always read zero."],
    ["Out of hours", "Activity per person and hour stands out."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: people and sharing",
  "Tables answer the direct questions: who is most active, who takes the most leases, who shares with whom, who clips into Office and whose licenses were revoked and why. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-audit-2.png", 0, 0, 1600, 788],
  "OpenSearch audit dashboard: most active people, sharing, clips and revocations (sample data)",
  [
    ["Sharing", "Sharer, recipient and tier."],
    ["Revocations", "Holder and reason."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: refusals and devices",
  "Refused attempts are listed by person, action and reason, beside device and certificate events, leak traces and extension requests. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-audit-3.png", 0, 0, 1600, 788],
  "OpenSearch audit dashboard: refused access, devices, certificates and extension requests (sample data)",
  [
    ["Refused access", "Who tried what, and why it was refused."],
    ["Devices", "Enrollment, certificates, leak traces."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: events and errors",
  "Errors and warnings from the containers are charted by service, above the newest audit events and the newest server errors, each searchable. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-audit-4.png", 0, 0, 1600, 1228],
  "OpenSearch audit dashboard: errors by service, recent audit events and server errors (sample data)",
  [
    ["Errors", "By service, over time."],
    ["Search", "Every event and log line."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: server load",
  "The server metrics dashboard shows requests by route and status, server errors, and the average time of each route and of each cryptographic and storage step. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-metrics-1.png", 0, 0, 1600, 788],
  "OpenSearch server metrics dashboard: requests, errors and timings (sample data)",
  [
    ["Traffic", "Requests per second by route."],
    ["Cost", "Average time per route and per step."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "OpenSearch: security and health",
  "The rest of the metrics dashboard covers audited events per second, security signals, event loop lag, memory, live viewer connections and log shipping. The figures are generated sample data for a month of heavy use, not a real deployment.",
  ["osd-metrics-2.png", 0, 0, 1600, 1064],
  "OpenSearch server metrics dashboard: security signals, memory, connections and log shipping (sample data)",
  [
    ["Security", "Certificate refusals, rate limits, cross-site."],
    ["Health", "Lag, memory, connections, shipping."],
    ["Sample data", "Generated for this presentation."],
  ],
);

await screenshotSlide(
  "Alerts",
  "Thirteen OpenSearch monitors watch for trouble: a burst of leases by one person, a broken link in the audit chain, the server not answering, server errors, slow leases, cross-site attempts, a revoked certificate in use, rate limiting, audit rows that did not arrive and more. The two active here, a lease burst and cross-site attempts, were set off by the test suite. No notification channel is configured: an administrator adds one.",
  ["mon-monitors.png", 0, 105, 1600, 795],
  "OpenSearch alerting: the list of RUDRM monitors and their state",
  [
    ["13 monitors", "Security, availability, latency and shipping."],
    [
      "Live example",
      "The test suite set off the lease burst and cross-site alerts.",
    ],
    ["To do at install", "Add a notification channel."],
  ],
);

// ---- 18 testing
{
  const ctx = newSlide(
    "CONTENT",
    "How it has been tested",
    "Testing ran against the real thing wherever it could. More than 370 API integration tests run against the live stack, each named after a row of the manual test plan. Playwright specs drive the viewer and the console in real Chrome and Edge, including the revocation and renewal checks, extension requests, and a hostile page attempting cross-site request forgery. A separate script, run by hand, takes Tier E through the real extension and the agent's protected viewer with a screen-capture check. Five scripts drive real Word and PowerPoint. The Rust agent's unit tests include a real capture-exclusion round trip on a real window. ML-KEM was shown to interoperate across three implementations: OpenSSL through Node on the server, noble in the browser, and RustCrypto in the agent. The project reviews itself against a written threat model, which records every weakness found, however small, and design limits too. It has 68 entries. All 10 rated High are fixed. Of the whole list, 44 are fixed, mitigated or reduced, 8 are accepted as documented trade-offs, 4 are partly fixed, 1 was changed by design and 11 are open, 8 of them Low and 3 Medium.",
  );
  const stats = [
    ["370+", "API integration tests", COL.brand],
    ["60+", "browser tests in real Chrome and Edge", COL.steel],
    ["5", "scripts in real Word and PowerPoint", COL.steel],
    ["120+", "Rust tests, incl. real capture exclusion", COL.night],
    ["3", "ML-KEM implementations that interoperate", COL.brand],
    ["10 of 10", "High-severity threat-model findings fixed", COL.green],
  ];
  for (let i = 0; i < stats.length; i++) {
    const x = 0.6 + (i % 3) * 4.15;
    const y = i < 3 ? 1.55 : 4.05;
    anim(
      ctx,
      i === 0 ? "after" : "after",
      "zoom",
      [
        panel(ctx, x, y, 3.85, 2.2, { fill: COL.mist }),
        text(ctx, stats[i][0], {
          x: x + 0.3,
          y: y + 0.2,
          w: 3.3,
          h: 1.05,
          fontSize: 54,
          bold: true,
          fontFace: "Cambria",
          color: stats[i][2],
        }),
        text(ctx, stats[i][1], {
          x: x + 0.3,
          y: y + 1.3,
          w: 3.3,
          h: 0.75,
          fontSize: 15,
        }),
      ],
      { delay: i === 0 ? 200 : 120, dur: 450 },
    );
  }
}

// ---- divider 3
startSection("Assessment");
divider(
  "3",
  "Assessment",
  "What it does well, what is still open, and what no DRM can do",
  "Finally, the assessment: what the system does well, the findings the threat-model review left open, and the limits that no rights-management system removes.",
);

// ---- 19 strengths
{
  const ctx = newSlide(
    "CONTENT",
    "Strengths",
    "Six things this system does well. Post-quantum protection covers every content key between a client and the server, so recorded traffic stays safe. Clients never write content keys to disk: they live in a Worker, or for Tier E in the agent's memory, for minutes. Revocation reaches open screens in seconds, and a missed push is caught at renewal. Access is bound to people and devices, so stolen licenses and tokens don't transfer. Each security decision lives in one place, which keeps the routes from drifting apart. And it was tested against the real browsers, real Office and three interoperating ML-KEM implementations, with a tamper-evident audit log.",
  );
  const items = [
    [
      "LuAtom",
      "Post-quantum to every client",
      "Hybrid ML-KEM TLS only, ML-KEM lease delivery, ML-DSA licenses. Recorded traffic stays safe.",
    ],
    [
      "LuKeyRound",
      "No content keys on disk",
      "Leases last minutes, in a Worker or the agent's memory. Nothing is written to disk.",
    ],
    [
      "LuRadio",
      "Revocation that reaches screens",
      "Pushed in under two seconds; refused renewals and expiry close pages too.",
    ],
    [
      "LuFingerprint",
      "Bound to people and devices",
      "Licenses carry the certificate fingerprint; Tier E needs a fresh signature from an enrolled device.",
    ],
    [
      "LuLayers",
      "One place for each decision",
      "One access check, one lease path, one revocation module: nothing to drift.",
    ],
    [
      "LuBadgeCheck",
      "Tested against the real thing",
      "Real Chrome, Edge, Word, PowerPoint; tamper-evident audit chain.",
    ],
  ];
  for (let i = 0; i < items.length; i++) {
    const x = 0.6 + (i % 3) * 4.15;
    const y = i < 3 ? 1.5 : 4.05;
    anim(
      ctx,
      i === 0 ? "after" : "after",
      "fade",
      [
        panel(ctx, x, y, 3.85, 2.35, { fill: COL.green, fillT: 90 }),
        await badge(ctx, items[i][0], x + 0.25, y + 0.25, 0.62, COL.green),
        text(ctx, items[i][1], {
          x: x + 1.0,
          y: y + 0.25,
          w: 2.7,
          h: 0.65,
          fontSize: 17,
          bold: true,
          valign: "middle",
        }),
        text(ctx, items[i][2], {
          x: x + 0.25,
          y: y + 1.05,
          w: 3.4,
          h: 1.2,
          fontSize: 15,
        }),
      ],
      { delay: i === 0 ? 200 : 150 },
    );
  }
}

// ---- 20 weaknesses
{
  const ctx = newSlide(
    "CONTENT",
    "Open findings",
    "These are the main findings from the threat-model review that are still open or only partly closed, the Medium ones first. Code as the signed-in user can point the agent at a lookalike server — bypassing company policy and audit, but gaining no real content. One admin certificate alone can add people, enroll certificates and approve devices, with no second factor and no second person; the deployment guide now treats admin certificates as Tier-0 credentials, held like the CA key. Malicious code already running as the signed-in user can read clips inside Word and text inside the protected viewer. The TPM proves the machine and its boot, but the post-quantum key must live in the service's memory while the PC runs. For T-11, SoftHSM only simulates the hardware module behind the key server in this development environment, so whoever takes the whole host can use the keys; production mitigates this by putting the key server in front of a real HSM, and a setup made by hand without one keeps the key in a file. Office can keep plaintext in undo history, and PowerPoint in AutoRecover or a drag. The other Low findings are in the threat model, with the reason each is still open.",
  );
  const rows = [
    [
      "Medium",
      "T-38",
      "Code as the signed-in user can point the agent at a lookalike server — bypassing company policy and audit, but gaining no real content.",
    ],
    [
      "Medium",
      "T-39",
      "One admin certificate alone can add people, enroll certificates and approve devices: no second factor, no second person.",
    ],
    [
      "Medium",
      "T-30",
      "Malicious code already running as the signed-in user can read clips inside Word and text inside the protected viewer.",
    ],
    [
      "Medium",
      "T-15",
      "The TPM proves the machine and its boot, but the post-quantum key must live in the service's memory while the PC runs.",
    ],
    [
      "Medium",
      "T-11",
      "Development-environment risk: production mitigates it with an HSM; here SoftHSM simulates one.",
    ],
    [
      "Low",
      "T-18",
      "PowerPoint AutoRecover and drag-out, and Office undo history, may keep plaintext.",
    ],
  ];
  for (let i = 0; i < rows.length; i++) {
    const y = 1.4 + i * 0.64;
    const [sev, id, what] = rows[i];
    anim(
      ctx,
      i === 0 ? "after" : "after",
      "wipeL",
      [
        panel(
          ctx,
          0.6,
          y + 0.07,
          1.1,
          0.42,
          {
            fill: { High: COL.red, Medium: COL.amber, Low: COL.muted }[sev],
            color: COL.paper,
            fontSize: 13,
            bold: true,
            r: 0.21,
            margin: 2,
          },
          sev,
        ),
        text(ctx, id, {
          x: 1.9,
          y,
          w: 1.0,
          h: 0.56,
          fontFace: MONO,
          fontSize: 14,
          color: COL.muted,
          valign: "middle",
        }),
        text(ctx, what, {
          x: 3.0,
          y,
          w: 9.75,
          h: 0.56,
          fontSize: 16,
          valign: "middle",
        }),
      ],
      { delay: i === 0 ? 200 : 80, dur: 350 },
    );
  }
}

// ---- 21 limits
{
  const ctx = newSlide(
    "CONTENT",
    "Limits no rights-management system removes",
    "Beyond the open findings, some limits are structural, and the design documents them rather than hiding them. A web page can't block screenshots, so Tier D only deters and attributes. Tier E blocks the operating system's capture paths in its protected viewer and in Word and PowerPoint, but it can't stop a phone camera or kernel-level capture tools. The server sees plaintext at upload and when it watermarks images: this is rights management, not end-to-end encryption. And anyone allowed to read something can transcribe it. RUDRM's hidden marks let an admin trace a screenshot to the person it was shown to, but no mark survives retyping. Every protection here raises the cost of copying and attributes it; none makes copying impossible.",
  );
  const items = [
    [
      "LuSmartphone",
      "A camera pointed at the screen",
      "No software sees it, on any tier.",
    ],
    [
      "LuMonitorX",
      "Screenshots on Tier D",
      "A web page can't stop them; it watermarks and deters.",
    ],
    [
      "LuCpu",
      "Kernel-level capture on Tier E",
      "Windows' capture exclusion stops the normal APIs only.",
    ],
    [
      "LuServer",
      "The server sees plaintext",
      "At upload and when it watermarks: not end-to-end encryption.",
    ],
    [
      "LuKeyboard",
      "Someone who can read it can retype it",
      "Protection raises the cost and attributes; it can't forbid.",
    ],
  ];
  for (let i = 0; i < items.length; i++) {
    const y = 1.45 + i * 0.98;
    anim(
      ctx,
      i === 0 ? "after" : "click",
      "wipeL",
      [
        await badge(ctx, items[i][0], 0.6, y + 0.05, 0.7, COL.night),
        text(ctx, items[i][1], {
          x: 1.55,
          y,
          w: 4.8,
          h: 0.8,
          fontSize: 19,
          bold: true,
          valign: "middle",
        }),
        text(ctx, items[i][2], {
          x: 6.5,
          y,
          w: 6.25,
          h: 0.8,
          fontSize: 16,
          color: COL.muted,
          valign: "middle",
        }),
      ],
      { delay: i === 0 ? 200 : 0 },
    );
  }
}

// ---- 22 verdict
{
  const ctx = newSlide(
    "CLOSING",
    "Verdict and next steps",
    "The verdict: the cryptographic core and the server-side policy are strong. Post-quantum protection covers the connections from clients, keys are short-lived and memory-only, and revocation reaches open screens. What is still open is mostly where it has to trust an endpoint, and how it guards its own master key. The next steps, in order: prove TPM attestation on fleet PCs, put an HSM behind the new key server and add live OCSP, and code-sign the agent and MSI before re-running the full test plan.",
    "fade",
  );
  ctx.s.addText("Verdict and next steps", { placeholder: "title" });
  const v = text(
    ctx,
    [
      {
        text: "Strong",
        options: {
          bold: true,
          color: COL.brand,
          fontSize: 22,
          fontFace: "Cambria",
          breakLine: true,
        },
      },
      {
        text: "where cryptography and server-side policy decide: post-quantum from client to server, keys short-lived and in memory, revocation that reaches open screens.",
        options: { color: COL.paper, fontSize: 17, breakLine: true },
      },
      { text: " ", options: { fontSize: 10, breakLine: true } },
      {
        text: "Still open",
        options: {
          bold: true,
          color: COL.brand,
          fontSize: 22,
          fontFace: "Cambria",
          breakLine: true,
        },
      },
      {
        text: "trusting an endpoint (the signed-in user's own software) and guarding its own master key.",
        options: { color: COL.paper, fontSize: 17 },
      },
    ],
    { x: 0.8, y: 1.65, w: 5.3, h: 4.6 },
  );
  anim(ctx, "after", "fade", v, { delay: 200, dur: 700 });
  const next = [
    ["T-15", "Prove TPM attestation on fleet PCs"],
    ["T-11, T-41", "An HSM behind the KMS; live OCSP checks"],
    ["Ops", "Code-sign the agent and MSI; re-run the test plan"],
  ];
  const hdr = text(ctx, "Next, in order", {
    x: 6.9,
    y: 1.65,
    w: 5.6,
    h: 0.5,
    fontSize: 22,
    bold: true,
    fontFace: "Cambria",
    color: COL.brand,
  });
  anim(ctx, "click", "fade", hdr);
  for (let i = 0; i < next.length; i++) {
    const y = 2.3 + i * 0.82;
    anim(
      ctx,
      "after",
      "wipeL",
      [
        panel(
          ctx,
          6.9,
          y,
          0.5,
          0.5,
          {
            fill: COL.brand,
            color: COL.ink,
            bold: true,
            fontSize: 16,
            r: 0.25,
            margin: 0,
          },
          String(i + 1),
        ),
        text(
          ctx,
          [
            {
              text: next[i][1],
              options: { color: COL.paper, fontSize: 16, breakLine: true },
            },
            {
              text: next[i][0],
              options: { color: COL.mist, fontSize: 12, fontFace: MONO },
            },
          ],
          { x: 7.6, y: y - 0.05, w: 5.2, h: 0.75 },
        ),
      ],
      { delay: 100, dur: 350 },
    );
  }
}

// ================================================================== write
await pres.writeFile({ fileName: OUT });

// ------------------------------------------------------------- post-process
if (process.env.DECK_RAW) {
  console.log("raw pptxgenjs output");
  process.exit(0);
}
const zip = await JSZip.loadAsync(fs.readFileSync(OUT));

// Theme colors (pptxgenjs writes only the fonts).
for (const f of Object.keys(zip.files).filter(
  (f) => DBG.theme && /^ppt\/theme\/theme\d+\.xml$/.test(f),
)) {
  let xml = await zip.file(f).async("string");
  for (const [k, v] of Object.entries(THEME.colors)) {
    xml = xml.replace(
      new RegExp(`<a:${k}>[\\s\\S]*?</a:${k}>`),
      `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`,
    );
  }
  xml = xml.replace(
    /<a:clrScheme name="[^"]*"/,
    `<a:clrScheme name="${THEME.name}"`,
  );
  zip.file(f, xml);
}

/** Transition XML by the name newSlide() takes. */
const TRANSITIONS = {
  fade: '<p:transition spd="med"><p:fade/></p:transition>',
  push: '<p:transition spd="slow"><p:push dir="u"/></p:transition>',
};
/** Wipe direction in the filter string, and the presetSubtype PowerPoint's own UI uses for it. */
const WIPE = {
  wipeL: ["left", 8],
  wipeR: ["right", 2],
  wipeU: ["up", 4],
  wipeD: ["down", 1],
};

/**
 * Turns a slide's steps into its <p:timing> element. PowerPoint wants three levels: a group per
 * click, in it sub-steps that follow each other, in those the effects that run together.
 * Called by: the loop over the slides below.
 *
 * @param {object[]} steps - as anim() recorded them.
 * @param {Map<string, {id: string, kind: string, dup: boolean}>} shapes - the slide's shapes by
 *   name.
 * @returns {string} the XML.
 * @throws {Error} an unknown effect, or a target whose name is missing or not unique.
 */
function timingXml(steps, shapes) {
  let id = 2;
  /**
   * The next time-node id. Ids must be unique in a slide; 1 and 2 are the root and main sequence.
   * Called by: this function and effect().
   */
  const next = () => ++id;
  // A shape animated more than once needs a different grpId each time, and a matching <p:bldP>.
  const grp = new Map(); // spid -> next grpId
  const builds = [];
  // Click groups, each a list of timed sub-steps.
  const groups = [];
  for (const st of steps) {
    if (st.on === "click" || groups.length === 0)
      groups.push({ auto: st.on !== "click", subs: [] });
    const g = groups.at(-1);
    if (st.on !== "with" || g.subs.length === 0) {
      const prev = g.subs.at(-1);
      g.subs.push({
        start:
          (prev ? prev.start + prev.len : 0) +
          (st.on === "with" ? 0 : st.delay),
        len: 0,
        effects: [],
      });
    }
    const sub = g.subs.at(-1);
    const inner = st.on === "with" ? st.delay : 0;
    sub.effects.push({ ...st, inner });
    sub.len = Math.max(sub.len, inner + st.dur);
  }
  /**
   * The XML of one effect on one shape.
   * Called by: the loop over the groups below.
   *
   * @param {object} st - the step.
   * @param {string} spid - the shape's id in the slide.
   * @param {string} kind - sp, pic or cxnSp; only sp takes a build entry.
   * @param {string} nodeType - clickEffect, afterEffect or withEffect.
   * @returns {string}
   */
  const effect = (st, spid, kind, nodeType) => {
    const g = grp.get(spid) ?? 0;
    grp.set(spid, g + 1);
    if (kind === "sp")
      builds.push(`<p:bldP spid="${spid}" grpId="${g}" animBg="1"/>`);
    const cid = next();
    const tgt = `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>`;
    /**
     * Sets a shape's visibility after d ms. An entrance must show the shape first, an exit hide it
     * last.
     */
    const vis = (val, d) =>
      `<p:set><p:cBhvr><p:cTn id="${next()}" dur="1" fill="hold"><p:stCondLst><p:cond delay="${d}"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="${val}"/></p:to></p:set>`;
    /** Runs a transition filter, in or out. */
    const fx = (tr, filter) =>
      `<p:animEffect transition="${tr}" filter="${filter}"><p:cBhvr><p:cTn id="${next()}" dur="${st.dur}"/>${tgt}</p:cBhvr></p:animEffect>`;
    /** Grows width or height from 60 percent. */
    const scale = (attr) =>
      `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${next()}" dur="${st.dur}" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="#${attr}*0.6"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="#${attr}"/></p:val></p:tav></p:tavLst></p:anim>`;
    let preset,
      cls,
      subtype,
      body,
      extra = "";
    if (st.fx === "fade") {
      preset = 10;
      cls = "entr";
      subtype = 0;
      body = vis("visible", 0) + fx("in", "fade");
    } else if (WIPE[st.fx]) {
      const [dir, s] = WIPE[st.fx];
      preset = 22;
      cls = "entr";
      subtype = s;
      body = vis("visible", 0) + fx("in", `wipe(${dir})`);
    } else if (st.fx === "zoom") {
      preset = 53;
      cls = "entr";
      subtype = 16;
      body =
        vis("visible", 0) + scale("ppt_w") + scale("ppt_h") + fx("in", "fade");
    } else if (st.fx === "exit") {
      preset = 10;
      cls = "exit";
      subtype = 0;
      body = fx("out", "fade") + vis("hidden", Math.max(1, st.dur - 1));
    } else if (st.fx === "move") {
      preset = 0;
      cls = "path";
      subtype = 0;
      extra = ' accel="50000" decel="50000"';
      body = `<p:animMotion origin="layout" path="${st.path}" pathEditMode="relative" ptsTypes="AA"><p:cBhvr><p:cTn id="${next()}" dur="${st.dur}" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:rCtr x="0" y="0"/></p:animMotion>`;
    } else throw new Error(`unknown effect ${st.fx}`);
    return `<p:par><p:cTn id="${cid}" presetID="${preset}" presetClass="${cls}" presetSubtype="${subtype}"${extra} fill="hold" grpId="${g}" nodeType="${nodeType}"><p:stCondLst><p:cond delay="${st.inner}"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
  };
  let groupsXml = "";
  for (const g of groups) {
    const gid = next();
    // An automatic group starts with the main sequence (time node 2) instead of on a click.
    const conds = g.auto
      ? '<p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>'
      : '<p:cond delay="indefinite"/>';
    let subsXml = "";
    g.subs.forEach((sub, si) => {
      const sid = next();
      let effs = "";
      let first = true;
      for (const st of sub.effects) {
        for (const name of st.targets) {
          const shape = shapes.get(name);
          if (!shape || shape.dup)
            throw new Error(`animation target ${name} not found or not unique`);
          const nodeType = first
            ? si === 0
              ? g.auto
                ? "afterEffect"
                : "clickEffect"
              : "afterEffect"
            : "withEffect";
          effs += effect(st, shape.id, shape.kind, nodeType);
          first = false;
        }
      }
      subsXml += `<p:par><p:cTn id="${sid}" fill="hold"><p:stCondLst><p:cond delay="${sub.start}"/></p:stCondLst><p:childTnLst>${effs}</p:childTnLst></p:cTn></p:par>`;
    });
    groupsXml += `<p:par><p:cTn id="${gid}" fill="hold"><p:stCondLst>${conds}</p:stCondLst><p:childTnLst>${subsXml}</p:childTnLst></p:cTn></p:par>`;
  }
  const bld = builds.length ? `<p:bldLst>${builds.join("")}</p:bldLst>` : "";
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${groupsXml}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>${bld}</p:timing>`;
}

let animated = 0;
for (let i = 0; i < slides.length; i++) {
  const f = `ppt/slides/slide${i + 1}.xml`;
  let xml = await zip.file(f).async("string");
  const shapes = new Map();
  for (const m of xml.matchAll(
    /<p:(sp|pic|cxnSp)>\s*<p:nv\w+>\s*<p:cNvPr id="(\d+)" name="([^"]*)"/g,
  )) {
    // Placeholders share default names; only the deck's own names must be unique. A repeat is
    // marked, so that timingXml() refuses to animate it rather than pick one.
    if (shapes.has(m[3])) {
      shapes.set(m[3], { dup: true });
      continue;
    }
    shapes.set(m[3], { id: m[2], kind: m[1] });
  }
  const { steps, transition } = slides[i];
  const timing =
    steps.length && DBG.anim && (!DBG.only || DBG.only.includes(i + 1))
      ? timingXml(steps, shapes)
      : "";
  animated += steps.length;
  if (!xml.includes("</p:clrMapOvr>"))
    throw new Error(`slide ${i + 1}: no clrMapOvr to anchor the transition`);
  xml = xml.replace(
    "</p:clrMapOvr>",
    `</p:clrMapOvr>${DBG.trans ? TRANSITIONS[transition] : ""}${timing}`,
  );
  zip.file(f, xml);
}
// Folder entries can stop a deck opening through a cloud service. Copy the
// files into a fresh zip (JSZip's remove() on a folder deletes its contents).
const clean = new JSZip();
for (const [name, entry] of Object.entries(zip.files))
  if (!entry.dir)
    clean.file(name, await entry.async("nodebuffer"), { createFolders: false });
fs.writeFileSync(
  OUT,
  await clean.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
);
console.log(
  `wrote ${OUT}: ${slides.length} slides, ${animated} animation steps`,
);
