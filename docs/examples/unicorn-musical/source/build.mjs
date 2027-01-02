/**
 * Builds the example musical: ../music (MusicXML and MIDI) and server/samples/unicorn-musical.html, from
 * script.txt and songs.py beside this file. Needs Python, Chrome, and `npm install` in server/ and tests/.
 *   node docs/examples/unicorn-musical/source/build.mjs <folder with the pictures>
 *
 * script.txt, a line at a time: "%piece name", "# scene", "@ song", "[stage direction]",
 * "NAME: line", "NAME:" then "~lyric" lines, "!picture width", "$songN" (its music), "H/T/S/C/D/P text"
 * (heading, title, subtitle, centered, centered italic, plain), "|||picture width;caption;..." (three
 * columns), "---" (page break). *italic* and **bold** work inside a line.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pictures = process.argv[2];
if (!pictures)
  throw new Error("usage: node build.mjs <folder with the pictures>");
const from = (dir) =>
  createRequire(join(here, "../../../..", dir, "package.json"));
/** A package of server/ or tests/, or else of the current folder. */
const find = (name) => {
  for (const r of [
    from("server"),
    from("tests"),
    createRequire(join(resolve("."), "x.js")),
  ]) {
    try {
      return pathToFileURL(r.resolve(name)).href;
    } catch {
      /* try the next */
    }
  }
  throw new Error(
    `${name} isn't installed: run npm install in server/ and tests/`,
  );
};
const sharp = (await import(find("sharp"))).default;
const { chromium } = (await import(find("@playwright/test"))).default;
const createVerovioModule = (await import(find("verovio/wasm"))).default;
const { VerovioToolkit } = await import(find("verovio/esm"));

// Who sings where in each line of music, as the editor records it (server/shared/sung.ts).
const { sungLines } = await import(
  pathToFileURL(join(here, "../../../../server/shared/sung.ts")).href
);
const TEXT_WIDTH = 602; // the text width of an A4 page (server/shared/page.ts)
const PICTURES = {
  elephant: "baby-elephant",
  indigo: "girl",
  bunny: "bellinon-unicorn",
  lamb: "lamb",
  veggies: "vegetables",
  tree: "cherry",
  chefs: "chef",
  lion: "jozefm84-lion",
  farm: "landscape",
  unicorn: "limoncito",
  hiker: "hiking",
  windmills: "windmill",
  car: "bmw",
  grandma: "woman",
};

// --- music ---
const music = join(here, "../music");
execFileSync("python", [join(here, "songs.py"), music], { stdio: "inherit" });
const toolkit = new VerovioToolkit(await createVerovioModule());
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
const songs = [];
for (const file of readdirSync(music)
  .filter((f) => f.endsWith(".musicxml"))
  .sort()) {
  const xml = readFileSync(join(music, file), "utf8");
  toolkit.loadData(xml);
  writeFileSync(
    join(music, file.replace(".musicxml", ".mid")),
    Buffer.from(toolkit.renderToMIDI(), "base64"),
  );
  // Voice only, as in an actor's script; the same settings as server/app/workers/score-worker.ts.
  toolkit.setOptions({
    pageWidth: 1560,
    scale: 40,
    pageHeight: 100,
    adjustPageHeight: true,
    header: "none",
    footer: "none",
    pageMarginTop: 10,
    pageMarginBottom: 10,
    pageMarginLeft: 40,
    pageMarginRight: 10,
    stemWidth: 0.3,
  });
  toolkit.loadData(
    xml
      .replace(/<score-part id="P2">.*?<\/score-part>/s, "")
      .replace("<part-name>Voice<", "<part-name><")
      .replace(/<part id="P2">.*?<\/part>/s, ""),
  );
  const svgs = Array.from({ length: toolkit.getPageCount() }, (_, i) =>
    toolkit.renderToSVG(i + 1),
  );
  const sung = sungLines(svgs);
  const pngs = await page.evaluate(
    (list) =>
      Promise.all(
        list.map(async (svg) => {
          const image = new Image();
          image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
          await image.decode();
          const canvas = Object.assign(document.createElement("canvas"), {
            width: image.width * 2,
            height: image.height * 2,
          });
          const context = canvas.getContext("2d");
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL("image/png");
        }),
      ),
    svgs,
  );
  songs.push(
    pngs.map(
      (src, i) =>
        `<img src="${src}"${sung[i].length ? ` data-sung='${JSON.stringify(sung[i]).replace(/&/g, "&amp;").replace(/'/g, "&#39;")}'` : ""}>`,
    ),
  );
}
await browser.close();

