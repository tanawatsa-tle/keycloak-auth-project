import { randomUUID } from "node:crypto";
import { opdDivisionId, opdTriageDepartmentId } from "../../constants/hospital-access.js";
import { hospitalController } from "./controller.js";
import { insertVisitVitals, parseVitals } from "../../repositories/consultation-vitals.js";

const screening = { stage: "screening", waiting: "TRIAGE_WAITING", active: "IN_TRIAGE" };
const measurement = { stage: "vitals", waiting: "VITALS_WAITING", active: "IN_VITALS" };
const triageDestinations = `
  SELECT dept_id AS id, dept_name AS name FROM hr.departments
  WHERE parent_id = $1 AND dept_id <> $2
`;

function recordOpdEvent(client, departmentId, type) {
  return client.query(
    "INSERT INTO emr.opd_event_outbox (event_id, department_id, event_type) VALUES ($1, $2, $3)",
    [randomUUID(), departmentId, type],
  );
}

export function triageController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("Nurse triage", requireAuth);

  async function requireNurse(req, res, next) {
    const staff = await staffFor(req.session.user);
    if (staff?.staff_type !== "NURSE" || staff.division_id !== opdDivisionId) {
      return res.status(403).json({ message: "An OPD nurse assignment is required." });
    }
    req.nurse = staff;
    req.queue = staff.dept_id === opdTriageDepartmentId ? screening : measurement;
    next();
  }

  routes.get("/triage", requireNurse, async (req, res) => {
    const { nurse, queue } = req;
    const [[active], [count], departments] = await Promise.all([
      query(`
        SELECT v.visit_id AS "visitId", p.patient_id AS hn,
               concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
               v.chief_complaint AS "chiefComplaint"
        FROM emr.visits v JOIN emr.patients p USING (patient_id)
        WHERE v.visit_type = 'OPD' AND v.status = $3
          AND v.triage_nurse_staff_id = $1 AND v.dept_id = $2
      `, [nurse.staff_id, nurse.dept_id, queue.active]),
      query(`
        SELECT count(*)::int AS waiting FROM emr.visits
        WHERE visit_type = 'OPD' AND status = $2 AND dept_id = $1
      `, [nurse.dept_id, queue.waiting]),
      queue === screening
        ? query(`${triageDestinations} ORDER BY dept_name, dept_id`, [opdDivisionId, opdTriageDepartmentId])
        : [],
    ]);
    res.json({ active: active ?? null, waiting: count.waiting, departments, stage: queue.stage, department: nurse.dept_name });
  });

  routes.post("/triage/next", requireNurse, async (req, res) => {
    const { nurse, queue } = req;
    const result = await accountTransaction(async (client) => {
      const { rowCount: authorized } = await client.query(`
        SELECT staff_id FROM hr.staff
        WHERE staff_id = $1 AND dept_id = $2 AND staff_type = 'NURSE' AND is_active
        FOR UPDATE
      `, [nurse.staff_id, nurse.dept_id]);
      if (!authorized) return { message: "Your nurse assignment has changed. Reload the queue." };
      const { rowCount } = await client.query(
        "SELECT 1 FROM emr.visits WHERE status IN ('IN_TRIAGE', 'IN_VITALS') AND triage_nurse_staff_id = $1",
        [nurse.staff_id],
      );
      if (rowCount) return { message: "Finish your current patient before calling the next one." };
      const { rows: [next] } = await client.query(`
        WITH next_visit AS (
          SELECT visit_id FROM emr.visits
          WHERE visit_type = 'OPD' AND status = $3 AND dept_id = $2
          ORDER BY coalesce(opd_queue_entered_at, visit_datetime) ASC NULLS LAST, visit_id
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE emr.visits v SET status = $4, triage_nurse_staff_id = $1
        FROM next_visit n WHERE v.visit_id = n.visit_id
        RETURNING v.visit_id AS "visitId"
      `, [nurse.staff_id, nurse.dept_id, queue.waiting, queue.active]);
      return next ?? { message: "No patients are waiting in this queue." };
    });
    if (result.message) return res.status(409).json(result);
    res.json(result);
  });

  routes.post("/triage/:visitId/send", requireNurse, async (req, res) => {
    if (req.queue !== screening) return res.status(403).json({ message: "Only an OPD screening nurse can assign a destination." });
    const { departmentId, subject } = req.body ?? {};
    if (!Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647 || departmentId === opdTriageDepartmentId) {
      return res.status(400).json({ message: "Select a department." });
    }
    const complaint = typeof subject === "string" ? subject.trim() : "";
    if (!complaint || complaint.length > 2000 || complaint.includes("\0")) {
      return res.status(400).json({ message: "Enter a subject or chief complaint (up to 2,000 characters)." });
    }
    const result = await accountTransaction(async (client) => {
      const { rowCount } = await client.query(`${triageDestinations} AND dept_id = $3 FOR KEY SHARE`,
        [opdDivisionId, opdTriageDepartmentId, departmentId]);
      if (!rowCount) return { code: 400, message: "Select an OPD department." };
      const { rows: [visit] } = await client.query(`
        UPDATE emr.visits
        SET dept_id = $1, status = 'VITALS_WAITING', doctor_staff_id = NULL, triage_nurse_staff_id = NULL,
            chief_complaint = $5, opd_queue_entered_at = CURRENT_TIMESTAMP
        WHERE visit_id = $2 AND visit_type = 'OPD' AND status = 'IN_TRIAGE' AND triage_nurse_staff_id = $3 AND dept_id = $4
        RETURNING visit_id AS "visitId"
      `, [departmentId, req.params.visitId, req.nurse.staff_id, req.nurse.dept_id, complaint]);
      if (!visit) return { code: 409, message: "This visit is no longer assigned to you for screening." };
      await recordOpdEvent(client, departmentId, "opd.triage.completed");
      return visit;
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  routes.post("/triage/:visitId/vitals", requireNurse, async (req, res) => {
    if (req.queue !== measurement) return res.status(403).json({ message: "Only the department nurse can complete this step." });
    const vitalValues = parseVitals(req.body?.vitals);
    if (!vitalValues || vitalValues.every((value) => value === null)) {
      return res.status(400).json({ message: "Enter at least one valid vital sign." });
    }
    const result = await accountTransaction(async (client) => {
      const { rows: [visit] } = await client.query(`
        UPDATE emr.visits SET status = 'WAITING', opd_queue_entered_at = CURRENT_TIMESTAMP
        WHERE visit_id = $1 AND visit_type = 'OPD' AND status = 'IN_VITALS' AND dept_id = $2 AND triage_nurse_staff_id = $3
        RETURNING visit_id AS "visitId"
      `, [req.params.visitId, req.nurse.dept_id, req.nurse.staff_id]);
      if (!visit) return null;
      await insertVisitVitals(client, visit.visitId, req.nurse.staff_id, vitalValues);
      await recordOpdEvent(client, req.nurse.dept_id, "opd.doctor_queue.ready");
      return visit;
    });
    if (!result) return res.status(409).json({ message: "This visit is no longer assigned to you for vital signs." });
    res.json(result);
  });

  return routes;
}
