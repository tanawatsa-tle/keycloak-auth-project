INSERT INTO hr.departments (dept_name) VALUES ('อายุรกรรม'), ('ศัลยกรรม'), ('เภสัชกรรม');
INSERT INTO facility.wards (dept_id, ward_name, ward_type) VALUES
  (1,'อายุรกรรม A','GENERAL'), (2,'ศัลยกรรม A','SEMI_ICU'), (NULL,'หอผู้ป่วยวิกฤต','ICU');
INSERT INTO facility.rooms (ward_id, room_number, room_type, daily_rate)
SELECT ward_id, 'R' || ward_id || n, CASE n WHEN 1 THEN 'SHARED' WHEN 2 THEN 'PRIVATE' ELSE 'VIP' END, n * 500
FROM facility.wards CROSS JOIN generate_series(1,3) n ORDER BY ward_id,n;
INSERT INTO facility.beds (room_id, bed_number, status)
SELECT room_id, 'B' || room_id || '-' || n, CASE WHEN room_id = 9 THEN 'MAINTENANCE' ELSE 'AVAILABLE' END
FROM facility.rooms CROSS JOIN generate_series(1,2) n ORDER BY room_id,n;
INSERT INTO master.icd10 VALUES ('Z00.0','General medical examination','ตรวจสุขภาพทั่วไป'),
 ('Z03.9','Observation for suspected condition, unspecified','การสังเกตอาการ');
INSERT INTO master.catalog VALUES ('MOCK-MED','MEDICATION','รายการยาจำลอง','หน่วย',0),
 ('MOCK-LAB','LAB','รายการแล็บจำลอง','ครั้ง',0), ('MOCK-PROC','PROCEDURE','หัตถการจำลอง','ครั้ง',0),
 ('MOCK-DIET','DIET','อาหารจำลอง','มื้อ',0);

-- Each seeded identity comes from Keycloak's actual user UUID.
INSERT INTO hr.staff (staff_id,keycloak_user_id,dept_id,first_name_th,last_name_th,first_name_en,last_name_en,staff_type,license_no)
SELECT staff_id,user_id,dept_id,first_name,last_name,username,'Mock',staff_type,license_no
FROM mock_accounts WHERE staff_id IS NOT NULL;
SELECT setval('hr.staff_staff_id_seq', (SELECT max(staff_id) FROM hr.staff));
INSERT INTO emr.patients (patient_id,keycloak_user_id,first_name_th,last_name_th,first_name_en,last_name_en,dob,gender,blood_type,rh_factor)
SELECT patient_id,user_id,first_name,last_name,username,'Mock',DATE '1965-01-01' + ordinal * 181,
 (ARRAY['FEMALE','MALE','OTHER'])[1+ordinal%3],(ARRAY['A','B','AB','O'])[1+ordinal%4], CASE WHEN ordinal%9=0 THEN '-' ELSE '+' END
FROM mock_accounts WHERE patient_id IS NOT NULL;
INSERT INTO emr.patients (patient_id,first_name_th,last_name_th,dob,gender)
VALUES ('HN-MOCK-WALKIN','ผู้ป่วย','จำลองวอล์กอิน','1980-01-01','OTHER');
INSERT INTO hr.ward_staff_assignments (staff_id,ward_id,assignment_type,start_date)
SELECT staff_id,1+staff_id%3,CASE WHEN staff_id%4=0 THEN 'FLOAT' ELSE 'PRIMARY' END,CURRENT_DATE-30
FROM hr.staff WHERE staff_type IN ('DOCTOR','NURSE','PN','NA','WARD_CLERK');

INSERT INTO emr.visits (visit_id,patient_id,visit_type,dept_id,doctor_staff_id,visit_datetime,chief_complaint,status)
SELECT 'VN-MOCK-'||ordinal,patient_id,CASE WHEN ordinal BETWEEN 41 AND 46 THEN 'ER' ELSE (ARRAY['OPD','OPD','TELEMED','REFILL'])[1+ordinal%4] END,
 s.dept_id,s.staff_id,CURRENT_DATE - interval '3 days' + ordinal * interval '5 minutes','สถานการณ์ทดสอบ',
 CASE WHEN ordinal > 94 THEN (ARRAY['WAITING','IN_CONSULTATION','PHARMACY'])[1+ordinal%3] ELSE 'COMPLETED' END
FROM mock_accounts JOIN hr.staff s ON s.staff_id=3+ordinal%8 WHERE patient_id IS NOT NULL;
INSERT INTO emr.admissions (admission_id,visit_id,patient_id,admit_datetime,discharge_datetime,status)
SELECT replace(visit_id,'VN','AN'),visit_id,patient_id,visit_datetime+interval '1 hour',
 CASE WHEN visit_id IN ('VN-MOCK-45','VN-MOCK-46') THEN visit_datetime+interval '1 day' END,
 CASE WHEN visit_id IN ('VN-MOCK-45','VN-MOCK-46') THEN 'DISCHARGED' ELSE 'ADMITTED' END
