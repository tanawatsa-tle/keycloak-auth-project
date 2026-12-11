BEGIN;

ALTER TYPE orders.order_item_type RENAME TO legacy_order_item_type;
CREATE TYPE orders.order_item_type AS ENUM ('MED', 'LAB', 'PROCEDURE');
ALTER TABLE orders.clinical_order_items
    ALTER COLUMN item_type TYPE orders.order_item_type USING (
        CASE item_type::text WHEN 'MEDICATION' THEN 'MED' WHEN 'DIET' THEN 'PROCEDURE'
        ELSE item_type::text END
    )::orders.order_item_type;
DROP TYPE orders.legacy_order_item_type;

CREATE TYPE orders.med_order_type AS ENUM ('INJECTION', 'TAKE_HOME');
ALTER TABLE orders.order_med_details ADD COLUMN type orders.med_order_type;
UPDATE orders.order_med_details
SET type = CASE WHEN route IN ('IV', 'IM', 'SC') THEN 'INJECTION' ELSE 'TAKE_HOME' END::orders.med_order_type;
ALTER TABLE orders.order_med_details ALTER COLUMN type SET NOT NULL;

COMMIT;