// --- script ---
const files = readdirSync(pictures);
/** A picture `width` wide, centered on white in a strip as wide as `room`: the editor has no picture alignment. */
async function picture(name, width, room) {
  const file = files.find((f) => f.includes(PICTURES[name]));
  if (!file) throw new Error(`no picture for ${name}`);
  const png = await sharp(join(pictures, file))
    .flatten({ background: "#fff" })
    .resize({
      width,
      height: room < TEXT_WIDTH ? width : undefined,
      fit: "contain",
      background: "#fff",
    })
    .extend({
      left: Math.floor((room - width) / 2),
      right: Math.ceil((room - width) / 2),
      background: "#fff",
    })
    .png({ palette: true, quality: 90 })
    .toBuffer();
  return `<img src="data:image/png;base64,${png.toString("base64")}">`;
}
const inline = (s) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>");
const TIGHT = "line-height: 1.15"; // the editor's closest line spacing
const styled = (style, text) =>
  `<p data-style="${style}" style="${TIGHT}">${text}</p>`;
const BREAK = "<div data-page-break></div>";

const pieces = [];
let html;
const lines = readFileSync(join(here, "script.txt"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean);
for (const line of lines) {
  const rest = line.slice(1).trim();
  let m;
  if (line.startsWith("%piece ")) {
    pieces.push({ name: line.slice(7), html: (html = []) });
  } else if (line === "---") {
    html.push(BREAK);
  } else if (line.startsWith("|||")) {
    const cells = line.slice(3).split(";");
    const columns = [];
    for (let i = 0; i < cells.length; i += 2) {
      const [name, width] = cells[i].split(" ");
      columns.push(
        `<div data-column>${await picture(name, +width, 180)}<p style="text-align: center"><strong>${cells[i + 1]}</strong></p></div>`,
      );
    }
    html.push(`<div data-columns>${columns.join("")}</div>`);
  } else if (line.startsWith("!")) {
    const [name, width] = rest.split(" ");
    html.push(await picture(name, +width, TEXT_WIDTH));
  } else if (line.startsWith("$song")) html.push(...songs[+line.slice(5) - 1]);
  else if (line.startsWith("#")) html.push(styled("scene", inline(rest)));
  else if (line.startsWith("@")) html.push(styled("song", `(${inline(rest)})`));
  else if (line.startsWith("~")) html.push(styled("lyric", inline(rest)));
  else if (line.startsWith("["))
    html.push(styled("direction", `(${inline(line.slice(1, -1))})`));
  else if ((m = /^([HTSCDP]) (.*)$/.exec(line))) {
    const text = inline(m[2]);
    html.push(
      {
        H: `<h2 style="text-align: center">${text}</h2>`,
        T: `<p data-style="title" style="text-align: center">${text}</p>`,
        S: `<p data-style="subtitle" style="text-align: center">${text}</p>`,
        C: `<p style="text-align: center">${text}</p>`,
        D: `<p style="text-align: center"><em>${text}</em></p>`,
        P: `<p style="${TIGHT}">${text}</p>`,
      }[m[1]],
    );
  } else if ((m = /^([A-Z][A-Z ,]*):\s*(\([^)]*\))?\s*(.*)$/.exec(line))) {
    html.push(styled("character", m[1]));
    const how = m[2] ? `<em>${inline(m[2])}</em>` : "";
    if (how || m[3])
      html.push(
        styled("dialogue", [how, inline(m[3])].filter(Boolean).join("<br>")),
      );
  } else throw new Error(`can't read this line: ${line}`);
}

