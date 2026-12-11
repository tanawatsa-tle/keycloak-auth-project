ALTER TABLE emr.opd_event_outbox
  ADD COLUMN event_type TEXT NOT NULL DEFAULT 'opd.triage.completed';
