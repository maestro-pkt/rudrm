/**
 * @module api/fonts/[family].get
 * `GET /api/fonts/sans|serif|mono` - the DejaVu fonts, unscrambled, for the document editor, so
 * that its line widths are the viewer's (whose session fonts are these glyphs under other code
 * points, utils/glyphfont.ts). Nothing here is secret.
 * Called by: the @font-face rules in app/components/DocumentEditor.vue.
 */
import {
  createError,
  defineEventHandler,
  getRouterParam,
  setResponseHeader,
} from "h3";
import { readFile } from "node:fs/promises";
import { fontPath, isFontFamily } from "../../utils/glyphfont";

export default defineEventHandler(async (event) => {
  const family = getRouterParam(event, "family");
  if (!isFontFamily(family)) throw createError({ statusCode: 404 });
  setResponseHeader(event, "Content-Type", "font/ttf");
  setResponseHeader(event, "Cache-Control", "private, max-age=86400");
  return readFile(fontPath(family));
});
