-- Sample inventory for local development. Existing names and stock take precedence.
INSERT INTO orders.medications (name, unit, stock)
VALUES
  ('Amoxicillin capsule', 'capsule', 120),
  ('Cetirizine tablet', 'tablet', 150),
  ('Ibuprofen tablet', 'tablet', 200),
  ('Omeprazole capsule', 'capsule', 100),
  ('Paracetamol tablet', 'tablet', 300),
  ('รายการยาจำลอง', 'หน่วย', 100)
ON CONFLICT (lower(name)) DO NOTHING
RETURNING name, unit, stock;
