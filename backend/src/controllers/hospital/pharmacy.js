import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";

export function pharmacyController({ query, staffFor }, requireAuth) {
  const routes = hospitalController("Pharmacist", requireAuth);

  routes.get("/pharmacy", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.pharmacy.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Pharmacist access is required." });
    }
    const rows = await query(`
      SELECT o.order_id AS "Order", p.patient_id AS "Patient (HN)",
             i.item_name AS "Medication", i.quantity AS "Quantity",
             m.dosage_instruction AS "Instructions", p.allergies AS "Allergies",
             o.status AS "Status", o.order_datetime AS "Ordered"
      FROM orders.clinical_orders o JOIN orders.clinical_order_items i USING (order_id)
      JOIN orders.order_med_details m ON m.order_item_id = i.id AND m.type = 'TAKE_HOME'
      JOIN emr.visits v USING (visit_id) JOIN emr.patients p USING (patient_id)
      WHERE i.item_type = 'MED'
        AND NOT EXISTS (SELECT 1 FROM orders.pharmacy_dispenses pd WHERE pd.order_id = o.order_id)
        AND o.status IN ('PENDING', 'ACKNOWLEDGED', 'VERIFIED')
      ORDER BY o.order_datetime, o.order_id, i.id
    `);
    res.json({ rows });
  });

  return routes;
}
