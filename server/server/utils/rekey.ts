/**
 * @module utils/rekey
 * Where people stand while a user CA is being replaced. The PKI marks the
 * outgoing one "retiring" in the trust directory; once it is retired, only a
 * certificate from the new one signs anyone in. Called by api/session.get.ts
 * (the notice) and api/admin/rekey.get.ts (who is left).
 */

/** The fields of a trust-directory issuer (utils/trust.ts Issuer) that matter here. */
type Ca = { id: string; role: string; state: string };

/**
 * One outgoing CA's progress: how many of its holders also have a certificate of a current CA, and
 * the email addresses of those who don't yet.
 */
export type Move = { issuer: string; moved: number; waiting: string[] };

/**
 * Whether certificates of `issuer` are a person's and on their way out.
 * Called by: movement() here and api/session.get.ts.
 * @param issuer - a certs row's issuer id.
 * @param cas - the trust directory's issuers.
 */
export function outgoing(issuer: string, cas: Ca[]): boolean {
  return cas.some(
    (ca) => ca.id === issuer && ca.role === "users" && ca.state === "retiring",
  );
}

/**
 * One entry for each outgoing user CA.
 * Called by: api/admin/rekey.get.ts.
 * @param people - each with the issuers of the certificates they can sign in with here.
 * @param cas - the trust directory's issuers.
 */
export function movement(
  people: { email: string; issuers: string[] }[],
  cas: Ca[],
): Move[] {
  const current = new Set(
    cas
      .filter((ca) => ca.role === "users" && ca.state === "issuing")
      .map((ca) => ca.id),
  );
  return cas
    .filter((ca) => outgoing(ca.id, cas))
    .map(({ id }) => {
      const holders = people.filter((person) => person.issuers.includes(id));
      const waiting = holders.filter(
        (person) => !person.issuers.some((issuer) => current.has(issuer)),
      );
      return {
        issuer: id,
        moved: holders.length - waiting.length,
        waiting: waiting.map((person) => person.email).sort(),
      };
    });
}
