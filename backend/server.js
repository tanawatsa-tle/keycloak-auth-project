import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { HttpErrorFilter, defineController } from "./http-controller.js";
import session from "express-session";
import dotenv from "dotenv";
import * as oidc from "openid-client";
import { externalPatientsController } from "./external-patients.js";
import { recordPatientView, recentPatientViews } from "./patient-view-log.js";
import { auditFilters, auditPage, auditPageSize } from "./audit-log.js";
import { hospitalController, hospitalStore } from "./hospital.js";

dotenv.config();

const health = defineController("Health");
const auth = defineController("Auth");
const profile = defineController("Profile");
const care = defineController("Care", { security: "session" });
const admin = defineController("Admin", { security: "session" });

// Environment configuration
const PORT = process.env.PORT || 3001;

const KEYCLOAK_ISSUER = process.env.KEYCLOAK_ISSUER;
const CLIENT_ID = process.env.KEYCLOAK_CLIENT_ID;
const CLIENT_SECRET = process.env.KEYCLOAK_CLIENT_SECRET;
const PROFILE_CLIENT_ID = process.env.KEYCLOAK_PROFILE_CLIENT_ID;
const PROFILE_CLIENT_SECRET = process.env.KEYCLOAK_PROFILE_CLIENT_SECRET;

const BACKEND_URL =
  process.env.BACKEND_URL || `http://localhost:${PORT}`;

const FRONTEND_URL =
  process.env.FRONTEND_URL || "http://localhost:5173";

// OpenID Connect configuration
let oidcConfig;
let profileOidcConfig;

// Check required environment variables
const requiredEnv = [
  "KEYCLOAK_ISSUER",
  "KEYCLOAK_CLIENT_ID",
  "KEYCLOAK_CLIENT_SECRET",
  "SESSION_SECRET",
];

for (const key of requiredEnv) {
  if (!process.env[key]) {
    throw new Error(`Missing environment variable: ${key}`);
  }
}

const sessionStore = new session.MemoryStore();
const sessionMiddleware = session({
  store: sessionStore,
  name: "keycloak.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 1000,
  },
});

// Helper: Save session
function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

// Read optional display claims from the access token returned by Keycloak.
function readAccessTokenClaims(accessToken) {
  const parts = accessToken?.split(".");
  if (parts?.length !== 3) return {};

  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) ?? {};
  } catch {
    return {};
  }
}

function applyTokens(session, tokens, claims = {}) {
  const access = readAccessTokenClaims(tokens.access_token);
  const id = claims.sub ?? access.sub;
  if (!id || (access.sub && access.sub !== id) || (session.user && session.user.id !== id)) {
    throw new Error("Token subject mismatch");
  }
  const claim = (key) => claims[key] ?? access[key];
  const realmRoles = [...new Set([claims, access].flatMap((token) => token.realm_access?.roles ?? [])
    .filter((role) => typeof role === "string"))];
  const portalRoles = realmRoles.map(normalizeRole);
  const staffId = Number(claim("staff_id"));
  const patientId = claim("patient_id");
  session.user = {
    id,
    username: claim("preferred_username") ?? session.user?.username,
    name: claim("name") ?? session.user?.name,
    firstName: claim("given_name") ?? session.user?.firstName,
    lastName: claim("family_name") ?? session.user?.lastName,
    email: claim("email") ?? session.user?.email,
    department: claim("department") ?? null,
    roles: realmRoles,
    realmRoles: [...new Set(portalRoles)],
    isAdmin: portalRoles.includes("admin"),
    staffId: Number.isInteger(staffId) && staffId > 0 && staffId <= 2147483647 ? staffId : null,
    patientId: typeof patientId === "string" && patientId.length <= 20 ? patientId : null,
  };
  session.idToken = tokens.id_token ?? session.idToken;
  session.accessToken = tokens.access_token;
  session.refreshToken = tokens.refresh_token ?? session.refreshToken;
}

function keycloakLogoutUrl(idToken) {
  return oidc.buildEndSessionUrl(oidcConfig, {
    id_token_hint: idToken,
    post_logout_redirect_uri: `${BACKEND_URL}/auth/logout/callback`,
  }).href;
}

// Helper: Require authentication
function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      authenticated: false,
      message: "Please login first",
    });
  }

  next();
}

