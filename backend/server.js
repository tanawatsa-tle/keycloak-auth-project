
import express from "express";
import session from "express-session";
import cors from "cors";
import dotenv from "dotenv";
import * as oidc from "openid-client";
import { externalPatientsRouter } from "./external-patients.js";
import { recordPatientView, recentPatientViews } from "./patient-view-log.js";

dotenv.config();

const app = express();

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

// Middleware
app.use(express.json());

app.use(
  cors({
    origin: FRONTEND_URL,
    credentials: true,
  })
);

// Session configuration
app.use(
  session({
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
  })
);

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

async function getMicrosoftDepartment(accessToken) {
  const brokerUrl = KEYCLOAK_ISSUER.replace(/\/$/, "") + "/broker/microsoft/token";
  const options = { redirect: "error", signal: AbortSignal.timeout(5000) };

  try {
    const broker = await fetch(brokerUrl, {
      ...options,
      method: "POST",
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        token: accessToken,
      }),
    });
    if (!broker.ok) throw new Error(`Keycloak broker HTTP ${broker.status}`);
    const { access_token: microsoftToken } = await broker.json();
    if (!microsoftToken) throw new Error("Microsoft access token missing");

    const response = await fetch("https://graph.microsoft.com/v1.0/me?$select=department", {
      ...options,
      headers: { Authorization: `Bearer ${microsoftToken}` },
    });
    if (!response.ok) throw new Error(`Microsoft Graph HTTP ${response.status}`);
    const { department } = await response.json();
    return typeof department === "string" ? department.trim() || null : null;
  } catch (error) {
    console.warn("Could not read Microsoft department:", error.message);
    return null;
  }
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

const hiddenRoles = new Set([
  "default-roles-my-company",
  "offline_access",
  "uma_authorization",
  "manage-account",
  "manage-account-links",
  "view-profile",
]);

