import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { opdQueueController } from "./src/controllers/hospital/opd-queue.js";

// Only use a disposable schema. No hospital tables or existing visits are touched.
test("concurrent doctor calls claim one distinct FIFO visit per free doctor", {
  skip: !process.env.QUEUE_TEST_DATABASE_URL,
}, async () => {
  const pool = new pg.Pool({ connectionString: process.env.QUEUE_TEST_DATABASE_URL });
  const schema = "queue_test_" + randomUUID().replaceAll("-", "");
  const scoped = sql => sql.replace(/\b(?:emr|hr)\./g, schema + ".");
  const run = (sql, args) => pool.query(scoped(sql), args);
  await pool.query("CREATE SCHEMA " + schema);
  try {
    await run(`
      CREATE TABLE hr.staff(staff_id int PRIMARY KEY, dept_id int, staff_type text, is_active boolean,
        opd_appointment_priority_used boolean DEFAULT false);
      INSERT INTO hr.staff SELECT id, 102, 'DOCTOR', true, false FROM generate_series(1,5) id;
      CREATE TABLE emr.visits(visit_id text PRIMARY KEY, dept_id int, doctor_staff_id int,
        visit_type text, status text, opd_queue_entered_at timestamp, visit_datetime timestamp);
      CREATE TABLE emr.appointments(visit_id text UNIQUE, doctor_id int, starts_at timestamptz);
      CREATE TABLE emr.opd_event_outbox(event_id uuid,department_id int,event_type text);
      INSERT INTO emr.visits SELECT id::text,102,NULL,'OPD','WAITING',now()+id*interval '1 minute',now()
        FROM generate_series(1,4) id;
    `);
    await run(await readFile(new URL("./prisma/migrations/20261215130000_active_doctor_queue/migration.sql", import.meta.url), "utf8"));
    const store = {
      staffFor: async id => ({ staff_id: id, dept_id: 102, staff_type: "DOCTOR" }),
      accountTransaction: async work => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await work({ query: (sql, args) => client.query(scoped(sql), args) });
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally { client.release(); }
      },
    };
    const { controller } = opdQueueController(store, (_, __, next) => next());
    const api = new controller();
    async function call(user) {
      const res = { set() {}, code: 201, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
      await api.post_opd_consultation_queue_next({ session: { user } }, res);
      return res;
    }
    const twice = await Promise.all([call(1), call(1)]);
    assert.deepEqual(twice.map(r => r.code).sort(), [201, 409]);
    assert.equal(twice.find(r => r.code === 201).value.visitId, "1");
    const pair = await Promise.all([call(2), call(3)]);
    assert.deepEqual(pair.map(r => r.value.visitId).sort(), ["2", "3"]);
    const last = await Promise.all([call(4), call(5)]);
    assert.deepEqual(last.map(r => r.code).sort(), [201, 409]);
    assert.equal((await run("SELECT * FROM emr.opd_event_outbox")).rowCount, 4);
    await assert.rejects(run("UPDATE emr.visits SET doctor_staff_id=1 WHERE visit_id='2'"), { code: "23505" });
    await run("UPDATE emr.visits SET status='COMPLETED' WHERE visit_id='1'");
    await run("INSERT INTO emr.visits VALUES ('5',102,NULL,'OPD','WAITING',now(),now())");
    assert.equal((await call(1)).value.visitId, "5");
  } finally {
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  }
});