const hospital = hospitalStore(process.env.HOSPITAL_DATABASE_URL);
const hospitalRoutes = hospitalController(hospital, requireAuth);

const hiddenRoles = new Set([
  "default-roles-my-hospital",
  "offline_access",
  "uma_authorization",
  "manage-account",
  "manage-account-links",
  "view-profile",
]);

function dashboardRole(user) {
  if (user.isAdmin) return "admin";
  if (user.realmRoles?.includes("doctor")) return "doctor";
  if (user.realmRoles?.includes("nurse")) return "nurse";
  if (user.realmRoles?.includes("patient")) return "patient";
  return null;
}

function userForResponse(user) {
  return {
    ...user,
    dashboardRole: dashboardRole(user),
    roles: (user.roles ?? []).filter((role) => !hiddenRoles.has(role)),
  };
}

function requireAdmin(req, res, next) {
  if (!req.session.user.isAdmin) {
    return res.status(403).json({ message: "The admin realm role is required." });
  }
  next();
}

async function keycloakAdminToken() {
  if (!profileOidcConfig) {
    throw Object.assign(new Error("Keycloak service account is not configured."), { status: 503 });
  }
  const { access_token: accessToken } = await oidc.clientCredentialsGrant(profileOidcConfig);
  return accessToken;
}

async function keycloakAdmin(path, options = {}) {
  const accessToken = options.accessToken ?? await keycloakAdminToken();
  const url = new URL(KEYCLOAK_ISSUER);
  url.pathname = url.pathname.replace(/\/realms\/([^/]+)\/?$/, "/admin/realms/$1") + path;
  url.search = new URLSearchParams(options.query ?? {}).toString();
  return fetch(url, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(options.body && { "Content-Type": "application/json" }),
    },
    body: options.body && JSON.stringify(options.body),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
}

function keycloakUsers(path = "", options) {
  return keycloakAdmin("/users" + path, options);
}

const keycloakPageSize = 100;

async function readKeycloakPage(path, accessToken, first, query) {
  const response = await keycloakAdmin(path, {
    accessToken,
    query: { ...query, first, max: keycloakPageSize },
  });
  if (!response.ok) {
    throw Object.assign(new Error("Could not read ward or user information from Keycloak."), { status: 502 });
  }
  return response.json();
}

async function listKeycloakEntries(path, accessToken, query) {
  const entries = [];
  for (let first = 0; ; first += keycloakPageSize) {
    const page = await readKeycloakPage(path, accessToken, first, query);
    entries.push(...page);
    if (page.length < keycloakPageSize) return entries;
  }
}

async function effectiveRealmRoles(id, accessToken) {
  // Effective mappings include roles inherited through groups and composites.
  const response = await keycloakUsers(`/${encodeURIComponent(id)}/role-mappings/realm/composite`, { accessToken });
  if (response.status === 404) return [];
  if (!response.ok) {
    throw Object.assign(new Error("Could not read effective realm roles from Keycloak."), { status: 502 });
  }
  return (await response.json()).map(({ name }) => name);
}

async function findExternalPatient(accountId) {
  const accessToken = await keycloakAdminToken();
  const matches = await listKeycloakEntries("/users", accessToken, {
    q: `accountId:${accountId}`,
    briefRepresentation: false,
  });
  const exact = matches.filter(({ attributes }) => attributes?.accountId?.includes(accountId));
  if (exact.length !== 1) return null;

  const [account] = exact;
  const roles = await effectiveRealmRoles(account.id, accessToken);
  return roles.includes("patient") ? account : null;
}

const his = externalPatientsController({
  issuer: KEYCLOAK_ISSUER,
  audience: process.env.KEYCLOAK_HIS_AUDIENCE || "his-api",
  clientId: process.env.KEYCLOAK_HIS_CLIENT_ID || "external-lab",
}, findExternalPatient);

async function listRolesForUsers(users, accessToken) {
  const results = [];
  const batchSize = 10;
  for (let offset = 0; offset < users.length; offset += batchSize) {
    const batch = users.slice(offset, offset + batchSize);
    results.push(...await Promise.all(batch.map(({ id }) => effectiveRealmRoles(id, accessToken))));
  }
  return results;
}