function dashboardRole(user) {
  if (user.isAdmin) return "admin";
  if (user.realmRoles?.includes("doctor")) return "doctor";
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

async function listGroupHierarchy(accessToken) {
  const roots = await listKeycloakEntries("/groups", accessToken, { populateHierarchy: false });
  const hierarchy = new Map();
  const pending = roots.map((group) => ({ group, parent: null }));
  while (pending.length) {
    const { group, parent } = pending.pop();
    const ward = /^Ward\s+\S/i.test(group.name) ? group : parent?.ward;
    let assignment;
    if (ward && ward === parent?.ward) {
      assignment = /^(assign|assignment)$/i.test(parent.group.name) ? group : parent.assignment;
    }
    const entry = { group, ward, assignment };
    hierarchy.set(group.id, entry);
    const children = await listKeycloakEntries(`/groups/${encodeURIComponent(group.id)}/children`, accessToken);
    for (const child of children) pending.push({ group: child, parent: entry });
  }
  return hierarchy;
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

app.use("/api/his", externalPatientsRouter({
  issuer: KEYCLOAK_ISSUER,
  audience: process.env.KEYCLOAK_HIS_AUDIENCE || "his-api",
  clientId: process.env.KEYCLOAK_HIS_CLIENT_ID || "external-lab",
}, findExternalPatient));

async function listRolesForUsers(users, accessToken) {
  const results = [];
  const batchSize = 10;
  for (let offset = 0; offset < users.length; offset += batchSize) {
    const batch = users.slice(offset, offset + batchSize);
    results.push(...await Promise.all(batch.map(({ id }) => effectiveRealmRoles(id, accessToken))));
  }
  return results;
}

async function countCareRoles(accessToken) {
  const counts = { doctors: 0, patients: 0 };
  for (let first = 0; ; first += keycloakPageSize) {
    const users = await readKeycloakPage("/users", accessToken, first, { briefRepresentation: true });
    const rolesByUser = await listRolesForUsers(users, accessToken);
    for (const roles of rolesByUser) {
      if (roles.includes("doctor")) counts.doctors++;
      if (roles.includes("patient")) counts.patients++;
    }
    if (users.length < keycloakPageSize) return counts;
  }
}

function accountDoctorNumber(account) {
  const values = account.attributes?.accountId;
  if (!Array.isArray(values) || values.length !== 1) return null;
  return values[0]?.match(/^DOC-0*([1-9]\d*)$/i)?.[1] ?? null;
}

function assignmentDoctorNumber(assignment) {
  return assignment?.name.match(/^(?:(?:doctor|doc)[ -]?)?0*([1-9]\d*)$/i)?.[1] ?? null;
}

async function listCareMembers(user, role, accessToken) {
  const memberships = await listKeycloakEntries(`/users/${encodeURIComponent(user.id)}/groups`, accessToken);
  const hierarchy = memberships.length ? await listGroupHierarchy(accessToken) : new Map();
  const wards = new Map();
  const assignedNumbersByWard = new Map();
  for (const { id } of memberships) {
    const membership = hierarchy.get(id);
    if (!membership?.ward) continue;
    const { ward, assignment } = membership;
    wards.set(ward.id, ward.name);
    const number = assignmentDoctorNumber(assignment);
    if (number) {
      const numbers = assignedNumbersByWard.get(ward.id) ?? new Set();
      numbers.add(number);
      assignedNumbersByWard.set(ward.id, numbers);
    }
  }

  let doctorNumber = null;
  if (role === "doctor" && wards.size) {
    const profile = await keycloakUsers(`/${encodeURIComponent(user.id)}`, { accessToken });
    if (!profile.ok) {
      throw Object.assign(new Error("Could not read the doctor account ID from Keycloak."), { status: 502 });
    }
    doctorNumber = accountDoctorNumber(await profile.json());
  }

  const membersById = new Map();
  for (const { group, ward, assignment } of hierarchy.values()) {
    if (!ward || !wards.has(ward.id)) continue;
    const assignedNumbers = assignedNumbersByWard.get(ward.id);
    if (role === "doctor") {
      if (!doctorNumber || assignmentDoctorNumber(assignment) !== doctorNumber) continue;
    } else if (!assignedNumbers?.size) {
      continue;
    }
    const members = await listKeycloakEntries(`/groups/${encodeURIComponent(group.id)}/members`, accessToken, {
      briefRepresentation: role === "doctor",
    });
    for (const member of members) {
      if (member.id === user.id) continue;
      if (role === "patient" && !assignedNumbers.has(accountDoctorNumber(member))) continue;
      const entry = membersById.get(member.id) ?? {
        id: member.id,
        name: [member.firstName, member.lastName].filter(Boolean).join(" ") || member.username,
        wards: new Set(),
      };
      entry.wards.add(ward.name);
      membersById.set(member.id, entry);
    }
  }

  const members = [...membersById.values()];
  const rolesByMember = await listRolesForUsers(members, accessToken);
  const targetRole = role === "patient" ? "doctor" : "patient";
  const matchingMembers = members.filter((_, index) => rolesByMember[index].includes(targetRole))
    .map((member) => ({ ...member, wards: [...member.wards] }));
  return { wardNames: [...new Set(wards.values())], matchingMembers };
}

app.get("/api/care", requireAuth, async (req, res) => {
  const user = req.session.user;
  const role = dashboardRole(user);
  if (role !== "patient" && role !== "doctor") {
    return res.status(403).json({ message: "A patient or doctor realm role is required." });
  }

  const accessToken = await keycloakAdminToken();
  const { wardNames, matchingMembers } = await listCareMembers(user, role, accessToken);
  res.set("Cache-Control", "no-store");
  if (role === "patient") {
    return res.json({ wards: wardNames, doctors: matchingMembers });
  }
  res.json({ patients: matchingMembers });
});

app.post("/api/care/patients/:id/view", requireAuth, async (req, res) => {
  const doctor = req.session.user;
  if (dashboardRole(doctor) !== "doctor") {
    return res.status(403).json({ message: "Only doctors can open patient details." });
  }
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "A JSON request is required." });
  }

  const accessToken = await keycloakAdminToken();
  if (!(await effectiveRealmRoles(doctor.id, accessToken)).includes("doctor")) {
    return res.status(403).json({ message: "Only doctors can open patient details." });
  }
  const { matchingMembers } = await listCareMembers(doctor, "doctor", accessToken);
  const assigned = matchingMembers.find(({ id }) => id === req.params.id);
  if (!assigned) return res.status(404).json({ message: "Patient not found in your assignments." });

  const profile = await keycloakUsers(`/${encodeURIComponent(assigned.id)}`, { accessToken });
  if (profile.status === 404) return res.status(404).json({ message: "Patient profile is unavailable." });
  if (!profile.ok) return res.status(502).json({ message: "Could not read the patient profile." });
  const { firstName, lastName, email, attributes } = await profile.json();
  const patient = { id: assigned.id, wards: assigned.wards, firstName, lastName, email, accountId: attributes?.accountId?.[0] };

  recordPatientView(doctor, patient);
  res.set("Cache-Control", "no-store");
  res.json(patient);
});

app.get("/api/admin/summary", requireAuth, requireAdmin, async (req, res) => {
  const accessToken = await keycloakAdminToken();
  const [total, counts, hierarchy] = await Promise.all([
    keycloakUsers("/count", { accessToken }),
    countCareRoles(accessToken),
    listGroupHierarchy(accessToken),
  ]);
  if (!total.ok) return res.status(502).json({ message: "Keycloak could not count users." });
  res.set("Cache-Control", "no-store");
  const wards = [...hierarchy.values()].filter(({ group, ward }) => group.id === ward?.id).length;
  res.json({ total: await total.json(), ...counts, wards });
});

