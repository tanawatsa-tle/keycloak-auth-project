BEGIN;

-- Keep ward IDs referenced by rooms, staffing and historical records.
UPDATE facility.wards AS ward
SET ward_name = replacement.new_name
FROM (VALUES
  ('อายุรกรรม A', 'วอร์ดสามัญชาย', 'GENERAL'),
  ('ศัลยกรรม A', 'หอผู้ป่วยหนักกึ่งวิกฤต (Semi-ICU)', 'SEMI_ICU'),
  ('หอผู้ป่วยวิกฤต', 'หอผู้ป่วยหนักขนาดเล็ก (ICU)', 'ICU')
) AS replacement(old_name, new_name, ward_type)
WHERE ward.ward_name = replacement.old_name AND ward.ward_type = replacement.ward_type;

INSERT INTO facility.wards (dept_id, ward_name, ward_type)
SELECT d.dept_id, desired.ward_name, desired.ward_type
FROM (VALUES
  (102, 'วอร์ดสามัญชาย', 'GENERAL'),
  (102, 'วอร์ดสามัญหญิง', 'GENERAL'),
  (105, 'วอร์ดกุมารเวชกรรม', 'PEDIATRIC'),
  (NULL, 'วอร์ดพิเศษ / ห้องพิเศษ', 'PRIVATE'),
  (106, 'วอร์ดสูติ-นรีเวชและห้องคลอด', 'LABOR_POSTPARTUM'),
  (NULL, 'หอผู้ป่วยหนักขนาดเล็ก (ICU)', 'ICU'),
  (103, 'หอผู้ป่วยหนักกึ่งวิกฤต (Semi-ICU)', 'SEMI_ICU')
) AS desired(dept_id, ward_name, ward_type)
LEFT JOIN hr.departments d USING (dept_id)
WHERE NOT EXISTS (SELECT 1 FROM facility.wards w WHERE w.ward_name = desired.ward_name);

WITH new_room AS (
  INSERT INTO facility.rooms (ward_id, room_number, room_type)
  SELECT ward_id, 'PRIVATE-01', 'PRIVATE'
  FROM facility.wards w
  WHERE w.ward_name = 'วอร์ดพิเศษ / ห้องพิเศษ'
    AND NOT EXISTS (SELECT 1 FROM facility.rooms r WHERE r.ward_id = w.ward_id)
  RETURNING room_id
)
INSERT INTO facility.beds (room_id, bed_number)
SELECT room_id, 'PRIVATE-01-1' FROM new_room;

COMMIT;