care.get("/api/care", requireAuth, async (req, res) => {
  const user = req.session.user;
  const role = dashboardRole(user);
  if (!["patient", "doctor", "nurse"].includes(role)) {
    return res.status(403).json({ message: "A patient, doctor, or nurse realm role is required." });
  }
  res.set("Cache-Control", "no-store");
  res.json(await hospital.care(user, role));
});

care.post("/api/care/patients/:id/view", requireAuth, async (req, res) => {
  const user = req.session.user;
  const role = dashboardRole(user);
  if (role !== "doctor" && role !== "nurse") {
    return res.status(403).json({ message: "Only doctors and nurses can open patient details." });
  }
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "A JSON request is required." });
  }
  const { patients } = await hospital.care(user, role, req.params.id);
  const patient = patients[0];
  if (!patient) return res.status(404).json({ message: "Patient not found in your assignments." });
  recordPatientView(user, patient);
  res.set("Cache-Control", "no-store");
  res.json(patient);
});

admin.get("/api/admin/summary", requireAuth, requireAdmin, async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(await hospital.summary());
});

admin.get("/api/admin/audit", requireAuth, requireAdmin, async (req, res) => {
  const first = Number(req.query.first ?? 0);
  const { filter = "all", search = "" } = req.query;
  if (!Number.isSafeInteger(first + auditPageSize * 5) || first < 0 || first % auditPageSize !== 0 ||
      !auditFilters.has(filter) || typeof search !== "string" || search.length > 200) {
    return res.status(400).json({ message: "Invalid audit filters or page." });
  }
  let token;
  const result = await auditPage({
    first, filter, search: search.trim(), clientId: CLIENT_ID, loadViews: recentPatientViews,
    loadKeycloak: async (path, query) => {
      token ??= keycloakAdminToken();
      const response = await keycloakAdmin(path, { query, accessToken: await token });
      if (!response.ok) {
        throw Object.assign(new Error("Could not read audit events. Check Keycloak event permissions."), { status: 502 });
      }
      return response.json();
    },
  });
  res.set("Cache-Control", "no-store");
  res.json(result);
});

// Health check
health.get("/health", (req, res) => {
  res.json({
    status: "OK",
    message: "Backend server is running",
  });
});

// ==========================================
// 1. LOGIN
// ==========================================

auth.get([
  "/auth/login",
  "/auth/login/microsoft",
  "/auth/register",
  "/auth/register/google",
  "/auth/register/microsoft",
], async (req, res) => {
  const microsoftSignup = req.path === "/auth/register/microsoft";
  const microsoftAuth = req.path === "/auth/login/microsoft" || microsoftSignup;
  const googleSignup = req.path === "/auth/register/google";
  const formSignup = req.path === "/auth/register";
  const registering = formSignup || googleSignup || microsoftSignup;
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const codeChallenge =
    await oidc.calculatePKCECodeChallenge(codeVerifier);

  const state = oidc.randomState();
  const nonce = oidc.randomNonce();

  // Store temporary authentication data
  req.session.codeVerifier = codeVerifier;
  req.session.state = state;
  req.session.nonce = nonce;
  req.session.registering = registering;

  await saveSession(req);

  // Create Keycloak login URL
  const signupParams = googleSignup
    ? { kc_idp_hint: "google", prompt: "login" }
    : formSignup ? { prompt: "create" } : {};
  const loginUrl = oidc.buildAuthorizationUrl(oidcConfig, {
    redirect_uri: `${BACKEND_URL}/auth/callback`,
    response_type: "code",
    scope: "openid profile email",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
    nonce,
    ...signupParams,
    ...(microsoftAuth && {
      kc_idp_hint: "microsoft",
      prompt: "select_account",
      max_age: "0",
    }),
  });

  // Redirect browser to Keycloak
  res.redirect(loginUrl.href);
});

// ==========================================
// 2. KEYCLOAK CALLBACK
// ==========================================

