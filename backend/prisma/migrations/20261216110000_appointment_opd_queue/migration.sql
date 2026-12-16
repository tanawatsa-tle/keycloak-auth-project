ALTER TABLE emr.appointments ADD COLUMN visit_id varchar(20) UNIQUE REFERENCES emr.visits(visit_id);
ALTER TABLE hr.staff ADD COLUMN opd_appointment_priority_used boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'mcp_reader') THEN
    GRANT SELECT (opd_appointment_priority_used), UPDATE (opd_appointment_priority_used) ON hr.staff TO mcp_reader;
  END IF;
END $$;
