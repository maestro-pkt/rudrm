/**
 * @module utils/events
 * In-memory pub/sub backing /api/events (plan.md §3: "an SSE channel
 * /api/events pushes a revoke so clients wipe right away"). Scoped to a
 * single Node process - this is a dev/single-instance skeleton, not a
 * multi-instance-safe design. A real deployment with >1 server process
 * needs a shared broker (Redis pub/sub or similar) instead; don't assume
 * this scales past one process. Connections per user are capped (T-32).
 */
/** SSE push: a license was revoked; open viewers/agents must wipe keys and blank now. */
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
/** Every event api/events.get.ts can push to a user. */
export type DrmEvent = RevokeEvent | ExtensionRequestEvent | ExtensionDecidedEvent | PrintRequestEvent | PrintDecidedEvent;

/** A subscriber callback for one user's events. */
type Listener = (event: DrmEvent) => void;

const subscribers = new Map<string, Set<Listener>>();

// Bounded SSE connections per user (T-32): one viewer + layout tabs need a
// handful; an unbounded count is a memory/DoS vector. 0 = unlimited.
/** Maximum simultaneous SSE connections per user (0 = unlimited). */
export const SSE_MAX_PER_USER = Number(process.env.SSE_MAX_PER_USER ?? 5);

/**
 * How many SSE connections `userId` currently holds.
 * @param userId - the user to count.
 */
export function connectionCount(userId: string): number {
  return subscribers.get(userId)?.size ?? 0;
}

/**
 * Subscribes `listener` to `userId`'s events.
 * @param userId - whose events to receive.
 * @param listener - called with each published event.
 * @returns an unsubscribe function, or null when the per-user cap is reached (caller answers 429).
 */
export function subscribe(userId: string, listener: Listener): (() => void) | null {
  if (SSE_MAX_PER_USER > 0 && connectionCount(userId) >= SSE_MAX_PER_USER) return null;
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

/**
 * Delivers `event` to every current subscriber of `userId` (no-op if none).
 * @param userId - the recipient user.
 * @param event - the push payload.
 */
export function publish(userId: string, event: DrmEvent): void {
  const set = subscribers.get(userId);
  if (!set) return;
  for (const listener of set) listener(event);
}
