/**
 * @module utils/rekey
 * Where people stand while a user CA is being replaced. The PKI marks the
 * outgoing one "retiring" in the trust directory; once it is retired, only a
 * certificate from the new one signs anyone in. Called by api/session.get.ts
 * (the notice) and api/admin/rekey.get.ts (who is left).
 */

type Ca = { id: string; role: string; state: string };

/** How many hold a certificate of both, and who holds one of the outgoing CA only. */
export type Move = { issuer: string; moved: number; waiting: string[] };

/** Whether certificates of `issuer` are a person's and on their way out. */
export function outgoing(issuer: string, cas: Ca[]): boolean {
  return cas.some((ca) => ca.id === issuer && ca.role === "users" && ca.state === "retiring");
}

/**
 * One entry for each outgoing user CA.
 * @param people - each with the issuers of the certificates they can sign in with here.
 * @param cas - the trust directory's issuers.
 */
export function movement(people: { email: string; issuers: string[] }[], cas: Ca[]): Move[] {
  const current = new Set(cas.filter((ca) => ca.role === "users" && ca.state === "issuing").map((ca) => ca.id));
  return cas.filter((ca) => outgoing(ca.id, cas)).map(({ id }) => {
    const holders = people.filter((person) => person.issuers.includes(id));
    const waiting = holders.filter((person) => !person.issuers.some((issuer) => current.has(issuer)));
    return { issuer: id, moved: holders.length - waiting.length, waiting: waiting.map((person) => person.email).sort() };
  });
}
