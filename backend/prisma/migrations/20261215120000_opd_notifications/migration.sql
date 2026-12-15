CREATE TABLE emr.opd_notifications (
  staff_id integer NOT NULL REFERENCES hr.staff(staff_id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  department_id integer NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  read_at timestamptz,
  PRIMARY KEY (staff_id, event_id)
);
CREATE INDEX opd_notifications_inbox ON emr.opd_notifications
  (staff_id, department_id, occurred_at DESC, event_id DESC);
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_reader') THEN
    GRANT SELECT, INSERT, UPDATE(read_at) ON emr.opd_notifications TO mcp_reader;
  END IF;
END $$;
