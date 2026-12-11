import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";

const VISITS = `
  SELECT v.visit_id AS "Visit (VN)", p.patient_id AS "Patient (HN)",
         concat_ws(' ', p.first_name_th, p.last_name_th) AS "Patient",
         d.dept_name AS "Department", v.status AS "Status", v.visit_datetime AS "Visit time"
  FROM emr.visits v
  JOIN emr.patients p USING (patient_id)
  LEFT JOIN hr.departments d USING (dept_id)
`;


export function opdQueueController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("OPD registration and queue", requireAuth);

  routes.post("/opd/consultation/queue/next", async (req, res) => {
    const staff = await staffFor(req.session.user);
    if (staff?.staff_type !== "DOCTOR") {
      return res.status(403).json({ message: "Only a doctor can advance the consultation queue." });
    }
    const result = await accountTransaction(async (client) => {
      // Serialize advances within the department, including when no visit is active yet.
      await client.query("SELECT dept_id FROM hr.departments WHERE dept_id = $1 FOR UPDATE", [staff.dept_id]);
      const { rowCount: active } = await client.query(`
        SELECT 1 FROM emr.visits
        WHERE dept_id = $1 AND visit_type = 'OPD' AND status = 'IN_CONSULTATION'
        LIMIT 1
      `, [staff.dept_id]);
      if (active) return { code: 409, message: "A visit is already in consultation in this department." };
      const { rows: [next] } = await client.query(`
        WITH next_visit AS (
          SELECT visit_id FROM emr.visits
          WHERE dept_id = $1 AND visit_type = 'OPD' AND status = 'WAITING'
          ORDER BY coalesce(opd_queue_entered_at, visit_datetime) ASC NULLS LAST, visit_id
          LIMIT 1 FOR UPDATE
        )
        UPDATE emr.visits v
        SET status = 'IN_CONSULTATION', doctor_staff_id = $2
        FROM next_visit n WHERE v.visit_id = n.visit_id
        RETURNING v.visit_id AS "visitId"
      `, [staff.dept_id, staff.staff_id]);
      return next ?? { code: 409, message: "There are no waiting visits in this department." };
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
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
    const search = page === "registration" && typeof req.body?.search === "string" ? req.body.search.trim().slice(0, 200) : "";
    const hn = search.match(/^HN(?:\s*:\s*|\s+)(\S{1,20})$/i)?.[1] ?? search;
    const globalRegistration = page === "registration" && staffPages.patients.includes(staff.staff_type);
    const rows = await query(`${VISITS}
      WHERE v.visit_type = 'OPD' AND ($4 OR v.dept_id = $1)
        AND (v.status IN ('WAITING', 'IN_CONSULTATION', 'PHARMACY')
             OR ($3 = 'registration' AND v.status IN ('TRIAGE_WAITING', 'IN_TRIAGE', 'VITALS_WAITING', 'IN_VITALS')))
        AND ($2 = '' OR (upper(p.patient_id) = upper($5) OR p.national_id = $2
             OR strpos(lower(concat_ws(' ', p.first_name_th, p.last_name_th)), lower($2)) > 0))
      ORDER BY v.visit_datetime DESC, v.visit_id
    `, [staff.dept_id, search, page, globalRegistration, hn]);
    res.json({ rows, canAdvance: page === "consultation" && staff.staff_type === "DOCTOR" });
  });

  return routes;
}
