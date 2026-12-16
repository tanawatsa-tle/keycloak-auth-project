import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { clinicalController } from "./src/controllers/hospital/clinical.js";
import { pharmacyController } from "./src/controllers/hospital/pharmacy.js";

test("pharmacy aggregates stock across lines and dispenses once under concurrent requests", {
  skip: !process.env.PHARMACY_TEST_DATABASE_URL,
}, async () => {
  const pool = new pg.Pool({ connectionString: process.env.PHARMACY_TEST_DATABASE_URL });
  const schema = "pharmacy_test_" + randomUUID().replaceAll("-", "");
  const scoped = sql => sql.replace(/\b(?:emr|orders)\./g, schema + ".");
  const run = (sql, args) => pool.query(scoped(sql), args);
  try {
    await pool.query("CREATE SCHEMA " + schema);
    await run(`
      CREATE TABLE emr.visits (
        visit_id text PRIMARY KEY, status text, dept_id int, visit_type text, doctor_staff_id int
      );
      CREATE TABLE orders.clinical_orders (
        order_id serial PRIMARY KEY, visit_id text, status text, ordered_by_staff_id int, order_type text
      );
      CREATE TABLE orders.clinical_order_items (
        id serial PRIMARY KEY, order_id int, item_name text, item_type text, quantity numeric,
        item_status text DEFAULT 'PENDING'
      );
      CREATE TABLE orders.order_med_details (
        order_item_id int, type text, dose_per_time text, frequency text, dosage_instruction text, route text
      );
      CREATE TABLE orders.pharmacy_dispenses (dispense_id serial PRIMARY KEY, order_id int, dispensed_by_staff_id int);
      CREATE TABLE emr.opd_event_outbox (event_id uuid, department_id int, event_type text);
      INSERT INTO emr.visits VALUES ('current', 'IN_CONSULTATION', 1, 'OPD', 1), ('legacy', 'PHARMACY', 1, 'OPD', 1);
      INSERT INTO orders.clinical_orders (visit_id, status) VALUES ('legacy', 'PENDING');
      INSERT INTO orders.clinical_order_items (order_id, item_name, item_type, quantity)
      VALUES (1, 'example B', 'MED', 1);
      INSERT INTO orders.order_med_details (order_item_id, type) VALUES (1, 'TAKE_HOME');
    `);
    await run(await readFile(new URL("./prisma/migrations/20261216120000_pharmacy_inventory/migration.sql", import.meta.url), "utf8"));

    const store = {
      query: async (sql, args) => (await run(sql, args)).rows,
      staffFor: async user => ({ staff_id: 1, staff_type: user.role, dept_id: 1 }),
      async accountTransaction(work) {
        const db = await pool.connect();
        try {
          await db.query("BEGIN");
          const result = await work({ query: (sql, args) => db.query(scoped(sql), args) });
          await db.query("COMMIT");
          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        } finally {
          db.release();
        }
      },
    };
    const requireAuth = (_, __, next) => next();
    const pharmacy = new (pharmacyController(store, requireAuth).controller)();
    const clinical = new (clinicalController(store, requireAuth).controller)();
    async function call(api, route, { role = "PHARMACIST", body = {}, params = {}, query = {} } = {}) {
      const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; } };
      await api[route]({ session: { user: { role } }, is: () => true, body, params, query }, res);
      return res;
    }

    const add = (name, stock) => call(pharmacy, "post_pharmacy_medications", { body: { name, unit: "tablet", stock } });
    const a = (await add("Example A", "3")).data;
    const b = (await add("Example B", "1")).data;
    const remove = (medication, role = "PHARMACIST", version = medication.version) =>
      call(pharmacy, "delete_pharmacy_medications_by_medicationId", {
        role, params: { medicationId: String(medication.id) }, query: { version: String(version) },
      });
    const unused = (await add("Unused example", "2")).data;
    assert.equal((await remove(unused, "DOCTOR")).code, 403);
    assert.equal((await remove(unused, "PHARMACIST", unused.version + 1)).code, 409);
    assert.deepEqual((await remove(unused)).data, { id: unused.id });
    assert.equal((await remove(unused)).code, 404);
    assert.equal((await remove(b)).code, 409);

    const dispense = orderId => call(pharmacy, "post_pharmacy_by_orderId_dispense", { params: { orderId: String(orderId) } });
    assert.equal((await dispense(1)).code, 200);
    assert.equal((await remove(b, "PHARMACIST", b.version + 1)).code, 409);

    const item = { name: a.name, medicationId: a.id, medType: "TAKE_HOME", quantity: "1.75",
      instructions: "Test instructions", frequency: "" };
    const saved = await call(clinical, "post_opd_consultation_by_visitId", {
      role: "DOCTOR", params: { visitId: "current" }, body: { itemType: "MED", orderItems: [item, item] },
    });
    assert.equal(saved.code, 200);
    const { rows: [order] } = await run("SELECT order_id FROM orders.clinical_orders WHERE visit_id = 'current'");
    assert.equal((await dispense(order.order_id)).code, 409);
    assert.deepEqual((await run("SELECT stock FROM orders.medications ORDER BY medication_id")).rows,
      [{ stock: "3.00" }, { stock: "0.00" }]);

    const edit = (medication, stock) => call(pharmacy, "put_pharmacy_medications_by_medicationId", {
      params: { medicationId: String(medication.id) }, body: { ...medication, stock },
    });
    assert.equal((await edit(b, "4")).code, 409);
    assert.equal((await edit(a, "4")).code, 200);
    const results = await Promise.all([dispense(order.order_id), dispense(order.order_id)]);
    assert.deepEqual(results.map(result => result.data.alreadyDispensed).sort(), [false, true]);
    assert.deepEqual((await run("SELECT stock FROM orders.medications ORDER BY medication_id")).rows,
      [{ stock: "0.50" }, { stock: "0.00" }]);
    assert.deepEqual((await run("SELECT event_type FROM orders.pharmacy_event_outbox ORDER BY sequence")).rows,
      [{ event_type: "dispensed" }, { event_type: "order.created" }, { event_type: "dispensed" }]);
  } finally {
    await pool.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await pool.end();
  }
});
