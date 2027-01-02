/**
 * @module utils/events
 * Pub/sub backing /api/events (plan.md §3: "an SSE channel /api/events pushes a
 * revoke so clients wipe right away"). publish() writes a row and sends its id through
 * Postgres NOTIFY, and every server process LISTENs, so a push reaches a stream held by any of them
 * (T-12). A push sent while a process's listener is reconnecting is lost there;
 * the next lease renewal still catches a revocation. The per-user stream cap is
 * counted per process.
 */
import { eq, lt, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import { drmEvents } from "../db/schema.ts";
import { openText, sealText } from "./drafts.ts";
/** SSE push: a license was revoked; open viewers/agents must wipe keys and blank now. */
export interface ContentUpdatedEvent {
  type: "content-updated";
  contentId: string;
}
export interface RevokeEvent {
  type: "revoke";
  licenseId: string;
  contentId: string;
}

// Extension requests (utils/extensions.ts): the creator hears about a new
// request, the requester about the decision. Pages refresh their lists on
// these; the viewer listens only for "revoke".
/** SSE push to a creator: someone requested an extension on their item. */
export interface ExtensionRequestEvent {
  type: "extension-request";
  requestId: string;
  contentId: string;
}
/** SSE push to a requester: the creator approved/declined/ended their extension request. */
export interface ExtensionDecidedEvent {
  type: "extension-decided";
  requestId: string;
  contentId: string;
  status: "approved" | "declined" | "ended";
}
// Print requests (utils/print-requests.ts): same pair, to the creator and then the requester.
/** SSE push to a creator: someone asked to print (possibly clean) their item. */
export interface PrintRequestEvent {
  type: "print-request";
  requestId: string;
  contentId: string;
}
/** SSE push to a requester: the creator approved or declined their print request. */
export interface PrintDecidedEvent {
  type: "print-decided";
  requestId: string;
  contentId: string;
  status: "approved" | "declined";
  clean: boolean;
}
/** SSE push to a recipient: an item was just addressed or shared to them. */
export interface NewContentEvent {
  type: "new-content";
  contentId: string;
}

/** SSE push to everyone on a draft (api/drafts): a Yjs update and/or a caret, or it is gone for them. */
export interface DraftEvent {
  type: "draft";
  draftId: string;
  client?: number;
  update?: string;
  awareness?: string;
  /** The update was too large to send: read the draft again. */
  reload?: true;
  /** The comments changed: read them again. */
  comments?: true;
  gone?: true;
  /** The draft's wrapped key, to seal `update` and `awareness` while they are in Postgres. Never delivered. */
  wrappedDek?: string;
}
/** Pushed to someone invited to co-write a draft, for the badge on My content. */
export interface DraftInviteEvent {
  type: "draft-invite";
  draftId: string;
}
/** SSE push to every admin: the machines waiting for approval changed (utils/enrollment.ts). */
export interface DeviceQueueEvent {
  type: "device-queue";
}
/** SSE push to a creator: someone opened their item for the first time (utils/readers.ts). */
export interface FirstOpenedEvent {
  type: "first-opened";
  contentId: string;
}
/** Every event api/events.get.ts can push to a user. */
export type DrmEvent =
  | DeviceQueueEvent
  | ContentUpdatedEvent
  | FirstOpenedEvent
  | DraftInviteEvent
  | DraftEvent
  | NewContentEvent
  | RevokeEvent
  | ExtensionRequestEvent
  | ExtensionDecidedEvent
  | PrintRequestEvent
  | PrintDecidedEvent;

/** A subscriber callback for one user's events. */
type Listener = (event: DrmEvent) => void;

/** Open listeners by user id; a user with none has no entry. */
const subscribers = new Map<string, Set<Listener>>();

/**
 * Maximum simultaneous SSE connections per user (0 = unlimited). One viewer plus layout tabs need a
 * handful; without a bound the count is a memory/DoS vector (T-32).
 */
export const SSE_MAX_PER_USER = Number(process.env.SSE_MAX_PER_USER ?? 5);

/**
 * How many SSE connections `userId` currently holds.
 * Called by: subscribe().
 * @param userId - the user to count.
 */
export function connectionCount(userId: string): number {
  return subscribers.get(userId)?.size ?? 0;
}

/**
 * Subscribes `listener` to `userId`'s events.
 * Called by: api/events.get.ts, for each open stream.
 * @param userId - whose events to receive.
 * @param listener - called with each published event.
 * @returns an unsubscribe function, or null when the per-user cap is reached (caller answers 429).
 */
export function subscribe(
  userId: string,
  listener: Listener,
): (() => void) | null {
  if (SSE_MAX_PER_USER > 0 && connectionCount(userId) >= SSE_MAX_PER_USER)
    return null;
  let set = subscribers.get(userId);
  if (!set) {
    set = new Set();
    subscribers.set(userId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) subscribers.delete(userId);
  };
}

/** The Postgres notification channel. */
const CHANNEL = "drm_events";
/** A draft update this long (base64) isn't copied to every stream: they read the draft again. */
const LARGE_UPDATE = 256 * 1024;
/** How long a push's row is kept, for a listener to read it. */
const KEEP_MS = 60_000;

/** A push as its row holds it: draft content only ever inside `sealed`. */
interface Notice {
  userId: string;
  event: DrmEvent;
  sealed?: string;
  wrappedDek?: string;
}

/** A short name for a failure. A database error's message carries the query's parameters: don't log it. */
const why = (e: any): string =>
  e?.cause?.code ?? e?.code ?? e?.name ?? "unknown";

/**
 * Reads the row a notification names, opens what is sealed and hands the event to this process's
 * subscribers. An id with no row is ignored: it didn't come from a server.
 * Called by: the listener in listen().
 */
async function deliver(id: string): Promise<void> {
  const [row] = await db.select().from(drmEvents).where(eq(drmEvents.id, id));
  if (!row) return;
  const { userId, event, sealed, wrappedDek } = row.notice as Notice;
  if (!subscribers.has(userId)) return;
  if (sealed)
    Object.assign(
      event,
      JSON.parse(await openText({ wrappedDek: wrappedDek! }, sealed)),
    );
  for (const listener of subscribers.get(userId) ?? []) listener(event);
}

let listening: Promise<void> | undefined;

/**
 * Starts this process's LISTEN connection once, and again after it drops.
 * Called by: api/events.get.ts before it subscribes, so "ready" means pushes arrive.
 */
export function listen(): Promise<void> {
  return (listening ??= (async () => {
    const client = await db.$client.connect();
    client.on("notification", (message) => {
      deliver(message.payload!).catch((e) =>
        console.error("event not delivered:", why(e)),
      );
    });
    client.once("error", (e) => {
      console.error("event listener lost its connection:", why(e));
      client.release(true);
      listening = undefined;
      reconnect();
    });
    await client.query(`LISTEN ${CHANNEL}`);
  })().catch((e) => {
    listening = undefined;
    throw e;
  }));
}

/** Retries listen() every second until it holds. Called by: the listener's error handler. */
function reconnect(): void {
  setTimeout(() => listen().catch(reconnect), 1000);
}

/**
 * What one event's row holds. A draft's update and caret are sealed with the draft's key, as the
 * draft is at rest; without that key, or for a large update, the reader reads the draft again.
 * Called by: send().
 */
async function notice(userId: string, event: DrmEvent): Promise<Notice> {
  if (event.type !== "draft") return { userId, event };
  const { update, awareness, wrappedDek, ...rest } = event;
  if (
    wrappedDek &&
    (update || awareness) &&
    (update?.length ?? 0) <= LARGE_UPDATE
  ) {
    const sealed = await sealText(
      { wrappedDek },
      JSON.stringify({ update, awareness }),
    );
    return { userId, event: rest, sealed, wrappedDek };
  }
  return { userId, event: update ? { ...rest, reload: true } : rest };
}

/** Writes the row and names it on the channel; both take effect at commit. Called by: publish(). */
async function send(userId: string, event: DrmEvent): Promise<void> {
  const row = { notice: await notice(userId, event) };
  await db.transaction(async (tx) => {
    await tx
      .delete(drmEvents)
      .where(lt(drmEvents.createdAt, new Date(Date.now() - KEEP_MS)));
    const [{ id }] = await tx
      .insert(drmEvents)
      .values(row)
      .returning({ id: drmEvents.id });
    await tx.execute(sql`select pg_notify(${CHANNEL}, ${id})`);
  });
}

/**
 * Delivers `event` to every current subscriber of `userId`, in every server process (no-op if
 * none).
 * Called by: revokeLicense() in utils/revoke.ts, and the routes that notify someone.
 * @param userId - the recipient user.
 * @param event - the push payload.
 */
export function publish(userId: string, event: DrmEvent): void {
  send(userId, event).catch((e) => console.error("event not sent:", why(e)));
}
