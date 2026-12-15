ALTER TABLE hr.staff ADD COLUMN phone_cipher text,
 ADD CONSTRAINT staff_no_plain_phone CHECK (phone_number IS NULL) NOT VALID;
