-- Additional completed visits for the seeded patient ทดสอบ043.
WITH examples (suffix, visit_type, doctor_id, visit_time, complaint, code, note) AS (
  VALUES
    ('A', 'OPD', 3, CURRENT_DATE - interval '45 days' + interval '9 hours',
     'Routine health check', 'Z00.0', 'Mock routine visit for the treatment history demo.'),
    ('B', 'TELEMED', 6, CURRENT_DATE - interval '19 days' + interval '14 hours',
     'Follow-up consultation', 'Z03.9', 'Mock follow-up consultation for the treatment history demo.'),
    ('C', 'OPD', 8, CURRENT_DATE - interval '1 day' + interval '10 hours',
     'Follow-up after hospital assessment', 'Z03.9', 'Mock outpatient follow-up for the treatment history demo.')
),
new_visits AS (
  INSERT INTO emr.visits
    (visit_id, patient_id, visit_type, dept_id, doctor_staff_id, visit_datetime, chief_complaint, status)
  SELECT 'VN-MOCK-43-' || e.suffix, p.patient_id, e.visit_type, s.dept_id, s.staff_id,
         e.visit_time, e.complaint, 'COMPLETED'
  FROM examples e JOIN hr.staff s ON s.staff_id = e.doctor_id AND s.staff_type = 'DOCTOR'
  JOIN emr.patients p ON p.patient_id = 'HN-MOCK-43' AND p.last_name_th = 'ทดสอบ043'
  ON CONFLICT (visit_id) DO NOTHING
  RETURNING visit_id, doctor_staff_id, visit_datetime, chief_complaint
),
diagnoses AS (
  INSERT INTO emr.visit_diagnoses
    (visit_id, icd10_code, diagnosed_by_staff_id, diagnosed_datetime)
  SELECT v.visit_id, e.code, v.doctor_staff_id, v.visit_datetime
  FROM new_visits v JOIN examples e ON v.visit_id = 'VN-MOCK-43-' || e.suffix
),
notes AS (
  INSERT INTO emr.clinical_notes
    (visit_id, recorded_by_staff_id, note_type, subjective, plan, recorded_datetime)
  SELECT v.visit_id, v.doctor_staff_id, 'OPD_NOTE', v.chief_complaint, e.note, v.visit_datetime
  FROM new_visits v JOIN examples e ON v.visit_id = 'VN-MOCK-43-' || e.suffix
),
new_orders AS (
  INSERT INTO orders.clinical_orders (visit_id, ordered_by_staff_id, order_datetime, status)
  SELECT visit_id, doctor_staff_id, visit_datetime + interval '10 minutes', 'COMPLETED'
  FROM new_visits WHERE visit_id IN ('VN-MOCK-43-A', 'VN-MOCK-43-C')
  RETURNING order_id, order_datetime
),
medications AS (
  INSERT INTO orders.order_items (order_id, service_item_id, quantity, dosage_instruction)
  SELECT order_id, 'MOCK-MED', 1, 'Mock medication for display testing' FROM new_orders
)
INSERT INTO orders.pharmacy_dispenses (order_id, dispensed_by_staff_id, dispense_datetime)
SELECT order_id, 23, order_datetime + interval '5 minutes' FROM new_orders;