auth.get("/auth/callback", async (req, res) => {
  const { codeVerifier, state, nonce, registering } = req.session;

  if (!codeVerifier || !state || !nonce) {
    return res.redirect(FRONTEND_URL);
  }

  // Get callback URL
  const currentUrl = new URL(
    `${BACKEND_URL}${req.originalUrl}`
  );

  // Exchange authorization code for tokens
  const tokens = await oidc.authorizationCodeGrant(
    oidcConfig,
    currentUrl,
    {
      pkceCodeVerifier: codeVerifier,
      expectedState: state,
      expectedNonce: nonce,
    }
  );

  const claims = tokens.claims();

  if (!claims) {
    throw new Error("ID token claims not found");
  }

  // Regenerate session to prevent session fixation
  await new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  if (registering) {
    return res.redirect(keycloakLogoutUrl(tokens.id_token));
  }

  applyTokens(req.session, tokens, claims);

  await saveSession(req);

  console.log("User logged in:", req.session.user.username);

  // Let React open the dashboard for the signed-in role.
  res.redirect(FRONTEND_URL);
});

// ==========================================
// 3. CHECK LOGIN STATUS
// ==========================================

auth.post("/auth/refresh", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!req.is("application/json")) return res.sendStatus(415);
  if (!req.session.refreshToken) return res.status(401).json({ message: "Sign in again." });
  try {
    const tokens = await oidc.refreshTokenGrant(oidcConfig, req.session.refreshToken);
    applyTokens(req.session, tokens, tokens.claims());
    await saveSession(req);
    res.json({ user: userForResponse(req.session.user) });
  } catch {
    res.status(401).json({ message: "Could not refresh your session. Sign in again." });
  }
});

profile.get("/api/me", (req, res) => {
  if (!req.session.user) {
    return res.status(401).json({
      authenticated: false,
      message: "Not logged in",
    });
  }

  res.json({
    authenticated: true,
    user: userForResponse(req.session.user),
  });
});

profile.get("/api/me/access-token", requireAuth, (req, res) => {
  res.set("Cache-Control", "no-store");
  const accessToken = req.session.accessToken;
  if (!accessToken) {
    return res.status(409).json({ message: "Sign out and sign in again to view your access token." });
  }
  const claims = readAccessTokenClaims(accessToken);
  if (claims.exp && claims.exp * 1000 <= Date.now()) {
    return res.status(409).json({ message: "Your access token expired. Sign in again for a fresh token." });
  }
  res.json({ accessToken, claims: Object.keys(claims).length ? claims : null });
});

profile.put("/api/me/profile", requireAuth, async (req, res) => {
  const { username, firstName, lastName } = req.body ?? {};
  if (
    typeof username !== "string" || !username.trim() || username.trim().length > 255 ||
    typeof firstName !== "string" || firstName.trim().length > 100 ||
    typeof lastName !== "string" || lastName.trim().length > 100
  ) {
    return res.status(400).json({ message: "Enter a username and names of up to 100 characters." });
  }

  if (!profileOidcConfig) {
    return res.status(503).json({ message: "Keycloak profile editing has not been configured." });
  }

  const profile = {
    username: username.trim(),
    firstName: firstName.trim(),
    lastName: lastName.trim(),
  };

  const response = await keycloakUsers(`/${encodeURIComponent(req.session.user.id)}`, {
    method: "PUT",
    body: profile,
  });

  if (response.status === 409) {
    return res.status(409).json({ message: "This username is already in use." });
  }
  if (response.status === 400) {
    return res.status(400).json({ message: "Keycloak rejected the profile. Check the username and realm profile rules." });
  }
  if (!response.ok) {
    return res.status(502).json({ message: "Keycloak could not update your profile." });
  }

  req.session.user = {
    ...req.session.user,
    ...profile,
    name: [profile.firstName, profile.lastName].filter(Boolean).join(" "),
  };
  delete req.session.profile;
  await saveSession(req);
  res.json({ user: userForResponse(req.session.user) });
});

const assignableRealmRoles = new Set(["patient", "doctor", "nurse", "admin"]);
const staffTypes = new Set(["DOCTOR", "NURSE", "PN", "NA", "PHARMACIST", "PT", "WARD_CLERK", "REGISTRAR", "HR"]);

