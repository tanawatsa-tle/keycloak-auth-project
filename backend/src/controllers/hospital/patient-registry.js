import { hospitalController } from "./controller.js";
import { staffPages } from "../../constants/hospital-access.js";
import { patientRegistry } from "../../repositories/patient-registry.js";

function parsePatient(body) {
  const lengths = { firstName: 100, lastName: 100, dateOfBirth: 10, gender: 10, phone: 20, nationalId: 13 };
  const patient = {};
  for (const [field, limit] of Object.entries(lengths)) {
    const value = body?.[field] ?? "";
    if (typeof value !== "string" || value.trim().length > limit || value.includes("\0")) return null;
    patient[field] = value.trim();
  }
  const date = new Date(patient.dateOfBirth);
  if (!patient.firstName || !patient.lastName || !patient.gender ||
      !/^\d{4}-\d{2}-\d{2}$/.test(patient.dateOfBirth) || patient.dateOfBirth.startsWith("0000") ||
      Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== patient.dateOfBirth ||
      patient.dateOfBirth > new Date().toISOString().slice(0, 10) ||
      (patient.nationalId && !/^\d{13}$/.test(patient.nationalId))) return null;
  return { ...patient, nationalId: patient.nationalId || null, phone: patient.phone || null };
}

export function patientRegistryController(hospital, requireAuth) {
  const routes = hospitalController("Patient registry", requireAuth);
  const registry = patientRegistry(hospital);

  function audit(req, action, outcome, id = null) {
    return hospital.accountTransaction(db => db.query(
      "INSERT INTO emr.registry_audit(actor,staff_role,action,patient_ref,outcome) VALUES($1,$2,$3,$4,$5)",
      [req.session.user.id, req.staffRole, action, id, outcome],
    ));
  }

  async function requireRegistration(req, res, next) {
    const staff = await hospital.staffFor(req.session.user);
    req.staffRole = staff?.staff_type ?? null;
    if (!staffPages.patients.includes(staff?.staff_type)) {
      await audit(req, "REGISTRY_ACCESS", "DENIED");
      return res.status(403).json({ message: "Patient registration access is required." });
    }
    req.registrationDepartmentId = staff.dept_id;
    next();
  }

  function requirePatientId(req, res, next) {
    if (!req.params.id?.trim() || req.params.id.length > 20 || req.params.id.includes("\0")) {
      return res.status(400).json({ message: "Invalid patient ID." });
    }
    next();
  }

  routes.post("/patients/search", requireRegistration, async (req, res) => {
    const search = typeof req.body?.search === "string" ? req.body.search.trim() : "";
    if (!search || search.length > 200 || search.includes("\0")) {
      return res.status(400).json({ message: "Enter an HN, national ID, or patient name to search." });
    }
    const patients = await registry.search(search);
    await audit(req, "SEARCH", "SUCCESS");
    res.json({ patients });
  });

  routes.get("/patients/:id", requireRegistration, requirePatientId, async (req, res) => {
    const patient = await registry.find(req.params.id);
    if (!patient) return res.status(404).json({ message: "Patient not found." });
    await audit(req, "VIEW", "SUCCESS", patient.id);
    res.json({ patient, canReveal: req.staffRole === "REGISTRAR" });
  });

  routes.post("/patients/:id/reveal", requireRegistration, requirePatientId, async (req, res) => {
    if (req.staffRole !== "REGISTRAR") {
      await audit(req, "REVEAL", "DENIED");
      return res.status(403).json({ message: "Registrar access required." });
    }
    const patient = await registry.find(req.params.id, true);
    if (!patient) return res.status(404).json({ message: "Patient not found." });
    await audit(req, "REVEAL", "SUCCESS", patient.id);
    res.json({ phone: patient.phone, nationalId: patient.nationalId });
  });

  async function save(req, res) {
    if (!req.is("application/json")) return res.status(415).json({ message: "Send patient details as JSON." });
    const patient = parsePatient(req.body);
    if (!patient) return res.status(400).json({ message: "Check the patient name, date of birth, gender and national ID." });
    const id = req.params.id;
    if (id) {
      for (const field of ["phone", "nationalId"]) {
        if (!Object.hasOwn(req.body, field)) delete patient[field];
      }
    }
    const result = await registry.save(req.registrationDepartmentId, patient, id, { actor: req.session.user.id, role: req.staffRole }).catch((error) => {
      if (error.code === "23505" && error.constraint === "patients_national_id_hmac_key") return { status: 409 };
      throw error;
    });
    if (result.status === 404) return res.status(404).json({ message: "Patient not found." });
    if (result.status === 409) return res.status(409).json({ message: "A matching patient record already exists." });
    res.status(id ? 200 : 201).json({ ...result, canReveal: req.staffRole === "REGISTRAR" });
  }

  routes.post("/patients/:id/triage", requireRegistration, requirePatientId, async (req, res) => {
    const result = await registry.queue(req.params.id);
    if (result.status === 404) return res.status(404).json({ message: "Patient not found." });
    res.status(result.alreadyQueued ? 200 : 201).json(result);
  });

  routes.post("/patients", requireRegistration, save);
  routes.put("/patients/:id", requireRegistration, requirePatientId, save);
  return routes;
}
