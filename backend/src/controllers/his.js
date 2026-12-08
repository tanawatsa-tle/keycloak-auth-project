import { defineController } from "../http/controller.js";
import { createRemoteJWKSet, jwtVerify } from "jose";

export function requirePatientRead({ issuer, audience, clientId }) {
  const jwks = createRemoteJWKSet(
    new URL(`${issuer.replace(/\/$/, "")}/protocol/openid-connect/certs`),
    { timeoutDuration: 5000 },
  );

  return async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const token = req.get("Authorization")?.match(/^Bearer ([^\s,]+)$/i)?.[1];
    const unauthorized = () => res.set("WWW-Authenticate", "Bearer").status(401).json({
      message: "A valid Keycloak access token is required.",
    });
    if (!token) return unauthorized();

    let payload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub"],
      }));
    } catch {
      return unauthorized();
    }
    if (payload.typ !== "Bearer") return unauthorized();

    const roles = payload.resource_access?.[audience]?.roles;
    if (payload.azp !== clientId || !Array.isArray(roles) || !roles.includes("patient-read")) {
      return res.status(403).json({ message: "The patient-read permission is required for this client." });
    }
    next();
  };
}

export function externalPatientsController(config, findPatient) {
  const routes = defineController("HIS", { prefix: "/api/his", security: "his" });
  routes.get("/patients/:accountId", requirePatientRead(config), async (req, res) => {
    const { accountId } = req.params;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) {
      return res.status(400).json({ message: "Invalid patient account ID." });
    }

    const patient = await findPatient(accountId);
    if (!patient) return res.status(404).json({ message: "Patient not found." });
    res.json({
      accountId,
      firstName: patient.firstName ?? null,
      lastName: patient.lastName ?? null,
    });
  });
  return routes;
}
