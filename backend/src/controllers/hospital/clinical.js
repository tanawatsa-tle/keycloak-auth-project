import { checkedPrivacy } from "../../services/patient-privacy.js";
import { recordOpdEvent } from "../../opd-events.js";
import { recordPharmacyEvent } from "../../services/pharmacy-events.js";
import { randomBytes } from "node:crypto";
import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";
import { insertVisitVitals, latestVisitVitals, parseVitals } from "../../repositories/consultation-vitals.js";
import { WARD_SCOPE } from "../../repositories/ward-scope.js";
import { recordPatientView } from "../../services/patient-view-log.js";

export function clinicalController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("Doctor and nurse", requireAuth);
  const noteColumns = 'subjective, objective, assessment, plan, recorded_datetime AS "recordedAt"';

  routes.get("/icd10", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Consultation access is required." });
    }
    const { search = "" } = req.query;
    if (typeof search !== "string" || search.length > 100 || search.includes("\u0000")) {
      return res.status(400).json({ message: "Enter an ICD-10 search of up to 100 characters." });
    }
    const codes = await query(`
      SELECT code, description_th AS "descriptionTh", description_en AS "descriptionEn"
      FROM master.icd10
      WHERE strpos(lower(code), lower($1)) > 0
        OR strpos(lower(description_th), lower($1)) > 0
        OR strpos(lower(description_en), lower($1)) > 0
      ORDER BY CASE WHEN upper(code) = upper($1) THEN 0 ELSE 1 END, code
      LIMIT 30
    `, [search.trim()]);
    res.json({ codes });
  });

  routes.get("/opd/consultation/:visitId", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Consultation access is required." });
    }
    const [patient] = await query(`
      SELECT p.patient_id AS hn, concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
             v.visit_id AS "visitId", to_char(p.dob, 'YYYY-MM-DD') AS "dateOfBirth",
             extract(year FROM age((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Bangkok')::date, p.dob))::int AS age,
             p.gender, p.blood_type AS "bloodType", p.rh_factor AS "rhFactor",
             p.phone_cipher, p.national_id_cipher,
             p.allergies, v.chief_complaint AS "chiefComplaint", v.status,
             a.admission_id AS "admissionId", a.status AS "admissionStatus",
             (v.doctor_staff_id = $3) AS "ownVisit"
      FROM emr.visits v JOIN emr.patients p USING (patient_id)
      LEFT JOIN emr.admissions a ON a.visit_id = v.visit_id
      WHERE v.visit_id = $1 AND v.dept_id = $2 AND v.visit_type = 'OPD'
        AND v.doctor_staff_id = $3
        AND (v.status IN ('IN_CONSULTATION', 'PHARMACY') OR a.admission_id IS NOT NULL)
    `, [req.params.visitId, staff.dept_id, staff.staff_id]);
    if (!patient) return res.status(404).json({ message: "This visit is unavailable for your consultation." });
    recordPatientView(req.session.user, { id: patient.hn, accountId: patient.hn });
    const canRecord = patient.status === "IN_CONSULTATION" && patient.ownVisit;
    const canPrescribe = canRecord;
    const [latestNote] = await query(`
      SELECT ${noteColumns}
      FROM emr.clinical_notes
      WHERE visit_id = $1 AND recorded_by_staff_id = $2 AND note_type = $3
      ORDER BY recorded_datetime DESC NULLS LAST, note_id DESC
      LIMIT 1
    `, [req.params.visitId, staff.staff_id, "OPD_NOTE"]);
    const { hn, phone_cipher, national_id_cipher, ...details } = patient;
    let contact = {};
    if (phone_cipher || national_id_cipher) {
      const keys = await checkedPrivacy(query);
      const { phone, nationalId } = keys.present({ id: hn, phone_cipher, national_id_cipher });
      contact = { phone, nationalId };
    }
    res.json({
      patient: { hn, ...details, ...contact },
      latestNote: latestNote ?? null,
      latestVitals: await latestVisitVitals(query, req.params.visitId),
      diagnoses: await query(`
        SELECT d.diag_id AS id, d.icd10_code AS code,
               coalesce(d.diagnosis_text, i.description_th, i.description_en) AS text,
               d.diagnosed_datetime AT TIME ZONE current_setting('TimeZone') AS "recordedAt"
        FROM emr.visit_diagnoses d LEFT JOIN master.icd10 i ON i.code = d.icd10_code
        WHERE d.visit_id = $1
        ORDER BY d.diagnosed_datetime DESC NULLS LAST, d.diag_id DESC
      `, [req.params.visitId]),
      canRecord,
      canPrescribe,
    });
  });

  routes.post("/opd/consultation/:visitId", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (!staffPages.consultation.includes(staff?.staff_type)) {
      return res.status(403).json({ message: "Consultation access is required." });
    }
    if (!req.is("application/json")) return res.status(415).json({ message: "A JSON request is required." });
    const body = req.body ?? {};
    const { note = {}, vitals = {}, diagnosis = "", icd10Code = "", orderItems = body.medications ?? [], finish = false, admit = false } = body;
    const itemType = body.itemType ?? (body.orderType === "IN_HOSPITAL" ? "LAB" : "MED");
    const isLab = itemType === "LAB";
    const isMed = itemType === "MED";
    const fields = ["subjective", "objective", "assessment", "plan"];
    if (!note || typeof note !== "object" || Array.isArray(note) ||
        fields.some((field) => note[field] !== undefined && (typeof note[field] !== "string" || note[field].length > 5000)) ||
        !["MED", "LAB", "PROCEDURE"].includes(itemType) || !Array.isArray(orderItems) || orderItems.length > 20 ||
        typeof finish !== "boolean" || typeof admit !== "boolean" || (admit && (finish || orderItems.length))) {
      return res.status(400).json({ message: "Check the consultation fields and order items." });
    }

    if (typeof diagnosis !== "string" || diagnosis.length > 2000 || diagnosis.includes("\u0000")) {
      return res.status(400).json({ message: "Enter a diagnosis of up to 2,000 characters." });
    }
    const diagnosisText = diagnosis.trim();
    if (typeof icd10Code !== "string" || icd10Code.trim().length > 10 || icd10Code.includes("\u0000")) {
      return res.status(400).json({ message: "Choose a valid ICD-10 code." });
    }
    const diagnosisCode = icd10Code.trim() || null;
    const vitalValues = parseVitals(vitals);
    if (!vitalValues) return res.status(400).json({ message: "Check the vital signs and use the precision shown in the form." });
    const hasVitals = vitalValues.some((value) => value !== null);
    const noteValues = fields.map((field) => note[field]?.trim() || null);
    const hasNote = noteValues.some(Boolean);
    if (!hasNote && !hasVitals && !diagnosisText && !diagnosisCode && !orderItems.length && !finish && !admit) {
      return res.status(400).json({ message: "Enter a note, vital signs, a diagnosis, an ICD-10 code, or an order item before saving." });
    }
    const invalidItem = orderItems.some((item) => {
      if (!item || typeof item.name !== "string" || !item.name.trim() || item.name.trim().length > 200) return true;
      if (isLab) return item.tubeColor !== undefined && (typeof item.tubeColor !== "string" || item.tubeColor.length > 30);
      if (!isMed) return false;
      const medType = item.medType ?? (body.itemType === undefined ? "TAKE_HOME" : null);
      return !["INJECTION", "TAKE_HOME"].includes(medType) ||
        (item.medicationId != null && (medType !== "TAKE_HOME" || !Number.isInteger(item.medicationId) ||
          item.medicationId < 1 || item.medicationId > 2147483647)) ||
        typeof item.quantity !== "string" || !/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(item.quantity) || Number(item.quantity) <= 0 ||
        typeof item.instructions !== "string" || !item.instructions.trim() || item.instructions.length > 2000 ||
        typeof item.frequency !== "string" || item.frequency.length > 30 ||
        (item.dosePerTime !== undefined && (typeof item.dosePerTime !== "string" || item.dosePerTime.length > 100)) ||
        (item.route && !(medType === "INJECTION" ? ["IV", "IM", "SC"] : ["ORAL"]).includes(item.route));
    });
    if (invalidItem) {
      return res.status(400).json({ message: "Check the name and details for each order item." });
    }
    const takeHome = (item) => isMed && (item.medType ?? "TAKE_HOME") === "TAKE_HOME";
    const sendToPharmacy = orderItems.some(takeHome);
    const result = await accountTransaction(async (client) => {
      const [visit] = (await client.query(`
        SELECT visit_id, status, doctor_staff_id FROM emr.visits
        WHERE visit_id = $1 AND dept_id = $2 AND visit_type = 'OPD' FOR UPDATE
      `, [req.params.visitId, staff.dept_id])).rows;
      if (!visit) return { code: 404, message: "Visit not found in your department." };
      if (admit && visit.doctor_staff_id === staff.staff_id) {
        const { rows: [existing] } = await client.query(`
          SELECT admission_id AS "admissionId", status AS "admissionStatus"
          FROM emr.admissions WHERE visit_id = $1
        `, [visit.visit_id]);
        if (existing) return { ...existing, status: visit.status };
      }
      if (visit.status !== "IN_CONSULTATION" ||
          visit.doctor_staff_id !== staff.staff_id) {
        return { code: 409, message: "This visit is no longer available for editing." };
      }

      const medicationIds = [...new Set(orderItems.filter(takeHome).map(item => item.medicationId).filter(id => id != null))];
      const medications = new Map();
      if (medicationIds.length) {
        const { rows } = await client.query(`
          SELECT medication_id, name FROM orders.medications WHERE medication_id = ANY($1::integer[])
        `, [medicationIds]);
        for (const medication of rows) medications.set(medication.medication_id, medication.name);
        if (medications.size !== medicationIds.length) {
          return { code: 400, message: "Choose a medication from the catalog." };
        }
      }

      let savedDiagnosis;
      if (diagnosisText || diagnosisCode) {
        let catalogText;
        if (diagnosisCode) {
          const { rows: [entry] } = await client.query(`
            SELECT coalesce(description_th, description_en) AS text
            FROM master.icd10 WHERE code = $1
          `, [diagnosisCode]);
          if (!entry) return { code: 400, message: "Choose a valid ICD-10 code." };
          catalogText = entry.text;
        }
        const { rows } = await client.query(`
          INSERT INTO emr.visit_diagnoses (visit_id, diagnosis_text, icd10_code, diag_type, diagnosed_by_staff_id)
          VALUES ($1, $2, $3, NULL, $4)
          RETURNING diag_id AS id, icd10_code AS code, diagnosis_text AS text,
                    diagnosed_datetime AT TIME ZONE current_setting('TimeZone') AS "recordedAt"
        `, [visit.visit_id, diagnosisText || null, diagnosisCode, staff.staff_id]);
        savedDiagnosis = { ...rows[0], text: rows[0].text ?? catalogText };
      }

      let savedNote;
      if (hasNote) {
        const { rows } = await client.query(`
          INSERT INTO emr.clinical_notes
            (visit_id, recorded_by_staff_id, note_type, subjective, objective, assessment, plan)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING ${noteColumns}
        `, [visit.visit_id, staff.staff_id, "OPD_NOTE", ...noteValues]);
        [savedNote] = rows;
      }

      const savedVitals = hasVitals ? await insertVisitVitals(client, visit.visit_id, staff.staff_id, vitalValues) : undefined;

      const orderIds = new Map();
      for (const entry of orderItems) {
        const orderType = takeHome(entry) ? "TAKE_HOME" : "IN_HOSPITAL";
        if (!orderIds.has(orderType)) {
          const { rows: [order] } = await client.query(`
            INSERT INTO orders.clinical_orders (visit_id, ordered_by_staff_id, order_type, status)
            VALUES ($1, $2, $3, 'PENDING') RETURNING order_id
          `, [visit.visit_id, staff.staff_id, orderType]);
          orderIds.set(orderType, order.order_id);
          if (orderType === "TAKE_HOME") await recordPharmacyEvent(client, order.order_id, "order.created");
        }
        const { name, quantity, instructions, frequency, tubeColor, dosePerTime, route } = entry;
        const medicationId = takeHome(entry) ? entry.medicationId ?? null : null;
        const { rows: [item] } = await client.query(`
          INSERT INTO orders.clinical_order_items (order_id, item_name, item_type, quantity, medication_id)
          VALUES ($1, $2, $3, $4, $5) RETURNING id
        `, [orderIds.get(orderType), medications.get(medicationId) ?? name.trim(), itemType, isMed ? quantity : 1, medicationId]);
        if (isLab) {
          await client.query(`
            INSERT INTO orders.order_lab_results (order_item_id, tube_color) VALUES ($1, $2)
          `, [item.id, tubeColor?.trim() || null]);
        } else if (isMed) {
          const medType = takeHome(entry) ? "TAKE_HOME" : "INJECTION";
          await client.query(`
            INSERT INTO orders.order_med_details
              (order_item_id, type, dose_per_time, frequency, dosage_instruction, route)
            VALUES ($1, $2, $3, $4, $5, $6)
          `, [item.id, medType, dosePerTime?.trim() || null, frequency.trim() || null,
            instructions.trim(), route || (medType === "TAKE_HOME" ? "ORAL" : null)]);
        }
      }
      let admission;
      if (admit) {
        const admissionId = "AN-" + randomBytes(8).toString("hex").toUpperCase();
        const { rows } = await client.query(`
          INSERT INTO emr.admissions (admission_id, visit_id, patient_id, admit_datetime, status)
          SELECT $1, visit_id, patient_id, NULL, 'REQUESTED' FROM emr.visits WHERE visit_id = $2
          RETURNING admission_id AS "admissionId", status AS "admissionStatus"
        `, [admissionId, visit.visit_id]);
        [admission] = rows;
        await client.query(`
          INSERT INTO emr.admission_care_team (admission_id, staff_id, care_role)
          VALUES ($1, $2, 'ATTENDING_DOCTOR')
        `, [admissionId, staff.staff_id]);
        await client.query(`
          UPDATE orders.clinical_orders SET admission_id = $1
          WHERE visit_id = $2 AND order_type = 'IN_HOSPITAL' AND admission_id IS NULL
        `, [admissionId, visit.visit_id]);
      }
      const status = sendToPharmacy ? "PHARMACY" : finish || admit ? "COMPLETED" : "IN_CONSULTATION";
      await client.query(`
        UPDATE emr.visits SET status = $2, doctor_staff_id = COALESCE(doctor_staff_id, $3)
        WHERE visit_id = $1
      `, [visit.visit_id, status, staff.staff_id]);
      if (status !== "IN_CONSULTATION") await recordOpdEvent(client, staff.dept_id, "opd.doctor.changed");
      return { status, savedNote, savedVitals, savedDiagnosis, ...admission };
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
    if (!staffPages.history.includes(staff?.staff_type)) {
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
                     coalesce(d.diagnosis_text, i.description_th, i.description_en) AS "Diagnosis",
                     d.diagnosed_datetime AT TIME ZONE current_setting('TimeZone') AS "Recorded"
              FROM history h JOIN emr.visit_diagnoses d USING (visit_id)
              LEFT JOIN master.icd10 i ON i.code = d.icd10_code
              ORDER BY d.diagnosed_datetime DESC NULLS LAST, d.diag_id DESC`),
      scoped(`SELECT o.visit_id AS "Visit (VN)", i.item_name AS "Test", l.result_value AS "Result",
                     o.order_datetime AS "Ordered"
              FROM history h JOIN orders.clinical_orders o USING (visit_id)
              JOIN orders.clinical_order_items i USING (order_id)
              JOIN orders.order_lab_results l ON l.order_item_id = i.id
              WHERE i.item_type = 'LAB' AND l.result_value IS NOT NULL
              ORDER BY o.order_datetime DESC NULLS LAST, i.id`),
      scoped(`SELECT o.visit_id AS "Visit (VN)", i.item_name AS "Medication", i.quantity AS "Quantity",
                     m.dosage_instruction AS "Instructions", m.frequency AS "Frequency",
                     p.dispense_datetime AS "Dispensed"
              FROM history h JOIN orders.clinical_orders o USING (visit_id)
              JOIN orders.pharmacy_dispenses p USING (order_id)
              JOIN orders.clinical_order_items i USING (order_id)
              LEFT JOIN orders.order_med_details m ON m.order_item_id = i.id
              WHERE i.item_type = 'MED'
              ORDER BY p.dispense_datetime DESC NULLS LAST, p.dispense_id DESC, i.id`),
    ]);
    res.json({ patient, sections: { "Doctor visits": visits, "Treatment notes": notes, "Vital signs": vitals, Diagnoses: diagnoses, "Dispensed medications": dispenses, "Lab results": labs } });
  });

  return routes;
}
