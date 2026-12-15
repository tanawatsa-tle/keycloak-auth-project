import "dotenv/config";
import pg from "pg";
import { checkedPrivacy } from "../src/services/patient-privacy.js";

async function fill() {
  const url = new URL(process.env.HOSPITAL_DATABASE_URL);
  if (!["development","test","demo"].includes(process.env.NODE_ENV) ||
      !["localhost","127.0.0.1","[::1]"].includes(url.hostname) || url.search ||
      !["/my_database","/hospital_seed_test","/hospital_seed_development","/hospital_seed_demo"].includes(url.pathname) ||
      !process.argv.includes("--local-missing-only")) throw new Error("Local mock mode required");
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query("BEGIN READ WRITE");
    const keys = await checkedPrivacy(async sql => (await db.query(sql)).rows);
    let i = 0, ids = 0, phones = 0, staffPhones = 0;
    const used = new Set((await db.query("SELECT national_id_hmac FROM emr.patients WHERE national_id_hmac IS NOT NULL")).rows.map(r => r.national_id_hmac));
    const patients = await db.query("SELECT patient_id, national_id_cipher,phone_cipher FROM emr.patients ORDER BY patient_id FOR UPDATE");
    for (const row of patients.rows) {
      const id = row.patient_id;
      if (row.national_id_cipher && row.phone_cipher) continue;
      // Reserved all-zero prefix plus a deliberately incorrect check digit.
      let citizen;
      do {
        i++;
        const prefix = String(i).padStart(12, "0");
        const sum = [...prefix].reduce((n, c, j) => n + Number(c) * (13-j), 0);
        citizen = prefix + ((12 - sum % 11) % 10);
      } while (used.has(keys.index(citizen)));
      used.add(keys.index(citizen));
      if (!row.national_id_cipher) ids++;
      if (!row.phone_cipher) phones++;
      await db.query(`UPDATE emr.patients SET
        national_id_cipher=coalesce(national_id_cipher,$2), national_id_hmac=coalesce(national_id_hmac,$3),
        phone_cipher=coalesce(phone_cipher,$4) WHERE patient_id=$1`,
        [id, keys.seal(id,"nationalId",citizen), keys.index(citizen), keys.seal(id,"phone","000"+String(i).padStart(7,"0"))]);
    }
    const staff = await db.query("SELECT staff_id FROM hr.staff WHERE phone_cipher IS NULL ORDER BY staff_id FOR UPDATE");
    for (const { staff_id } of staff.rows) {
      await db.query("UPDATE hr.staff SET phone_cipher=$2 WHERE staff_id=$1",
        [staff_id,keys.seal(staff_id,"staffPhone","0009"+String(staff_id).padStart(6,"0"))]);
      staffPhones++;
    }
    await db.query("COMMIT");
    console.log({ ids, phones, staffPhones });
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { await db.end(); }
}
fill().catch(() => { console.error("Mock contacts failed. Check local target, keys and migrations."); process.exitCode = 1; });
