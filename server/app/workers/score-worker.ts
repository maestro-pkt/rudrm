/**
 * @module workers/score-worker
 * Engraves a score with Verovio (WebAssembly, about 8 MB, so it loads only when music is
 * imported), one SVG per line of music. Used by utils/score.ts.
 */
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";

let toolkit: Promise<VerovioToolkit> | undefined;

self.onmessage = async ({
  data,
}: MessageEvent<{ id: number; xml: string; range?: string }>) => {
  try {
    toolkit ??= createVerovioModule().then((m) => new VerovioToolkit(m));
    const tk = await toolkit;
    tk.setOptions({
      // 624 px wide at this scale, the text width of a letter page; the page is as short as it
      // can be, so that each holds one line of music and pages of the document can break between them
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
      stemWidth: 0.3, // the default all but vanishes when the picture is shown smaller
    });
    if (!tk.loadData(data.xml))
      throw new Error("this file isn't a score that can be read");
    if (data.range) {
      tk.select({ measureRange: data.range });
      tk.redoLayout({});
    }
    const svgs = Array.from({ length: tk.getPageCount() }, (_, i) =>
      tk.renderToSVG(i + 1),
    );
    self.postMessage({ id: data.id, svgs });
  } catch (e) {
    self.postMessage({ id: data.id, error: (e as Error).message });
  }
};
