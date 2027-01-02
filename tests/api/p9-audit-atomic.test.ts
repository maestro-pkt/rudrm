/**
 * @module tests/api/p9-audit-atomic.test
 * Threat model T-13: a change and its audit entry commit together. A
 * temporary trigger makes the audit insert fail for one marked request; the
 * change it would have recorded must not exist afterwards.
 *
 * Runs in the Vitest API suite (`npm test` in tests/), against a running stack.
 */
import { afterAll, describe, expect, it } from "vitest";
import { http, PKI_USER_DOMAIN } from "../lib/drm.mjs";
import { psql, psqlQuiet } from "./util";

/** The person whose audit entry the trigger refuses. */
const victim = `audit-fail.${Date.now().toString(36)}@${PKI_USER_DOMAIN}`;

describe("P9 audit entries are atomic with their change", () => {
  afterAll(() => {
    psqlQuiet("drop trigger if exists p9_audit_fail on audit_log");
    psqlQuiet("drop function if exists p9_audit_fail()");
  });

  it("P9-42 when the audit insert fails, the change rolls back (no unaudited person)", async () => {
    // Defensive: a previous interrupted run may have left the trigger behind.
    psqlQuiet("drop trigger if exists p9_audit_fail on audit_log");
    // It fails for this one address only, so nothing else that is audited meanwhile is affected.
    psql(`create or replace function p9_audit_fail() returns trigger language plpgsql as $$
      begin
        if new.detail->>'email' = '${victim}' then raise exception 'P9-42 forced audit failure'; end if;
        return new;
      end $$`);
    psql(
      "create trigger p9_audit_fail before insert on audit_log for each row execute function p9_audit_fail()",
    );

    try {
      const res = await http("alice", "POST", "/api/admin/users", {
        email: victim,
        displayName: "Should not exist",
      });
      expect(res.status).toBe(500);
      expect(psql(`select count(*) from users where email = '${victim}'`)).toBe(
        "0",
      );
    } finally {
      psqlQuiet("drop trigger if exists p9_audit_fail on audit_log");
    }

    // Once the audit log accepts it again, the same request works and is audited.
    const ok = await http("alice", "POST", "/api/admin/users", {
      email: victim,
      displayName: "Now it exists",
    });
    expect(ok.status).toBe(200);
    expect(
      psql(
        `select count(*) from audit_log where event_type = 'user.created' and detail->>'email' = '${victim}'`,
      ),
    ).toBe("1");
    await http("alice", "DELETE", `/api/admin/users/${(ok.data as any).id}`);
  });
});
