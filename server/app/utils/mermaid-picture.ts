/**
 * @module utils/mermaid-picture
 * A diagram is written as a mermaid code block (@docs.plus/extension-mermaid). Protect turns each
 * one into a picture, so that it is encrypted, tiled and watermarked like any other and the viewer
 * needs no renderer. Its renderer (pele) draws plain SVG shapes, which a canvas can take.
 */
import { render } from "pele";

/** The SVG as a PNG data URL, at its own size. Called by: diagramsToPictures(). */
async function toPng(
  svg: string,
  width: number,
  height: number,
): Promise<string> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/**
 * The document with every mermaid block replaced by its picture.
 * @throws if a diagram can't be drawn: its source must not be protected in its place unnoticed.
 * Called by: create() in pages/content/new.vue.
 */
export async function diagramsToPictures(html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const blocks = [...doc.querySelectorAll("pre > code.language-mermaid")];
  if (!blocks.length) return html;
  // Replacing a block would take a suggestion on it along, past the server's refusal (T-51).
  const suggested = "[data-change-id], [data-format-change], [data-tracked]";
  if (
    blocks.some(
      (code) =>
        code.closest(suggested) || code.parentElement!.querySelector(suggested),
    )
  ) {
    throw new Error("accept or reject every suggested change first");
  }
  for (const [i, code] of blocks.entries()) {
    const source = code.textContent ?? "";
    try {
      const { svg, width, height } = render(source);
      const img = doc.createElement("img");
      img.src = await toPng(svg, width, height);
      code.parentElement!.replaceWith(img);
    } catch (e) {
      throw new Error(
        `diagram ${i + 1} can't be drawn: ${(e as Error).message}`,
      );
    }
  }
  return doc.body.innerHTML;
}
