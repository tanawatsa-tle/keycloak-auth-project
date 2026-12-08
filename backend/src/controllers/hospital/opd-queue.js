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


export function opdQueueController({ query, staffFor }, requireAuth) {
  const routes = hospitalController("OPD registration and queue", requireAuth);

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

  return routes;
}
