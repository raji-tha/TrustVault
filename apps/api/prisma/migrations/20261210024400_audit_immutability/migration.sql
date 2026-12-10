-- G5: Enforce append-only immutability on AuditLog at the database layer.

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % operations are strictly prohibited', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_no_update_delete ON "AuditLog";

CREATE TRIGGER trg_audit_log_no_update_delete
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();

-- If a restricted application role named trustvault_app exists, enforce least-privilege:
-- SELECT + INSERT only on AuditLog, normal DML on operational tables.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trustvault_app') THEN
    GRANT USAGE ON SCHEMA public TO trustvault_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO trustvault_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "AuditLog" FROM trustvault_app;
    GRANT SELECT, INSERT ON TABLE "AuditLog" TO trustvault_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO trustvault_app;
  END IF;
END
$$;
