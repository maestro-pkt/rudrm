// In-memory pub/sub backing /api/events (plan.md §3: "an SSE channel
// /api/events pushes a revoke so clients wipe right away"). Scoped to a
// single Node process - this is a dev/single-instance skeleton, not a
// multi-instance-safe design. A real deployment with >1 server process
// needs a shared broker (Redis pub/sub or similar) instead; don't assume
// this scales past one process.
export interface RevokeEvent {
  type: "revoke";
  licenseId: string;
  contentId: string;
}

// Extension requests (utils/extensions.ts): the creator hears about a new
// request, the requester about the decision. Pages refresh their lists on
// these; the viewer listens only for "revoke".
export interface ExtensionRequestEvent {
  type: "extension-request";
  requestId: string;
  contentId: string;
}
export interface ExtensionDecidedEvent {
  type: "extension-decided";
  requestId: string;
  contentId: string;
  status: "approved" | "declined" | "ended";
}
// Print requests (utils/print-requests.ts): same pair, to the creator and then the requester.
export interface PrintRequestEvent {
  type: "print-request";
  requestId: string;
  contentId: string;
}
export interface PrintDecidedEvent {
  type: "print-decided";
  requestId: string;
  contentId: string;
  status: "approved" | "declined";
  clean: boolean;
}
export type DrmEvent = RevokeEvent | ExtensionRequestEvent | ExtensionDecidedEvent | PrintRequestEvent | PrintDecidedEvent;

type Listener = (event: DrmEvent) => void;

const subscribers = new Map<string, Set<Listener>>();

// Bounded SSE connections per user (T-32): one viewer + layout tabs need a
// handful; an unbounded count is a memory/DoS vector. 0 = unlimited.
export const SSE_MAX_PER_USER = Number(process.env.SSE_MAX_PER_USER ?? 5);

export function connectionCount(userId: string): number {
  return subscribers.get(userId)?.size ?? 0;
}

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

export function publish(userId: string, event: DrmEvent): void {
  const set = subscribers.get(userId);
  if (!set) return;
  for (const listener of set) listener(event);
}
