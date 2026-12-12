// GET /api/events - plan.md §3: SSE channel that pushes revokes so
// clients wipe right away instead of waiting for their next lease
// renewal. See server/utils/events.ts for the (single-process, in-memory)
// pub/sub backing this.
import { createError, createEventStream, defineEventHandler } from "h3";
import type { MtlsContext } from "../middleware/mtls";
import { subscribe } from "../utils/events";
import { metrics } from "../utils/metrics";

export default defineEventHandler((event) => {
  const mtls = event.context.mtls as MtlsContext | undefined;
  if (!mtls || mtls.ownerType !== "user") {
    throw createError({ statusCode: 401, statusMessage: "a user client certificate is required" });
  }

  const stream = createEventStream(event);

  const m = metrics();
  const unsubscribe = subscribe(mtls.userId, (payload) => {
    m.ssePushes.inc({ type: payload.type });
    stream.push({ event: payload.type, data: JSON.stringify(payload) });
  });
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