const normalizeRole = (role) => role.startsWith("ROLE_") ? role.slice(5).toLowerCase() : role;
const validUserId = (id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const accountError = (message, status = 502) => Object.assign(new Error(message), { status });

async function currentAdminToken(req) {
  const token = await keycloakAdminToken();
  const id = req.session.user.id;
  const [roles, profile] = await Promise.all([
    effectiveRealmRoles(id, token),
    keycloakUsers(`/${encodeURIComponent(id)}`, { accessToken: token }),
  ]);
  if (!profile.ok || !(await profile.json()).enabled || !roles.map(normalizeRole).includes("admin")) {
    throw accountError("An active admin account is required.", 403);
  }
  return token;
}

async function assignRoles(id, names, accessToken) {
  const roles = await Promise.all(names.map(async (name) => {
    const response = await keycloakAdmin(`/roles/${name}`, { accessToken });
    if (response.status === 404) throw accountError(`Realm role ${name} is missing in Keycloak.`, 409);
    if (!response.ok) throw accountError("Keycloak could not read the selected role.");
    const { id, name: roleName } = await response.json();
    return { id, name: roleName };
  }));
  const response = await keycloakUsers(`/${encodeURIComponent(id)}/role-mappings/realm`, {
    accessToken, method: "POST", body: roles,
  });
  if (response.status === 404) throw accountError("User not found.", 404);
  if (!response.ok) throw accountError("Keycloak could not assign the role.");
}

async function accountStatus(id, enabled, accessToken) {
  await hospital.accountTransaction(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
    await db.query("UPDATE hr.staff SET is_active = $2 WHERE keycloak_user_id = $1", [id, enabled]);
    const { rowCount } = await db.query("SELECT 1 FROM emr.patients WHERE keycloak_user_id = $1", [id]);
    if (rowCount) {
      try {
        await db.query("UPDATE emr.patients SET is_active = $2 WHERE keycloak_user_id = $1", [id, enabled]);
      } catch (error) {
        if (error.code === "42703") throw accountError("Apply the Prisma migrations before changing a linked patient account.", 409);
        throw error;
      }
    }
    const response = await keycloakUsers(`/${id}`, {
      accessToken, method: "PUT", body: { enabled },
    });
    if (response.status === 404) throw accountError("User not found.", 404);
    if (!response.ok) throw accountError("Keycloak could not update account status.");
  });
}

admin.get("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
  const pageSize = 20;
  const first = Number(req.query.first ?? 0);
  if (!Number.isSafeInteger(first) || first < 0) {
    return res.status(400).json({ message: "Invalid page offset." });
  }
  const accessToken = await keycloakAdminToken();
  const [response, countResponse] = await Promise.all([
    keycloakUsers("", { accessToken, query: { first, max: pageSize } }),
    keycloakUsers("/count", { accessToken }),
  ]);
  if (!response.ok || !countResponse.ok) {
    return res.status(502).json({ message: "Keycloak could not list users." });
  }
  const total = await countResponse.json();
  const users = await response.json();
  const page = users.slice(0, pageSize);
  const [roles, linkedAccounts] = await Promise.all([
    listRolesForUsers(page, accessToken),
    hospital.query(`
      SELECT keycloak_user_id AS id, is_active IS TRUE AS active FROM hr.staff
      WHERE keycloak_user_id::text = ANY($1::text[])
      UNION ALL
      SELECT keycloak_user_id AS id, coalesce((to_jsonb(p)->>'is_active')::boolean, TRUE)
      FROM emr.patients p WHERE keycloak_user_id::text = ANY($1::text[])
    `, [page.map(({ id }) => id)]),
  ]);
  const hospitalStatuses = new Map(linkedAccounts.map(({ id, active }) => [id, active]));
  res.set("Cache-Control", "no-store");
  res.json({
    users: page.map(({ id, username, firstName, lastName, email, enabled }, index) => {
      const hospitalActive = hospitalStatuses.get(id);
      return {
        id, username, firstName, lastName, email,
        enabled: enabled && hospitalActive !== false,
        linked: hospitalStatuses.has(id),
        statusMismatch: hospitalStatuses.has(id) && hospitalActive !== enabled,
        roles: [...new Set(roles[index].map(normalizeRole).filter((role) =>
          assignableRealmRoles.has(role) || staffTypes.has(role.toUpperCase())))],
      };
    }),
    pageSize,
    hasNext: first + pageSize < total,
    total,
  });
});

