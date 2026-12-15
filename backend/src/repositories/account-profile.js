import { checkedPrivacy } from "../services/patient-privacy.js";
import { maskCitizenId, maskPhone } from "../services/masking.js";

export function validBirthDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  return Number.isFinite(date.getTime()) && value >= "1900-01-01" && value <= today &&
    date.toISOString().slice(0, 10) === value;
}

export function normalizePhone(value) {
  if (typeof value !== "string" || value.length > 20) return null;
  const phone = value.replace(/[ -]/g, "").replace(/^\+66/, "0");
  return /^0[689]\d{8}$/.test(phone) ? phone : null;
}

export function accountProfile({ query, accountTransaction, staffFor, patientFor }) {
  async function needsRegistration(user) {
    if (user.isAdmin || user.staffId || user.patientId || user.realmRoles.includes("staff")) return false;
    const [profile] = await query("SELECT 1 FROM emr.portal_profiles WHERE subject=$1", [user.id]);
    return !profile;
  }

  async function register(subject, phone, dob) {
    const keys = await checkedPrivacy(query);
    return accountTransaction(db => db.query(`
      INSERT INTO emr.portal_profiles(subject,phone_cipher,birth_date_cipher) VALUES ($1,$2,$3)
      ON CONFLICT (subject) DO NOTHING`,
      [subject, keys.seal(subject,"portalPhone",phone), keys.seal(subject,"portalDob",dob)]));
  }

  async function read(user) {
    const staff = await staffFor(user);
    const patient = user.realmRoles.includes("patient") && await patientFor(user);
    const keys = await checkedPrivacy(query);
    const result = {};
    if (staff) {
      const [row] = await query(`
        SELECT s.phone_cipher, s.license_no, d.dept_name, v.division_name,
          concat_ws(' ',s.first_name_th,s.last_name_th) AS name
        FROM hr.staff s LEFT JOIN hr.departments d USING (dept_id)
        LEFT JOIN hr.divisions v ON v.division_id=d.parent_id
        WHERE s.staff_id=$1 AND s.keycloak_user_id::text=$2 AND s.is_active AND s.staff_type=$3
      `, [staff.staff_id,user.id,staff.staff_type]);
      if (row) result.staff = { id: staff.staff_id, name: row.name, role: staff.staff_type,
        division: row.division_name, department: row.dept_name, license: row.license_no,
        phone: maskPhone(keys.open(staff.staff_id,"staffPhone",row.phone_cipher)) };
    }
    if (patient) {
      const [row] = await query(`
        SELECT to_char(dob,'YYYY-MM-DD') AS dob, gender, blood_type, rh_factor, phone_cipher, national_id_cipher
        FROM emr.patients WHERE patient_id=$1 AND keycloak_user_id::text=$2 AND is_active
      `, [patient.hn,user.id]);
      if (row) {
        await accountTransaction(db => db.query(`INSERT INTO emr.registry_audit(actor,staff_role,action,patient_ref,outcome)
          VALUES ($1,'PATIENT','VIEW_SELF_PROFILE',$2,'SUCCESS')`, [user.id,patient.hn]));
        result.patient = { hn: patient.hn, name: patient.name, dob: row.dob, gender: row.gender,
          bloodGroup: row.blood_type ? row.blood_type + (row.rh_factor ?? "") : null,
          phone: maskPhone(keys.open(patient.hn,"phone",row.phone_cipher)),
          nationalId: maskCitizenId(keys.open(patient.hn,"nationalId",row.national_id_cipher)) };
      }
    }
    const [account] = await query("SELECT phone_cipher,birth_date_cipher FROM emr.portal_profiles WHERE subject=$1", [user.id]);
    if (account) result.contact = { phone: maskPhone(keys.open(user.id,"portalPhone",account.phone_cipher)),
      dob: keys.open(user.id,"portalDob",account.birth_date_cipher) };
    return result;
  }
  return { needsRegistration, register, read };
}
