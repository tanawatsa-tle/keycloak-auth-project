import { seedStaff } from "./users.js";

export async function seedTeam(db, profile, number, users) {
  const dept = 102 + (number - 1) % 9;
  const doctor = await seedStaff(db, profile, "DOCTOR", number, dept, users);
  const nurse = await seedStaff(db, profile, "NURSE", number, dept, users);
  const name = "SYN-" + profile + "-" + number;
  const { rows: [existing] } = await db.query(
    "SELECT ward_id FROM facility.wards WHERE ward_name=$1 AND dept_id=$2", [name, dept]);
  if (!existing) {
    const { rows: [ward] } = await db.query(
      "INSERT INTO facility.wards(dept_id,ward_name,ward_type) VALUES ($1,$2,'GENERAL') RETURNING ward_id", [dept, name]);
    const { rows: [room] } = await db.query(
      "INSERT INTO facility.rooms(ward_id,room_number,room_type) VALUES ($1,$2,'SHARED') RETURNING room_id", [ward.ward_id, name]);
    await db.query("INSERT INTO facility.beds(room_id,bed_number) VALUES ($1,$2)", [room.room_id, name]);
    await db.query(`INSERT INTO hr.ward_staff_assignments(staff_id,ward_id,assignment_type,start_date)
      VALUES ($1,$3,'PRIMARY',DATE '2020-01-01'), ($2,$3,'PRIMARY',DATE '2020-01-01')`, [doctor,nurse,ward.ward_id]);
  }
  return { dept, doctor, nurse };
}
