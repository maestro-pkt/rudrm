/**
 * @module db/rewrap-keys
 * npm run kms:rewrap - moves every segment's DEK to the current KMS_PROVIDER
 * (utils/kms.ts), for example from the file KEK to the KMIP server after
 * switching. Each DEK is unwrapped with whatever wrapped it and wrapped again
 * by the current provider; the ciphertext in the object store doesn't change.
 * Rows already on the current provider are skipped (pass --all to redo them,
 * e.g. after rotating KMIP_KEK_ID), --content <id> to move one item only.
 * Safe to rerun; each row commits on its own. (Top-level script, no exports.)
 * Run it where the server runs (`docker compose exec -T nuxt-mtls npm run
 * kms:rewrap`), with the same KMS_* and KMIP_* settings.
 */
import { eq } from "drizzle-orm";
import { db } from "./index.ts";
import { segments } from "./schema.ts";
import { kmsProvider, unwrapKey, wrapKey, wrappedWith } from "../utils/kms.ts";

const args = process.argv.slice(2);
const all = args.includes("--all");
const only = args.includes("--content") ? args[args.indexOf("--content") + 1] : undefined;
if (args.includes("--content") && !/^[0-9a-f-]{36}$/i.test(only ?? "")) throw new Error("--content needs a content id");
const target = kmsProvider();
const query = db.select({ id: segments.id, wrappedDek: segments.wrappedDek }).from(segments);
const rows = only ? await query.where(eq(segments.contentId, only)) : await query;
let moved = 0;
let skipped = 0;
for (const row of rows) {
  if (!all && wrappedWith(row.wrappedDek) === target) {
    skipped++;
    continue;
  }
  const dek = await unwrapKey(row.wrappedDek);
  const rewrapped = await wrapKey(dek);
  dek.fill(0);
  await db.update(segments).set({ wrappedDek: rewrapped }).where(eq(segments.id, row.id));
  moved++;
}
console.log(`kms:rewrap: ${moved} DEK(s) now wrapped by ${target}, ${skipped} already were`);
process.exit(0);
