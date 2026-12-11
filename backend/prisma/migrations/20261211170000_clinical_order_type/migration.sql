BEGIN;

CREATE TYPE orders.clinical_order_type AS ENUM ('TAKE_HOME', 'IN_HOSPITAL');
ALTER TABLE orders.clinical_orders
    ADD COLUMN order_type orders.clinical_order_type NOT NULL DEFAULT 'TAKE_HOME';

UPDATE orders.clinical_orders o
SET order_type = 'IN_HOSPITAL'
WHERE EXISTS (SELECT 1 FROM orders.clinical_order_items i WHERE i.order_id = o.order_id AND i.item_type = 'LAB')
  AND NOT EXISTS (SELECT 1 FROM orders.clinical_order_items i WHERE i.order_id = o.order_id AND i.item_type = 'MEDICATION');

COMMIT;