const title = "Everybody Wants to Be a Unicorn";
writeFileSync(
  join(here, "../../../../server/samples/unicorn-musical.html"),
  `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${title}: paste into RUDRM</title>
<style>
body { font: 16px/1.6 sans-serif; margin: 0; background: #eee; color: #111; }
header, section > div { box-sizing: border-box; width: 794px; max-width: 100%; margin: 1.5rem auto; background: #fff; padding: 2rem 96px; }
header { padding: 1.5rem 2rem; }
section > h1 { width: 794px; margin: 2rem auto 0; font-size: 1.1rem; }
button { font: inherit; padding: 0.3rem 0.9rem; cursor: pointer; }
img { display: block; max-width: 100%; margin: 0 0 0.8em; }
[data-page-break] { border-top: 2px dashed #bbb; }
[data-columns] { display: flex; gap: 1.5em; } [data-column] { flex: 1; min-width: 0; }
[data-style=title] { font-size: 2.2em; line-height: 1.25; } [data-style=subtitle] { font-size: 1.25em; }
[data-style=scene] { font-size: 1.4em; font-weight: 700; } [data-style=song] { font-size: 1.15em; font-weight: 700; text-align: center; }
[data-style=character] { margin: 0 0 0 8em; font-weight: 700; } [data-style=dialogue] { margin-top: 0; margin-left: 3em; }
[data-style=lyric] { margin: 0 0 0 4em; } [data-style=direction] { margin-left: 6em; font-style: italic; }
</style>
<header>
<h1>${title}</h1>
<p><button data-copy="all">Copy the whole script</button> <span role="status"></span></p>
<ol>
<li>In RUDRM, open <b>Protect something new</b> and click in the empty document.</li>
<li>Press <b>Copy the whole script</b> here, then Ctrl+V there. Or copy and paste the pieces below, in order, each at the end of the document.</li>
<li>The header and footer can't be pasted. On the <b>Layout</b> tab, a good footer is: <i>${title} • Actor's Script</i></li>
</ol>
<p>The music is already in the script as pictures. To choose other bars, or add the piano, use <b>Insert, Music</b> with a <code>.musicxml</code> file from the <code>music</code> folder. The <code>.mid</code> files there play the songs.</p>
</header>
${pieces.map((p, i) => `<section><h1>${i + 1}. ${p.name} <button data-copy="${i}">Copy</button></h1><div>${p.html.join("\n")}</div></section>`).join("\n")}
<script>
const parts = [...document.querySelectorAll("section > div")];
document.addEventListener("click", (e) => {
  const which = e.target.dataset?.copy;
  if (which === undefined) return;
  const chosen = which === "all" ? parts : [parts[which]];
  // Set by hand: a normal copy would add this page's own fonts and colors.
  document.addEventListener("copy", (c) => {
    c.preventDefault();
    // data-pm-slice: whole blocks, or the editor joins the first one to the line the cursor is on.
    c.clipboardData.setData("text/html", '<div data-pm-slice="0 0 []">' + chosen.map((p) => p.innerHTML).join("") + "</div>");
    c.clipboardData.setData("text/plain", chosen.map((p) => p.innerText).join("\\n"));
  }, { once: true });
  const ok = document.execCommand("copy");
  document.querySelector("[role=status]").textContent = ok ? "Copied." : "The browser refused to copy.";
  if (which !== "all") e.target.textContent = ok ? "Copied" : "Not copied";
});
</script></html>
`,
);
console.log(
  pieces.map((p) => p.name).join(", "),
  "| music lines:",
  songs.map((s) => s.length).join(", "),
);
