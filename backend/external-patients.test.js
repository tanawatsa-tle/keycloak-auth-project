import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createServer } from "node:http";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { externalPatientsController } from "./src/controllers/his.js";

test("HIS patient read accepts authorized access tokens and returns only the patient summary", async (t) => {
  const audience = "his-api";
  const clientId = "external-lab";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const { privateKey: otherKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  const server = createServer((_, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: "fixture", alg: "RS256", use: "sig" }] }));
  }).listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const issuer = `http://127.0.0.1:${server.address().port}/realm`;
  const lookups = [];
  const { controller } = externalPatientsController({ issuer, audience, clientId }, async (id) => {
    lookups.push(id);
    return id === "PAT-001" ? { firstName: "Test", lastName: "Patient", email: "internal@example.test" } : null;
  });
  class TestModule {}
  Module({ controllers: [controller] })(TestModule);
  const app = await NestFactory.create(TestModule, { logger: false });
  t.after(() => app.close());
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl();

  function token(overrides = {}, key = privateKey) {
    return new SignJWT({
      iss: issuer,
      aud: audience,
      azp: clientId,
      sub: "test-service-account",
      typ: "Bearer",
      exp: Math.floor(Date.now() / 1000) + 60,
      resource_access: { [audience]: { roles: ["patient-read"] } },
      ...overrides,
    }).setProtectedHeader({ alg: "RS256", kid: "fixture" }).sign(key);
  }

  function request(bearer, id = "PAT-001", method = "GET") {
    return fetch(`${base}/api/his/patients/${id}`, {
      method,
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    });
  }

  assert.equal((await request()).status, 401);
  assert.equal((await request(await token({}, otherKey))).status, 401);
  assert.equal((await request(await token({ aud: "other-api" }))).status, 401);
  assert.equal((await request(await token({ iss: "https://other.example" }))).status, 401);
  assert.equal((await request(await token({ exp: 1 }))).status, 401);
  assert.equal((await request(await token({ typ: "ID" }))).status, 401);
  assert.equal((await request(await token({ azp: "other-client" }))).status, 403);
  assert.equal((await request(await token({
    resource_access: { [audience]: { roles: ["lab-read"] } },
    realm_access: { roles: ["patient-read"] },
  }))).status, 403);
  assert.deepEqual(lookups, []);

  const valid = await token();
  const success = await request(valid);
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("cache-control"), "no-store");
  assert.deepEqual(await success.json(), { accountId: "PAT-001", firstName: "Test", lastName: "Patient" });
  assert.equal((await request(valid, "UNKNOWN")).status, 404);
  assert.equal((await request(valid, "PAT%3A001")).status, 400);
  assert.equal((await request(valid, "PAT-001", "PUT")).status, 404);
  assert.deepEqual(lookups, ["PAT-001", "UNKNOWN"]);
});
