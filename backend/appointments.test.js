import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { appointmentsController } from "./src/controllers/appointments.js";
import { triageController } from "./src/controllers/hospital/triage.js";
import { opdQueueController } from "./src/controllers/hospital/opd-queue.js";

test("appointments enter the vitals queue and only the booked doctor can alternate priority with normal visits", {
  skip: !process.env.APPOINTMENT_TEST_DATABASE_URL,
}, async () => {
  const pool = new pg.Pool({ connectionString: process.env.APPOINTMENT_TEST_DATABASE_URL });
  const schema = "appointment_test_" + randomUUID().replaceAll("-", "");
  const scoped = sql => sql.replace(/\b(?:emr|hr)\./g, schema + ".");
  const run = (sql, args) => pool.query(scoped(sql), args);

  await pool.query("CREATE SCHEMA " + schema);
  try {
    await run(`
      CREATE TABLE hr.departments (dept_id integer PRIMARY KEY, dept_name text, parent_id int);
      CREATE TABLE hr.staff (staff_id integer PRIMARY KEY, dept_id integer, staff_type text,
        is_active boolean, first_name_th text, last_name_th text);
      CREATE TABLE emr.patients (patient_id varchar(20) PRIMARY KEY, first_name_th text, last_name_th text,
        middle_name_th text DEFAULT NULL, national_id_hmac text, is_active boolean DEFAULT true);
      CREATE TABLE emr.visits (visit_id varchar(20) PRIMARY KEY, patient_id varchar(20), visit_type text,
        dept_id int, doctor_staff_id int, triage_nurse_staff_id int, chief_complaint text, status text,
        visit_datetime timestamp DEFAULT now(), opd_queue_entered_at timestamp);
      CREATE TABLE emr.vital_signs (visit_id text, recorded_by_staff_id int, recorded_datetime timestamp DEFAULT now(),
        temperature numeric, blood_pressure_sys int, blood_pressure_dia int, pulse_rate int, respiratory_rate int,
        spo2 int, weight numeric, height numeric, pain_score int);
      CREATE TABLE emr.opd_event_outbox (event_id uuid, department_id int, event_type text);
      INSERT INTO hr.departments VALUES (1, 'Clinic', 2), (2, 'Other clinic', 2);
      INSERT INTO hr.staff VALUES (1, 1, 'DOCTOR', true, 'Test', 'Doctor'),
        (2, 1, 'DOCTOR', true, 'Second', 'Doctor'), (3, 1, 'NURSE', true, 'Test', 'Nurse');
      INSERT INTO emr.patients (patient_id, first_name_th, last_name_th)
      VALUES ('H1', 'Patient', 'One'), ('H2', 'Patient', 'Two'), ('H3', 'Patient', 'Three'), ('H4', 'Patient', 'Four');
    `);
    await run(await readFile(new URL("./prisma/migrations/20261216100000_appointments/migration.sql", import.meta.url), "utf8"));
    await run(await readFile(new URL("./prisma/migrations/20261216110000_appointment_opd_queue/migration.sql", import.meta.url), "utf8"));
    const store = {
      query: async (sql, args) => (await run(sql, args)).rows,
      patientFor: async user => ({ hn: user.hn, name: "Patient" }),
      staffFor: async user => ({ staff_id: user.id, staff_type: user.type ?? "NURSE", dept_id: user.department, division_id: 2 }),
      async accountTransaction(work) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await work({ query: (sql, args) => client.query(scoped(sql), args) });
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
    const requireAuth = (_, __, next) => next();
    const appointmentApi = new (appointmentsController(store, requireAuth).controller)();
    const triageApi = new (triageController(store, requireAuth).controller)();
    const queueApi = new (opdQueueController(store, requireAuth).controller)();
    const first = { user: { realmRoles: ["patient"], hn: "H1" } };
    const second = { user: { realmRoles: ["patient"], hn: "H2" } };
    const nurse = { user: { id: 3, department: 1 } };
    const doctor = { user: { id: 1, department: 1, type: "DOCTOR" } };
    const otherDoctor = { user: { id: 2, department: 1, type: "DOCTOR" } };
    const outside = { user: { department: 2 } };
    async function call(route, session, { body = {}, query = {}, params = {}, api = appointmentApi } = {}) {
      const response = { set() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
      await api[route]({ method: route.split("_")[0].toUpperCase(), is: () => true, session, body, query, params }, response);
      return response.code ? { code: response.code, ...response.value } : response.value;
    }

    const [start, next] = await call("get_slots", first, { query: { doctor: "1" } });
    const body = { doctorId: 1, departmentId: 1, startsAt: start.toISOString(), symptoms: "Routine follow-up", coverage: "cash" };
    await assert.rejects(call("post_mine", first, { body }), { status: 403 });
    await assert.rejects(call("post_verify", first, { body: { kind: "hn", identifier: "H2" } }), { status: 400 });
    await call("post_verify", first, { body: { kind: "hn", identifier: "H1" } });
    await call("post_verify", second, { body: { kind: "hn", identifier: "H2" } });
    const outcomes = await Promise.allSettled([call("post_mine", first, { body }), call("post_mine", second, { body })]);
    assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.find(result => result.status === "rejected").reason.status, 409);
    const winner = outcomes[0].status === "fulfilled" ? first : second;
    const other = winner === first ? second : first;
    const row = outcomes.find(result => result.status === "fulfilled").value;
    const params = { id: row.id };
    assert.equal((await call("get_mine", other)).appointments.length, 0);
    await assert.rejects(call("put_mine_by_id", other, { params, body: { action: "cancel", version: 1 } }), { status: 404 });
    await assert.rejects(call("put_staff_by_id", outside, { params, body: { action: "cancel", version: 1 } }), { status: 404 });
    const moved = await call("put_mine_by_id", winner, { params, body: { action: "reschedule", version: 1, startsAt: next.toISOString() } });
    assert.equal(moved.startsAt.toISOString(), next.toISOString());
    assert.equal(moved.ticket, row.ticket);
    await assert.rejects(call("put_mine_by_id", winner, { params, body: { action: "cancel", version: 1 } }), { status: 409 });
    assert.equal((await call("put_mine_by_id", winner, { params, body: { action: "cancel", version: 2 } })).status, "cancelled");

    const reused = await call("post_mine", other, { body: { ...body, startsAt: next.toISOString() } });
    const { rows: [{ date }] } = await run("SELECT to_char(now() AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM-DD') AS date");
    await run("UPDATE emr.appointments SET starts_at = now() WHERE id = $1", [reused.id]);
    const search = other === first ? "patient one" : "h2";
    const schedule = await call("get_staff", nurse, { query: { date, search } });
    assert.equal(schedule[0].id, reused.id);
    assert.equal(schedule[0].checkInOpen, true);
    assert.deepEqual(await call("get_staff", outside, { query: { date } }), []);
    const checkIn = (session, id = reused.id) => call("post_staff_by_id_check-in", session, { params: { id } });
    await assert.rejects(checkIn(otherDoctor), { status: 403 });
    await assert.rejects(checkIn(outside), { status: 404 });
    const [arrival, duplicate] = await Promise.all([checkIn(nurse), checkIn(nurse)]);
    assert.deepEqual(arrival, duplicate);
    assert.equal((await call("get_mine", other)).appointments[0].status, "vitals_waiting");

    const ready = async visitId => {
      assert.deepEqual(await call("post_triage_next", nurse, { api: triageApi }), { visitId });
      assert.deepEqual(await call("post_triage_by_visitId_vitals", nurse, {
        api: triageApi, params: { visitId }, body: { vitals: { pulse: 72 } },
      }), { visitId });
    };
    const nextQueue = (session, priority = false) =>
      call("post_opd_consultation_queue_next", session, { api: queueApi, body: { priority } });
    await ready(arrival.visitId);
    assert.equal((await call("get_mine", other)).appointments[0].status, "waiting");
    assert.equal((await nextQueue(otherDoctor)).code, 409);
    const otherList = await call("post_opd_by_page", otherDoctor, {
      api: queueApi, params: { page: "consultation" },
    });
    assert.deepEqual(otherList.rows, []);

    const secondId = randomUUID();
    await run(`
      INSERT INTO emr.appointments(id, ticket, patient_id, dept_id, doctor_id, starts_at, symptoms, coverage)
      VALUES ($1, 'SECOND', 'H3', 1, 1, now(), 'Routine', 'cash')
    `, [secondId]);
    const another = await checkIn(nurse, secondId);
    await ready(another.visitId);
    await run("UPDATE emr.appointments SET starts_at = now() + interval '1 day' WHERE id = $1", [secondId]);
    await run(`
      INSERT INTO emr.visits(visit_id, patient_id, visit_type, dept_id, status, opd_queue_entered_at)
      VALUES ('NORMAL', 'H4', 'OPD', 1, 'WAITING', now() - interval '1 hour')
    `);
    assert.deepEqual(await nextQueue(doctor, true), arrival);
    assert.equal((await call("get_mine", other)).appointments[0].status, "in_progress");
    await run("UPDATE emr.visits SET status = 'COMPLETED' WHERE visit_id = $1", [arrival.visitId]);
    assert.equal((await nextQueue(doctor, true)).code, 409);
    assert.deepEqual(await nextQueue(doctor), { visitId: "NORMAL" });
    await run("UPDATE emr.visits SET status = 'COMPLETED' WHERE visit_id = 'NORMAL'");
    assert.equal((await nextQueue(doctor, true)).code, 409);
    await run("UPDATE emr.appointments SET starts_at = now() WHERE id = $1", [secondId]);
    assert.deepEqual(await nextQueue(doctor, true), another);
    const { rows: events } = await run("SELECT event_type FROM emr.appointment_event_outbox ORDER BY sequence");
    assert.deepEqual(events.map(event => event.event_type), ["created", "updated", "cancelled", "created", "updated", "updated"]);
    assert.equal((await run("SELECT * FROM emr.vital_signs")).rowCount, 2);
  } finally {
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  }
});
