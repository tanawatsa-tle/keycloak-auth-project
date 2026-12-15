import { createHash } from "node:crypto";

// Stable, synthetic identifiers for the offline Keycloak import and the SQL foreign references.
export function identity(profile, role, number) {
  const username = `seed.${profile}.${role.toLowerCase()}.${number}`;
  const hex = createHash("sha256").update(username).digest("hex");
  const id = [hex.slice(0, 8), hex.slice(8, 12), "4" + hex.slice(13, 16), "8" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
  return { id, username, enabled: false, email: username + "@example.test",
    firstName: "Synthetic", lastName: role + number,
    realmRoles: role === "PATIENT" ? ["ROLE_PATIENT"] : ["ROLE_STAFF", "ROLE_" + role] };
}

export async function seedStaff(db, profile, role, number, department, users) {
  const user = identity(profile, role, number);
  const { rows: [staff] } = await db.query(`
    INSERT INTO hr.staff (keycloak_user_id, dept_id, first_name_th, last_name_th, staff_type)
    VALUES ($1,$2,'จำลอง',$3,$4)
    ON CONFLICT (keycloak_user_id) DO UPDATE SET dept_id=excluded.dept_id
      WHERE staff.first_name_th='จำลอง' AND staff.staff_type=excluded.staff_type AND staff.last_name_th=excluded.last_name_th
    RETURNING staff_id
  `, [user.id, department, user.lastName, role]);
  if (!staff) throw new Error("Staff identity conflict");
  users.push({ ...user, attributes: { staff_id: [String(staff.staff_id)], dept_id: [String(department)] } });
  return staff.staff_id;
}

export async function seedPatient(db, profile, number, department, users) {
  const user = identity(profile, "PATIENT", number);
  const hn = "SYN-" + profile.slice(0, 3).toUpperCase() + "-" + String(number).padStart(4, "0");
  const { rowCount } = await db.query(`
    INSERT INTO emr.patients (patient_id,keycloak_user_id,first_name_th,last_name_th,dob,gender,registration_dept_id)
    VALUES ($1,$2,'ผู้ป่วยจำลอง',$3,DATE '1980-01-01' + $4::int,'OTHER',$5)
    ON CONFLICT (patient_id) DO UPDATE SET registration_dept_id=excluded.registration_dept_id
      WHERE patients.keycloak_user_id=excluded.keycloak_user_id AND patients.first_name_th='ผู้ป่วยจำลอง'
  `, [hn, user.id, user.lastName, number, department]);
  if (!rowCount) throw new Error("Patient identity conflict");
  users.push({ ...user, attributes: { patient_id: [hn] } });
  return hn;
}
