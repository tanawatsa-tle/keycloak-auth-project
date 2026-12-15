import assert from "node:assert/strict";
import test from "node:test";
import { seedConfig } from "./prisma/seeds/config.js";
import { identity } from "./prisma/seeds/users.js";
import { maskCitizenId, maskPhone, maskEmail } from "./src/services/masking.js";

const env = {
  NODE_ENV: "test", SEED_ENV: "test", SEED_CONFIRM: "synthetic-only",
  SEED_DATABASE_URL: "postgresql://tester@localhost:5434/hospital_seed_test",
};

test("require explicit local seed profile, exact target and bounded sizes", () => {
  assert.equal(seedConfig(env).patients, 4);
  assert.equal(seedConfig({ ...env, SEED_PATIENTS: "23" }).patients, 23);
  for (const override of [
    { NODE_ENV: "production" }, { NODE_ENV: "production", SEED_ENV: "production" },
    { SEED_ENV: "demo" }, { SEED_CONFIRM: "" }, { SEED_PATIENTS: "501" }, { SEED_TEAMS: "0" },
    { SEED_DATABASE_URL: undefined, HOSPITAL_DATABASE_URL: env.SEED_DATABASE_URL },
    ...["postgresql://u@localhost/my_database", "postgresql://u@remote/hospital_seed_test",
      "postgresql://u@localhost/hospital_seed_test?host=remote", "postgresql://u@localhost/hospital_seed_demo"]
      .map(SEED_DATABASE_URL => ({ SEED_DATABASE_URL })),
  ]) assert.throws(() => seedConfig({ ...env, ...override }));
});

test("offline users are stable, disabled, environment-specific and have no credentials", () => {
  const user = identity("test", "DOCTOR", 1);
  assert.deepEqual(user, identity("test", "DOCTOR", 1));
  assert.notEqual(user.id, identity("demo", "DOCTOR", 1).id);
  assert.equal(user.enabled, false);
  assert.match(user.email, /@example\.test$/);
  assert.equal("credentials" in user, false);
});

test("mask synthetic examples and fail closed for malformed values", () => {
  assert.equal(maskCitizenId("1-2345-67890-12-3"), "1-2345-XXXXX-12-3");
  assert.equal(maskPhone("0812345678"), "081-XXX-X678");
  assert.equal(maskEmail("somchai@example.test"), "so*****@example.test");
  assert.equal(maskEmail("a@example.test"), "*@example.test");
  for (const mask of [maskCitizenId, maskPhone, maskEmail])
    for (const value of [null, undefined, "", "invalid"]) assert.equal(mask(value), null);
});
