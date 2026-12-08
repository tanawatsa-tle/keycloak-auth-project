import { defineController } from "../http/controller.js";
import { recordPatientView } from "../services/patient-view-log.js";

export function careController({ requireAuth, dashboardRole, hospital }) {
  const care = defineController("Care", { security: "session" });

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

  return care;
}
