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

type Listener = (event: RevokeEvent) => void;

const subscribers = new Map<string, Set<Listener>>();

export function subscribe(userId: string, listener: Listener): () => void {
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

export function publish(userId: string, event: RevokeEvent): void {
  const set = subscribers.get(userId);
  if (!set) return;
  for (const listener of set) listener(event);
}
