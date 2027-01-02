/**
 * @module composables/useSession
 * Who the browser's client certificate says we are (GET /api/session, a
 * public route). Fetched once per page load, in the browser only: during
 * SSR the server has no client cert of its own to call itself with.
 * Also the pages' JSON fetch helper (api) and date formatter (fmtDate) -
 * pages must fetch from the browser only, never SSR (no cert server-side).
 */
/** GET /api/session's answer: signed-in identity, or why not. */
export type Session =
  | {
      signedIn: true;
      email: string;
      displayName: string;
      isAdmin: boolean;
      canCreate: boolean;
      outdated: boolean;
      samples: boolean;
    }
  | { signedIn: false; reason: string };

/**
 * The shared session state; kicks off the one-time browser fetch on first use.
 * Called by: layouts/default.vue and the index, admin and certificate pages.
 * @returns the reactive Session (null until the fetch lands).
 */
export function useSession() {
  const session = useState<Session | null>("pq-session", () => null);
  if (import.meta.client && !session.value) {
    fetch("/api/session")
      .then((r) => r.json())
      .then((s) => (session.value = s))
      .catch(
        () =>
          (session.value = {
            signedIn: false,
            reason: "could not reach the server",
          }),
      );
  }
  return session;
}

/**
 * JSON fetch against our own API; throws an Error carrying the server's message. (async)
 * Body, when given, is always application/json (middleware/cross-site.ts requires it).
 * Called by: nearly every console page and component. The viewer calls fetch() itself.
 * @param path - API path.
 * @param init - method (default GET) and JSON body, if any.
 * @throws Error with the server's message and .status on a non-2xx answer.
 */
export async function api<T = any>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers:
      init.body === undefined
        ? undefined
        : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {} // not JSON (a proxy's error page, say): keep the text
  if (!res.ok) {
    const msg =
      (data && (data.message || data.statusMessage)) || `HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data as T;
}

/**
 * Locale date-time for display ("-" for null/undefined). Render client-only (<ClientOnly> prefers the browser locale).
 * Called by: every page that shows a date.
 * @param d - the date, usually an ISO string from the API
 */
export const fmtDate = (d: string | Date | null | undefined) =>
  d
    ? new Date(d).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "-";
