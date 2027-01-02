/**
 * @module mcp/files
 * Reading the file a submit_document call names. An assistant can be talked into naming any file,
 * so only files of a known kind inside the one folder the person chose are read.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

const KINDS = {
  ".txt": "text",
  ".md": "text",
  ".html": "document",
  ".htm": "document",
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
};
/** The server takes 48 MB of request, and base64 adds a third. */
const MAX_BYTES = 30 * 1024 * 1024;

/**
 * The content fields of a create request for `path`.
 * @param path - absolute, or relative to `folder`.
 * @param folder - RUDRM_SUBMIT_DIR; without it no file is read.
 * @throws outside the folder (also through a link), another kind of file, or too large.
 */
export function fromFile(path, folder) {
  if (!folder)
    throw new Error(
      "set RUDRM_SUBMIT_DIR to the folder files may be sent from",
    );
  const root = realpathSync(folder);
  const file = realpathSync(resolve(root, path));
  const inside = relative(root, file);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`only files inside ${root} can be sent`);
  }
  const contentType = KINDS[extname(file).toLowerCase()];
  if (!contentType)
    throw new Error(`can send only ${Object.keys(KINDS).join(", ")} files`);
  if (statSync(file).size > MAX_BYTES)
    throw new Error("the file is larger than 30 MB");
  const bytes = readFileSync(file);
  const body =
    contentType === "image"
      ? { imageBase64: bytes.toString("base64") }
      : contentType === "document"
        ? { html: bytes.toString("utf8") }
        : { text: bytes.toString("utf8") };
  return { contentType, name: basename(file), ...body };
}
