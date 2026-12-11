import "reflect-metadata";
import { Catch, Controller, Delete, Get, HttpException, Post, Put, Req, Res } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiSecurity, ApiTags } from "@nestjs/swagger";

const methods = { get: Get, post: Post, put: Put, delete: Delete };
const publicErrors = new Set([400, 403, 404, 409, 502, 503]);

// Apply Nest decorators explicitly so this backend can continue to run as native JavaScript.
export function defineController(tag, { prefix = "", security, middleware = [], onError } = {}) {
  class RouteController {}
  Controller(prefix)(RouteController);
  ApiTags(tag)(RouteController);
  const prototype = RouteController.prototype;
  const routes = { controller: RouteController };

  for (const [verb, decorate] of Object.entries(methods)) {
    routes[verb] = (paths, ...handlers) => {
      const handler = handlers.pop();
      for (const path of [paths].flat()) {
        const name = `${verb}_${path.split("/").filter(Boolean).join("_").replaceAll(":", "by_")}`;
        Object.defineProperty(prototype, name, {
          value: async (req, res) => {
            try {
              for (const check of [...middleware, ...handlers]) {
                let authorized = false;
                await check(req, res, () => { authorized = true; });
                if (!authorized) return;
              }
              await handler(req, res);
            } catch (error) {
              if (!onError || res.headersSent) throw error;
              onError(error, res);
            }
          },
        });
        const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
        Req()(prototype, name, 0);
        Res()(prototype, name, 1);
        decorate(path)(prototype, name, descriptor);

        const fullPath = prefix + path;
        const docs = documentation[verb.toUpperCase() + " " + fullPath] ?? {};
        const status = docs.status ?? (tag === "Auth" && verb === "get" ? 302 : 200);
        ApiOperation({ operationId: `${tag}_${name}` })(prototype, name, descriptor);
        ApiResponse({ status, description: status === 302 ? "Browser redirect" : "Success" })(prototype, name, descriptor);
        for (const [, parameter] of path.matchAll(/:(\w+)/g)) {
          ApiParam({ name: parameter, type: String })(prototype, name, descriptor);
        }
        const scheme = security ?? (handlers.length ? "session" : undefined);
        if (scheme) {
          ApiSecurity(scheme)(prototype, name, descriptor);
          ApiResponse({ status: 401, description: "Authentication required" })(prototype, name, descriptor);
          if (prefix === "/api/hospital" || ["HIS", "Admin", "Care"].includes(tag)) {
            ApiResponse({ status: 403, description: "Permission denied" })(prototype, name, descriptor);
          }
        }
        for (const [query, schema] of Object.entries(docs.query ?? {})) {
          ApiQuery({ name: query, required: false, schema })(prototype, name, descriptor);
        }
        if (docs.body) {
          ApiBody({ required: docs.required?.length > 0, schema: {
            type: "object", properties: docs.body, ...(docs.required && { required: docs.required }),
          } })(prototype, name, descriptor);
        }
      }
    };
  }
  return routes;
}

export class HttpErrorFilter {
  catch(error, host) {
    const res = host.switchToHttp().getResponse();
    if (res.headersSent) return res.end();
    if (error instanceof HttpException) return res.status(error.getStatus()).json(error.getResponse());
    console.error("Server error:", error.code ?? error.name);
    if (publicErrors.has(error.status)) return res.status(error.status).json({ message: error.message });
    res.status(500).json({ message: "Something went wrong" });
  }
}
Catch()(HttpErrorFilter);

const string = { type: "string" };
const offset = { type: "integer", minimum: 0, default: 0 };
const nameFields = { username: string, firstName: string, lastName: string };
const vitals = { type: "object", properties: Object.fromEntries(
    ["temperature", "systolic", "diastolic", "pulse", "respiratoryRate", "spo2", "weight", "height", "painScore"]
      .map((field) => [field, { type: "number" }]),
  ) };

const patientFields = {
  firstName: string, lastName: string, dateOfBirth: { ...string, format: "date" },
  gender: string, phone: string, nationalId: string,
};
const requiredPatientFields = ["firstName", "lastName", "dateOfBirth", "gender"];

const documentation = {
  "POST /api/hospital/patients/:id/triage": { status: 201, body: {} },
  "POST /api/hospital/patients": { status: 201, body: patientFields, required: requiredPatientFields },
  "PUT /api/hospital/patients/:id": { body: patientFields, required: requiredPatientFields },
  "POST /api/hospital/patients/search": { body: { search: { ...string, maxLength: 200 } }, required: ["search"] },
  "GET /api/admin/audit": { query: {
    first: offset, search: { ...string, maxLength: 200 },
    filter: { ...string, enum: ["all", "user", "login", "view", "admin"] },
  } },
  "GET /api/admin/users": { query: { first: offset, search: { ...string, maxLength: 200 } } },
  "POST /api/admin/users": {
    status: 201,
    body: { ...nameFields, email: { ...string, format: "email" }, password: { ...string, format: "password" },
      staffType: string, departmentId: { type: "integer" } },
    required: ["username", "firstName", "lastName", "email", "password"],
  },
  "PUT /api/me/profile": { body: nameFields, required: Object.keys(nameFields) },
  "PUT /api/admin/users/:id/status": { body: { enabled: { type: "boolean" } }, required: ["enabled"] },
  "PUT /api/admin/users/:id/profile": { body: { ...nameFields, email: { ...string, format: "email" } },
    required: [...Object.keys(nameFields), "email"] },
  "PUT /api/admin/users/:id/department": { body: { departmentId: { type: "integer", minimum: 1 } },
    required: ["departmentId"] },
  "PUT /api/admin/users/:id/password": { body: { password: { ...string, format: "password" } }, required: ["password"] },
  "POST /api/admin/users/:id/roles": { body: { role: string }, required: ["role"] },
  "POST /api/care/patients/:id/view": { body: {} },
  "POST /api/hospital/triage/:visitId/send": { body: { departmentId: { type: "integer", minimum: 1 }, subject: { ...string, maxLength: 2000 } }, required: ["departmentId", "subject"] },
  "POST /api/hospital/triage/:visitId/vitals": { body: { vitals }, required: ["vitals"] },
  "POST /api/hospital/opd/:page": { body: { search: { ...string, maxLength: 200 } } },
  "POST /api/hospital/opd/consultation/:visitId": { body: {
    note: { type: "object" }, vitals, itemType: { type: "string", enum: ["MED", "LAB", "PROCEDURE"] }, orderItems: { type: "array", items: { type: "object" } }, finish: { type: "boolean" }, admit: { type: "boolean" },
  } },
};
