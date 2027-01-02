/**
 * @module tests/manual/make-picture-doc
 *
 * Creates a rich document (heading, bold text, a 1100x300 picture, more text) as bob,
 * addressed to alice with Word/PowerPoint clipping allowed, and prints its id for
 * word-pictures.ps1. Needs the mTLS stack up and seeded.
 *   node tests/manual/make-picture-doc.mjs
 *
 * The 1100x300 picture spans three 512px tiles horizontally (the server tiles
 * images on a 512px grid and the Office clip stitcher must reassemble them) -
 * that is the point of the size. The sentinel sentence is what the .ps1 checks
 * must NOT find in the saved .docx/.pptx. Output: just the new content id on
 * stdout; any create failure prints the status/body to stderr and exits 1.
 */
import { fixture, http, makePng } from "../lib/drm.mjs";

const png = `data:image/png;base64,${makePng(1100, 300).toString("base64")}`;
const html = [
  "<h1>Picture clip</h1>",
  "<p>Text <strong>before</strong> the picture.</p>",
  `<p><img src="${png}"></p>`,
  "<p>Text after the picture. Saved documents must never contain this sentence.</p>",
].join("");

const body = {
  ...fixture("text-clip.json"),
  title: "Picture clip",
  contentType: "document",
  text: undefined,
  html,
};
const r = await http("bob", "POST", "/api/content", body);
if (r.status !== 200) {
  console.error("create failed", r.status, JSON.stringify(r.data));
  process.exit(1);
}
console.log(r.data.id);
