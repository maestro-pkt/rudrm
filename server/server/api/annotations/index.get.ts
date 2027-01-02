import { defineEventHandler, getQuery, setResponseHeader } from "h3";
import { findLayer, readLayer } from "../../utils/annotations";
import { requireUser } from "../../utils/auth";
import { assertUuid } from "../../utils/ids";
import { requireLiveLease } from "../../utils/live-lease";

/**
 * @module api/annotations/index.get
 * GET /api/annotations?leaseId=... - the caller's own annotations on the
 * lease's item, as one CIPHERTEXT blob under the layer key that came with the
 * lease (utils/lease-core.ts). There is no way to ask for anyone else's.
 * `layerId` is null when there are none. 401/403/404 as for a segment.
 *
 * Called by: loadAnnotations() in app/pages/viewer/[id].vue.
 * @returns `{ layerId, blob }`, blob in base64.
 */
export default defineEventHandler(async (event) => {
  const caller = requireUser(event);
  const { license, segmentIds } = await requireLiveLease(
    caller,
    assertUuid(getQuery(event).leaseId, "leaseId"),
  );
  setResponseHeader(event, "Cache-Control", "no-store");
  const layer = await findLayer(license.contentId, caller.userId);
  if (!layer) return { layerId: null, blob: null };
  return {
    layerId: layer.id,
    blob: (await readLayer(layer, segmentIds)).toString("base64"),
  };
});
