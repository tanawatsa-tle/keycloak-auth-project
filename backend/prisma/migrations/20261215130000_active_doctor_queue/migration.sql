CREATE UNIQUE INDEX idx_visits_active_opd_doctor ON emr.visits (doctor_staff_id)
WHERE visit_type = 'OPD' AND status = 'IN_CONSULTATION' AND doctor_staff_id IS NOT NULL;
