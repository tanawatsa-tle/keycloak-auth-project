import pg from "pg";
import { WARD_SCOPE } from "./ward-scope.js";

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
      SELECT s.staff_id, s.staff_type, s.dept_id, d.dept_name, d.parent_id AS division_id
      FROM hr.staff s LEFT JOIN hr.departments d ON d.dept_id = s.dept_id
      WHERE s.staff_id = $1 AND s.keycloak_user_id::text = $2 AND s.is_active IS TRUE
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
