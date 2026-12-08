import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";
import { insertVisitVitals, latestVisitVitals, parseVitals } from "../../repositories/consultation-vitals.js";
import { WARD_SCOPE } from "../../repositories/ward-scope.js";
import { recordPatientView } from "../../services/patient-view-log.js";

export function clinicalController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("Doctor and nurse", requireAuth);
  const noteColumns = 'subjective, objective, assessment, plan, recorded_datetime AS "recordedAt"';

  routes.get("/opd/consultation/:visitId", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Consultation access is required." });
    }
    const [patient] = await query(`
      SELECT p.patient_id AS hn, concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
             p.allergies, v.chief_complaint AS "chiefComplaint", v.status,
             (v.doctor_staff_id IS NULL OR v.doctor_staff_id = $3) AS "ownVisit"
      FROM emr.visits v JOIN emr.patients p USING (patient_id)
      WHERE v.visit_id = $1 AND v.dept_id = $2 AND v.visit_type = 'OPD'
        AND v.status IN ('WAITING', 'IN_CONSULTATION', 'PHARMACY')
    `, [req.params.visitId, staff.dept_id, staff.staff_id]);
    if (!patient) return res.status(404).json({ message: "This visit is outside your active department queue." });
    recordPatientView(req.session.user, { id: patient.hn, accountId: patient.hn });
    const medications = staff.staff_type === "DOCTOR" && patient.ownVisit && patient.status !== "PHARMACY"
      ? await query("SELECT item_id AS id, item_name AS name FROM master.catalog WHERE item_type = 'MEDICATION' ORDER BY item_name, item_id")
      : [];
    const [latestNote] = await query(`
      SELECT ${noteColumns}
      FROM emr.clinical_notes
      WHERE visit_id = $1 AND recorded_by_staff_id = $2 AND note_type = $3
      ORDER BY recorded_datetime DESC NULLS LAST, note_id DESC
      LIMIT 1
    `, [req.params.visitId, staff.staff_id, staff.staff_type === "DOCTOR" ? "OPD_NOTE" : "NURSE_NOTE"]);
    res.json({
      patient,
      latestNote: latestNote ?? null,
      latestVitals: await latestVisitVitals(query, req.params.visitId),
      medications,
      canRecord: patient.status !== "PHARMACY" && (staff.staff_type === "NURSE" || patient.ownVisit),
      canPrescribe: staff.staff_type === "DOCTOR" && patient.ownVisit && patient.status !== "PHARMACY",
    });
  });

  routes.post("/opd/consultation/:visitId", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Consultation access is required." });
    }
    if (!req.is("application/json")) return res.status(415).json({ message: "A JSON request is required." });
    const { note = {}, vitals = {}, medications = [], finish = false } = req.body ?? {};
    const fields = ["subjective", "objective", "assessment", "plan"];
    const isDoctor = staff.staff_type === "DOCTOR";
    if (!note || typeof note !== "object" || Array.isArray(note) ||
        fields.some((field) => note[field] !== undefined && (typeof note[field] !== "string" || note[field].length > 5000)) ||
        !Array.isArray(medications) || medications.length > 20 || typeof finish !== "boolean") {
      return res.status(400).json({ message: "Check the consultation fields and medication list." });
    }
    if (!isDoctor && (medications.length || finish)) {
      return res.status(403).json({ message: "Only a doctor can prescribe or finish the consultation." });
    }

    const vitalValues = parseVitals(vitals);
    if (!vitalValues) return res.status(400).json({ message: "Check the vital signs and use the precision shown in the form." });
    const hasVitals = vitalValues.some((value) => value !== null);
    const noteValues = fields.map((field) => note[field]?.trim() || null);
    const hasNote = noteValues.some(Boolean);
    if (!hasNote && !hasVitals && !medications.length && !finish) {
      return res.status(400).json({ message: "Enter a note, record vital signs, or add a medication before saving." });
    }
    const invalidMedication = medications.some((item) =>
      !item || typeof item.id !== "string" || item.id.length > 20 ||
      typeof item.quantity !== "string" || !/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(item.quantity) || Number(item.quantity) <= 0 ||
      typeof item.instructions !== "string" || !item.instructions.trim() || item.instructions.length > 2000 ||
      typeof item.frequency !== "string" || item.frequency.length > 30);
    if (invalidMedication || new Set(medications.map(({ id }) => id)).size !== medications.length) {
      return res.status(400).json({ message: "Enter a positive quantity and instructions for each distinct medication." });
    }
    const result = await accountTransaction(async (client) => {
      const [visit] = (await client.query(`
        SELECT visit_id, status, doctor_staff_id FROM emr.visits
        WHERE visit_id = $1 AND dept_id = $2 AND visit_type = 'OPD' FOR UPDATE
      `, [req.params.visitId, staff.dept_id])).rows;
      if (!visit) return { code: 404, message: "Visit not found in your department." };
      if (!["WAITING", "IN_CONSULTATION"].includes(visit.status) ||
          (isDoctor && visit.doctor_staff_id !== null && visit.doctor_staff_id !== staff.staff_id)) {
        return { code: 409, message: "This visit is no longer available for editing." };
      }

      if (medications.length) {
        const catalog = await client.query(`
          SELECT item_id FROM master.catalog WHERE item_type = 'MEDICATION' AND item_id = ANY($1)
          FOR SHARE
        `, [medications.map(({ id }) => id)]);
        if (catalog.rowCount !== medications.length) return { code: 400, message: "Select medications from the hospital catalog." };
      }

      let savedNote;
      if (hasNote) {
        const { rows } = await client.query(`
          INSERT INTO emr.clinical_notes
            (visit_id, recorded_by_staff_id, note_type, subjective, objective, assessment, plan)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING ${noteColumns}
        `, [visit.visit_id, staff.staff_id, isDoctor ? "OPD_NOTE" : "NURSE_NOTE", ...noteValues]);
        [savedNote] = rows;
      }

      const savedVitals = hasVitals ? await insertVisitVitals(client, visit.visit_id, staff.staff_id, vitalValues) : undefined;

      if (medications.length) {
        const [{ order_id: orderId }] = (await client.query(`
          INSERT INTO orders.clinical_orders (visit_id, ordered_by_staff_id, status)
          VALUES ($1, $2, 'PENDING') RETURNING order_id
        `, [visit.visit_id, staff.staff_id])).rows;
        for (const { id, quantity, instructions, frequency } of medications) {
          await client.query(`
            INSERT INTO orders.order_items (order_id, service_item_id, quantity, dosage_instruction, frequency)
            VALUES ($1, $2, $3, $4, $5)
          `, [orderId, id, quantity, instructions.trim(), frequency.trim() || null]);
        }
      }
      const status = medications.length ? "PHARMACY" : finish ? "COMPLETED" : "IN_CONSULTATION";
      await client.query(`
        UPDATE emr.visits SET status = $2, doctor_staff_id = COALESCE(doctor_staff_id, $3)
        WHERE visit_id = $1
      `, [visit.visit_id, status, isDoctor ? staff.staff_id : null]);
      return { status, savedNote, savedVitals };
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  const historyScope = `
    SELECT v.visit_id, v.patient_id
    FROM emr.visits v
    WHERE v.status = 'COMPLETED'
      AND ($3::text IS NULL OR v.patient_id = $3)
      AND (
        ($2 = 'DOCTOR' AND v.doctor_staff_id = $1)
        OR EXISTS (SELECT 1 FROM emr.clinical_notes n
                   WHERE n.visit_id = v.visit_id AND n.recorded_by_staff_id = $1)
        OR EXISTS (
          SELECT 1 FROM emr.admissions a WHERE a.visit_id = v.visit_id AND (
            ($2 = 'DOCTOR' AND EXISTS (
              SELECT 1 FROM emr.admission_care_team c WHERE c.admission_id = a.admission_id AND c.staff_id = $1
            )) OR ($2 = 'NURSE' AND EXISTS (
              SELECT 1 FROM emr.bed_shift_assignments s WHERE s.admission_id = a.admission_id AND s.nurse_staff_id = $1
            )) OR ($2 = 'NURSE' AND EXISTS (
              SELECT 1 FROM active_beds b JOIN hr.ward_staff_assignments s USING (ward_id)
              WHERE b.admission_id = a.admission_id AND s.staff_id = $1
                AND s.start_date <= CURRENT_DATE AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE)
            ))
          )
        )
      )
  `;

  routes.get(["/history", "/history/:patientId"], async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Patient care history access is required." });
    }
    const { patientId } = req.params;
    const parameters = [staff.staff_id, staff.staff_type, patientId ?? null];
    const scoped = (sql) => query(`WITH active_beds AS (${WARD_SCOPE}), history AS (${historyScope}) ${sql}`, parameters);
    const patients = await scoped(`
      SELECT p.patient_id AS hn, concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
             max(v.visit_datetime) AS "lastVisitAt"
      FROM history h JOIN emr.visits v USING (visit_id)
      JOIN emr.patients p ON p.patient_id = h.patient_id
      GROUP BY p.patient_id
      ORDER BY "lastVisitAt" DESC NULLS LAST, p.first_name_th, p.last_name_th, p.patient_id
    `);
    if (!patientId) return res.json({ patients });
    const [patient] = patients;
    if (!patient) return res.status(404).json({ message: "Patient not found in your care history." });

    recordPatientView(req.session.user, { id: patient.hn, accountId: patient.hn });
    const [visits, notes, vitals, diagnoses, labs, dispenses] = await Promise.all([
      scoped(`SELECT v.visit_id AS "Visit (VN)", v.visit_datetime AS "Visit time",
                     v.visit_type AS "Type", d.dept_name AS "Department",
                     concat_ws(' ', s.first_name_th, s.last_name_th) AS "Doctor",
                     v.chief_complaint AS "Chief complaint", v.status AS "Status"
              FROM history h JOIN emr.visits v USING (visit_id)
              LEFT JOIN hr.departments d USING (dept_id)
              LEFT JOIN hr.staff s ON s.staff_id = v.doctor_staff_id
              ORDER BY v.visit_datetime DESC NULLS LAST, v.visit_id`),
      scoped(`SELECT n.visit_id AS "Visit (VN)", n.recorded_datetime AS "Recorded", n.note_type AS "Type",
                     concat_ws(' ', s.first_name_th, s.last_name_th) AS "Recorded by",
                     n.subjective AS "Subjective", n.objective AS "Objective",
                     n.assessment AS "Assessment", n.plan AS "Plan"
              FROM history h JOIN emr.clinical_notes n USING (visit_id)
              JOIN hr.staff s ON s.staff_id = n.recorded_by_staff_id
              ORDER BY n.recorded_datetime DESC NULLS LAST, n.note_id DESC`),
      scoped(`SELECT v.visit_id AS "Visit (VN)", v.recorded_datetime AS "Recorded",
                     v.temperature AS "Temperature (°C)", v.blood_pressure_sys AS "Systolic (mmHg)",
                     v.blood_pressure_dia AS "Diastolic (mmHg)", v.pulse_rate AS "Pulse (bpm)",
                     v.respiratory_rate AS "Respiratory rate (/min)", v.spo2 AS "SpO₂ (%)",
                     v.weight AS "Weight (kg)", v.height AS "Height (cm)", v.pain_score AS "Pain score"
              FROM history h JOIN emr.vital_signs v USING (visit_id)
              ORDER BY v.recorded_datetime DESC NULLS LAST, v.vital_id DESC`),
      scoped(`SELECT d.visit_id AS "Visit (VN)", d.icd10_code AS "Code",
                     coalesce(i.description_th, i.description_en) AS "Diagnosis", d.diagnosed_datetime AS "Recorded"
              FROM history h JOIN emr.visit_diagnoses d USING (visit_id)
              JOIN master.icd10 i ON i.code = d.icd10_code
              ORDER BY d.diagnosed_datetime DESC NULLS LAST, d.diag_id DESC`),
      scoped(`SELECT o.visit_id AS "Visit (VN)", c.item_name AS "Test", i.result_summary AS "Result",
                     o.order_datetime AS "Ordered"
              FROM history h JOIN orders.clinical_orders o USING (visit_id)
              JOIN orders.order_items i USING (order_id)
              JOIN master.catalog c ON c.item_id = i.service_item_id
              WHERE c.item_type = 'LAB' AND i.result_summary IS NOT NULL
              ORDER BY o.order_datetime DESC NULLS LAST, i.item_id`),
      scoped(`SELECT o.visit_id AS "Visit (VN)", c.item_name AS "Medication", i.quantity AS "Quantity",
                     i.dosage_instruction AS "Instructions", i.frequency AS "Frequency",
                     p.dispense_datetime AS "Dispensed"
              FROM history h JOIN orders.clinical_orders o USING (visit_id)
              JOIN orders.pharmacy_dispenses p USING (order_id)
              JOIN orders.order_items i USING (order_id)
              JOIN master.catalog c ON c.item_id = i.service_item_id
              WHERE c.item_type = 'MEDICATION'
              ORDER BY p.dispense_datetime DESC NULLS LAST, p.dispense_id DESC, i.item_id`),
    ]);
    res.json({ patient, sections: { "Doctor visits": visits, "Treatment notes": notes, "Vital signs": vitals, Diagnoses: diagnoses, "Dispensed medications": dispenses, "Lab results": labs } });
  });

  return routes;
}
