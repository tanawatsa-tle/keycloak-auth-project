BEGIN;

CREATE TYPE orders.order_item_type AS ENUM ('MEDICATION', 'LAB', 'PROCEDURE', 'DIET');
CREATE TYPE orders.order_item_status AS ENUM ('PENDING', 'VERIFIED', 'ACKNOWLEDGED', 'COMPLETED', 'CANCELLED', 'DISPENSED');
CREATE TYPE orders.medication_route AS ENUM ('ORAL', 'IV', 'IM', 'SC', 'TOPICAL', 'INHALATION', 'OTHER');

ALTER TABLE orders.order_items RENAME TO clinical_order_items;
ALTER TABLE orders.clinical_order_items RENAME COLUMN item_id TO id;
ALTER TABLE orders.clinical_order_items RENAME CONSTRAINT order_items_pkey TO clinical_order_items_pkey;
ALTER TABLE orders.clinical_order_items RENAME CONSTRAINT order_items_order_id_fkey TO clinical_order_items_order_id_fkey;
ALTER SEQUENCE orders.order_items_item_id_seq RENAME TO clinical_order_items_id_seq;
ALTER TABLE orders.clinical_order_items
    ADD COLUMN item_name VARCHAR(200),
    ADD COLUMN item_type orders.order_item_type,
    ADD COLUMN unit_price DECIMAL(10,2) NOT NULL DEFAULT 0,
    ADD COLUMN item_status orders.order_item_status NOT NULL DEFAULT 'PENDING';

UPDATE orders.clinical_order_items i
SET item_name = c.item_name, item_type = c.item_type::orders.order_item_type, unit_price = c.unit_price,
    item_status = CASE
        WHEN o.status = 'CANCELLED' THEN 'CANCELLED'
        WHEN c.item_type = 'MEDICATION' AND EXISTS (
            SELECT 1 FROM orders.pharmacy_dispenses p WHERE p.order_id = o.order_id
        ) THEN 'DISPENSED'
        WHEN o.status IN ('VERIFIED', 'ACKNOWLEDGED', 'COMPLETED') THEN o.status
        ELSE 'PENDING'
    END::orders.order_item_status
FROM master.catalog c, orders.clinical_orders o
WHERE c.item_id = i.service_item_id AND o.order_id = i.order_id;

CREATE TABLE orders.order_lab_results (
    order_item_id INT PRIMARY KEY REFERENCES orders.clinical_order_items(id) ON DELETE CASCADE,
    tube_color VARCHAR(30),
    result_value TEXT,
    result_unit VARCHAR(30),
    is_abnormal BOOLEAN
);

CREATE TABLE orders.order_med_details (
    order_item_id INT PRIMARY KEY REFERENCES orders.clinical_order_items(id) ON DELETE CASCADE,
    dose_per_time VARCHAR(100),
    frequency VARCHAR(30),
    dosage_instruction TEXT,
    route orders.medication_route
);

-- Carry over access granted to application roles on the original item table.
DO $grants$
DECLARE
    permission RECORD;
BEGIN
    FOR permission IN
        SELECT acl.privilege_type, acl.is_grantable,
               CASE WHEN acl.grantee = 0 THEN 'PUBLIC'
                    ELSE quote_ident(pg_get_userbyid(acl.grantee)) END AS grantee
        FROM pg_class item
        CROSS JOIN LATERAL aclexplode(item.relacl) acl
        WHERE item.oid = 'orders.clinical_order_items'::regclass AND acl.grantee <> item.relowner
    LOOP
        EXECUTE format('GRANT %s ON orders.order_lab_results, orders.order_med_details TO %s%s',
                       permission.privilege_type, permission.grantee,
                       CASE WHEN permission.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
END
$grants$;

INSERT INTO orders.order_lab_results (order_item_id, result_value)
SELECT id, result_summary FROM orders.clinical_order_items
WHERE item_type = 'LAB' AND result_summary IS NOT NULL;

INSERT INTO orders.order_med_details (order_item_id, frequency, dosage_instruction)
SELECT id, frequency, dosage_instruction FROM orders.clinical_order_items WHERE item_type = 'MEDICATION';

ALTER TABLE orders.clinical_order_items
    ALTER COLUMN item_name SET NOT NULL,
    ALTER COLUMN item_type SET NOT NULL,
    DROP COLUMN service_item_id,
    DROP COLUMN dosage_instruction,
    DROP COLUMN frequency,
    DROP COLUMN result_summary,
    DROP COLUMN IF EXISTS total_price;
ALTER TABLE orders.clinical_orders DROP COLUMN ward_id;
DROP TABLE master.catalog;

COMMIT;