admin.post("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
  const { username, firstName, lastName, email, password, staffType = "", departmentId = "" } = req.body ?? {};
  const fields = [[username, 255], [firstName, 100], [lastName, 100], [email, 254]];
  if (
    fields.some(([value, max]) => typeof value !== "string" || !value.trim() || value.trim().length > max) ||
    !/^[^\s@]+@[^\s@]+$/.test(email.trim()) ||
    typeof password !== "string" || !password.trim() || password.length > 256
  ) {
    return res.status(400).json({ message: "Enter a username, first and last name, valid email, and temporary password." });
  }
  const deptId = Number(departmentId);
  if (staffType && (!staffTypes.has(staffType) || !Number.isInteger(deptId) || deptId < 1 || deptId > 2147483647)) {
    return res.status(400).json({ message: "Select a staff type and enter a valid department ID." });
  }

  const accessToken = await currentAdminToken(req);
  const profile = {
    username: username.trim(), firstName: firstName.trim(), lastName: lastName.trim(),
    email: email.trim(), credentials: [{ type: "password", value: password, temporary: true }],
  };
  async function createKeycloakUser(extra) {
    const response = await keycloakUsers("", { accessToken, method: "POST", body: { ...profile, ...extra } });
    if (response.status === 409) throw accountError("That username or email already exists.", 409);
    if (response.status === 400) throw accountError("Keycloak rejected the account. Check the profile and password rules.", 400);
    if (!response.ok) throw accountError("Keycloak could not create the user.");
    const id = response.headers.get("location")?.split("/").at(-1);
    if (!id || !validUserId(id)) throw accountError("Keycloak did not return the new user ID.");
    return id;
  }

  if (!staffType) {
    await createKeycloakUser({ enabled: true });
    return res.status(201).json({ created: true });
  }

  let id;
  try {
    await hospital.accountTransaction(async (db) => {
      const { rows: [staff] } = await db.query(`
        INSERT INTO hr.staff (dept_id, first_name_th, last_name_th, staff_type, is_active)
        VALUES ($1, $2, $3, $4, FALSE) RETURNING staff_id
      `, [deptId, profile.firstName, profile.lastName, staffType]);
      id = await createKeycloakUser({
        enabled: false,
        attributes: { staff_id: [String(staff.staff_id)], dept_id: [String(deptId)] },
      });
      await assignRoles(id, ["ROLE_STAFF", `ROLE_${staffType}`], accessToken);
      await db.query("UPDATE hr.staff SET keycloak_user_id = $2 WHERE staff_id = $1", [staff.staff_id, id]);
    });
  } catch (error) {
    if (id) {
      const cleanup = await keycloakUsers(`/${id}`, { accessToken, method: "DELETE" }).catch(() => null);
      if (!cleanup || (!cleanup.ok && cleanup.status !== 404)) {
        throw accountError("Staff creation failed. A disabled Keycloak account may need review.");
      }
    }
    if (error.code === "23503") throw accountError("Department ID was not found.", 400);
    throw error;
  }

  try {
    await accountStatus(id, true, accessToken);
    res.status(201).json({ created: true });
  } catch {
    res.status(201).json({ created: true, activationPending: true });
  }
});

admin.put("/api/admin/users/:id/status", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { enabled } = req.body ?? {};
  if (!validUserId(id) || id === req.session.user.id || typeof enabled !== "boolean") {
    return res.status(400).json({ message: "Select another user and a valid account status." });
  }
  await accountStatus(id, enabled, await currentAdminToken(req));
  if (!enabled) {
    const sessions = await new Promise((resolve, reject) => {
      sessionStore.all((error, records) => error ? reject(error) : resolve(records));
    });
    await Promise.all(Object.entries(sessions)
      .filter(([, activeSession]) => activeSession.user?.id === id)
      .map(([sessionId]) => new Promise((resolve, reject) => {
        sessionStore.destroy(sessionId, (error) => error ? reject(error) : resolve());
      })));
  }
  res.json({ enabled });
});

admin.put("/api/admin/users/:id/password", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { password } = req.body ?? {};
  if (!validUserId(id) || typeof password !== "string" || !password.trim() || password.length > 256) {
    return res.status(400).json({ message: "Enter a valid temporary password." });
  }
  const response = await keycloakUsers(`/${id}/reset-password`, {
    accessToken: await currentAdminToken(req), method: "PUT",
    body: { type: "password", value: password, temporary: true },
  });
  if (response.status === 404) throw accountError("User not found.", 404);
  if (response.status === 400) throw accountError("Keycloak rejected the password. Check the realm password rules.", 400);
  if (!response.ok) throw accountError("Keycloak could not reset the password.");
  res.json({ reset: true });
});

