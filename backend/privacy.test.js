import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createPrivacy, searchTerms } from "./src/services/patient-privacy.js";
import { patientRegistry } from "./src/repositories/patient-registry.js";
import { patientRegistryController } from "./src/controllers/hospital/patient-registry.js";
import pg from "pg";

test("authenticated encryption binds patient and field, HMAC and masking never return plaintext", () => {
  const keys = createPrivacy({ aes: randomBytes(32), hmac: randomBytes(32) });
  const value = "0000000000000";
  const sealed = keys.seal("A", "nationalId", value);
  assert.notEqual(keys.seal("A", "nationalId", value), sealed);
  assert.equal(keys.open("A", "nationalId", sealed), value);
  assert.throws(() => keys.open("B", "nationalId", sealed));
  assert.throws(() => keys.open("A", "phone", sealed));
  assert.throws(() => keys.open("A", "nationalId", sealed.slice(0, -6) + "AAAAAA"));
  assert.equal(keys.index(value).length, 64);
  assert.notEqual(keys.index(value), keys.index("0000000000001"));
  assert.deepEqual(keys.present({ id: "A", national_id_cipher: sealed, phone_cipher: null }),
    { id: "A", nationalId: "0-0000-XXXXX-00-0", phone: null });
});

test("private registry round trip, duplicate detection and role checks", {
  skip: !process.env.PRIVACY_TEST_URL,
}, async () => {
  const url = new URL(process.env.PRIVACY_TEST_URL);
  assert.equal(url.pathname, "/hospital_seed_test");
  assert.equal(url.hostname, "127.0.0.1");
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query("BEGIN READ WRITE");
    const store = { query: async (sql,args) => (await db.query(sql,args)).rows,
      accountTransaction: work => work(db), staffFor: async user => ({ staff_type: user.role, dept_id: 102 }) };
    const registry = patientRegistry(store);
    const input = { firstName: "Synthetic", lastName: "Privacy", gender: "OTHER", dateOfBirth: "2000-01-01",
      phone: "0001112223", nationalId: "0000009999999" };
    const audit = { actor: "test", role: "REGISTRAR" };
    const { patient } = await registry.save(102, input, null, audit);
    assert.equal(patient.phone, "000-XXX-X223");
    assert.equal((await registry.save(102, input, null, audit)).status, 409);
    assert.equal((await registry.search(input.nationalId))[0].id,patient.id);
    assert.deepEqual((await searchTerms(store.query, input.nationalId)).slice(0,2),[null,null]);
    await registry.save(102, { ...input, phone: undefined, nationalId: undefined },patient.id,audit);
    const { controller } = patientRegistryController(store, (_,__,next) => next());
    const api = new controller();
    async function reveal(role) {
      const res = { set() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
      await api.post_patients_by_id_reveal({ session: { user: { role,id:"test" } }, params: { id: patient.id } },res);
      return res;
    }
    assert.equal((await reveal("RECEPTIONIST")).code,403);
    assert.equal((await reveal("DOCTOR")).code,403);
    assert.deepEqual((await reveal("REGISTRAR")).value, { phone:input.phone, nationalId:input.nationalId });
    const rows = await store.query("SELECT national_id,phone_number FROM emr.patients WHERE patient_id=$1",[patient.id]);
    assert.deepEqual(rows,[{ national_id:null,phone_number:null }]);
    await registry.save(102,{...input,nationalId:null,phone:null},patient.id,audit);
    assert.equal((await registry.find(patient.id)).phone,null);
  } finally { await db.query("ROLLBACK"); await db.end(); }
});
