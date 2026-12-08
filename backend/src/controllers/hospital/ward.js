import { hospitalController } from "./controller.js";
import { staffPages, wardStaff } from "../../constants/hospital-access.js";
import { WARD_SCOPE } from "../../repositories/ward-scope.js";

export function wardController({ query, staffFor }, requireAuth) {
  const routes = hospitalController("Ward staff", requireAuth);

  async function wardsFor(staff, page) {
    if (page === "mar" && staff.staff_type === "PHARMACIST") {
      return query("SELECT ward_id AS id, ward_name AS name FROM facility.wards ORDER BY ward_name, ward_id");
    }
    if (wardStaff.includes(staff.staff_type)) {
      return query(`
        SELECT DISTINCT w.ward_id AS id, w.ward_name AS name
        FROM facility.wards w JOIN hr.ward_staff_assignments s USING (ward_id)
        WHERE s.staff_id = $1 AND s.start_date <= CURRENT_DATE
          AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE)
        ORDER BY name, id
      `, [staff.staff_id]);
    }
    return query(`
      WITH active_beds AS (${WARD_SCOPE})
      SELECT DISTINCT w.ward_id AS id, w.ward_name AS name
      FROM facility.wards w JOIN active_beds b USING (ward_id)
      JOIN emr.admission_care_team c USING (admission_id)
      WHERE c.staff_id = $1 AND c.is_active IS TRUE ORDER BY name, id
    `, [staff.staff_id]);
  }

  routes.get(["/wards/:page", "/wards/:page/:wardId"], async (req, res) => {
    const { page, wardId } = req.params;
    if (page !== "dashboard" && page !== "mar") {
      return res.status(404).json({ message: "Ward workspace not found." });
    }
    const staff = await staffFor(req.session.user);
    if (!staffPages[page].includes(staff?.staff_type)) {
      return res.status(403).json({ message: "You do not have access to this ward workspace." });
    }
    const wards = await wardsFor(staff, page);
    if (!wardId) return res.json({ wards });
    if (!wards.some(({ id }) => String(id) === wardId)) {
      return res.status(404).json({ message: "This ward is outside your assignments." });
    }
    const allowWardPatients = wardStaff.includes(staff.staff_type) || staff.staff_type === "PHARMACIST";
    const accessibleBeds = `
      SELECT a.* FROM active_beds a
      WHERE a.ward_id = $1 AND ($2::boolean OR EXISTS (
        SELECT 1 FROM emr.admission_care_team c
        WHERE c.admission_id = a.admission_id AND c.staff_id = $3 AND c.is_active IS TRUE
      ))
    `;
    const sql = page === "dashboard" ? `
      SELECT b.bed_id AS id, r.room_number AS room, b.bed_number AS bed, b.status,
             p.patient_id AS hn, concat_ws(' ', p.first_name_th, p.last_name_th) AS patient
      FROM facility.rooms r JOIN facility.beds b USING (room_id)
      LEFT JOIN accessible_beds a USING (bed_id)
      LEFT JOIN emr.admissions m USING (admission_id)
      LEFT JOIN emr.patients p USING (patient_id)
      WHERE r.ward_id = $1 ORDER BY r.room_number, b.bed_number, b.bed_id
    ` : `
      SELECT b.bed_number AS "Bed", p.patient_id AS "Patient (HN)",
             c.item_name AS "Medication", m.scheduled_time AS "Scheduled",
             m.actual_given_time AS "Given", m.status AS "Status"
      FROM accessible_beds a JOIN facility.beds b USING (bed_id)
      JOIN emr.admissions e USING (admission_id) JOIN emr.patients p USING (patient_id)
      JOIN orders.medication_administrations m USING (admission_id)
      JOIN orders.order_items i ON i.item_id = m.order_item_id
      JOIN master.catalog c ON c.item_id = i.service_item_id
      WHERE $4::boolean OR m.status IN ('GIVEN', 'HELD', 'REFUSED')
      ORDER BY m.scheduled_time DESC, m.mar_id
    `;
    const parameters = [wardId, allowWardPatients, staff.staff_id];
    if (page === "mar") parameters.push(staff.staff_type === "NURSE");
    const rows = await query(`WITH active_beds AS (${WARD_SCOPE}), accessible_beds AS (${accessibleBeds}) ${sql}`, parameters);
    res.json({ wards, rows });
  });

  return routes;
}
