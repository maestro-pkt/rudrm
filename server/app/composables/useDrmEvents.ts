/**
 * @module composables/useDrmEvents
 * One /api/events subscription for the pages. The layout opens it for a
 * signed-in person, on the viewer page too, which adds a stream of its own for
 * revocations (subscribeToRevocations() in pages/viewer/[id].vue). Pages watch these counters to
 * reload when something they show changed:
 *   requests - a new extension request on one of my items (Requests badge)
 *   decided  - an owner answered one of my extension requests (inbox)
 *   printRequests - a print was asked of me, or one I asked for was answered
 *   opened - someone opened one of my items for the first time (the item page)
 *   devices - the machines waiting for an admin changed (Admin -> Devices)
 * An answered print request also shows a toast.
 */
/** The shared event counters pages watch (extension + print requests/decisions). */
export type DrmEventCounters = {
  requests: number;
  decided: number;
  printRequests: number;
  inbox: number;
  opened: number;
  devices: number;
};

/**
 * The shared counters state (one per page load).
 * Called by: connectDrmEvents(), pages/inbox.vue and pages/requests.vue.
 * @returns the shared counters
 */
export function useDrmEvents() {
  return useState<DrmEventCounters>("rudrm-events", () => ({
    requests: 0,
    decided: 0,
    printRequests: 0,
    inbox: 0,
    opened: 0,
    devices: 0,
  }));
}

/**
 * Pending extension requests on the caller's items, for the nav badge.
 * Called by: refreshPendingRequests() and layouts/default.vue.
 * @returns the shared count state.
 */
export function usePendingRequests() {
  return useState<number>("pq-pending-requests", () => 0);
}

/**
 * Refetches the pending-requests badge count (async). Failures (signed out,
 * server away) leave the badge as-is rather than erroring the page.
 * Called by: connectDrmEvents(), layouts/default.vue on sign-in, and pages/requests.vue after it
 * loads.
 */
export async function refreshPendingRequests() {
  const pending = usePendingRequests();
  try {
    pending.value = (
      await api<{ pending: number }>("/api/extension-requests/pending-count")
    ).pending;
  } catch {
    // Not signed in, or the server is away: no badge.
  }
}

/** Machines waiting for approval: the badges on Admin and its Devices tab. Stays 0 for non-admins. */
export function usePendingDevices() {
  return useState<number>("pq-pending-devices", () => 0);
}

/**
 * Refetch that count, as refreshUnopened does. Admins only: the route refuses everyone else.
 * Called by: connectDrmEvents() and layouts/default.vue.
 */
export async function refreshPendingDevices() {
  const waiting = usePendingDevices();
  try {
    waiting.value = (
      await api<{ pending: number }>(
        "/api/admin/device-enrollments/pending-count",
      )
    ).pending;
  } catch {
    /* keep the last count */
  }
}

/** A draft's update or caret, or that it is gone (server utils/events DraftEvent). */
export type DraftPush = {
  draftId: string;
  client?: number;
  update?: string;
  awareness?: string;
  reload?: true;
  comments?: true;
  gone?: true;
};
/** Who is following a draft (utils/draft-sync); "reconnected" means pushes may have been missed. */
export const draftListeners = new Set<(e: DraftPush | "reconnected") => void>();

/** The open stream: at module level, so moving between pages never opens a second one. */
let source: EventSource | null = null;

/** How many items shared with me I haven't opened: the badge on "Shared with me". */
export function useUnopened() {
  return useState<number>("pq-unopened", () => 0);
}

/**
 * Refetch that count. A failure keeps the old number: the badge is only a hint.
 * Called by: connectDrmEvents() and layouts/default.vue.
 */
export async function refreshUnopened() {
  const unopened = useUnopened();
  try {
    unopened.value = (
      await api<{ count: number }>("/api/content/unopened-count")
    ).count;
  } catch {
    /* keep the last count */
  }
}

/** How many drafts I was invited to and haven't opened: the badge on "My content". */
export function useDraftInvites() {
  return useState<number>("pq-draft-invites", () => 0);
}

/** Refetch that count, as refreshUnopened does. Called by: connectDrmEvents(), the layout and useDraft. */
export async function refreshDraftInvites() {
  const invites = useDraftInvites();
  try {
    invites.value = (
      await api<{ count: number }>("/api/drafts/unopened-count")
    ).count;
  } catch {
    /* keep the last count */
  }
}

/**
 * Open the stream once per page load. Browser only.
 * Called by: layouts/default.vue, once the session says someone is signed in.
 * @param toast - PrimeVue toast service for decision notifications.
 */
export function connectDrmEvents(toast: ReturnType<typeof useToast>) {
  if (!import.meta.client || source) return;
  const counters = useDrmEvents();
  source = new EventSource("/api/events");
  source.addEventListener("draft", (e) => {
    const push = JSON.parse((e as MessageEvent).data) as DraftPush;
    for (const listen of draftListeners) listen(push);
    if (push.gone) void refreshDraftInvites(); // removed from one they hadn't opened
  });
  source.addEventListener("draft-invite", () => {
    void refreshDraftInvites();
    toast.add({
      severity: "info",
      summary: "You were invited to co-write",
      detail: "It is under Drafts on My content.",
      life: 8000,
    });
  });
  source.addEventListener("ready", () => {
    for (const listen of draftListeners) listen("reconnected");
  });
  source.addEventListener("extension-request", () => {
    counters.value.requests++;
    refreshPendingRequests();
  });
  source.addEventListener("new-content", () => {
    counters.value.inbox++;
    void refreshUnopened();
    toast.add({
      severity: "info",
      summary: "New item shared with you",
      detail: "It is listed under Shared with me.",
      life: 8000,
    });
  });
  source.addEventListener("content-updated", () => {
    counters.value.inbox++;
    void refreshUnopened();
    toast.add({
      severity: "info",
      summary: "An item shared with you was updated",
      detail: "Open it again to see the new version.",
      life: 8000,
    });
  });
  source.addEventListener("first-opened", () => {
    counters.value.opened++;
    toast.add({
      severity: "info",
      summary: "Someone opened your item",
      detail: "See Who has read it on the item's page.",
      life: 6000,
    });
  });
  source.addEventListener("device-queue", () => {
    counters.value.devices++;
    void refreshPendingDevices();
  });
  source.addEventListener("extension-decided", () => {
    counters.value.decided++;
  });
  // Print requests (utils/print-requests.ts): the creator is asked, the requester told.
  source.addEventListener("print-request", () => {
    counters.value.printRequests++;
    refreshPendingRequests();
  });
  source.addEventListener("print-decided", (e) => {
    const d = JSON.parse((e as MessageEvent).data);
    const what = d.clean ? "Print without visible watermark" : "Print";
    toast.add({
      severity: d.status === "approved" ? "success" : "warn",
      summary: `${what} ${d.status === "approved" ? "approved" : "declined"}`,
      detail:
        d.status === "approved" ? "Open the item and press Print." : undefined,
      life: 8000,
    });
    counters.value.printRequests++;
  });
}
