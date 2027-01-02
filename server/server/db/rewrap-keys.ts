/**
 * @module db/rewrap-keys
 * npm run kms:rewrap - moves every segment's and annotation layer's DEK, and each item's mark key, to the current KMS_PROVIDER
 * (utils/kms.ts), for example from the file KEK to the KMIP server after
 * switching. Each DEK is unwrapped with whatever wrapped it and wrapped again
 * by the current provider; the ciphertext in the object store doesn't change.
 * Rows already on the current provider are skipped (pass --all to redo them,
 * e.g. after rotating KMIP_KEK_ID), --content <id> to move one item only.
 * Safe to rerun; each row commits on its own. (Top-level script, no exports.)
 * Run it where the server runs (`docker compose exec -T nuxt-mtls npm run
 * kms:rewrap`), with the same KMS_* and KMIP_* settings.
 *
 * Called by: an administrator, `npm run kms:rewrap`, and the tests (tests/api/p9-kms.test.ts).
 */
import { eq, isNotNull } from "drizzle-orm";
import { db } from "./index.ts";
import { annotationLayers, content, drafts, segments } from "./schema.ts";
import { kmsProvider, unwrapKey, wrapKey, wrappedWith } from "../utils/kms.ts";

const args = process.argv.slice(2);
const all = args.includes("--all");
const only = args.includes("--content")
  ? args[args.indexOf("--content") + 1]
  : undefined;
if (args.includes("--content") && !/^[0-9a-f-]{36}$/i.test(only ?? ""))
  throw new Error("--content needs a content id");
const target = kmsProvider();
let moved = 0;
let skipped = 0;
// Segments and annotation layers keep their wrapped keys in columns of the same name.
// Drafts belong to no item, so --content leaves them.
for (const table of [
  segments,
  annotationLayers,
  ...(only ? [] : [drafts]),
] as const) {
  const query = db
    .select({ id: table.id, wrappedDek: table.wrappedDek })
    .from(table);
  const rows =
    only && "contentId" in table
      ? await query.where(eq(table.contentId, only))
      : await query;
  for (const row of rows) {
    if (!all && wrappedWith(row.wrappedDek) === target) {
      skipped++;
      continue;
    }
    const dek = await unwrapKey(row.wrappedDek);
    const rewrapped = await wrapKey(dek);
    // Don't leave the plaintext key in memory for the rest of the run.
    dek.fill(0);
    await db
      .update(table)
      .set({ wrappedDek: rewrapped })
      .where(eq(table.id, row.id));
    moved++;
  }
}
// The secrets behind the hidden marks (utils/item-mark-key.ts).
const markKeys = await db
  .select({ id: content.id, key: content.wrappedMarkKey })
  .from(content)
  .where(only ? eq(content.id, only) : isNotNull(content.wrappedMarkKey));
for (const row of markKeys) {
  if (!row.key) continue;
  if (!all && wrappedWith(row.key) === target) {
    skipped++;
    continue;
  }
  const key = await unwrapKey(row.key);
  const rewrapped = await wrapKey(key);
  key.fill(0);
  await db
    .update(content)
    .set({ wrappedMarkKey: rewrapped })
    .where(eq(content.id, row.id));
  moved++;
}
console.log(
  `kms:rewrap: ${moved} DEK(s) now wrapped by ${target}, ${skipped} already were`,
);
// The pool's open connections would otherwise keep the process alive.
process.exit(0);
