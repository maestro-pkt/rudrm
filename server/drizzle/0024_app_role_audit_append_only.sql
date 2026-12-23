-- The server's limited account (deploy/postgres/init-roles.sh) may add to the audit log, not edit it.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'rudrm_app') THEN
    REVOKE UPDATE, DELETE ON "audit_log" FROM rudrm_app;
  END IF;
END $$;
