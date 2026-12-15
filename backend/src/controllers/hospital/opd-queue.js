import { searchTerms } from "../../services/patient-privacy.js";
import { recordOpdEvent } from "../../opd-events.js";
import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";

const VISITS = `
  SELECT (v.status = 'IN_CONSULTATION' AND v.doctor_staff_id = $6) AS mine,
         v.visit_id AS "Visit (VN)", p.patient_id AS "Patient (HN)",
         concat_ws(' ', p.first_name_th, p.last_name_th) AS "Patient",
         d.dept_name AS "Department", v.status AS "Status", v.visit_datetime AS "Visit time"
  FROM emr.visits v
  JOIN emr.patients p USING (patient_id)
  LEFT JOIN hr.departments d USING (dept_id)
`;


export function opdQueueController({ query, staffFor, accountTransaction }, requireAuth) {
  const routes = hospitalController("OPD registration and queue", requireAuth);

  async function requireDoctor(req, res, next) {
    const staff = await staffFor(req.session.user);
    if (staff?.staff_type !== "DOCTOR" || !staff.dept_id) {
      return res.status(403).json({ message: "A doctor with a department is required." });
    }
    req.doctor = staff;
    next();
  }

  routes.get("/opd/consultation/queue/current", requireDoctor, async (req, res) => {
    const [current] = await query(`
      SELECT visit_id AS "visitId" FROM emr.visits
      WHERE doctor_staff_id = $1 AND dept_id = $2 AND visit_type = 'OPD' AND status = 'IN_CONSULTATION'
    `, [req.doctor.staff_id, req.doctor.dept_id]);
    res.json({ visitId: current?.visitId ?? null });
  });

  routes.post("/opd/consultation/queue/next", requireDoctor, async (req, res) => {
    const staff = req.doctor;
    const result = await accountTransaction(async (client) => {
      // Serialize requests by this doctor, including simultaneous clicks from separate tabs.
      const { rowCount } = await client.query(`
        SELECT staff_id FROM hr.staff
        WHERE staff_id = $1 AND dept_id = $2 AND staff_type = 'DOCTOR' AND is_active
        FOR UPDATE
      `, [staff.staff_id, staff.dept_id]);
      if (!rowCount) return { code: 409, message: "Your assignment changed. Reload the queue." };
      const { rowCount: active } = await client.query(`
        SELECT 1 FROM emr.visits
        WHERE doctor_staff_id = $1 AND visit_type = 'OPD' AND status = 'IN_CONSULTATION'
        LIMIT 1
      `, [staff.staff_id]);
      if (active) return { code: 409, message: "Finish your current consultation before calling another patient." };
      const { rows: [next] } = await client.query(`
        WITH next_visit AS (
          SELECT visit_id FROM emr.visits
          WHERE dept_id = $1 AND visit_type = 'OPD' AND status = 'WAITING'
          ORDER BY coalesce(opd_queue_entered_at, visit_datetime) ASC NULLS LAST, visit_id
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE emr.visits v
        SET status = 'IN_CONSULTATION', doctor_staff_id = $2
        FROM next_visit n WHERE v.visit_id = n.visit_id AND v.status = 'WAITING'
        RETURNING v.visit_id AS "visitId"
      `, [staff.dept_id, staff.staff_id]);
      if (next) await recordOpdEvent(client, staff.dept_id, "opd.doctor.changed");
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
    const [text, hn, hash] = await searchTerms(query, search);
    const globalRegistration = page === "registration" && staffPages.patients.includes(staff.staff_type);
    const rows = await query(`${VISITS}
      WHERE v.visit_type = 'OPD' AND ($4 OR v.dept_id = $1)
        AND (v.status IN ('WAITING', 'IN_CONSULTATION', 'PHARMACY')
             OR ($3 = 'registration' AND v.status IN ('TRIAGE_WAITING', 'IN_TRIAGE', 'VITALS_WAITING', 'IN_VITALS')))
        AND ($2 = '' OR (upper(p.patient_id) = upper($5) OR p.national_id_hmac = $7
             OR strpos(lower(concat_ws(' ', p.first_name_th, p.last_name_th)), lower($2)) > 0))
      ORDER BY CASE WHEN $3 = 'consultation' THEN v.status = 'WAITING' END DESC,
               CASE WHEN $3 = 'consultation' THEN coalesce(v.opd_queue_entered_at, v.visit_datetime) END ASC NULLS LAST,
               CASE WHEN $3 = 'registration' THEN v.visit_datetime END DESC, v.visit_id
    `, [staff.dept_id, text, page, globalRegistration, hn, staff.staff_id, hash]);
    if (page === "registration") return res.json({ rows, canAdvance: false });
    const activeVisitId = rows.find(row => row.mine)?.["Visit (VN)"] ?? null;
    res.json({ rows, activeVisitId, canAdvance: !activeVisitId && rows.some(row => row.Status === "WAITING") });
  });

  return routes;
}
