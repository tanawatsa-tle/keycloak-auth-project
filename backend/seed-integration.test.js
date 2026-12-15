import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { seedConfig } from "./prisma/seeds/config.js";

test("Prisma seed keeps the same relationships, identities and empty outboxes on rerun", {
  skip: process.env.SEED_INTEGRATION !== "1",
}, async () => {
  const config = seedConfig(process.env);
  assert.equal(config.profile, "test");
  const db = new pg.Client({ connectionString: config.connectionString });
  await db.connect();
  try {
    async function snapshot() {
      execFileSync(process.execPath, ["prisma/seed.js"], { cwd: new URL(".", import.meta.url) });
      const realm = JSON.parse(await readFile(new URL("./prisma/generated/hospital-seed-test.json", import.meta.url)));
      assert.equal(realm.enabled, false);
      assert.equal(realm.users.length, config.patients + config.teams * 2 + 3);
      const { rows } = await db.query(`
        SELECT p.patient_id, p.keycloak_user_id, v.visit_id, d.keycloak_user_id AS doctor, n.note_id,
               o.order_id, m.order_item_id, w.ward_id, b.bed_id, q.visit_id AS queue
        FROM emr.patients p
        JOIN emr.visits v ON v.patient_id=p.patient_id AND v.status='COMPLETED'
        JOIN hr.staff d ON d.staff_id=v.doctor_staff_id AND d.dept_id=v.dept_id AND d.staff_type='DOCTOR'
        JOIN hr.ward_staff_assignments a ON a.staff_id=d.staff_id
        JOIN facility.wards w ON w.ward_id=a.ward_id AND w.dept_id=d.dept_id
        JOIN facility.rooms r ON r.ward_id=w.ward_id
        JOIN facility.beds b USING (room_id)
        JOIN emr.clinical_notes n ON n.visit_id=v.visit_id AND n.recorded_by_staff_id=d.staff_id
        JOIN orders.clinical_orders o ON o.visit_id=v.visit_id AND o.ordered_by_staff_id=d.staff_id
        JOIN orders.clinical_order_items i ON i.order_id=o.order_id AND i.item_type='MED'
        JOIN orders.order_med_details m ON m.order_item_id=i.id
        JOIN emr.visits q ON q.patient_id=p.patient_id AND q.visit_id='Q-' || p.patient_id
        WHERE p.patient_id LIKE 'SYN-TES-%' ORDER BY p.patient_id
      `);
      assert.equal(rows.length, config.patients);
      const ids = new Set(realm.users.map(u => u.id));
      assert.ok(rows.every(row => ids.has(row.keycloak_user_id) && ids.has(row.doctor)));
      const { rowCount } = await db.query(`
        SELECT 1 FROM emr.opd_event_outbox UNION ALL SELECT 1 FROM emr.patient_event_outbox
        UNION ALL SELECT 1 FROM emr.opd_notifications
      `);
      assert.equal(rowCount, 0);
      return { rows, realm };
    }
    assert.deepEqual(await snapshot(), await snapshot());
  } finally { await db.end(); }
});