app.get("/api/admin/audit", requireAuth, requireAdmin, async (req, res) => {
  const response = await keycloakAdmin("/admin-events", { query: { max: 25, direction: "desc" } });
  if (!response.ok) {
    return res.status(502).json({ message: "Could not read audit events. Check Keycloak event permissions." });
  }
  const events = await response.json();
  res.set("Cache-Control", "no-store");
  res.json(events.map(({ time, operationType, resourceType, resourcePath, authDetails, error }) => ({
    time, operationType, resourceType, resourcePath, actor: authDetails?.clientId, error: Boolean(error),
  })));
});

app.get("/api/admin/user-events", requireAuth, requireAdmin, async (req, res) => {
  const response = await keycloakAdmin("/events", { query: { max: 25, direction: "desc" } });
  if (!response.ok) {
    return res.status(502).json({ message: "Could not read user events. Check Keycloak event permissions." });
  }
  const events = (await response.json()).map(({ time, type, userId, clientId, details, error }) => ({
    time, type, account: details?.username || userId, clientId, error: Boolean(error),
  }));
  const patientViews = recentPatientViews(25).map((event) => ({ ...event, clientId: CLIENT_ID, error: false }));
  res.set("Cache-Control", "no-store");
  res.json([...patientViews, ...events].sort((a, b) => b.time - a.time).slice(0, 25));
});

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "OK",
    message: "Backend server is running",
  });
});

// ==========================================
// 1. LOGIN
// ==========================================

app.get([
  "/auth/login",
  "/auth/login/microsoft",
  "/auth/register",
  "/auth/register/google",
  "/auth/register/microsoft",
], async (req, res, next) => {
  try {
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
    req.session.microsoftAuth = microsoftAuth;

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
  } catch (error) {
    next(error);
  }
});

// ==========================================
// 2. KEYCLOAK CALLBACK
// ==========================================

app.get("/auth/callback", async (req, res, next) => {
  try {
    const { codeVerifier, state, nonce, registering, microsoftAuth } = req.session;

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

    // Keycloak includes realm and client roles in the access token by default.
    const accessClaims = readAccessTokenClaims(tokens.access_token);
    const roles = [claims, accessClaims].flatMap((tokenClaims) => [
      ...(tokenClaims.realm_access?.roles ?? []),
      ...Object.values(tokenClaims.resource_access ?? {}).flatMap(
        (client) => client.roles ?? []
      ),
    ]);

    // Save logged-in user
    req.session.user = {
      id: claims.sub,
      username: claims.preferred_username ?? accessClaims.preferred_username,
      name: claims.name ?? accessClaims.name,
      firstName: claims.given_name ?? accessClaims.given_name,
      lastName: claims.family_name ?? accessClaims.family_name,
      email: claims.email ?? accessClaims.email,
      department: microsoftAuth ? await getMicrosoftDepartment(tokens.access_token) : null,
      roles: [...new Set(roles)],
      realmRoles: [...new Set([claims, accessClaims].flatMap((token) => token.realm_access?.roles ?? []))],
      isAdmin: [claims, accessClaims].some((token) => token.realm_access?.roles?.includes("admin")),
    };

    // Keep ID token for Keycloak logout
    req.session.idToken = tokens.id_token;
    req.session.accessToken = tokens.access_token;

    await saveSession(req);

    console.log("User logged in:", req.session.user.username);

    // Let React open the dashboard for the signed-in role.
    res.redirect(FRONTEND_URL);
  } catch (error) {
    next(error);
  }
});

// ==========================================
// 3. CHECK LOGIN STATUS
// ==========================================

