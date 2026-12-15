import { defineController } from "../http/controller.js";
import { auditFilters, auditPage, auditPageSize } from "../services/audit-log.js";
import { recentPatientViews } from "../services/patient-view-log.js";

export function adminController({
  requireAuth, requireAdmin, hospital, CLIENT_ID, keycloakAdminToken, keycloakAdmin,
  keycloakUsers, effectiveRealmRoles, normalizeRole, sessionStore,
}) {
  const admin = defineController("Admin", { security: "session" });

  async function listRolesForUsers(users, accessToken) {
    const results = [];
    const batchSize = 10;
    for (let offset = 0; offset < users.length; offset += batchSize) {
      const batch = users.slice(offset, offset + batchSize);
      results.push(...await Promise.all(batch.map(({ id }) => effectiveRealmRoles(id, accessToken))));
    }
    return results;
  }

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

  const assignableRealmRoles = new Set(["patient", "doctor", "nurse", "admin"]);
  const staffTypes = new Set(["DOCTOR", "NURSE", "PHARMACIST", "REGISTRAR", "RECEPTIONIST", "CASHIER", "HR"]);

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
    const { search = "" } = req.query;
    if (!Number.isSafeInteger(first) || first < 0) {
      return res.status(400).json({ message: "Invalid page offset." });
    }
    if (typeof search !== "string" || search.length > 200) {
      return res.status(400).json({ message: "Enter a search term of up to 200 characters." });
    }
    const filters = search.trim() ? { search: search.trim() } : {};
    const accessToken = await keycloakAdminToken();
    const [response, countResponse] = await Promise.all([
      keycloakUsers("", { accessToken, query: { ...filters, first, max: pageSize } }),
      keycloakUsers("/count", { accessToken, query: filters }),
    ]);
    if (!response.ok || !countResponse.ok) {
      return res.status(502).json({ message: "Keycloak could not list users." });
    }
    const total = await countResponse.json();
    const users = await response.json();
    const page = users.slice(0, pageSize);
    const [roles, linkedAccounts, departments] = await Promise.all([
      listRolesForUsers(page, accessToken),
      hospital.query(`
        SELECT keycloak_user_id AS id, is_active IS TRUE AS active, dept_id AS "departmentId", TRUE AS staff FROM hr.staff
        WHERE keycloak_user_id::text = ANY($1::text[])
        UNION ALL
        SELECT keycloak_user_id AS id, coalesce((to_jsonb(p)->>'is_active')::boolean, TRUE), NULL, FALSE
        FROM emr.patients p WHERE keycloak_user_id::text = ANY($1::text[])
      `, [page.map(({ id }) => id)]),
      hospital.query("SELECT dept_id AS id, dept_name AS name FROM hr.departments ORDER BY dept_name, dept_id"),
    ]);
    const linkedById = Map.groupBy(linkedAccounts, ({ id }) => id);
    res.set("Cache-Control", "no-store");
    res.json({
      users: page.map(({ id, username, firstName, lastName, email, enabled }, index) => {
        const links = linkedById.get(id) ?? [];
        const staff = links.find((link) => link.staff);
        const hospitalActive = links.every(({ active }) => active);
        return {
          id, username, firstName, lastName, email,
          enabled: enabled && hospitalActive !== false,
          linked: links.length > 0,
          staff: Boolean(staff),
          departmentId: staff?.departmentId ?? null,
          statusMismatch: links.some(({ active }) => active !== enabled),
          roles: [...new Set(roles[index].map(normalizeRole).filter((role) =>
            assignableRealmRoles.has(role) || staffTypes.has(role.toUpperCase())))],
        };
      }),
      departments,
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

  admin.put("/api/admin/users/:id/profile", requireAuth, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { username, firstName, lastName, email } = req.body ?? {};
    if (!validUserId(id) || typeof username !== "string" || !username.trim() || username.trim().length > 255 ||
        typeof firstName !== "string" || firstName.trim().length > 100 ||
        typeof lastName !== "string" || lastName.trim().length > 100 ||
        typeof email !== "string" || email.trim().length > 254 ||
        (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) {
      throw accountError("Enter a valid username, name, and email.", 400);
    }
    const accessToken = await currentAdminToken(req);
    const response = await keycloakUsers(`/${id}`, { accessToken });
    if (response.status === 404) throw accountError("User not found.", 404);
    if (!response.ok) throw accountError("Keycloak could not read this account.");
    const current = await response.json();
    const fields = { username: username.trim(), firstName: firstName.trim(), lastName: lastName.trim(), email: email.trim() };
    const updated = await keycloakUsers(`/${id}`, {
      accessToken, method: "PUT",
      body: { ...fields, attributes: current.attributes,
        emailVerified: fields.email === (current.email ?? "") && current.emailVerified === true },
    });
    if (updated.status === 409) throw accountError("That username or email is already in use.", 409);
    if (updated.status === 400) throw accountError("Keycloak rejected the profile fields.", 400);
    if (!updated.ok) throw accountError("Keycloak could not update this profile.");
    res.json(fields);
  });

  admin.put("/api/admin/users/:id/department", requireAuth, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { departmentId } = req.body ?? {};
    if (!validUserId(id) || !Number.isInteger(departmentId) || departmentId < 1 || departmentId > 2147483647) {
      throw accountError("Select a staff account and a valid department.", 400);
    }
    await currentAdminToken(req);
    await hospital.accountTransaction(async (db) => {
      const { rowCount } = await db.query("SELECT 1 FROM hr.departments WHERE dept_id = $1 FOR KEY SHARE", [departmentId]);
      if (!rowCount) throw accountError("Department not found.", 404);
      const { rows: [staff] } = await db.query(
        "SELECT staff_id, staff_type, dept_id FROM hr.staff WHERE keycloak_user_id = $1 FOR UPDATE", [id],
      );
      if (!staff) throw accountError("This account is not linked to a staff record.", 409);
      if (staff.staff_type === "DOCTOR" && staff.dept_id !== departmentId) {
        const { rowCount } = await db.query(
          "SELECT 1 FROM emr.visits WHERE doctor_staff_id = $1 AND visit_type = 'OPD' AND status = 'IN_CONSULTATION'", [staff.staff_id],
        );
        if (rowCount) throw accountError("Finish the doctor's current consultation before changing departments.", 409);
      }
      if (staff.staff_type === "NURSE" && staff.dept_id !== departmentId) {
        const { rowCount } = await db.query(
          "SELECT 1 FROM emr.visits WHERE triage_nurse_staff_id = $1 AND status IN ('IN_TRIAGE', 'IN_VITALS')", [staff.staff_id],
        );
        if (rowCount) throw accountError("Finish the nurse's active triage visit before changing departments.", 409);
      }
      await db.query("UPDATE hr.staff SET dept_id = $2 WHERE staff_id = $1", [staff.staff_id, departmentId]);
    });
    res.json({ departmentId });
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

  return admin;
}
