import { randomUUID } from "node:crypto";
import { hospitalController } from "./controller.js";
import { insertVisitVitals, parseVitals } from "../../repositories/consultation-vitals.js";

export function triageController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("Nurse triage", requireAuth);

  async function requireNurse(req, res, next) {
    const staff = await staffFor(req.session.user);
    if (staff?.staff_type !== "NURSE" || staff.dept_id == null) {
      return res.status(403).json({ message: "Nurse access and a department assignment are required." });
    }
    req.triageNurseId = staff.staff_id;
    req.triageDepartmentId = staff.dept_id;
    next();
  }

  routes.get("/triage", requireNurse, async (req, res) => {
    const [[active], [queue], departments] = await Promise.all([
      query(`
        SELECT v.visit_id AS "visitId", p.patient_id AS hn,
               concat_ws(' ', p.first_name_th, p.last_name_th) AS name,
               v.chief_complaint AS "chiefComplaint"
        FROM emr.visits v JOIN emr.patients p USING (patient_id)
        WHERE v.visit_type = 'OPD' AND v.status = 'IN_TRIAGE'
          AND v.triage_nurse_staff_id = $1 AND v.dept_id = $2
      `, [req.triageNurseId, req.triageDepartmentId]),
      query(`
        SELECT count(*)::int AS waiting FROM emr.visits
        WHERE visit_type = 'OPD' AND status = 'TRIAGE_WAITING' AND dept_id = $1
      `, [req.triageDepartmentId]),
      query("SELECT dept_id AS id, dept_name AS name FROM hr.departments ORDER BY dept_name, dept_id"),
    ]);
    res.json({ active: active ?? null, waiting: queue.waiting, departments });
  });

  routes.post("/triage/next", requireNurse, async (req, res) => {
    const nurseId = req.triageNurseId;
    const result = await accountTransaction(async (client) => {
      const { rowCount: authorized } = await client.query(`
        SELECT staff_id FROM hr.staff
        WHERE staff_id = $1 AND dept_id = $2 AND staff_type = 'NURSE' AND is_active
        FOR UPDATE
      `, [nurseId, req.triageDepartmentId]);
      if (!authorized) return { message: "Your nurse assignment has changed. Reload the triage page." };
      const { rowCount } = await client.query(
        "SELECT 1 FROM emr.visits WHERE status = 'IN_TRIAGE' AND triage_nurse_staff_id = $1",
        [nurseId],
      );
      if (rowCount) return { message: "Send your current patient to a department before calling the next one." };
      const { rows: [next] } = await client.query(`
        WITH next_visit AS (
          SELECT visit_id FROM emr.visits
          WHERE visit_type = 'OPD' AND status = 'TRIAGE_WAITING' AND dept_id = $2
          ORDER BY visit_datetime ASC NULLS LAST, visit_id
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE emr.visits v SET status = 'IN_TRIAGE', triage_nurse_staff_id = $1
        FROM next_visit n WHERE v.visit_id = n.visit_id
        RETURNING v.visit_id AS "visitId"
      `, [nurseId, req.triageDepartmentId]);
      return next ?? { message: "No patients are waiting for triage in your department." };
    });
    if (result.message) return res.status(409).json(result);
    res.json(result);
  });

  routes.post("/triage/:visitId/send", requireNurse, async (req, res) => {
    const { departmentId, vitals = {} } = req.body ?? {};
    if (!Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647) {
      return res.status(400).json({ message: "Select a department." });
    }
    const vitalValues = parseVitals(vitals);
    if (!vitalValues) {
      return res.status(400).json({ message: "Check the vital signs and use the precision shown in the form." });
    }
    const result = await accountTransaction(async (client) => {
      const { rowCount } = await client.query("SELECT 1 FROM hr.departments WHERE dept_id = $1 FOR KEY SHARE", [departmentId]);
      if (!rowCount) return { code: 400, message: "Select an existing department." };
      const { rows: [visit] } = await client.query(`
        UPDATE emr.visits SET dept_id = $1, status = 'WAITING', doctor_staff_id = NULL
        WHERE visit_id = $2 AND visit_type = 'OPD' AND status = 'IN_TRIAGE' AND triage_nurse_staff_id = $3 AND dept_id = $4
        RETURNING visit_id AS "visitId"
      `, [departmentId, req.params.visitId, req.triageNurseId, req.triageDepartmentId]);
      if (!visit) return { code: 409, message: "This visit is no longer assigned to you for triage." };
      if (vitalValues.some((value) => value !== null)) {
        await insertVisitVitals(client, visit.visitId, req.triageNurseId, vitalValues);
      }
      await client.query(
        "INSERT INTO emr.opd_event_outbox (event_id, department_id) VALUES ($1, $2)",
        [randomUUID(), departmentId],
      );
      return visit;
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
  });

  return routes;
}
