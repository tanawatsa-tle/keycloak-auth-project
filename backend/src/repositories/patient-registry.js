import { checkedPrivacy, searchTerms } from "../services/patient-privacy.js";
import { recordOpdEvent } from "../opd-events.js";
import { randomUUID } from "node:crypto";
import { opdTriageDepartmentId } from "../constants/hospital-access.js";

const fields = `
  p.patient_id AS id, p.first_name_th AS "firstName", p.last_name_th AS "lastName",
  to_char(p.dob, 'YYYY-MM-DD') AS "dateOfBirth", p.gender, p.phone_cipher, p.national_id_cipher
`;
async function createOpdVisit(db, patientId) {
  const visitId = `V${randomUUID().replaceAll("-", "").slice(0, 19).toUpperCase()}`;
  await db.query(`
    INSERT INTO emr.visits (visit_id, patient_id, visit_type, dept_id, status)
    VALUES ($1, $2, 'OPD', $3, 'TRIAGE_WAITING')
  `, [visitId, patientId, opdTriageDepartmentId]);
  await recordOpdEvent(db, opdTriageDepartmentId, "opd.screening.ready");
  return visitId;
}

export function patientRegistry({ query, accountTransaction }) {
  return {
    async search(search) {
      const terms = await searchTerms(query, search);
      return query(`
        SELECT p.patient_id AS id, p.first_name_th AS "firstName", p.last_name_th AS "lastName"
        FROM emr.patients p WHERE p.is_active IS TRUE
          AND (upper(p.patient_id) = upper($2) OR p.national_id_hmac = $3
               OR strpos(lower(concat_ws(' ', p.first_name_th, p.last_name_th)), lower($1)) > 0)
        ORDER BY p.first_name_th, p.last_name_th, p.patient_id LIMIT 30
      `, terms);
    },
    async find(id, reveal = false) {
      const keys = await checkedPrivacy(query);
      const [patient] = await query(`SELECT ${fields} FROM emr.patients p WHERE p.is_active IS TRUE AND p.patient_id = $1`, [id]);
      return patient && keys.present(patient, reveal);
    },
    queue(patientId) {
      return accountTransaction(async (db) => {
        const { rowCount } = await db.query(
          "SELECT 1 FROM emr.patients WHERE patient_id = $1 AND is_active FOR UPDATE", [patientId],
        );
        if (!rowCount) return { status: 404 };
        const { rows: [active] } = await db.query(`
          SELECT visit_id FROM emr.visits
          WHERE patient_id = $1 AND visit_type = 'OPD'
            AND status IN ('TRIAGE_WAITING', 'IN_TRIAGE', 'VITALS_WAITING', 'IN_VITALS', 'WAITING', 'IN_CONSULTATION', 'PHARMACY')
          ORDER BY visit_datetime DESC NULLS LAST, visit_id LIMIT 1
        `, [patientId]);
        if (active) return { visitId: active.visit_id, alreadyQueued: true };
        return { visitId: await createOpdVisit(db, patientId) };
      });
    },
    save(departmentId, patient, id = null, audit) {
      return accountTransaction(async (db) => {
        const { firstName, lastName, dateOfBirth, gender } = patient;
        const patientId = id ?? `P${randomUUID().replaceAll("-", "").slice(0, 19).toUpperCase()}`;
        const keys = await checkedPrivacy(async sql => (await db.query(sql)).rows);
        let prior;

        // Serialize checks for the same demographics even when no matching row exists yet.
        await db.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)), hashtext(lower($2) || $3))",
          [firstName, lastName, dateOfBirth]);
        if (id) {
          const { rows } = await db.query(`SELECT phone_cipher,national_id_cipher,national_id_hmac FROM emr.patients p WHERE p.is_active IS TRUE AND p.patient_id = $1 FOR UPDATE`,
            [id]);
          [prior] = rows;
          if (!prior) return { status: 404 };
        }
        const keepPhone = prior && patient.phone === undefined;
        const keepId = prior && patient.nationalId === undefined;
        const hash = keepId ? prior.national_id_hmac : keys.index(patient.nationalId);
        const values = [departmentId, patientId, firstName, lastName, dateOfBirth, gender,
          keepPhone ? prior.phone_cipher : keys.seal(patientId, "phone", patient.phone),
          keepId ? prior.national_id_cipher : keys.seal(patientId, "nationalId", patient.nationalId), hash];

        const { rowCount: matches } = await db.query(`
          SELECT 1 FROM emr.patients p
          WHERE p.patient_id IS DISTINCT FROM $1 AND (
            p.national_id_hmac = $2 OR (
              ($2 IS NULL OR p.national_id_hmac IS NULL)
              AND lower(p.first_name_th) = lower($3) AND lower(p.last_name_th) = lower($4) AND p.dob = $5
            )
          ) LIMIT 1
        `, [id, hash, firstName, lastName, dateOfBirth]);
        if (matches) return { status: 409 };
        await db.query("INSERT INTO emr.registry_audit(actor,staff_role,action,patient_ref,outcome) VALUES ($1,$2,$3,$4,'SUCCESS')",
          [audit.actor, audit.role, id ? "UPDATE" : "CREATE", patientId]);

        if (id) {
          const { rows: [saved] } = await db.query(`
            UPDATE emr.patients p
            SET first_name_th = $2, last_name_th = $3, dob = $4, gender = $5, phone_cipher = $6, national_id_cipher = $7, national_id_hmac = $8
            WHERE p.patient_id = $1 RETURNING ${fields}
          `, values.slice(1));
          return { patient: keys.present(saved) };
        }

        const { rows: [saved] } = await db.query(`
          INSERT INTO emr.patients AS p (registration_dept_id, patient_id, first_name_th, last_name_th,
            dob, gender, phone_cipher, national_id_cipher, national_id_hmac)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${fields}
        `, values);
        await db.query("INSERT INTO emr.patient_event_outbox (event_id, patient_id) VALUES ($1, $2)",
          [randomUUID(), patientId]);
        const visitId = await createOpdVisit(db, patientId);
        return { patient: keys.present(saved), visitId };
      });
    },
  };
}
