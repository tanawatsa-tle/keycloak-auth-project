import "dotenv/config";
import pg from "pg";
import { privacy, createPrivacy } from "../src/services/patient-privacy.js";

async function protect() {
  const target = new URL(process.env.HOSPITAL_DATABASE_URL);
  const current = privacy();
  const { NEXT_PATIENT_AES_KEY: aes, NEXT_PATIENT_HMAC_KEY: hmac } = process.env;
  if ((aes !== undefined || hmac !== undefined) && (!aes || !hmac)) {
    throw new Error("Both next patient keys are required for rotation");
  }
  const next = aes && hmac ? createPrivacy({ aes, hmac }) : current;
  const db = new pg.Client({ connectionString: target.href });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("LOCK TABLE hr.staff, emr.patients, emr.portal_profiles IN ACCESS EXCLUSIVE MODE");
    const { rows: [key] } = await db.query("SELECT fingerprint FROM emr.privacy_key");
    if (key && key.fingerprint !== current.fingerprint) throw new Error("Key mismatch");
    const { rows } = await db.query(`
      SELECT patient_id, national_id, phone_number, passport_no, national_id_cipher, phone_cipher, passport_cipher, national_id_hmac
      FROM emr.patients WHERE coalesce(national_id,phone_number,passport_no,national_id_cipher,phone_cipher,passport_cipher) IS NOT NULL
    `);
    let changed = 0;
    for (const row of rows) {
      const id = row.patient_id;
      const encrypted = [];
      let update = current !== next;
      for (const [field, plain, cipher] of [
        ["nationalId", row.national_id, row.national_id_cipher], ["phone", row.phone_number, row.phone_cipher],
        ["passport", row.passport_no, row.passport_cipher],
      ]) {
        if (cipher != null && plain != null) throw new Error("Mixed patient data");
        const value = plain ?? current.open(id, field, cipher);
        if (plain != null) update = true;
        const sealed = next.seal(id, field, value);
        if (next.open(id, field, sealed) !== value) throw new Error("Round trip failed");
        encrypted.push(sealed);
        if (field === "nationalId") {
          if (cipher && current.index(value) !== row.national_id_hmac) throw new Error("Index mismatch");
          encrypted.push(next.index(value));
        }
      }
      if (!update) continue;
      await db.query(`UPDATE emr.patients SET national_id_cipher=$2,national_id_hmac=$3,phone_cipher=$4,
        passport_cipher=$5,national_id=NULL,phone_number=NULL,passport_no=NULL WHERE patient_id=$1`, [id,...encrypted]);
      changed++;
    }
    const { rows: staff } = await db.query("SELECT staff_id,phone_number,phone_cipher FROM hr.staff WHERE phone_number IS NOT NULL OR phone_cipher IS NOT NULL");
    for (const row of staff) {
      if (row.phone_number != null && row.phone_cipher != null) throw new Error("Mixed staff data");
      const value = row.phone_number ?? current.open(row.staff_id, "staffPhone", row.phone_cipher);
      if (row.phone_cipher && current === next) continue;
      const cipher = next.seal(row.staff_id, "staffPhone", value);
      if (next.open(row.staff_id, "staffPhone", cipher) !== value) throw new Error("Staff verification failed");
      await db.query("UPDATE hr.staff SET phone_cipher=$2, phone_number=NULL WHERE staff_id=$1", [row.staff_id, cipher]);
      changed++;
    }
    const { rows: profiles } = await db.query("SELECT subject,phone_cipher,birth_date_cipher FROM emr.portal_profiles");
    for (const row of profiles) {
      const phone = current.open(row.subject, "portalPhone", row.phone_cipher);
      const dob = current.open(row.subject, "portalDob", row.birth_date_cipher);
      if (current === next) continue;
      await db.query("UPDATE emr.portal_profiles SET phone_cipher=$2,birth_date_cipher=$3 WHERE subject=$1",
        [row.subject, next.seal(row.subject, "portalPhone", phone), next.seal(row.subject, "portalDob", dob)]);
      changed++;
    }
    await db.query("ALTER TABLE hr.staff VALIDATE CONSTRAINT staff_no_plain_phone");
    await db.query("ALTER TABLE emr.patients VALIDATE CONSTRAINT patient_no_plain_identifiers");
    await db.query("INSERT INTO emr.privacy_key(fingerprint) VALUES ($1) ON CONFLICT(singleton) DO UPDATE SET fingerprint=excluded.fingerprint", [next.fingerprint]);
    await db.query("COMMIT");
    console.log("Verified records:", rows.length + staff.length + profiles.length, "updated:", changed);
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally { await db.end(); }
}
protect().catch(error => {
  console.error("Patient protection failed. Check migrations, key files and database privileges.", /^[A-Z0-9_]+$/.test(error.code) ? error.code : "");
  process.exitCode = 1;
});
