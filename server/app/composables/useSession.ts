// Who the browser's client certificate says we are (GET /api/session, a
// public route). Fetched once per page load, in the browser only: during
// SSR the server has no client cert of its own to call itself with.
export type Session =
  | { signedIn: true; email: string; displayName: string; isAdmin: boolean; canCreate: boolean }
  | { signedIn: false; reason: string };

export function useSession() {
  const session = useState<Session | null>("pq-session", () => null);
  if (import.meta.client && !session.value) {
    fetch("/api/session")
      .then((r) => r.json())
      .then((s) => (session.value = s))
      .catch(() => (session.value = { signedIn: false, reason: "could not reach the server" }));
  }
  return session;
}

/** JSON fetch against our own API; throws an Error carrying the server's message. */
export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const msg = (data && (data.message || data.statusMessage)) || `HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data as T;
}

export const fmtDate = (d: string | Date | null | undefined) =>
  d ? new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "-";
