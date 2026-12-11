import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";

const takeHomeItems = `
  JOIN orders.clinical_order_items i ON i.order_id = o.order_id
  JOIN orders.order_med_details m ON m.order_item_id = i.id AND m.type = 'TAKE_HOME'
`;
const pendingOrder = `
  o.status IN ('PENDING', 'ACKNOWLEDGED', 'VERIFIED')
  AND NOT EXISTS (SELECT 1 FROM orders.pharmacy_dispenses d WHERE d.order_id = o.order_id)
`;
const eligibleItem = "i.item_type = 'MED' AND i.item_status <> 'CANCELLED'";
const prescriptionFields = `
  o.order_id AS "Order", p.patient_id AS "Patient (HN)", i.item_name AS "Medication",
  i.quantity AS "Quantity", m.dosage_instruction AS "Instructions"
`;

export function pharmacyController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("Pharmacist", requireAuth);

  async function requirePharmacist(req, res, next) {
    const staff = await staffFor(req.session.user);
    if (!staffPages.pharmacy.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Pharmacist access is required." });
    }
    req.pharmacist = staff;
    next();
  }

  routes.get("/pharmacy", requirePharmacist, async (_req, res) => {
    const rows = await query(`
      SELECT ${prescriptionFields}, p.allergies AS "Allergies",
             o.status AS "Status", o.order_datetime AS "Ordered"
      FROM orders.clinical_orders o
      ${takeHomeItems}
      JOIN emr.visits v ON v.visit_id = o.visit_id
      JOIN emr.patients p ON p.patient_id = v.patient_id
      WHERE ${eligibleItem} AND ${pendingOrder}
      ORDER BY o.order_datetime, o.order_id, i.id
    `);
    res.json({ rows });
  });

  routes.get("/pharmacy/history", requirePharmacist, async (_req, res) => {
    const rows = await query(`
      SELECT ${prescriptionFields}, d.dispense_datetime AS "Dispensed",
             concat_ws(' ', s.first_name_th, s.last_name_th) AS "Dispensed by"
      FROM orders.pharmacy_dispenses d
      JOIN orders.clinical_orders o ON o.order_id = d.order_id
      ${takeHomeItems}
      JOIN emr.visits v ON v.visit_id = o.visit_id
      JOIN emr.patients p ON p.patient_id = v.patient_id
      JOIN hr.staff s ON s.staff_id = d.dispensed_by_staff_id
      WHERE ${eligibleItem}
      ORDER BY d.dispense_datetime DESC NULLS LAST, d.dispense_id DESC, i.id
    `);
    res.json({ rows });
  });

  routes.post("/pharmacy/:orderId/dispense", requirePharmacist, async (req, res) => {
    if (!req.is("application/json")) return res.status(415).json({ message: "A JSON request is required." });
    const orderId = Number(req.params.orderId);
    if (!/^[0-9]+$/.test(req.params.orderId) || !Number.isInteger(orderId) || orderId < 1 || orderId > 2147483647) {
      return res.status(400).json({ message: "Invalid order number." });
    }

    const result = await accountTransaction(async (db) => {
      // Serialize all dispensing for a visit, including retries of the same order.
      const { rows: [visit] } = await db.query(`
        SELECT v.visit_id FROM emr.visits v JOIN orders.clinical_orders o USING (visit_id)
        WHERE o.order_id = $1 FOR UPDATE OF v
      `, [orderId]);
      if (!visit) return { code: 404, message: "Prescription not found." };

      const { rows: [existing] } = await db.query(`
        SELECT dispense_id FROM orders.pharmacy_dispenses WHERE order_id = $1
      `, [orderId]);
      if (existing) return { orderId, alreadyDispensed: true };

      const { rowCount } = await db.query(`
        SELECT i.id FROM orders.clinical_orders o
        ${takeHomeItems}
        WHERE o.order_id = $1 AND ${eligibleItem} AND ${pendingOrder}
        FOR UPDATE OF o, i
      `, [orderId]);
      if (!rowCount) return { code: 409, message: "This prescription is unavailable for dispensing." };

      await db.query(`
        INSERT INTO orders.pharmacy_dispenses (order_id, dispensed_by_staff_id) VALUES ($1, $2)
      `, [orderId, req.pharmacist.staff_id]);
      await db.query(`
        UPDATE orders.clinical_order_items i SET item_status = 'DISPENSED'
        FROM orders.order_med_details m
        WHERE i.order_id = $1 AND m.order_item_id = i.id AND m.type = 'TAKE_HOME' AND ${eligibleItem}
      `, [orderId]);
      await db.query("UPDATE orders.clinical_orders SET status = 'COMPLETED' WHERE order_id = $1", [orderId]);
      await db.query(`
        UPDATE emr.visits v SET status = 'COMPLETED'
        WHERE v.visit_id = $1 AND v.status = 'PHARMACY' AND NOT EXISTS (
          SELECT 1 FROM orders.clinical_orders o
          ${takeHomeItems}
          WHERE o.visit_id = v.visit_id AND ${eligibleItem} AND ${pendingOrder}
        )
      `, [visit.visit_id]);
      return { orderId, alreadyDispensed: false };
    });

    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  return routes;
}
