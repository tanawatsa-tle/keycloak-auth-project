import { randomUUID } from "node:crypto";

const fields = `
  p.patient_id AS id, p.first_name_th AS "firstName", p.last_name_th AS "lastName",
  to_char(p.dob, 'YYYY-MM-DD') AS "dateOfBirth", p.gender, p.phone_number AS phone,
  p.national_id AS "nationalId"
`;
const scope = `
  p.is_active IS TRUE AND (p.registration_dept_id = $1 OR EXISTS (
    SELECT 1 FROM emr.visits v WHERE v.patient_id = p.patient_id AND v.dept_id = $1
  ))
`;

export function patientRegistry({ query, accountTransaction }) {
  return {
    search(departmentId, search) {
      const hn = search.match(/^HN(?:\s*:\s*|\s+)(\S{1,20})$/i)?.[1] ?? search;
      return query(`
        SELECT p.patient_id AS id, p.first_name_th AS "firstName", p.last_name_th AS "lastName"
        FROM emr.patients p WHERE ${scope}
          AND (upper(p.patient_id) = upper($3) OR p.national_id = $2
               OR strpos(lower(concat_ws(' ', p.first_name_th, p.last_name_th)), lower($2)) > 0)
        ORDER BY p.first_name_th, p.last_name_th, p.patient_id LIMIT 30
      `, [departmentId, search, hn]);
    },
    async find(departmentId, id) {
      const [patient] = await query(`SELECT ${fields} FROM emr.patients p WHERE ${scope} AND p.patient_id = $2`, [departmentId, id]);
      return patient;
    },
    save(departmentId, patient, id = null) {
      return accountTransaction(async (db) => {
        const { firstName, lastName, dateOfBirth, gender, phone, nationalId } = patient;
        const values = [departmentId, id, firstName, lastName, dateOfBirth, gender, phone, nationalId];

        // Serialize checks for the same demographics even when no matching row exists yet.
        await db.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)), hashtext(lower($2) || $3))",
          [firstName, lastName, dateOfBirth]);
        if (id) {
          const { rowCount } = await db.query(`SELECT 1 FROM emr.patients p WHERE ${scope} AND p.patient_id = $2 FOR UPDATE`,
            values.slice(0, 2));
          if (!rowCount) return { status: 404 };
        }

        const { rowCount: matches } = await db.query(`
          SELECT 1 FROM emr.patients p
          WHERE p.patient_id IS DISTINCT FROM $1 AND (
            p.national_id = $2 OR (
              ($2 IS NULL OR p.national_id IS NULL)
              AND lower(p.first_name_th) = lower($3) AND lower(p.last_name_th) = lower($4) AND p.dob = $5
            )
          ) LIMIT 1
        `, [id, nationalId, firstName, lastName, dateOfBirth]);
        if (matches) return { status: 409 };

        if (id) {
          const { rows: [saved] } = await db.query(`
            UPDATE emr.patients p
            SET first_name_th = $2, last_name_th = $3, dob = $4, gender = $5, phone_number = $6, national_id = $7
            WHERE p.patient_id = $1 RETURNING ${fields}
          `, values.slice(1));
          return { patient: saved };
        }

        const patientId = `P${randomUUID().replaceAll("-", "").slice(0, 19).toUpperCase()}`;
        const { rows: [saved] } = await db.query(`
          INSERT INTO emr.patients AS p (registration_dept_id, patient_id, first_name_th, last_name_th,
            dob, gender, phone_number, national_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${fields}
        `, [departmentId, patientId, ...values.slice(2)]);
        await db.query("INSERT INTO emr.patient_event_outbox (event_id, patient_id) VALUES ($1, $2)",
          [randomUUID(), patientId]);
        return { patient: saved };
      });
    },
  };
}
