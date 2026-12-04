import { defineController } from "./http-controller.js";
import pg from "pg";
import { recordPatientView } from "./patient-view-log.js";

const staffPages = {
  registration: ["WARD_CLERK", "REGISTRAR", "NURSE"],
  consultation: ["DOCTOR", "NURSE"],
  dashboard: ["NURSE", "PN", "NA", "WARD_CLERK", "DOCTOR", "PT"],
  mar: ["NURSE", "DOCTOR", "PHARMACIST"],
  pharmacy: ["PHARMACIST"],
  settings: ["HR"],
};
const wardStaff = ["NURSE", "PN", "NA", "WARD_CLERK"];

const VISITS = `
  SELECT v.visit_id AS "Visit (VN)", p.patient_id AS "Patient (HN)",
         concat_ws(' ', p.first_name_th, p.last_name_th) AS "Patient",
         d.dept_name AS "Department", v.status AS "Status", v.visit_datetime AS "Visit time"
  FROM emr.visits v
  JOIN emr.patients p USING (patient_id)
  LEFT JOIN hr.departments d USING (dept_id)
`;

const WARD_SCOPE = `
  SELECT r.ward_id, a.admission_id, t.bed_id
  FROM emr.bed_transfers t
  JOIN emr.admissions a USING (admission_id)
  JOIN facility.beds b USING (bed_id)
  JOIN facility.rooms r USING (room_id)
  WHERE t.check_out_time IS NULL AND a.status = 'ADMITTED'
`;