FROM emr.visits WHERE visit_id BETWEEN 'VN-MOCK-41' AND 'VN-MOCK-46';
INSERT INTO emr.bed_transfers (admission_id,bed_id,check_in_time,check_out_time,recorded_by_staff_id)
SELECT admission_id,row_number() OVER (ORDER BY admission_id),admit_datetime,discharge_datetime,11 FROM emr.admissions;
UPDATE facility.beds SET status='OCCUPIED' WHERE bed_id IN (SELECT bed_id FROM emr.bed_transfers WHERE check_out_time IS NULL);
INSERT INTO emr.admission_care_team (admission_id,staff_id,care_role,assigned_at,is_active)
SELECT admission_id,doctor_staff_id,'ATTENDING_DOCTOR',admit_datetime,discharge_datetime IS NULL FROM emr.admissions JOIN emr.visits USING(visit_id)
UNION ALL SELECT admission_id,23,'PHARMACIST',admit_datetime,discharge_datetime IS NULL FROM emr.admissions;
INSERT INTO emr.bed_shift_assignments (shift_date,shift_type,bed_id,admission_id,nurse_staff_id)
SELECT CURRENT_DATE,s.shift,bed_id,admission_id,11+(bed_id+s.n)%12
FROM emr.bed_transfers CROSS JOIN (VALUES ('MORNING',0),('EVENING',1),('NIGHT',2)) s(shift,n)
WHERE check_out_time IS NULL;
INSERT INTO emr.vital_signs (visit_id,admission_id,recorded_by_staff_id,temperature,blood_pressure_sys,blood_pressure_dia,pulse_rate,respiratory_rate,spo2,weight,height,pain_score,recorded_datetime)
SELECT v.visit_id,a.admission_id,11,36.5,118,76,75,16,98,60,165,0,v.visit_datetime FROM emr.visits v LEFT JOIN emr.admissions a USING(visit_id);
INSERT INTO emr.clinical_notes (visit_id,admission_id,recorded_by_staff_id,note_type,subjective,objective,assessment,plan,recorded_datetime)
SELECT v.visit_id,a.admission_id,v.doctor_staff_id,CASE WHEN a.admission_id IS NULL THEN 'OPD_NOTE' ELSE 'PROGRESS_NOTE' END,
 'ข้อมูลจำลอง','ข้อมูลจำลอง','ข้อมูลจำลอง','ข้อมูลจำลอง',v.visit_datetime
FROM emr.visits v LEFT JOIN emr.admissions a USING(visit_id) WHERE v.status='COMPLETED';
INSERT INTO emr.visit_diagnoses (visit_id,admission_id,icd10_code,diagnosed_by_staff_id,diagnosed_datetime)
SELECT v.visit_id,a.admission_id,CASE WHEN a.admission_id IS NULL THEN 'Z00.0' ELSE 'Z03.9' END,v.doctor_staff_id,v.visit_datetime
FROM emr.visits v LEFT JOIN emr.admissions a USING(visit_id) WHERE v.status='COMPLETED';
INSERT INTO orders.clinical_orders (visit_id,admission_id,ward_id,ordered_by_staff_id,acknowledged_by_staff_id,order_datetime,status)
SELECT v.visit_id,a.admission_id,r.ward_id,v.doctor_staff_id,CASE WHEN a.admission_id IS NOT NULL THEN 11 END,
 COALESCE(a.admit_datetime,v.visit_datetime),'COMPLETED'
FROM emr.visits v LEFT JOIN emr.admissions a USING(visit_id) LEFT JOIN emr.bed_transfers t USING(admission_id)
LEFT JOIN facility.beds b USING(bed_id) LEFT JOIN facility.rooms r USING(room_id) WHERE v.status='COMPLETED';
INSERT INTO orders.order_items (order_id,service_item_id,quantity,dosage_instruction,frequency)
SELECT order_id,'MOCK-MED',1,'รายการสำหรับทดสอบ','STAT' FROM orders.clinical_orders;
INSERT INTO orders.order_items (order_id,service_item_id,quantity) SELECT order_id,'MOCK-LAB',1 FROM orders.clinical_orders;
INSERT INTO orders.pharmacy_dispenses (order_id,dispensed_by_staff_id,received_by_staff_id,dispense_datetime)
SELECT order_id,23,acknowledged_by_staff_id,order_datetime+interval '5 minutes' FROM orders.clinical_orders;
INSERT INTO orders.medication_administrations (order_item_id,admission_id,administered_by_staff_id,scheduled_time,actual_given_time,status)
SELECT i.item_id,o.admission_id,11,o.order_datetime+interval '30 minutes',o.order_datetime+interval '32 minutes','GIVEN'
FROM orders.order_items i JOIN orders.clinical_orders o USING(order_id)
WHERE o.admission_id IS NOT NULL AND i.service_item_id='MOCK-MED';
