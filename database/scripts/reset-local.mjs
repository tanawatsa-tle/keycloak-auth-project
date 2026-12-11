import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mockDepartments, mockDoctorDepartments } from "../seeds/mock-departments.mjs";

const realm = "my-hospital";
const base = "http://localhost:8080";
const adminPath = "/admin/realms/" + realm;
const apply = process.argv.includes("--apply");
const types = [
  ["ADMIN","ROLE_ADMIN",2,1], ["DOCTOR","ROLE_DOCTOR",8,3], ["NURSE","ROLE_NURSE",12,11],
  ["PHARMACIST","ROLE_PHARMACIST",4,23], ["DOCTOR","ROLE_DOCTOR",2,36],
  [null,"ROLE_PATIENT",60,41],
];
const claimTypes = { staff_id: "int", dept_id: "int", patient_id: "String" };

function compose(args, input) {
  const result = spawnSync("docker", ["compose", ...args], { encoding: "utf8", input });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "Docker Compose failed");
  return result.stdout;
}

const { services } = JSON.parse(compose(["config", "--format", "json"]));
const kc = services.keycloak.environment;
const pg = services.postgres.environment;
if (services.keycloak.container_name !== "auth-keycloak" ||
    services.postgres.container_name !== "my-postgres" || pg.POSTGRES_DB !== "my_database") {
  throw new Error("Expected the project's local Docker Compose services");
}

