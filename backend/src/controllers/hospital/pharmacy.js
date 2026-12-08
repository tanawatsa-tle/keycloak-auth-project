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
             c.item_name AS "Medication", i.quantity AS "Quantity",
             i.dosage_instruction AS "Instructions", p.allergies AS "Allergies",
             o.status AS "Status", o.order_datetime AS "Ordered"
      FROM orders.clinical_orders o JOIN orders.order_items i USING (order_id)
      JOIN master.catalog c ON c.item_id = i.service_item_id
      JOIN emr.visits v USING (visit_id) JOIN emr.patients p USING (patient_id)
      WHERE c.item_type = 'MEDICATION'
        AND NOT EXISTS (SELECT 1 FROM orders.pharmacy_dispenses pd WHERE pd.order_id = o.order_id)
        AND o.status IN ('PENDING', 'ACKNOWLEDGED', 'VERIFIED')
      ORDER BY o.order_datetime, o.order_id, i.item_id
    `);
    res.json({ rows });
  });

  return routes;
}
