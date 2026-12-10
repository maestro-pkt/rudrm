// Threat model T-13: a change and its audit entry commit together. A
// temporary trigger makes the audit insert fail for one marked request; the
// change it would have recorded must not exist afterwards.
import { afterAll, describe, expect, it } from "vitest";
import { http } from "../lib/drm.mjs";
import { psql } from "./util";

const victim = `audit-fail.${Date.now().toString(36)}@pq-drm.test`;

describe("P9 audit entries are atomic with their change", () => {
  afterAll(() => {
    psql("drop trigger if exists p9_audit_fail on audit_log");
    psql("drop function if exists p9_audit_fail()");
  });

  it("P9-42 when the audit insert fails, the change rolls back (no unaudited person)", async () => {
    psql(`create or replace function p9_audit_fail() returns trigger language plpgsql as $$
      begin
        if new.detail->>'email' = '${victim}' then raise exception 'P9-42 forced audit failure'; end if;
        return new;
      end $$`);
    psql("create trigger p9_audit_fail before insert on audit_log for each row execute function p9_audit_fail()");

    const res = await http("alice", "POST", "/api/admin/users", { email: victim, displayName: "Should not exist" });
    expect(res.status).toBe(500);
    expect(psql(`select count(*) from users where email = '${victim}'`)).toBe("0");

    // Once the audit log accepts it again, the same request works and is audited.
    psql("drop trigger p9_audit_fail on audit_log");
    const ok = await http("alice", "POST", "/api/admin/users", { email: victim, displayName: "Now it exists" });
    expect(ok.status).toBe(200);
    expect(psql(`select count(*) from audit_log where event_type = 'user.created' and detail->>'email' = '${victim}'`)).toBe("1");
    await http("alice", "DELETE", `/api/admin/users/${(ok.data as any).id}`);
  });
});
