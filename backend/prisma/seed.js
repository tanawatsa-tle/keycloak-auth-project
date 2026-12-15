import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import pg from "pg";
import { seedConfig } from "./seeds/config.js";
import { seedPatient, seedStaff } from "./seeds/users.js";
import { seedTeam } from "./seeds/wards.js";
import { seedRecords } from "./seeds/records.js";

async function seed(config) {
  const { profile, database, connectionString, teams, patients } = config;
  const db = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
  const users = [];
  try {
    await db.connect();
    const { rows: [target] } = await db.query("SELECT current_database() AS name");
    if (target.name !== database) throw new Error("Unexpected seed database");
    await db.query("BEGIN READ WRITE");
    await db.query("SELECT pg_advisory_xact_lock(14140001)");
    const { rowCount: foreignData } = await db.query(`
      SELECT 1 FROM emr.patients WHERE patient_id NOT LIKE $1 OR first_name_th <> 'ผู้ป่วยจำลอง'
      UNION ALL SELECT 1 FROM hr.staff WHERE first_name_th <> 'จำลอง'
      LIMIT 1
    `, ["SYN-" + profile.slice(0, 3).toUpperCase() + "-%"]);
    if (foreignData) throw new Error("Non-seed records found");
    const groups = [];
    for (let n = 1; n <= teams; n++) groups.push(await seedTeam(db, profile, n, users));
    await seedStaff(db, profile, "NURSE", 101, 101, users);
    await seedStaff(db, profile, "REGISTRAR", 1, 101, users);
    await seedStaff(db, profile, "PHARMACIST", 1, 102, users);
    for (let n = 1; n <= patients; n++) {
      const team = groups[Math.floor((n - 1) / 3) % teams];
      const hn = await seedPatient(db, profile, n, team.dept, users);
      await seedRecords(db, hn, team, n);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
  const folder = new URL("./generated/", import.meta.url);
  await mkdir(folder, { recursive: true });
  const realm = "hospital-seed-" + profile;
  const roles = [...new Set(users.flatMap(user => user.realmRoles))].map(name => ({ name }));
  await writeFile(new URL(realm + ".json", folder), JSON.stringify({
    realm, enabled: false, roles: { realm: roles }, users,
  }, null, 2), { mode: 0o600 });
  console.log(`Synthetic seed ready: ${profile}, ${patients} patients, ${teams} teams, ${users.length} offline identities.`);
}

let config;
try {
  config = seedConfig(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
if (config) {
  try {
    await seed(config);
  } catch (error) {
    const code = /^[A-Z0-9_]{3,24}$/.test(error.code) ? error.code : "SEED_FAILED";
    console.error("Seed failed. Check database access, migrations and output directory.", code);
    process.exitCode = 1;
  }
}
