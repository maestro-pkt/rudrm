import type { H3Event } from "h3";

/**
 * @module utils/client-address
 * The caller's network address, for per-address logic (rate-limit fallback).
 * Behind the passthrough proxy every connection comes from the proxy, so
 * server.mjs records the real client from the PROXY protocol line (keyed by
 * connection remote address:port). Only server.mjs writes that map, and only
 * for trusted proxy connections, so a client cannot choose its own address.
 */
// The caller's network address. Behind the passthrough proxy (deploy/proxy) every connection
// comes from the proxy, so server.mjs records the real client from the proxy's PROXY protocol
// line, keyed by the connection's remote address and port. Only server.mjs writes that map, and
// only for connections from PROXY_PROTOCOL_TRUSTED, so a client can't choose its own address.
/**
 * The real client address for this request (proxied value if recorded, else
 * the socket's remote address, else "?").
 * @param event - the current request; only its socket is read.
 * @returns the client address string.
 */
export function clientAddress(event: H3Event): string {
  const s = event.node.req.socket;
  const proxied = (globalThis as { __rudrmProxiedClients?: Map<string, string> }).__rudrmProxiedClients;
  return proxied?.get(`${s.remoteAddress}:${s.remotePort}`) ?? s.remoteAddress ?? "?";
}
