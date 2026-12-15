import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { authController } from "./src/controllers/auth.js";
import { accountProfile, normalizePhone, validBirthDate } from "./src/repositories/account-profile.js";
import { privacy } from "./src/services/patient-privacy.js";

test("registration validates Thai mobiles, real dates and session ownership", async () => {
  assert.equal(normalizePhone("+66 80-000-0000"), "0800000000");
  for (const bad of ["123", null, "+1 2125550000", "abcdefghij"]) assert.equal(normalizePhone(bad), null);
  assert.equal(validBirthDate("2000-02-29"), true);
  for (const bad of ["2001-02-29", "2999-01-01", null, "1999-00-01"]) assert.equal(validBirthDate(bad), false);
  let saved;
  const { controller } = authController({ accounts: { register: (...args) => { saved = args; } }, saveSession: async () => {} });
  const api = new controller();
  const session = {};
  const submit = async phone => {
    const res = { set() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
    await api.post_auth_registration({ session, is: () => true,
      body: { subject: "another-user", dob: "2000-02-29", phone } }, res);
    return res;
  };
  assert.equal((await submit("0800000000")).code, 401);
  session.pendingRegistration = { subject: "owner", expires: Date.now() - 1 };
  assert.equal((await submit("0800000000")).code, 401);
  session.pendingRegistration.expires = Date.now() + 60000;
  assert.equal((await submit("invalid")).code, 400);
  assert.equal(saved, undefined);
  assert.equal((await submit("0800000000")).value.complete, true);
  assert.deepEqual(saved, ["owner", "0800000000", "2000-02-29"]);
  assert.equal((await submit("0800000000")).code, 401);
});

test("supplementary registration is skipped for staff, admins and linked accounts", async () => {
  const accounts = accountProfile({ query: async () => [] });
  for (const user of [{ staffId: 7 }, { isAdmin: true }, { patientId: "TEST" }, { realmRoles: ["staff"] }]) {
    assert.equal(await accounts.needsRegistration(user), false);
  }
  assert.equal(await accounts.needsRegistration({ id: "unlinked", realmRoles: [] }), true);
});

test("profile reads require matching subject and HN, account data stays encrypted", {
  skip: !process.env.PRIVACY_TEST_URL,
}, async () => {
  const url = new URL(process.env.PRIVACY_TEST_URL);
  assert.equal(url.pathname, "/hospital_seed_test");
  assert.equal(url.hostname, "127.0.0.1");
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query("BEGIN READ WRITE");
    const query = async (sql, args) => (await db.query(sql, args)).rows;
    const subject = randomUUID();
    const hn = "T" + subject.slice(0, 12);
    const accounts = accountProfile({ query, accountTransaction: work => work(db),
      staffFor: async () => null, patientFor: async () => ({ hn, name: "Test" }) });
    const user = { id: subject, realmRoles: ["patient"] };
    await accounts.register(subject,"0800000000","2000-01-01");
    const [row] = await query("SELECT * FROM emr.portal_profiles WHERE subject=$1", [subject]);
    assert.ok(row.phone_cipher.startsWith("v1.") && row.birth_date_cipher.startsWith("v1."));
    assert.equal(await accounts.needsRegistration(user),false);
    await query(`INSERT INTO emr.patients(patient_id,keycloak_user_id,first_name_th,last_name_th,dob,gender,phone_cipher)
      VALUES ($1,$2,'Test','Profile','2000-01-01','OTHER',$3)`,[hn,subject,privacy().seal(hn,"phone","0800000000")]);
    const result = await accounts.read(user);
    assert.equal(result.patient.hn,hn);
    assert.equal(result.patient.phone,"080-XXX-X000");
    assert.equal(result.contact.dob,"2000-01-01");
    assert.deepEqual(await accounts.read({ ...user, id: randomUUID() }), {});
    assert.equal((await accounts.read({ ...user, realmRoles: [] })).patient, undefined);
  } finally { await db.query("ROLLBACK"); await db.end(); }
});