async function token() {
  const response = await fetch(base + "/realms/master/protocol/openid-connect/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: "admin-cli", grant_type: "password",
      username: kc.KC_BOOTSTRAP_ADMIN_USERNAME, password: kc.KC_BOOTSTRAP_ADMIN_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error("Keycloak master authentication failed: " + response.status);
  return (await response.json()).access_token;
}

let accessToken = await token();
let refreshedAt = Date.now();
async function api(path, method = "GET", body) {
  if (Date.now() - refreshedAt > 40_000) {
    accessToken = await token();
    refreshedAt = Date.now();
  }
  const response = await fetch(base + adminPath + path, {
    method,
    headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(method + " " + path + " failed: " + response.status + " " + (await response.text()).slice(0,400));
  if (method === "GET") return response.json();
  return response.headers.get("location");
}

async function list(path, query = "") {
  const rows = [];
  while (true) {
    const page = await api(path + "?max=100&first=" + rows.length + query);
    rows.push(...page);
    if (page.length < 100) return rows;
  }
}

async function humanUsers() {
  const users = await list("/users");
  const services = new Set();
  const clients = await list("/clients");
  for (const client of clients.filter((item) => item.serviceAccountsEnabled)) {
    const user = await api("/clients/" + client.id + "/service-account-user");
    services.add(user.id);
  }
  return users.filter((user) => !services.has(user.id));
}

function psql(sql) {
  return compose(["exec", "-T", "postgres", "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U",
    pg.POSTGRES_USER, "-d", pg.POSTGRES_DB], sql);
}

const existingUsers = await humanUsers();
const groups = await list("/groups", "&populateHierarchy=false");
const clients = await list("/clients");
const profile = await api("/users/profile");
console.log(JSON.stringify({
  realm, usersToReplace: existingUsers.length, groupsToRemove: groups.length,
  clients: clients.map(({clientId}) => clientId),
}));
console.log(psql("SELECT schemaname,tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2;"));
if (!apply) process.exit(0);

const roles = new Map((await list("/roles")).map((role) => [role.name, role]));
for (const name of ["ROLE_STAFF", "ROLE_REGISTRAR", "ROLE_HR", ...types.map(([, role]) => role), "admin", "doctor", "nurse", "patient"]) {
  if (!roles.has(name)) {
    await api("/roles", "POST", { name });
    roles.set(name, await api("/roles/" + name));
  }
}
for (const [role, legacy] of Object.entries({ ROLE_ADMIN: "admin", ROLE_DOCTOR: "doctor", ROLE_NURSE: "nurse", ROLE_PATIENT: "patient" })) {
  const composites = await api("/roles/" + role + "/composites");
  if (!composites.some(({ name }) => name === legacy)) {
    await api("/roles/" + role + "/composites", "POST", [roles.get(legacy)]);
  }
}

let profileChanged = false;
for (const name of [...Object.keys(claimTypes), "license_no"]) {
  if (!profile.attributes.some((attribute) => attribute.name === name)) {
    profile.attributes.push({ name, displayName: name, permissions: { view: ["admin"], edit: ["admin"] }, multivalued: false });
    profileChanged = true;
  }
}
if (profileChanged) await api("/users/profile", "PUT", profile);

for (const client of clients.filter(({ clientId }) => clientId === "nodejs-app")) {
  const path = "/clients/" + client.id + "/protocol-mappers/models";
  const current = await api(path);
  for (const [name, jsonType] of Object.entries(claimTypes)) {
    const mapper = {
      name: "hospital-" + name, protocol: "openid-connect", protocolMapper: "oidc-usermodel-attribute-mapper",
      config: { "user.attribute": name, "claim.name": name, "jsonType.label": jsonType,
        "access.token.claim": "true", "id.token.claim": "false", "userinfo.token.claim": "false" },
    };
    const existing = current.find((item) => item.name === mapper.name);
    if (existing) await api(path + "/" + existing.id, "PUT", { ...mapper, id: existing.id });
    else await api(path, "POST", mapper);
  }
}

const folder = mkdtempSync(join(tmpdir(), "hospital-mock-"));
const credentialsPath = join(folder, "credentials.json");
const batch = randomBytes(3).toString("hex");
const thaiNames = ["กานต์","ณัฐ","ปุณณ์","พิม","ขวัญ","ธีร์","ภัทร","ริน","นที","อิง"];
const accounts = [];
let committed = false;
function saveCredentials() {
  writeFileSync(credentialsPath, JSON.stringify(accounts.map(({username,password,role}) =>
    ({ username,password,role })), null, 2), { mode: 0o600 });
}
console.log("Credentials file: " + credentialsPath);
try {
  for (const [staffType, role, count, firstOrdinal] of types) {
    for (let index = 1; index <= count; index++) {
      const ordinal = firstOrdinal + index - 1;
      const username = "mock." + role.slice(5).toLowerCase() + "." + String(ordinal).padStart(2,"0") + "." + batch;
      const password = randomBytes(18).toString("base64url") + "!Aa7";
      const isStaff = staffType !== null && staffType !== "ADMIN";
      const staffId = isStaff ? ordinal : null;
      const deptId = mockDoctorDepartments.get(ordinal) ?? (staffType === "PHARMACIST" ? 3 : 1 + ordinal % 2);
      const patientId = staffType ? null : "HN-MOCK-" + ordinal;
      const license = ["DOCTOR","NURSE","PHARMACIST"].includes(staffType) ? "MOCK-" + ordinal : null;
      const attributes = isStaff ? { staff_id: [String(staffId)], dept_id: [String(deptId)] } : {};
      if (patientId) attributes.patient_id = [patientId];
      if (license) attributes.license_no = [license];
      const firstName = thaiNames[(ordinal-1)%thaiNames.length];
      const lastName = "ทดสอบ" + String(ordinal).padStart(3,"0");
      const location = await api("/users", "POST", {
        username, firstName, lastName, enabled: true, email: username + "@example.test", emailVerified: true,
        attributes, credentials: [{ type: "password", value: password, temporary: false }],
      });
      const id = location?.split("/").at(-1);
      const account = { id, ordinal, username, password, role, staffId, deptId, patientId, staffType, firstName, lastName, license };
      accounts.push(account);
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Keycloak did not return a UUID");
      await api("/users/" + id + "/role-mappings/realm", "POST",
        isStaff ? [roles.get("ROLE_STAFF"), roles.get(role)] : [roles.get(role)]);
      saveCredentials();
    }
  }

  const sqlValue = (value) => value == null ? "NULL" : "'" + String(value).replaceAll("'", "''") + "'";
  const values = accounts.map((a) => [a.ordinal,a.id,a.username,a.firstName,a.lastName,a.staffId,a.deptId,a.staffType,a.license,a.patientId]
    .map(sqlValue).join(",")).map((row) => "(" + row + ")").join(",\n");
  const departments = mockDepartments.map(([id, name]) => `(${id}, ${sqlValue(name)})`).join(", ");
  const ddl = readFileSync(new URL("../hospital.sql", import.meta.url), "utf8");
  const orderMigration = readFileSync(new URL(
    "../../backend/prisma/migrations/20261211160000_clinical_order_items/migration.sql", import.meta.url,
  ), "utf8").replace(/^BEGIN;\s*/, "").replace(/\s*COMMIT;\s*$/, "");
  const mock = readFileSync(new URL("../seeds/mock.sql", import.meta.url), "utf8");
  const patient043 = readFileSync(new URL("../seeds/mock-patient-043.sql", import.meta.url), "utf8");
  console.log(psql(`BEGIN;
DROP SCHEMA IF EXISTS orders,emr,facility,hr,master,mcp_workspace CASCADE;
${ddl}
INSERT INTO hr.departments (dept_id, dept_name) VALUES ${departments};
SELECT setval('hr.departments_dept_id_seq', (SELECT max(dept_id) FROM hr.departments));
CREATE TEMP TABLE mock_accounts (
 ordinal int, user_id uuid UNIQUE, username text, first_name text, last_name text,
 staff_id int, dept_id int, staff_type text, license_no text, patient_id text
);
INSERT INTO mock_accounts VALUES ${values};
${mock}
${patient043}
${orderMigration}
DO $check$
BEGIN
 IF (SELECT count(*) FROM hr.staff JOIN mock_accounts ON keycloak_user_id=user_id WHERE hr.staff.staff_id=mock_accounts.staff_id) <> 26
 OR (SELECT count(*) FROM emr.patients JOIN mock_accounts ON keycloak_user_id=user_id WHERE emr.patients.patient_id=mock_accounts.patient_id) <> 60
 THEN RAISE EXCEPTION 'Identity link verification failed'; END IF;
END
$check$;
COMMIT;`));
  committed = true;
  for (const migration of [
    "20261208000000_nurse_triage_queue",
    "20261209000000_opd_event_outbox",
    "20261209100000_patient_registry",
    "20261211120000_hospital_divisions",
    "20261211130000_ward_structure",
    "20261211140000_opd_vitals_queue",
    "20261211150000_opd_doctor_queue_event",
    "20261211170000_clinical_order_type",
    "20261211180000_order_item_categories",
  ]) {
    const file = new URL(`../../backend/prisma/migrations/${migration}/migration.sql`, import.meta.url);
    console.log(psql(readFileSync(file, "utf8")));
  }
} catch (error) {
  if (!committed) {
    for (const { id } of accounts) {
      if (id) await api("/users/" + id, "DELETE").catch((failure) => console.error(failure.message));
    }
  }
  throw error;
}

for (const { id } of existingUsers) await api("/users/" + id, "DELETE");
for (const { id } of groups) await api("/groups/" + id, "DELETE");
await api("/events", "DELETE");
await api("/admin-events", "DELETE");
const auditFile = new URL("../backend/patient-view-log.sqlite", import.meta.url);
if (existsSync(auditFile)) {
  const audit = new DatabaseSync(auditFile);
  try {
    audit.exec("PRAGMA busy_timeout=5000; DELETE FROM patient_views;");
    console.log("Local patient-view audit rows remaining: " +
      audit.prepare("SELECT count(*) AS count FROM patient_views").get().count);
  } finally {
    audit.close();
  }
}

const remainingUsers = await humanUsers();
const expected = new Set(accounts.map(({id}) => id));
if (remainingUsers.length !== accounts.length || remainingUsers.some(({id}) => !expected.has(id)) || (await list("/groups")).length) {
  throw new Error("Keycloak final user/group verification failed");
}
const effective = {};
for (const { id, role } of accounts) {
  const userRoles = await api("/users/" + id + "/role-mappings/realm/composite");
  if (!userRoles.some(({name}) => name === role)) throw new Error("Missing expected role " + role);
  effective[role] = (effective[role] ?? 0) + 1;
}
console.log(JSON.stringify({ accounts: remainingUsers.length, groups: 0, roles: effective, credentialsPath }));
console.log(psql(`
SELECT schemaname,count(*) FROM pg_tables WHERE schemaname IN ('hr','facility','master','emr','orders') GROUP BY 1 ORDER BY 1;
SELECT (SELECT count(*) FROM hr.staff) staff,(SELECT count(*) FROM emr.patients) patients,
 (SELECT count(*) FROM emr.visits) visits,(SELECT count(*) FROM emr.admissions) admissions,
 (SELECT count(*) FROM orders.medication_administrations) mar,
 to_regnamespace('mcp_workspace') IS NULL AS workspace_removed;
`));