app.get("/api/me", (req, res) => {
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

app.get("/api/me/access-token", requireAuth, (req, res) => {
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

app.put("/api/me/profile", requireAuth, async (req, res) => {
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

const assignableRealmRoles = new Set(["patient", "doctor", "admin"]);

app.get("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
  const first = Number(req.query.first ?? 0);
  if (!Number.isSafeInteger(first) || first < 0) {
    return res.status(400).json({ message: "Invalid page offset." });
  }
  const accessToken = await keycloakAdminToken();
  const response = await keycloakUsers("", { accessToken, query: { first, max: 21 } });
  if (!response.ok) {
    return res.status(502).json({ message: "Keycloak could not list users." });
  }
  const users = await response.json();
  const page = users.slice(0, 20);
  const roles = await listRolesForUsers(page, accessToken);
  res.set("Cache-Control", "no-store");
  res.json({
    users: page.map(({ id, username, firstName, lastName, email }, index) => ({
      id, username, firstName, lastName, email,
      roles: roles[index].filter((role) => assignableRealmRoles.has(role)),
    })),
    hasNext: users.length > 20,
  });
});

app.post("/api/admin/users", requireAuth, requireAdmin, async (req, res) => {
  const { username, firstName, lastName, email, password } = req.body ?? {};
  const fields = [[username, 255], [firstName, 100], [lastName, 100], [email, 254]];
  if (
    fields.some(([value, max]) => typeof value !== "string" || !value.trim() || value.trim().length > max) ||
    !/^[^\s@]+@[^\s@]+$/.test(email.trim()) ||
    typeof password !== "string" || !password.trim() || password.length > 256
  ) {
    return res.status(400).json({ message: "Enter a username, first and last name, valid email, and temporary password." });
  }
  const response = await keycloakUsers("", {
    method: "POST",
    body: {
      username: username.trim(),
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim(),
      enabled: true,
      credentials: [{ type: "password", value: password, temporary: true }],
    },
  });
  if (response.status === 409) {
    return res.status(409).json({ message: "That username or email already exists." });
  }
  if (response.status === 400) {
    return res.status(400).json({ message: "Keycloak rejected the account. Check the profile and password rules." });
  }
  if (!response.ok) {
    return res.status(502).json({ message: "Keycloak could not create the user." });
  }
  res.status(201).json({ created: true });
});

app.post("/api/admin/users/:id/roles", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { role } = req.body ?? {};
  if (!assignableRealmRoles.has(role)) {
    return res.status(400).json({ message: "Select patient, doctor, or admin." });
  }
  if (!id || id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
    return res.status(400).json({ message: "Invalid user ID." });
  }

  const accessToken = await keycloakAdminToken();
  const adminRoles = await effectiveRealmRoles(req.session.user.id, accessToken);
  if (!adminRoles.includes("admin")) {
    return res.status(403).json({ message: "The admin realm role is required." });
  }

  const userPath = `/${encodeURIComponent(id)}`;
  const response = await keycloakAdmin(`/roles/${role}`, { accessToken });
  if (response.status === 404) {
    return res.status(409).json({ message: "This realm role is missing in Keycloak." });
  }
  if (!response.ok) return res.status(502).json({ message: "Keycloak could not read the selected role." });

  const { id: roleId, name } = await response.json();
  const assignment = await keycloakUsers(`${userPath}/role-mappings/realm`, {
    accessToken,
    method: "POST",
    body: [{ id: roleId, name }],
  });
  if (assignment.status === 404) return res.status(404).json({ message: "User not found." });
  if (!assignment.ok) return res.status(502).json({ message: "Keycloak could not assign the role." });
  res.json({ role: name });
});

app.delete("/api/admin/users/:id", requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  if (id === req.session.user.id || id === "." || id === ".." || /[\/\\]/.test(id)) {
    return res.status(400).json({ message: "Select another user to delete." });
  }
  const response = await keycloakUsers(`/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!response.ok && response.status !== 404) {
    return res.status(502).json({ message: "Keycloak could not delete the user." });
  }
  res.json({ deleted: true });
});

// ==========================================
// 5. LOGOUT
// ==========================================

app.get("/auth/logout", async (req, res, next) => {
  try {
    const idToken = req.session.idToken;

    // Destroy local application session
    req.session.destroy((error) => {
      if (error) {
        return next(error);
      }

      res.clearCookie("keycloak.sid", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
      });

      // If no ID token exists, return to login
      if (!idToken) {
        return res.redirect(`${BACKEND_URL}/auth/login`);
      }

      res.redirect(keycloakLogoutUrl(idToken));
    });
  } catch (error) {
    next(error);
  }
});

// ==========================================
// 6. LOGOUT CALLBACK
// ==========================================

app.get("/auth/logout/callback", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("keycloak.sid");

    res.redirect(`${BACKEND_URL}/auth/login`);
  });
});

// ==========================================
// 7. ERROR HANDLER
// ==========================================

app.use((error, req, res, next) => {
  console.error("Server error:", error);

  if (res.headersSent) {
    return next(error);
  }

  if (error.status === 502) {
    return res.status(502).json({ message: error.message });
  }

  if (error.status === 503) {
    return res.status(503).json({ message: "Keycloak service account is unavailable." });
  }

  res.status(500).json({
    message: "Something went wrong",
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

    app.listen(PORT, () => {
      console.log("--------------------------------");
      console.log(`Backend: ${BACKEND_URL}`);
      console.log(`Frontend: ${FRONTEND_URL}`);
      console.log(`Keycloak: ${KEYCLOAK_ISSUER}`);
      console.log("--------------------------------");
      console.log("Server is ready!");
    });
  } catch (error) {
    console.error("Failed to initialize Keycloak:", error);
    process.exit(1);
  }
}

startServer();
