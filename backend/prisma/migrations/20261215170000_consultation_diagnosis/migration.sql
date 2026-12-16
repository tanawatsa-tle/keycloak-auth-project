ALTER TABLE emr.visit_diagnoses
    ALTER COLUMN icd10_code DROP NOT NULL,
    ADD COLUMN diagnosis_text VARCHAR(2000),
    ADD CONSTRAINT visit_diagnoses_code_or_text CHECK (
        icd10_code IS NOT NULL OR (diagnosis_text IS NOT NULL AND btrim(diagnosis_text) <> '')
    );
