import { hospitalController } from "./controller.js";

export function patientController({ query, patientFor }, requireAuth) {
  const routes = hospitalController("Patient", requireAuth);

  routes.get(["/my-health", "/my-health/:visitId"], async (req, res) => {
    res.set("Cache-Control", "no-store");
    const user = req.session.user;
    if (!user.realmRoles?.includes("patient")) {
      return res.status(403).json({ message: "Patient access is required." });
    }
    const { visitId } = req.params;
    const patient = await patientFor(user);
    if (!patient && !visitId) return res.json({ patient: null });
    if (!patient) return res.status(404).json({ message: "Visit not found in your treatment history." });

    const visitSummary = `
      SELECT v.visit_id AS id, v.visit_datetime AS "visitTime", v.visit_type AS type,
             v.status, d.dept_name AS department, v.chief_complaint AS "chiefComplaint"
      FROM emr.visits v LEFT JOIN hr.departments d USING (dept_id)
      WHERE v.patient_id = $1
    `;
    if (!visitId) {
      const visits = await query(`${visitSummary} ORDER BY v.visit_datetime DESC NULLS LAST, v.visit_id`, [patient.hn]);
      return res.json({ patient, visits });
    }

    const parameters = [patient.hn, visitId];
    const [visit] = await query(`${visitSummary} AND v.visit_id = $2`, parameters);
    if (!visit) return res.status(404).json({ message: "Visit not found in your treatment history." });

    const scoped = (sql) => query(`
      WITH patient_visit AS (
        SELECT visit_id, patient_id, doctor_staff_id FROM emr.visits WHERE patient_id = $1 AND visit_id = $2
      ), admission AS (
        SELECT a.admission_id FROM emr.admissions a JOIN patient_visit v USING (visit_id, patient_id)
      )
      ${sql}
    `, parameters);
    const [doctors, wards, diagnoses, medications, notes, vitals, labs] = await Promise.all([
      scoped(`
        SELECT s.staff_id AS id,
               coalesce(nullif(concat_ws(' ', s.first_name_th, s.last_name_th), ''),
                        concat_ws(' ', s.first_name_en, s.last_name_en)) AS name
        FROM hr.staff s JOIN (
          SELECT doctor_staff_id AS staff_id FROM patient_visit
          UNION
          SELECT c.staff_id FROM admission a JOIN emr.admission_care_team c USING (admission_id)
        ) assigned_doctors USING (staff_id)
        WHERE s.staff_type = 'DOCTOR' ORDER BY name, id
      `),
      scoped(`
        SELECT w.ward_id AS id, w.ward_name AS name
        FROM admission a JOIN emr.bed_transfers t USING (admission_id)
        JOIN facility.beds b USING (bed_id) JOIN facility.rooms r USING (room_id)
        JOIN facility.wards w USING (ward_id)
        GROUP BY w.ward_id, w.ward_name ORDER BY min(t.check_in_time), w.ward_id
      `),
      scoped(`
        SELECT d.icd10_code AS "Code", coalesce(d.diagnosis_text, nullif(i.description_en, ''), i.description_th) AS "Diagnosis",
               d.diag_type AS "Type",
               d.diagnosed_datetime AT TIME ZONE current_setting('TimeZone') AS "Recorded"
        FROM patient_visit v JOIN emr.visit_diagnoses d USING (visit_id)
        LEFT JOIN master.icd10 i ON i.code = d.icd10_code
        ORDER BY d.diagnosed_datetime DESC NULLS LAST, d.diag_id
      `),
      scoped(`
        SELECT i.item_name AS "Medication", i.quantity AS "Quantity",
               m.dosage_instruction AS "Instructions", m.frequency AS "Frequency",
               concat_ws(' ', prescriber.first_name_th, prescriber.last_name_th) AS "Prescribed by",
               concat_ws(' ', dispenser.first_name_th, dispenser.last_name_th) AS "Dispensed by",
               p.dispense_datetime AS "Dispensed"
        FROM patient_visit v JOIN orders.clinical_orders o USING (visit_id)
        JOIN orders.pharmacy_dispenses p USING (order_id)
        JOIN orders.clinical_order_items i USING (order_id)
        LEFT JOIN orders.order_med_details m ON m.order_item_id = i.id
        LEFT JOIN hr.staff prescriber ON prescriber.staff_id = o.ordered_by_staff_id
        LEFT JOIN hr.staff dispenser ON dispenser.staff_id = p.dispensed_by_staff_id
        WHERE i.item_type = 'MED'
        ORDER BY p.dispense_datetime DESC NULLS LAST, p.dispense_id DESC, i.id
      `),
      scoped(`
        SELECT n.recorded_datetime AS "Recorded", n.note_type AS "Type",
               concat_ws(' ', s.first_name_th, s.last_name_th) AS "Recorded by",
               n.subjective AS "Subjective", n.objective AS "Objective",
               n.assessment AS "Assessment", n.plan AS "Plan"
        FROM patient_visit v JOIN emr.clinical_notes n USING (visit_id)
        JOIN hr.staff s ON s.staff_id = n.recorded_by_staff_id
        ORDER BY n.recorded_datetime DESC NULLS LAST, n.note_id DESC
      `),
      scoped(`
        SELECT s.recorded_datetime AS "Recorded", s.temperature AS "Temperature (°C)",
               s.blood_pressure_sys AS "Systolic (mmHg)", s.blood_pressure_dia AS "Diastolic (mmHg)",
               s.pulse_rate AS "Pulse (bpm)", s.respiratory_rate AS "Respiratory rate (/min)",
               s.spo2 AS "SpO₂ (%)", s.weight AS "Weight (kg)", s.height AS "Height (cm)", s.pain_score AS "Pain score"
        FROM patient_visit v JOIN emr.vital_signs s USING (visit_id)
        ORDER BY s.recorded_datetime DESC NULLS LAST, s.vital_id DESC
      `),
      scoped(`
        SELECT i.item_name AS "Test", l.result_value AS "Result", o.order_datetime AS "Ordered"
        FROM patient_visit v JOIN orders.clinical_orders o USING (visit_id)
        JOIN orders.clinical_order_items i USING (order_id)
        JOIN orders.order_lab_results l ON l.order_item_id = i.id
        WHERE i.item_type = 'LAB' AND nullif(trim(l.result_value), '') IS NOT NULL
        ORDER BY o.order_datetime DESC NULLS LAST, i.id
      `),
    ]);
    res.json({ patient, visit, doctors, wards, diagnoses, medications, notes, vitals, labs });
  });

  return routes;
}
