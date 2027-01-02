/**
 * @module composables/useDrmEvents
 * One /api/events stream per tab, shared by everything that listens (onDrmEvent()): the layout for
 * a signed-in person, and the viewer page for revocations. The server allows each person only a few
 * (SSE_MAX_PER_USER), so a refused stream is tried again. Pages watch these counters to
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

type Listener = (e: Event) => void;
/** The open stream: at module level, so moving between pages never opens a second one. */
let source: EventSource | null = null;
/** What is listened for, by event name: attached again to each new stream. */
const listeners = new Map<string, Set<Listener>>();
/** The first wait before a refused stream is tried again; it doubles up to the second. */
const RETRY_MS = 1000;
const RETRY_MAX_MS = 30_000;
let wait = RETRY_MS;
let retry: ReturnType<typeof setTimeout> | undefined;
let connected = false;

/** Calls each listener for `type`. One function per type, so a stream has it only once. */
const dispatchers = new Map<string, Listener>();
function dispatcher(type: string): Listener {
  let f = dispatchers.get(type);
  if (!f) {
    f = (e) => listeners.get(type)?.forEach((listen) => listen(e));
    dispatchers.set(type, f);
  }
  return f;
}

/** Opens the stream, unless it is open or waiting to be tried again. */
function openStream() {
  if (source || retry) return;
  const opened = new EventSource("/api/events");
  source = opened;
  opened.addEventListener("open", () => (wait = RETRY_MS));
  opened.addEventListener("error", () => {
    // A dropped connection is retried by the browser itself. A refusal (429, 401) closes the
    // stream for good (readyState 2), and that is ours to retry.
    if (source !== opened || opened.readyState !== 2) return;
    source = null;
    retry = setTimeout(() => {
      retry = undefined;
      openStream();
    }, wait);
    wait = Math.min(wait * 2, RETRY_MAX_MS);
  });
  for (const type of listeners.keys())
    opened.addEventListener(type, dispatcher(type));
}

/**
 * Listen on the tab's stream, opening it if need be. Browser only.
 * Called by: connectDrmEvents() and subscribeToRevocations() in pages/viewer/[id].vue.
 * @returns stops listening; the stream closes when nothing listens.
 */
export function onDrmEvent(type: string, listen: Listener): () => void {
  let set = listeners.get(type);
  if (!set) {
    set = new Set();
    listeners.set(type, set);
    source?.addEventListener(type, dispatcher(type));
  }
  set.add(listen);
  openStream();
  return () => {
    set.delete(listen);
    if ([...listeners.values()].some((s) => s.size)) return;
    clearTimeout(retry);
    retry = undefined;
    wait = RETRY_MS;
    source?.close();
    source = null;
    listeners.clear();
  };
}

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
 * Listen for what the pages show, once per page load. Browser only.
 * Called by: layouts/default.vue, once the session says someone is signed in.
 * @param toast - PrimeVue toast service for decision notifications.
 */
export function connectDrmEvents(toast: ReturnType<typeof useToast>) {
  if (!import.meta.client || connected) return;
  connected = true;
  const counters = useDrmEvents();
  onDrmEvent("draft", (e) => {
    const push = JSON.parse((e as MessageEvent).data) as DraftPush;
    for (const listen of draftListeners) listen(push);
    if (push.gone) void refreshDraftInvites(); // removed from one they hadn't opened
  });
  onDrmEvent("draft-invite", () => {
    void refreshDraftInvites();
    toast.add({
      severity: "info",
      summary: "You were invited to co-write",
      detail: "It is under Drafts on My content.",
      life: 8000,
    });
  });
  onDrmEvent("ready", () => {
    for (const listen of draftListeners) listen("reconnected");
  });
  onDrmEvent("extension-request", () => {
    counters.value.requests++;
    refreshPendingRequests();
  });
  onDrmEvent("new-content", () => {
    counters.value.inbox++;
    void refreshUnopened();
    toast.add({
      severity: "info",
      summary: "New item shared with you",
      detail: "It is listed under Shared with me.",
      life: 8000,
    });
  });
  onDrmEvent("content-updated", () => {
    counters.value.inbox++;
    void refreshUnopened();
    toast.add({
      severity: "info",
      summary: "An item shared with you was updated",
      detail: "Open it again to see the new version.",
      life: 8000,
    });
  });
  onDrmEvent("first-opened", () => {
    counters.value.opened++;
    toast.add({
      severity: "info",
      summary: "Someone opened your item",
      detail: "See Who has read it on the item's page.",
      life: 6000,
    });
  });
  onDrmEvent("device-queue", () => {
    counters.value.devices++;
    void refreshPendingDevices();
  });
  onDrmEvent("extension-decided", () => {
    counters.value.decided++;
  });
  // Print requests (utils/print-requests.ts): the creator is asked, the requester told.
  onDrmEvent("print-request", () => {
    counters.value.printRequests++;
    refreshPendingRequests();
  });
  onDrmEvent("print-decided", (e) => {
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
