BEGIN;

ALTER TABLE emr.visits
    ADD COLUMN IF NOT EXISTS triage_nurse_staff_id INT REFERENCES hr.staff(staff_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_visits_active_triage_nurse
    ON emr.visits (triage_nurse_staff_id)
    WHERE status = 'IN_TRIAGE';

CREATE OR REPLACE FUNCTION emr.start_opd_in_triage() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.visit_type = 'OPD' AND NEW.status = 'WAITING' THEN
        NEW.status := 'TRIAGE_WAITING';
        NEW.doctor_staff_id := NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS visits_opd_triage_on_insert ON emr.visits;
CREATE TRIGGER visits_opd_triage_on_insert
    BEFORE INSERT ON emr.visits
    FOR EACH ROW EXECUTE FUNCTION emr.start_opd_in_triage();

UPDATE emr.visits SET status = 'TRIAGE_WAITING', doctor_staff_id = NULL
WHERE visit_type = 'OPD' AND status = 'WAITING' AND triage_nurse_staff_id IS NULL;

COMMIT;