export function hospitalStore(connectionString) {
  const pool = connectionString && new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    options: "-c default_transaction_read_only=on",
  });

  async function query(sql, parameters = []) {
    if (!pool) throw Object.assign(new Error("Hospital data is unavailable."), { status: 503 });
    return (await pool.query(sql, parameters)).rows;
  }

  const accountPool = connectionString && new pg.Pool({
    connectionString, connectionTimeoutMillis: 3000, statement_timeout: 5000,
  });

  async function accountTransaction(work) {
    if (!accountPool) throw Object.assign(new Error("Hospital data is unavailable."), { status: 503 });
    const client = await accountPool.connect();
    try {
      await client.query("BEGIN READ WRITE");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function staffFor(user) {
    if (!user.staffId) return null;
    const [staff] = await query(`
      SELECT staff_id, staff_type, dept_id FROM hr.staff
      WHERE staff_id = $1 AND keycloak_user_id::text = $2 AND is_active IS TRUE
    `, [user.staffId, user.id]);
    return user.realmRoles?.includes(staff?.staff_type.toLowerCase()) ? staff : null;
  }

  async function patientFor(user) {
    if (!user.patientId) return null;
    const [patient] = await query(`
      SELECT patient_id AS hn, concat_ws(' ', first_name_th, last_name_th) AS name
      FROM emr.patients p
      WHERE patient_id = $1 AND keycloak_user_id::text = $2
        AND coalesce((to_jsonb(p)->>'is_active')::boolean, TRUE)
    `, [user.patientId, user.id]);
    return patient;
  }

  async function care(user, role, patientId = null) {
    if (role === "patient") {
      const patient = await patientFor(user);
      if (!patient) return { wards: [], doctors: [] };
      const rows = await query(`
        WITH active_beds AS (${WARD_SCOPE})
        SELECT w.ward_name AS ward, s.staff_id AS id,
               concat_ws(' ', s.first_name_th, s.last_name_th) AS name
        FROM active_beds b JOIN facility.wards w USING (ward_id)
        JOIN emr.admissions a USING (admission_id)
        LEFT JOIN emr.admission_care_team c ON c.admission_id = a.admission_id AND c.is_active IS TRUE
        LEFT JOIN hr.staff s ON s.staff_id = c.staff_id AND s.staff_type = 'DOCTOR' AND s.is_active IS TRUE
        WHERE a.patient_id = $1 ORDER BY w.ward_name, s.staff_id
      `, [patient.hn]);
      const doctors = new Map();
      for (const { id, name, ward } of rows) {
        if (id == null) continue;
        if (!doctors.has(id)) doctors.set(id, { id, name, wards: [] });
        const { wards } = doctors.get(id);
        if (!wards.includes(ward)) wards.push(ward);
      }
      return { wards: [...new Set(rows.map(({ ward }) => ward))], doctors: [...doctors.values()] };
    }

    const staff = await staffFor(user);
    if (staff?.staff_type !== role.toUpperCase()) return { wards: [], patients: [] };
    const patients = await query(`
      WITH active_beds AS (${WARD_SCOPE})
      SELECT p.patient_id AS id, p.patient_id AS "accountId",
             p.first_name_th AS "firstName", p.last_name_th AS "lastName",
             concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
             array_agg(DISTINCT w.ward_name ORDER BY w.ward_name) AS wards
      FROM active_beds b JOIN facility.wards w USING (ward_id)
      JOIN emr.admissions a USING (admission_id) JOIN emr.patients p USING (patient_id)
      WHERE ($3::text IS NULL OR p.patient_id = $3)
        AND CASE WHEN $2 = 'doctor' THEN EXISTS (
          SELECT 1 FROM emr.admission_care_team c
          WHERE c.admission_id = a.admission_id AND c.staff_id = $1 AND c.is_active IS TRUE
        ) ELSE EXISTS (
          SELECT 1 FROM hr.ward_staff_assignments s WHERE s.staff_id = $1 AND s.ward_id = b.ward_id
            AND s.start_date <= CURRENT_DATE AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE)
        ) END
      GROUP BY p.patient_id ORDER BY p.first_name_th, p.last_name_th, p.patient_id
    `, [staff.staff_id, role, patientId]);
    return { wards: [...new Set(patients.flatMap(({ wards }) => wards))], patients };
  }

  async function summary() {
    const [[counts], staffByType] = await Promise.all([
      query(`
        SELECT (SELECT count(*) FROM (
                 SELECT keycloak_user_id FROM hr.staff WHERE keycloak_user_id IS NOT NULL
                 UNION
                 SELECT keycloak_user_id FROM emr.patients WHERE keycloak_user_id IS NOT NULL
               ) AS accounts)::int AS total,
               (SELECT count(*) FROM hr.staff WHERE staff_type = 'DOCTOR' AND is_active IS TRUE)::int AS doctors,
               (SELECT count(*) FROM hr.staff)::int AS staff,
               (SELECT count(*) FROM emr.patients)::int AS patients,
               (SELECT count(*) FROM facility.wards)::int AS wards
      `),
      query(`
        SELECT staff_type AS type, count(*)::int AS total,
               (count(*) FILTER (WHERE is_active IS TRUE))::int AS active,
               (count(*) FILTER (WHERE keycloak_user_id IS NOT NULL))::int AS linked
        FROM hr.staff GROUP BY staff_type ORDER BY staff_type
      `),
    ]);
    return { ...counts, staffByType };
  }

  return { query, staffFor, patientFor, care, summary, accountTransaction };
}

export function hospitalController({ query, staffFor, patientFor, accountTransaction }, requireAuth) {
  const routes = defineController("Hospital", {
    prefix: "/api/hospital",
    security: "session",
    middleware: [requireAuth, (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    }],
    onError(error, res) {
      console.error("Hospital database request failed:", error.code ?? error.name);
      res.status(503).json({ message: "Hospital data is temporarily unavailable." });
    },
  });

  routes.get("/access", async (req, res) => {
    const user = req.session.user;
    const staff = await staffFor(user);
    const pages = Object.keys(staffPages).filter((page) => staffPages[page].includes(staff?.staff_type));
    if (staffPages.consultation.includes(staff?.staff_type)) pages.push("history");
    if (user.isAdmin && !pages.includes("settings")) pages.push("settings");
    if (user.realmRoles?.includes("patient")) pages.push("health");
    res.json({ pages, staffType: staff?.staff_type ?? null });
  });

  routes.post("/opd/:page", async (req, res) => {
    const { page } = req.params;
    if (page !== "registration" && page !== "consultation") {
      return res.status(404).json({ message: "OPD workspace not found." });
    }
    const staff = await staffFor(req.session.user);
    if (!staffPages[page].includes(staff?.staff_type)) {
      return res.status(403).json({ message: "You do not have access to this OPD workspace." });
    }
    const search = page === "registration" && typeof req.body?.search === "string" ? req.body.search.trim().slice(0, 20) : "";
    const rows = await query(`${VISITS}
      WHERE v.visit_type = 'OPD' AND v.dept_id = $1
        AND v.status IN ('WAITING', 'IN_CONSULTATION', 'PHARMACY')
        AND ($2 = '' OR p.patient_id = $2 OR ($3 = 'registration' AND p.national_id = $2))
      ORDER BY v.visit_datetime DESC, v.visit_id
    `, [staff.dept_id, search, page]);
    res.json({ rows });
  });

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
    res.json({
      patient,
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
    const { note = {}, medications = [], finish = false } = req.body ?? {};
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

    const noteValues = fields.map((field) => note[field]?.trim() || null);
    const hasNote = noteValues.some(Boolean);
    if (!hasNote && !medications.length && !finish) {
      return res.status(400).json({ message: "Enter a note or add a medication before saving." });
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

      if (hasNote) await client.query(`
        INSERT INTO emr.clinical_notes
          (visit_id, recorded_by_staff_id, note_type, subjective, objective, assessment, plan)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [visit.visit_id, staff.staff_id, isDoctor ? "OPD_NOTE" : "NURSE_NOTE", ...noteValues]);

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
      return { status };
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  const historyScope = `
    SELECT v.visit_id, v.patient_id
    FROM emr.visits v
    WHERE ($3::text IS NULL OR v.patient_id = $3)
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
      SELECT p.patient_id AS hn, concat_ws(' ', p.first_name_th, p.last_name_th) AS name
      FROM emr.patients p WHERE EXISTS (SELECT 1 FROM history h WHERE h.patient_id = p.patient_id)
      ORDER BY p.first_name_th, p.last_name_th, p.patient_id
    `);
    if (!patientId) return res.json({ patients });
    const [patient] = patients;
    if (!patient) return res.status(404).json({ message: "Patient not found in your care history." });

    recordPatientView(req.session.user, { id: patient.hn, accountId: patient.hn });
    const [visits, notes, diagnoses, labs, dispenses] = await Promise.all([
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
    res.json({ patient, sections: { "Doctor visits": visits, "Treatment notes": notes, Diagnoses: diagnoses, "Dispensed medications": dispenses, "Lab results": labs } });
  });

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

  routes.get("/settings", async (req, res) => {
    const user = req.session.user;
    if (!user.isAdmin && (await staffFor(user))?.staff_type !== "HR") {
      return res.status(403).json({ message: "Administrator or HR access is required." });
    }
    const [staff, departments, wards, rooms, catalog] = await Promise.all([
      query(`SELECT concat_ws(' ', s.first_name_th, s.last_name_th) AS "Staff", s.staff_type AS "Role",
                    d.dept_name AS "Department", s.is_active AS "Active"
             FROM hr.staff s LEFT JOIN hr.departments d USING (dept_id) ORDER BY s.staff_id`),
      query(`SELECT dept_id AS "Department ID", dept_name AS "Department" FROM hr.departments ORDER BY dept_id`),
      query(`SELECT w.ward_name AS "Ward", w.ward_type AS "Type", d.dept_name AS "Department"
             FROM facility.wards w LEFT JOIN hr.departments d USING (dept_id) ORDER BY w.ward_name`),
      query(`SELECT w.ward_name AS "Ward", r.room_number AS "Room", r.room_type AS "Type",
                    r.daily_rate AS "Daily rate", count(b.bed_id) AS "Beds"
             FROM facility.rooms r JOIN facility.wards w USING (ward_id)
             LEFT JOIN facility.beds b USING (room_id) GROUP BY w.ward_name, r.room_id ORDER BY w.ward_name, r.room_number`),
      query(`SELECT item_id AS "Code", item_name AS "Item", item_type AS "Type", unit_price AS "Price"
             FROM master.catalog ORDER BY item_type, item_name, item_id`),
    ]);
    res.json({ sections: { Staff: staff, Departments: departments, Wards: wards, Rooms: rooms, Catalog: catalog } });
  });

  routes.get(["/my-health", "/my-health/:visitId"], async (req, res) => {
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
    const [doctors, wards, diagnoses, medications] = await Promise.all([
      scoped(`
        SELECT s.staff_id AS id,
               coalesce(nullif(concat_ws(' ', s.first_name_en, s.last_name_en), ''),
                        concat_ws(' ', s.first_name_th, s.last_name_th)) AS name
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
        SELECT d.icd10_code AS "Code", coalesce(nullif(i.description_en, ''), i.description_th) AS "Diagnosis",
               d.diag_type AS "Type", d.diagnosed_datetime AS "Recorded"
        FROM patient_visit v JOIN emr.visit_diagnoses d USING (visit_id)
        JOIN master.icd10 i ON i.code = d.icd10_code
        ORDER BY d.diagnosed_datetime DESC NULLS LAST, d.diag_id
      `),
      scoped(`
        SELECT c.item_name AS "Medication", i.quantity AS "Quantity",
               i.dosage_instruction AS "Instructions", i.frequency AS "Frequency",
               max(p.dispense_datetime) AS "Dispensed"
        FROM patient_visit v JOIN orders.clinical_orders o USING (visit_id)
        JOIN orders.pharmacy_dispenses p USING (order_id)
        JOIN orders.order_items i USING (order_id) JOIN master.catalog c ON c.item_id = i.service_item_id
        WHERE c.item_type = 'MEDICATION'
        GROUP BY i.item_id, c.item_name ORDER BY "Dispensed" DESC NULLS LAST, i.item_id
      `),
    ]);
    res.json({ visit, doctors, wards, diagnoses, medications });
  });

  return routes;
}
