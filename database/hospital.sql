-- ==========================================
-- 0. สร้าง Schemas
-- ==========================================
CREATE SCHEMA IF NOT EXISTS hr;
CREATE SCHEMA IF NOT EXISTS facility;
CREATE SCHEMA IF NOT EXISTS master;
CREATE SCHEMA IF NOT EXISTS emr;
CREATE SCHEMA IF NOT EXISTS orders;

-- ==========================================
-- 1. SCHEMA: hr
-- ==========================================
CREATE TABLE hr.departments (
    dept_id SERIAL PRIMARY KEY,
    dept_name VARCHAR(100) NOT NULL
);

CREATE TABLE hr.staff (
    staff_id SERIAL PRIMARY KEY,
    keycloak_user_id UUID UNIQUE,
    dept_id INT REFERENCES hr.departments(dept_id),
    title_th VARCHAR(30),
    first_name_th VARCHAR(100) NOT NULL,
    middle_name_th VARCHAR(100),
    last_name_th VARCHAR(100) NOT NULL,
    title_en VARCHAR(20),
    first_name_en VARCHAR(100),
    middle_name_en VARCHAR(100),
    last_name_en VARCHAR(100),
    staff_type VARCHAR(30) NOT NULL, -- 'DOCTOR', 'NURSE', 'PN', 'NA', 'PHARMACIST', 'PT', 'WARD_CLERK'
    license_no VARCHAR(50),
    phone_number VARCHAR(20),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE hr.ward_staff_assignments (
    assignment_id SERIAL PRIMARY KEY,
    staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    ward_id INT NOT NULL,
    assignment_type VARCHAR(20) DEFAULT 'PRIMARY', -- 'PRIMARY', 'FLOAT'
    start_date DATE NOT NULL,
    end_date DATE
);

-- ==========================================
-- 2. SCHEMA: facility
-- ==========================================
CREATE TABLE facility.wards (
    ward_id SERIAL PRIMARY KEY,
    dept_id INT REFERENCES hr.departments(dept_id),
    ward_name VARCHAR(100) NOT NULL,
    ward_type VARCHAR(20) NOT NULL -- 'GENERAL', 'SEMI_ICU', 'ICU'
);

ALTER TABLE hr.ward_staff_assignments
    ADD CONSTRAINT fk_ward_assignment_ward
    FOREIGN KEY (ward_id) REFERENCES facility.wards(ward_id);

CREATE TABLE facility.rooms (
    room_id SERIAL PRIMARY KEY,
    ward_id INT NOT NULL REFERENCES facility.wards(ward_id),
    room_number VARCHAR(20) NOT NULL,
    room_type VARCHAR(30) NOT NULL, -- 'SHARED', 'PRIVATE', 'VIP'
    daily_rate DECIMAL(10, 2) NOT NULL DEFAULT 0.00
);

CREATE TABLE facility.beds (
    bed_id SERIAL PRIMARY KEY,
    room_id INT NOT NULL REFERENCES facility.rooms(room_id),
    bed_number VARCHAR(20) NOT NULL,
    status VARCHAR(20) DEFAULT 'AVAILABLE' -- 'AVAILABLE', 'OCCUPIED', 'CLEANING', 'MAINTENANCE'
);

-- ==========================================
-- 3. SCHEMA: master
-- ==========================================
CREATE TABLE master.icd10 (
    code VARCHAR(10) PRIMARY KEY,
    description_en TEXT NOT NULL,
    description_th TEXT
);

CREATE TABLE master.catalog (
    item_id VARCHAR(20) PRIMARY KEY,
    item_type VARCHAR(20) NOT NULL, -- 'MEDICATION', 'LAB', 'PROCEDURE', 'DIET'
    item_name VARCHAR(200) NOT NULL,
    unit VARCHAR(30),
    unit_price DECIMAL(10, 2) NOT NULL DEFAULT 0.00
);

-- ==========================================
-- 4. SCHEMA: emr
-- ==========================================
CREATE TABLE emr.patients (
    patient_id VARCHAR(20) PRIMARY KEY, -- HN
    keycloak_user_id UUID UNIQUE,
    national_id VARCHAR(13) UNIQUE,
    passport_no VARCHAR(20),
    title_th VARCHAR(30),
    first_name_th VARCHAR(100) NOT NULL,
    middle_name_th VARCHAR(100),
    last_name_th VARCHAR(100) NOT NULL,
    title_en VARCHAR(20),
    first_name_en VARCHAR(100),
    middle_name_en VARCHAR(100),
    last_name_en VARCHAR(100),
    dob DATE NOT NULL,
    gender VARCHAR(10) NOT NULL,
    blood_type VARCHAR(5),
    rh_factor VARCHAR(10),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    allergies TEXT,
    phone_number VARCHAR(20),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE emr.visits (
    visit_id VARCHAR(20) PRIMARY KEY, -- VN
    patient_id VARCHAR(20) NOT NULL REFERENCES emr.patients(patient_id),
    visit_type VARCHAR(20) NOT NULL, -- 'OPD', 'ER', 'TELEMED', 'REFILL'
    dept_id INT REFERENCES hr.departments(dept_id),
    doctor_staff_id INT REFERENCES hr.staff(staff_id),
    visit_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    chief_complaint TEXT,
    status VARCHAR(20) DEFAULT 'WAITING'
);

CREATE TABLE emr.admissions (
    admission_id VARCHAR(20) PRIMARY KEY, -- AN
    visit_id VARCHAR(20) UNIQUE NOT NULL REFERENCES emr.visits(visit_id),
    patient_id VARCHAR(20) NOT NULL REFERENCES emr.patients(patient_id),
    admit_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    discharge_datetime TIMESTAMP,
    status VARCHAR(20) DEFAULT 'ADMITTED'
);

CREATE TABLE emr.bed_transfers (
    transfer_id SERIAL PRIMARY KEY,
    admission_id VARCHAR(20) NOT NULL REFERENCES emr.admissions(admission_id),
    bed_id INT NOT NULL REFERENCES facility.beds(bed_id),
    check_in_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    check_out_time TIMESTAMP,
    recorded_by_staff_id INT REFERENCES hr.staff(staff_id)
);

CREATE TABLE emr.admission_care_team (
    id SERIAL PRIMARY KEY,
    admission_id VARCHAR(20) NOT NULL REFERENCES emr.admissions(admission_id),
    staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    care_role VARCHAR(30) NOT NULL,
    assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE emr.bed_shift_assignments (
    id SERIAL PRIMARY KEY,
    shift_date DATE NOT NULL,
    shift_type VARCHAR(20) NOT NULL,
    bed_id INT NOT NULL REFERENCES facility.beds(bed_id),
    admission_id VARCHAR(20) NOT NULL REFERENCES emr.admissions(admission_id),
    nurse_staff_id INT NOT NULL REFERENCES hr.staff(staff_id)
);

CREATE TABLE emr.vital_signs (
    vital_id SERIAL PRIMARY KEY,
    visit_id VARCHAR(20) NOT NULL REFERENCES emr.visits(visit_id),
    admission_id VARCHAR(20) REFERENCES emr.admissions(admission_id),
    recorded_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    temperature DECIMAL(4, 1),
    blood_pressure_sys INT,
    blood_pressure_dia INT,
    pulse_rate INT,
    respiratory_rate INT,
    spo2 SMALLINT CHECK (spo2 BETWEEN 0 AND 100),
    weight DECIMAL(5, 2),
    height DECIMAL(5, 2),
    pain_score SMALLINT CHECK (pain_score BETWEEN 0 AND 10),
    pain_assessment_tool VARCHAR(20) DEFAULT 'NRS',
    recorded_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE emr.clinical_notes (
    note_id SERIAL PRIMARY KEY,
    visit_id VARCHAR(20) NOT NULL REFERENCES emr.visits(visit_id),
    admission_id VARCHAR(20) REFERENCES emr.admissions(admission_id),
    recorded_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    note_type VARCHAR(30) NOT NULL,
    subjective TEXT,
    objective TEXT,
    assessment TEXT,
    plan TEXT,
    recorded_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE emr.visit_diagnoses (
    diag_id SERIAL PRIMARY KEY,
    visit_id VARCHAR(20) NOT NULL REFERENCES emr.visits(visit_id),
    admission_id VARCHAR(20) REFERENCES emr.admissions(admission_id),
    icd10_code VARCHAR(10) NOT NULL REFERENCES master.icd10(code),
    diag_type VARCHAR(20) DEFAULT 'PRIMARY',
    diagnosed_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    diagnosed_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==========================================
-- 5. SCHEMA: orders
-- ==========================================
CREATE TABLE orders.clinical_orders (
    order_id SERIAL PRIMARY KEY,
    visit_id VARCHAR(20) NOT NULL REFERENCES emr.visits(visit_id),
    admission_id VARCHAR(20) REFERENCES emr.admissions(admission_id),
    ward_id INT REFERENCES facility.wards(ward_id),
    ordered_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    acknowledged_by_staff_id INT REFERENCES hr.staff(staff_id),
    order_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(20) DEFAULT 'PENDING'
);

CREATE TABLE orders.order_items (
    item_id SERIAL PRIMARY KEY,
    order_id INT NOT NULL REFERENCES orders.clinical_orders(order_id) ON DELETE CASCADE,
    service_item_id VARCHAR(20) NOT NULL REFERENCES master.catalog(item_id),
    quantity DECIMAL(10, 2) NOT NULL,
    dosage_instruction TEXT,
    frequency VARCHAR(30),
    result_summary TEXT
);

CREATE TABLE orders.pharmacy_dispenses (
    dispense_id SERIAL PRIMARY KEY,
    order_id INT NOT NULL REFERENCES orders.clinical_orders(order_id),
    dispensed_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    received_by_staff_id INT REFERENCES hr.staff(staff_id),
    dispense_datetime TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE orders.medication_administrations (
    mar_id SERIAL PRIMARY KEY,
    order_item_id INT NOT NULL REFERENCES orders.order_items(item_id),
    admission_id VARCHAR(20) NOT NULL REFERENCES emr.admissions(admission_id),
    administered_by_staff_id INT NOT NULL REFERENCES hr.staff(staff_id),
    co_signed_by_staff_id INT REFERENCES hr.staff(staff_id),
    scheduled_time TIMESTAMP NOT NULL,
    actual_given_time TIMESTAMP,
    status VARCHAR(20) DEFAULT 'SCHEDULED'
);

-- ==========================================
-- 6. INDEXES
-- ==========================================
CREATE INDEX idx_patients_name_th ON emr.patients (first_name_th, last_name_th);
CREATE INDEX idx_patients_name_en ON emr.patients (first_name_en, last_name_en);
CREATE INDEX idx_visits_patient ON emr.visits (patient_id);
CREATE INDEX idx_admissions_patient ON emr.admissions (patient_id);
CREATE INDEX idx_bed_transfers_active ON emr.bed_transfers (admission_id) WHERE check_out_time IS NULL;
CREATE INDEX idx_clinical_orders_visit ON orders.clinical_orders (visit_id);
CREATE INDEX idx_clinical_orders_admission ON orders.clinical_orders (admission_id);
