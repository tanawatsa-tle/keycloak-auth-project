import { appointmentsController } from "./controllers/appointments.js";
import { accountProfile } from "./repositories/account-profile.js";
import { readFileSync } from "node:fs";
import { notificationWriter } from "./repositories/notifications.js";
import { consumeOpd } from "./opd-events.js";
import "reflect-metadata";
import { createApp } from "./app.js";
import session from "express-session";
import dotenv from "dotenv";
import * as oidc from "openid-client";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { externalPatientsController } from "./controllers/his.js";
import { hospitalStore } from "./repositories/hospital.js";
import { healthController } from "./controllers/health.js";
import { authController } from "./controllers/auth.js";
import { profileController } from "./controllers/profile.js";
import { careController } from "./controllers/care.js";
import { adminController } from "./controllers/admin.js";
import { accessController } from "./controllers/hospital/access.js";
import { triageController } from "./controllers/hospital/triage.js";
import { opdQueueController } from "./controllers/hospital/opd-queue.js";
import { clinicalController } from "./controllers/hospital/clinical.js";
import { wardController } from "./controllers/hospital/ward.js";
import { pharmacyController } from "./controllers/hospital/pharmacy.js";
import { settingsController } from "./controllers/hospital/settings.js";
import { patientRegistryController } from "./controllers/hospital/patient-registry.js";
import { patientController } from "./controllers/hospital/patient.js";

dotenv.config();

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

const tlsEnabled = new URL(BACKEND_URL).protocol === "https:";
if (process.env.NODE_ENV === "production" && (!tlsEnabled || !FRONTEND_URL.startsWith("https://") || !KEYCLOAK_ISSUER?.startsWith("https://"))) {
  throw new Error("Production requires HTTPS for the API, frontend and Keycloak.");
}
const httpsOptions = tlsEnabled ? {
  key: readFileSync(process.env.TLS_KEY_FILE),
  cert: readFileSync(process.env.TLS_CERT_FILE),
} : undefined;

// OpenID Connect configuration
let oidcConfig;
let profileOidcConfig;
let accessTokenKeys;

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
    secure: tlsEnabled,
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

async function applyTokens(session, tokens, claims = {}) {
  const { payload: access } = await jwtVerify(tokens.access_token, accessTokenKeys, {
    issuer: oidcConfig.serverMetadata().issuer,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "sub"],
  });
  if (access.typ !== "Bearer" || access.azp !== CLIENT_ID) {
    throw new Error("Invalid portal access token");
  }
  const id = claims.sub ?? access.sub;
  if (!id || (access.sub && access.sub !== id) || (session.user && session.user.id !== id)) {
    throw new Error("Token subject mismatch");
  }
  const claim = (key) => claims[key] ?? access[key];
  const realmRoles = [...new Set((access.realm_access?.roles ?? [])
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
    emailVerified: claim("email_verified") ?? session.user?.emailVerified ?? false,
    department: claim("department") ?? null,
    roles: realmRoles,
    realmRoles: [...new Set(portalRoles)],
    isAdmin: portalRoles.includes("admin"),
    staffId: Number.isInteger(staffId) && staffId > 0 && staffId <= 2147483647 ? staffId : null,
    patientId: typeof patientId === "string" && patientId.length <= 20 ? patientId : null,
  };
  session.idToken = tokens.id_token ?? session.idToken;
  session.accessToken = tokens.access_token;
  session.accessTokenExpiresAt = access.exp * 1000;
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
  if (!req.session.user || !(req.session.accessTokenExpiresAt > Date.now())) {
    return res.status(401).json({
      authenticated: false,
      message: "Please login first",
    });
  }

  next();
}

const hospital = hospitalStore(process.env.HOSPITAL_DATABASE_URL);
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

const normalizeRole = (role) => role.startsWith("ROLE_") ? role.slice(5).toLowerCase() : role;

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

    accessTokenKeys = createRemoteJWKSet(new URL(oidcConfig.serverMetadata().jwks_uri), { timeoutDuration: 5000 });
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

    const accounts = accountProfile(hospital);
    const controllers = [
      healthController(),
      appointmentsController(hospital, requireAuth),
      authController({ accounts,
        requireAuth, saveSession, applyTokens, userForResponse, keycloakLogoutUrl, oidcConfig, BACKEND_URL, FRONTEND_URL,
      }),
      profileController({ accounts,
        requireAuth, userForResponse, readAccessTokenClaims, profileOidcConfig, keycloakUsers, saveSession,
      }),
      careController({ requireAuth, dashboardRole, hospital }),
      adminController({
        requireAuth, requireAdmin, hospital, CLIENT_ID, keycloakAdminToken, keycloakAdmin,
        keycloakUsers, effectiveRealmRoles, normalizeRole, sessionStore,
      }),
      ...[accessController, opdQueueController, triageController, clinicalController, wardController,
        pharmacyController, settingsController, patientController, patientRegistryController].map((factory) => factory(hospital, requireAuth)),
      his,
    ];
    const app = await createApp({ controllers, frontendUrl: FRONTEND_URL, sessionMiddleware, httpsOptions });
    await app.listen(PORT);
    for (const kind of ["queue", "notification"]) void consumeOpd(kind, notificationWriter(hospital));
    console.log(`Backend: ${BACKEND_URL} | Swagger: ${BACKEND_URL}/docs`);
  } catch (error) {
    console.error("Failed to initialize Keycloak:", error);
    process.exit(1);
  }
}

startServer();
