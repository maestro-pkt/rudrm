// GET /api/events - plan.md §3: SSE channel that pushes revokes so
// clients wipe right away instead of waiting for their next lease
// renewal. See server/utils/events.ts for the pub/sub (Postgres
// LISTEN/NOTIFY) backing this.
import { createError, createEventStream, defineEventHandler } from "h3";
import type { MtlsContext } from "../middleware/mtls";
import { listen, subscribe } from "../utils/events";
import { metrics } from "../utils/metrics";

/**
 * @module api/events.get
 * GET /api/events - SSE push channel (utils/events.ts): revoke pushes (so
 * viewers wipe keys at once), extension/print requests and decisions.
 * User cert required (401); per-user connection cap answers 429 before the
 * stream opens. Subscribes before creating the stream so no push is missed.
 *
 * Called by: connectDrmEvents() in app/composables/useDrmEvents.ts (every signed-in page) and
 * subscribeToRevocations() in app/pages/viewer/[id].vue.
 * @returns the open stream: a "ready" event, then one event per push, named by its type.
 */
export default defineEventHandler(async (event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({
      statusCode: 401,
      statusMessage: "a user client certificate is required",
    });
  }

  const m = metrics();
  // Subscribe before creating the stream, so an over-cap request (T-32) is
  // refused with a clean 429 instead of a half-open SSE stream.
  let stream: ReturnType<typeof createEventStream>;
  await listen();
  const unsubscribe = subscribe(mtls.userId, (payload) => {
    m.ssePushes.inc({ type: payload.type });
    stream?.push({ event: payload.type, data: JSON.stringify(payload) });
  });
  if (!unsubscribe) {
    throw createError({
      statusCode: 429,
      statusMessage: "too many event streams; close a tab and retry",
    });
  }
  stream = createEventStream(event);
  m.sseConnections.inc();

  stream.onClosed(async () => {
    m.sseConnections.dec();
    unsubscribe();
    await stream.close();
  });

  // Sent once the subscription exists. Without it no headers reach the client
  // until the first revoke, so a client can't tell it's subscribed - and a
  // revoke right after connecting could be missed (found by the Vitest suite).
  void stream.push({ event: "ready", data: JSON.stringify({ type: "ready" }) });

  return stream.send();
});
