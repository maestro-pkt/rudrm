-- The log shipper reads as its own role (deploy/postgres/init-roles.sh creates it at start). Without
-- that role, as on a database RUDRM doesn't run, there is nothing to grant.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'rudrm_audit') THEN
    GRANT SELECT ON "audit_log" TO rudrm_audit;
    GRANT SELECT ("id", "email", "user_number") ON "users" TO rudrm_audit;
  END IF;
END $$;
