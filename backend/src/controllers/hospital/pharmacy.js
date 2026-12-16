import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";
import { recordPharmacyEvent } from "../../services/pharmacy-events.js";

const medicationFields = 'medication_id AS id, name, unit, stock, version';
const validId = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const validText = (value, length) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= length && !value.includes("\u0000");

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

  routes.get("/pharmacy/medications", async (req, res) => {
    const staff = await staffFor(req.session.user);
    const pharmacist = staffPages.pharmacy.includes(staff?.staff_type);
    if (!pharmacist && !staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Medication catalog access is required." });
    }
    const medications = await query(`
      SELECT ${pharmacist ? medicationFields : "medication_id AS id, name, unit"}
      FROM orders.medications ORDER BY lower(name), medication_id
    `);
    res.json({ medications });
  });

  async function saveMedication(req, res) {
    if (!req.is("application/json")) return res.status(415).json({ message: "A JSON request is required." });
    const editing = req.params.medicationId !== undefined;
    const id = Number(req.params.medicationId);
    const { name, unit, stock, version } = req.body ?? {};
    if (!validText(name, 200) || (!editing && !validText(unit, 40)) ||
        typeof stock !== "string" || !/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(stock) ||
        (editing && (!/^[0-9]+$/.test(req.params.medicationId) || !validId(id) || !validId(version)))) {
      return res.status(400).json({ message: "Check the medication name, unit, and stock quantity." });
    }
    try {
      const { rows: [medication] } = await accountTransaction(db => editing
        ? db.query(`
            UPDATE orders.medications SET name = $1, stock = $2, version = version + 1
            WHERE medication_id = $3 AND version = $4 RETURNING ${medicationFields}
          `, [name.trim(), stock, id, version])
        : db.query(`
            INSERT INTO orders.medications (name, unit, stock) VALUES ($1, $2, $3)
            RETURNING ${medicationFields}
          `, [name.trim(), unit.trim(), stock]));
      if (!medication) {
        return res.status(409).json({ message: "This medication changed. Refresh the inventory and try again." });
      }
      res.status(editing ? 200 : 201).json(medication);
    } catch (error) {
      if (error.constraint !== "medications_name_key") throw error;
      res.status(409).json({ message: "A medication with that name already exists." });
    }
  }

  routes.post("/pharmacy/medications", requirePharmacist, saveMedication);
  routes.put("/pharmacy/medications/:medicationId", requirePharmacist, saveMedication);

  routes.delete("/pharmacy/medications/:medicationId", requirePharmacist, async (req, res) => {
    const rawId = req.params.medicationId;
    const rawVersion = req.query.version;
    if (!/^[0-9]+$/.test(rawId) || !validId(Number(rawId)) ||
        typeof rawVersion !== "string" || !/^[0-9]+$/.test(rawVersion) || !validId(Number(rawVersion))) {
      return res.status(400).json({ message: "Check the medication ID and version." });
    }

    const referenced = { message: "This medication is referenced by a prescription and cannot be deleted." };
    try {
      const result = await accountTransaction(async (db) => {
        const id = Number(rawId);
        const { rows: [medication] } = await db.query(`
          SELECT version FROM orders.medications WHERE medication_id = $1 FOR UPDATE
        `, [id]);
        if (!medication) return { code: 404, message: "Medication not found. Refresh the inventory." };
        if (medication.version !== Number(rawVersion)) {
          return { code: 409, message: "This medication changed. Refresh the inventory and try again." };
        }

        const { rowCount } = await db.query(`
          DELETE FROM orders.medications catalog WHERE catalog.medication_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM orders.clinical_orders o
            ${takeHomeItems}
            WHERE i.medication_id IS NULL AND lower(btrim(i.item_name)) = lower(catalog.name)
              AND ${eligibleItem} AND ${pendingOrder}
          )
        `, [id]);
        return rowCount ? { id } : { code: 409, ...referenced };
      });
      if (result.code) return res.status(result.code).json({ message: result.message });
      res.json(result);
    } catch (error) {
      if (!["23001", "23503"].includes(error.code)) throw error;
      res.status(409).json(referenced);
    }
  });

  routes.get("/pharmacy", requirePharmacist, async (_req, res) => {
    const rows = await query(`
      SELECT ${prescriptionFields}, catalog.unit AS "Unit", p.allergies AS "Allergies",
             o.status AS "Status", o.order_datetime AS "Ordered"
      FROM orders.clinical_orders o
      ${takeHomeItems}
      LEFT JOIN orders.medications catalog ON catalog.medication_id = i.medication_id OR
        (i.medication_id IS NULL AND lower(btrim(i.item_name)) = lower(catalog.name))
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

      const { rows: items } = await db.query(`
        SELECT i.id, i.item_name, i.quantity,
               COALESCE(i.medication_id, legacy.medication_id) AS medication_id
        FROM orders.clinical_orders o
        ${takeHomeItems}
        LEFT JOIN orders.medications legacy
          ON i.medication_id IS NULL AND lower(btrim(i.item_name)) = lower(legacy.name)
        WHERE o.order_id = $1 AND ${eligibleItem} AND ${pendingOrder}
        ORDER BY i.id
        FOR UPDATE OF o, i
      `, [orderId]);
      if (!items.length) return { code: 409, message: "This prescription is unavailable for dispensing." };

      const unlinked = items.find((item) => item.medication_id === null);
      if (unlinked) return { code: 409, message: `Add a catalog entry for "${unlinked.item_name}" to dispense this prescription.` };

      const stockLines = [items.map(item => item.medication_id), items.map(item => item.quantity)];
      const requiredStock = `
        SELECT medication_id, SUM(quantity) AS required
        FROM unnest($1::integer[], $2::numeric[]) AS lines(medication_id, quantity)
        GROUP BY medication_id
      `;
      // Lock in catalog order so prescriptions for different visits can share medications safely.
      const { rows: stock } = await db.query(`
        SELECT m.name, m.stock >= wanted.required AS available
        FROM orders.medications m JOIN (${requiredStock}) wanted USING (medication_id)
        ORDER BY m.medication_id FOR UPDATE OF m
      `, stockLines);
      if (stock.length !== new Set(stockLines[0]).size) {
        return { code: 409, message: "A medication in this prescription is no longer available." };
      }
      const insufficient = stock.find((item) => !item.available);
      if (insufficient) return { code: 409, message: `Insufficient stock for "${insufficient.name}".` };

      await db.query(`
        UPDATE orders.medications m SET stock = m.stock - wanted.required, version = m.version + 1
        FROM (${requiredStock}) wanted WHERE m.medication_id = wanted.medication_id
      `, stockLines);

      await db.query(`
        INSERT INTO orders.pharmacy_dispenses (order_id, dispensed_by_staff_id) VALUES ($1, $2)
      `, [orderId, req.pharmacist.staff_id]);
      await db.query(`
        UPDATE orders.clinical_order_items i SET item_status = 'DISPENSED', medication_id = dispensed.medication_id
        FROM unnest($1::integer[], $2::integer[]) AS dispensed(id, medication_id)
        WHERE i.id = dispensed.id
      `, [items.map(item => item.id), stockLines[0]]);
      await db.query("UPDATE orders.clinical_orders SET status = 'COMPLETED' WHERE order_id = $1", [orderId]);
      await db.query(`
        UPDATE emr.visits v SET status = 'COMPLETED'
        WHERE v.visit_id = $1 AND v.status = 'PHARMACY' AND NOT EXISTS (
          SELECT 1 FROM orders.clinical_orders o
          ${takeHomeItems}
          WHERE o.visit_id = v.visit_id AND ${eligibleItem} AND ${pendingOrder}
        )
      `, [visit.visit_id]);
      await recordPharmacyEvent(db, orderId, "dispensed");
      return { orderId, alreadyDispensed: false };
    });

    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  return routes;
}
