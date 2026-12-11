BEGIN;

ALTER TABLE emr.visits ADD COLUMN opd_queue_entered_at TIMESTAMP;

CREATE UNIQUE INDEX idx_visits_active_opd_nurse
  ON emr.visits (triage_nurse_staff_id)
  WHERE status IN ('IN_TRIAGE', 'IN_VITALS');
DROP INDEX emr.idx_visits_active_triage_nurse;

-- Existing OPD visits with measurements can stay in the doctor queue.
UPDATE emr.visits v
SET status = 'VITALS_WAITING', triage_nurse_staff_id = NULL
FROM hr.departments d
WHERE d.dept_id = v.dept_id AND d.parent_id = 2 AND d.dept_id <> 101
  AND v.visit_type = 'OPD' AND v.status = 'WAITING'
  AND NOT EXISTS (SELECT 1 FROM emr.vital_signs s WHERE s.visit_id = v.visit_id);

COMMIT;
