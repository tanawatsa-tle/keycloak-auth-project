import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "./src/app.js";
import { accessController } from "./src/controllers/hospital/access.js";
import { clinicalController } from "./src/controllers/hospital/clinical.js";
import { opdQueueController } from "./src/controllers/hospital/opd-queue.js";
import { patientController } from "./src/controllers/hospital/patient.js";
import { pharmacyController } from "./src/controllers/hospital/pharmacy.js";
import { settingsController } from "./src/controllers/hospital/settings.js";
import { wardController } from "./src/controllers/hospital/ward.js";

test("Hospital controllers mount together and a doctor can save SOAP fields and vital signs", async () => {
  const note = {
    subjective: "Patient history",
    objective: "Exam findings",
    assessment: "Clinical impression",
    plan: "Follow-up",
  };
  const savedNote = { ...note, recordedAt: "2026-12-08T00:00:00.000Z" };
  const vitals = { temperature: 37.2, systolic: 119, diastolic: 76, spo2: 98, painScore: 0 };
  const savedVitals = { ...vitals, recordedAt: savedNote.recordedAt };
  const savedDiagnosis = { id: 1, code: null, text: "Test diagnosis", recordedAt: savedNote.recordedAt };
  const icd10Entry = { code: "Z00.0", descriptionTh: "ตรวจสุขภาพทั่วไป", descriptionEn: "General medical examination" };
  let inserted;
  let insertedVitals;
  let insertedDiagnosis;
  let visitStatus = "WAITING";
  const store = {
    staffFor: async ({ staffType }) => ({ staff_type: staffType, dept_id: 12, staff_id: 7 }),
    query: async (sql, args) => {
      if (sql.includes("FROM master.icd10")) {
        assert.deepEqual(args, [icd10Entry.code]);
        return [icd10Entry];
      }
      assert.match(sql, /doctor_staff_id = \$1 AND dept_id = \$2/);
      assert.deepEqual(args, [7, 12]);
      return visitStatus === "IN_CONSULTATION" ? [{ visitId: "VN-01" }] : [];
    },
    accountTransaction: async (work) => work({
      async query(sql, parameters) {
        if (sql.includes("INSERT INTO emr.opd_event_outbox")) {
          assert.deepEqual(parameters.slice(1), [12, "opd.doctor.changed"]);
          return { rowCount: 1 };
        }
        if (sql.includes("FROM hr.staff")) {
          assert.match(sql, /FOR UPDATE/);
          assert.deepEqual(parameters, [7, 12]);
          return { rows: [{ opd_appointment_priority_used: false }] };
        }
        if (sql.includes("SELECT 1 FROM emr.visits")) return { rowCount: Number(visitStatus === "IN_CONSULTATION") };
        if (sql.includes("WITH next_visit")) {
          assert.match(sql, /coalesce\(v.opd_queue_entered_at, v.visit_datetime\) ASC/);
          assert.deepEqual(parameters, [12, 7, false]);
          assert.match(sql, /FOR UPDATE OF v SKIP LOCKED/);
          visitStatus = "IN_CONSULTATION";
          return { rows: [{ visitId: "VN-01" }] };
        }
        if (sql.includes("FOR UPDATE")) {
          return { rows: [{ visit_id: "VN-01", status: visitStatus, doctor_staff_id: 7 }] };
        }
        if (sql.includes("INSERT INTO emr.clinical_notes")) {
          inserted = parameters;
          return { rows: [savedNote] };
        }
        if (sql.includes("INSERT INTO emr.vital_signs")) {
          insertedVitals = parameters;
          return { rows: [savedVitals] };
        }
        if (sql.includes("INSERT INTO emr.visit_diagnoses")) {
          assert.match(sql, /diagnosed_datetime .* AS "recordedAt"/);
          insertedDiagnosis = parameters;
          return { rows: [{ ...savedDiagnosis, code: parameters[2], text: parameters[1] }] };
        }
        if (sql.includes("FROM master.icd10")) {
          return { rows: parameters[0] === icd10Entry.code ? [{ text: icd10Entry.descriptionTh }] : [] };
        }
        assert.match(sql, /UPDATE emr.visits/);
        assert.deepEqual(parameters, ["VN-01", "IN_CONSULTATION", 7]);
        return { rows: [] };
      },
    }),
  };
  const requireAuth = (req, res, next) => {
    if (!req.session.user.staffType) return res.sendStatus(401);
    next();
  };
  const app = await createApp({
    controllers: [accessController, clinicalController, opdQueueController, patientController,
      pharmacyController, settingsController, wardController].map((factory) => factory(store, requireAuth)),
    frontendUrl: "http://localhost:5173",
    sessionMiddleware: (req, res, next) => {
      req.session = { user: { staffType: req.get("test-staff-type") } };
      next();
    },
  });

  try {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    const docs = await fetch(`${base}/docs-json`).then((response) => response.json());
    for (const [path, method] of [
      ["/access", "get"], ["/opd/{page}", "post"], ["/opd/consultation/{visitId}", "get"],
      ["/opd/consultation/{visitId}", "post"], ["/history/{patientId}", "get"],
      ["/my-health/{visitId}", "get"], ["/pharmacy", "get"], ["/settings", "get"],
      ["/wards/{page}/{wardId}", "get"],
    ]) {
      assert.ok(docs.paths[`/api/hospital${path}`]?.[method], `${method} ${path}`);
    }
    const save = (staffType, body = { note, vitals }) => fetch(`${base}/api/hospital/opd/consultation/VN-01`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "test-staff-type": staffType },
      body: JSON.stringify(body),
    });

    const nurseHeaders = { "test-staff-type": "NURSE" };
    const nurseAccess = await fetch(`${base}/api/hospital/access`, { headers: nurseHeaders }).then((response) => response.json());
    assert.deepEqual(nurseAccess.pages, ["registration", "history", "appointments"]);
    for (const path of ["/opd/consultation/VN-01", "/wards/dashboard", "/wards/mar"]) {
      assert.equal((await fetch(`${base}/api/hospital${path}`, { headers: nurseHeaders })).status, 403);
    }
    assert.equal((await save("NURSE")).status, 403);
    assert.equal((await save("PATIENT")).status, 403);
    assert.equal((await save("DOCTOR", { vitals: { spo2: 101 } })).status, 400);
    assert.equal(insertedVitals, undefined);
    assert.equal((await save("DOCTOR")).status, 409);
    const next = () => fetch(`${base}/api/hospital/opd/consultation/queue/next`, {
      method: "POST",
      headers: { "test-staff-type": "DOCTOR" },
    });
    const current = (staffType) => fetch(`${base}/api/hospital/opd/consultation/queue/current`, {
      headers: { "test-staff-type": staffType },
    });
    assert.equal((await current("NURSE")).status, 403);
    assert.deepEqual(await (await current("DOCTOR")).json(), { visitId: null });
    const advanced = await next();
    assert.deepEqual(await (await current("DOCTOR")).json(), { visitId: "VN-01" });
    assert.equal(advanced.status, 201);
    assert.deepEqual(await advanced.json(), { visitId: "VN-01" });
    assert.equal((await next()).status, 409);
    const response = await save("DOCTOR");
    assert.equal(response.status, 201);
    assert.deepEqual(inserted, ["VN-01", 7, "OPD_NOTE", ...Object.values(note)]);
    assert.deepEqual(insertedVitals, ["VN-01", 7, 37.2, 119, 76, null, null, 98, null, null, 0]);
    assert.deepEqual(await response.json(), { status: "IN_CONSULTATION", savedNote, savedVitals });

    assert.equal((await save("DOCTOR", { diagnosis: "   " })).status, 400);
    assert.equal((await save("DOCTOR", { diagnosis: "x".repeat(2001) })).status, 400);
    assert.equal(insertedDiagnosis, undefined);
    const diagnosisResponse = await save("DOCTOR", { diagnosis: "  Test diagnosis  " });
    assert.equal(diagnosisResponse.status, 201);
    assert.deepEqual(insertedDiagnosis, ["VN-01", "Test diagnosis", null, 7]);
    assert.deepEqual(await diagnosisResponse.json(), { status: "IN_CONSULTATION", savedDiagnosis });

    const codes = await fetch(`${base}/api/hospital/icd10?search=${icd10Entry.code}`, {
      headers: { "test-staff-type": "DOCTOR" },
    });
    assert.equal(codes.status, 200);
    assert.deepEqual(await codes.json(), { codes: [icd10Entry] });
    assert.equal((await save("DOCTOR", { icd10Code: "UNKNOWN" })).status, 400);
    const codedResponse = await save("DOCTOR", { icd10Code: icd10Entry.code });
    assert.equal(codedResponse.status, 201);
    assert.deepEqual(insertedDiagnosis, ["VN-01", null, icd10Entry.code, 7]);
    assert.deepEqual(await codedResponse.json(), {
      status: "IN_CONSULTATION",
      savedDiagnosis: { ...savedDiagnosis, code: icd10Entry.code, text: icd10Entry.descriptionTh },
    });
  } finally {
    await app.close();
  }
});