admin.post("/api/admin/users/:id/roles", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { role } = req.body ?? {};
  if (!assignableRealmRoles.has(role)) {
    return res.status(400).json({ message: "Select patient, doctor, nurse, or admin." });
  }
  if (!id || id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
    return res.status(400).json({ message: "Invalid user ID." });
  }

  const accessToken = await currentAdminToken(req);
  await assignRoles(id, [role], accessToken);
  res.json({ role });
});

admin.delete("/api/admin/users/:id", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  if (id === req.session.user.id || id === "." || id === ".." || /[\/\\]/.test(id)) {
    return res.status(400).json({ message: "Select another user to delete." });
  }
  if (!validUserId(id)) return res.status(400).json({ message: "Invalid user ID." });
  const accessToken = await currentAdminToken(req);
  const [linked] = await hospital.query(`
    SELECT EXISTS (SELECT 1 FROM hr.staff WHERE keycloak_user_id = $1)
        OR EXISTS (SELECT 1 FROM emr.patients WHERE keycloak_user_id = $1) AS linked
  `, [id]);
  if (linked.linked) {
    return res.status(409).json({ message: "Suspend this linked account to preserve its hospital records." });
  }
  const response = await keycloakUsers(`/${id}`, { accessToken, method: "DELETE" });
  if (!response.ok && response.status !== 404) {
    return res.status(502).json({ message: "Keycloak could not delete the user." });
  }
  res.json({ deleted: true });
});

// ==========================================
// 5. LOGOUT
// ==========================================

auth.get("/auth/logout", async (req, res) => {
  const idToken = req.session.idToken;
  await new Promise((resolve, reject) => {
    req.session.destroy((error) => error ? reject(error) : resolve());
  });
  res.clearCookie("keycloak.sid", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  });
  res.redirect(idToken ? keycloakLogoutUrl(idToken) : `${BACKEND_URL}/auth/login`);
});

// ==========================================
// 6. LOGOUT CALLBACK
// ==========================================

auth.get("/auth/logout/callback", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("keycloak.sid");

    res.redirect(`${BACKEND_URL}/auth/login`);
  });
});

// ==========================================
// 8. INITIALIZE KEYCLOAK AND START SERVER
// ==========================================

async function startServer() {
  try {
    console.log("Connecting to Keycloak...");

    oidcConfig = await oidc.discovery(
      new URL(KEYCLOAK_ISSUER),
      CLIENT_ID,
      CLIENT_SECRET,
      undefined,
        {
            execute: [oidc.allowInsecureRequests],
        }
    );

    console.log("Successfully connected to Keycloak!");

    if (PROFILE_CLIENT_ID && PROFILE_CLIENT_SECRET) {
      profileOidcConfig = new oidc.Configuration(
        oidcConfig.serverMetadata(),
        PROFILE_CLIENT_ID,
        PROFILE_CLIENT_SECRET
      );
      if (new URL(KEYCLOAK_ISSUER).protocol === "http:") {
        oidc.allowInsecureRequests(profileOidcConfig);
      }
    }

    class AppModule {}
    Module({
      controllers: [health, auth, profile, care, admin, hospitalRoutes, his].map(({ controller }) => controller),
    })(AppModule);

    const app = await NestFactory.create(AppModule);
    app.enableCors({ origin: FRONTEND_URL, credentials: true });
    app.use(sessionMiddleware);
    app.useGlobalFilters(new HttpErrorFilter());
    app.enableShutdownHooks();

    const swagger = new DocumentBuilder()
      .setTitle("Hospital API")
      .setVersion("1.0")
      .addCookieAuth("keycloak.sid", { type: "apiKey", in: "cookie" }, "session")
      .addBearerAuth({ type: "http", scheme: "bearer", bearerFormat: "JWT" }, "his")
      .build();
    SwaggerModule.setup("docs", app, () => SwaggerModule.createDocument(app, swagger));

    await app.listen(PORT);
    console.log(`Backend: ${BACKEND_URL} | Swagger: ${BACKEND_URL}/docs`);
  } catch (error) {
    console.error("Failed to initialize Keycloak:", error);
    process.exit(1);
  }
}

startServer();
