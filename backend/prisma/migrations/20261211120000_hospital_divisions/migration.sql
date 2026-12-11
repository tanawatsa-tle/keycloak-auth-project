BEGIN;

CREATE TABLE hr.divisions (
  division_id SERIAL PRIMARY KEY,
  division_name VARCHAR(100) NOT NULL UNIQUE
);

INSERT INTO hr.divisions (division_id, division_name) VALUES
  (1, 'Front Office'), (2, 'OPD'), (3, 'ER & IPD Ward'), (4, 'Ancillary'), (5, 'Finance');

ALTER TABLE hr.departments ADD COLUMN parent_id INTEGER;
ALTER TABLE hr.departments ADD CONSTRAINT departments_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES hr.divisions(division_id);

INSERT INTO hr.departments (dept_id, dept_name, parent_id) VALUES
  (101, 'แผนกคัดกรองผู้ป่วยนอก', 2),
  (102, 'แผนกอายุรกรรม', 2),
  (103, 'แผนกศัลยกรรม', 2),
  (104, 'แผนกศัลยกรรมกระดูกและข้อ', 2),
  (105, 'แผนกกุมารเวชกรรม', 2),
  (106, 'แผนกสูติ-นรีเวชกรรม', 2),
  (107, 'แผนกคลินิกเฉพาะทางรวม', 2),
  (108, 'แผนกทันตกรรม', 2),
  (109, 'แผนกกายภาพบำบัด', 2),
  (110, 'ศูนย์ตรวจสุขภาพ', 2);

-- Preserve references to successor departments. References without a successor become NULL.
CREATE TEMP TABLE department_successors (old_id INTEGER PRIMARY KEY, new_id INTEGER) ON COMMIT DROP;
INSERT INTO department_successors
SELECT d.dept_id, mapping.new_id
FROM hr.departments d LEFT JOIN (VALUES
  ('อายุรกรรม', 102), ('ศัลยกรรม', 103), ('เวชปฏิบัติทั่วไป (GP)', 102),
  ('ศัลยกรรมกระดูกและข้อ (ORTHO)', 104), ('กุมารเวชกรรม (PED)', 105),
  ('สูติ-นรีเวชกรรม (OB-GYN)', 106), ('จักษุ (EYE)', 107), ('โสต ศอ นาสิก (ENT)', 107),
  ('ตจวิทยา / ผิวหนัง (DERM)', 107), ('ทันตกรรม (Dental)', 108),
  ('เวชศาสตร์ฟื้นฟูและกายภาพบำบัด', 109)
) AS mapping(old_name, new_id) ON d.dept_name = mapping.old_name
WHERE d.parent_id IS NULL;

-- Keep current triage assignments visible to their nurses, and move the old GP triage nurses.
UPDATE hr.staff s SET dept_id = 101
WHERE s.staff_type = 'NURSE' AND (
  s.dept_id IN (SELECT dept_id FROM hr.departments WHERE dept_name = 'เวชปฏิบัติทั่วไป (GP)')
  OR EXISTS (SELECT 1 FROM emr.visits v WHERE v.visit_type = 'OPD' AND v.status = 'IN_TRIAGE'
             AND v.triage_nurse_staff_id = s.staff_id)
);
UPDATE emr.visits SET dept_id = 101
WHERE visit_type = 'OPD' AND status IN ('TRIAGE_WAITING', 'IN_TRIAGE');

UPDATE hr.staff s SET dept_id = m.new_id FROM department_successors m WHERE s.dept_id = m.old_id;
UPDATE facility.wards w SET dept_id = m.new_id FROM department_successors m WHERE w.dept_id = m.old_id;
UPDATE emr.visits v SET dept_id = m.new_id FROM department_successors m WHERE v.dept_id = m.old_id;
UPDATE emr.patients p SET registration_dept_id = m.new_id
FROM department_successors m WHERE p.registration_dept_id = m.old_id;

DELETE FROM hr.departments WHERE parent_id IS NULL;
ALTER TABLE hr.departments ALTER COLUMN parent_id SET NOT NULL;
SELECT setval(pg_get_serial_sequence('hr.divisions','division_id'), (SELECT max(division_id) FROM hr.divisions));
SELECT setval(pg_get_serial_sequence('hr.departments','dept_id'), (SELECT max(dept_id) FROM hr.departments));

-- Legacy inserts with a WAITING status also enter the dedicated screening queue.
CREATE OR REPLACE FUNCTION emr.start_opd_in_triage() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.visit_type = 'OPD' AND NEW.status = 'WAITING' THEN
    NEW.status := 'TRIAGE_WAITING';
    NEW.dept_id := 101;
    NEW.doctor_staff_id := NULL;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
