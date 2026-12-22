/**
 * @module composables/useDrmEvents
 * One /api/events subscription for the console pages (the layout opens it;
 * the viewer has its own, with layout: false). Pages watch these counters to
 * reload when something they show changed:
 *   requests - a new extension request on one of my items (Requests badge)
 *   decided  - an owner answered one of my extension requests (inbox)
 * plus print-request/print-decided counters and toasts.
 * One /api/events subscription for the console pages (the layout opens it;
 */
/** The shared event counters pages watch (extension + print requests/decisions). */
export type DrmEventCounters = { requests: number; decided: number; printRequests: number };

/** The shared counters state (one per page load). */
export function useDrmEvents() {
  return useState<DrmEventCounters>("rudrm-events", () => ({ requests: 0, decided: 0, printRequests: 0 }));
}

/**
 * Pending extension requests on the caller's items, for the nav badge.
 * @returns the shared count state.
 */
export function usePendingRequests() {
  return useState<number>("pq-pending-requests", () => 0);
}

/**
 * Refetches the pending-requests badge count (async). Failures (signed out,
 * server away) leave the badge as-is rather than erroring the page.
 */
export async function refreshPendingRequests() {
  const pending = usePendingRequests();
  try {
    pending.value = (await api<{ pending: number }>("/api/extension-requests/pending-count")).pending;
  } catch {
    // Not signed in, or the server is away: no badge.
  }
}

let source: EventSource | null = null;

/**
 * Open the stream once per page load. Browser only.
 * @param toast - PrimeVue toast service for decision notifications.
 */
export function connectDrmEvents(toast: ReturnType<typeof useToast>) {
  if (!import.meta.client || source) return;
  const counters = useDrmEvents();
  source = new EventSource("/api/events");
  source.addEventListener("extension-request", () => {
    counters.value.requests++;
    refreshPendingRequests();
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
    const what = d.clean ? "Print without watermark" : "Print";
    toast.add({
      severity: d.status === "approved" ? "success" : "warn",
      summary: `${what} ${d.status === "approved" ? "approved" : "declined"}`,
      detail: d.status === "approved" ? "Open the item and press Print." : undefined,
      life: 8000,
    });
    counters.value.printRequests++;
  });
}
