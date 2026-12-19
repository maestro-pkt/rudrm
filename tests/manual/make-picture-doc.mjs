// Creates a rich document (heading, bold text, a 1100x300 picture, more text) as bob,
// addressed to alice with Word/PowerPoint clipping allowed, and prints its id for
// word-pictures.ps1. Needs the mTLS stack up and seeded.
//   node tests/manual/make-picture-doc.mjs
import { fixture, http, makePng } from "../lib/drm.mjs";

const png = `data:image/png;base64,${makePng(1100, 300).toString("base64")}`;
const html = [
  "<h1>Picture clip</h1>",
  "<p>Text <strong>before</strong> the picture.</p>",
  `<p><img src="${png}"></p>`,
  "<p>Text after the picture. Saved documents must never contain this sentence.</p>",
].join("");

const body = { ...fixture("text-clip.json"), title: "Picture clip", contentType: "document", text: undefined, html };
const r = await http("bob", "POST", "/api/content", body);
if (r.status !== 200) {
  console.error("create failed", r.status, JSON.stringify(r.data));
  process.exit(1);
}
console.log(r.data.id);
