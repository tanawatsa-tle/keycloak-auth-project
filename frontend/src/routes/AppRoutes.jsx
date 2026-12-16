import { AppointmentSignIn, PatientAppointments, StaffAppointments } from "../pages/appointments/AppointmentPages";
import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import keycloak from "../services/keycloak";
import { hospital } from "../services/hospital";
import HomePage from "../pages/HomePage";
import { Dashboard, PersonalInformation, PatientPage, AdminPage, AuditPage } from "../pages/Dashboards";
import { MedicationInventoryPage, PharmacyPage, PharmacyHistoryPage, RegistrationPage, SettingsPage, DoctorQueuePage, ConsultationPage, PatientHistoryPage, PatientVisitPage } from "../pages/hospital/HospitalPages";

import PatientRegistryPage from "../pages/hospital/PatientRegistryPage";
import NurseTriagePage from "../pages/hospital/NurseTriagePage";

function AppRoutes() {
  const [user, setUser] = useState(null);
  const [access, setAccess] = useState(null);
  const [signedOut, setSignedOut] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    keycloak.getUser().then(async (currentUser) => {
      if (!active) return;
      if (!currentUser) {
        if (/^\/(?:appointments(?:\/|$)|$)/.test(window.location.pathname)) setSignedOut(true);
        else keycloak.login();
        return;
      }
      const hospitalAccess = await hospital.getHospitalAccess().catch(() => null);
      if (!active) return;
      setAccess(hospitalAccess);
      setUser(currentUser);
    }).catch((err) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, []);

  if (error) return <p className="session-message" role="alert">{error}</p>;
  if (signedOut) return window.location.pathname === "/" ? <HomePage /> : <AppointmentSignIn login={keycloak.login} />;
  if (!user) return <p className="session-message" role="status">Loading your account…</p>;

  const role = user.dashboardRole ?? (access?.staffType ? "staff" : null);

  const pages = access?.pages ?? [];
  const canSchedule = role === "admin" || pages.includes("appointments");
  const links = [
    [canSchedule, "/staff/appointments", "ตารางนัดหมาย"],
    [pages.includes("triage"), "/nurse-triage", access?.nurseQueue === "vitals" ? "Department nurse queue" : "Nurse triage"],
    [pages.includes("patients"), "/patients", "Patient registry"],
    [pages.includes("registration"), "/opd-registration", "OPD registration"],
    [pages.includes("consultation"), "/doctor-queue", "Queue"],
    [pages.includes("consultation"), "/doctor-consultation", "Consult"],
    [pages.includes("history"), "/patient-care-history", "Patient care history"],
    [pages.includes("pharmacy"), "/pharmacy/dispense", "Pharmacy dispensing"],
    [pages.includes("pharmacy"), "/pharmacy/history", "Dispensing history"],
    [pages.includes("pharmacy"), "/pharmacy/inventory", "Medication inventory"],
    [role === "admin" || pages.includes("settings"), "/admin/settings", "Hospital settings"],
  ].filter(([allowed]) => allowed).map(([, path, label]) => [path, label]);
  const clinicalHome = pages.includes("triage") ? "/nurse-triage" : pages.includes("consultation") ? "/doctor-queue" : links[0]?.[0];
  const destination = { patient: "/appointments", admin: "/admin/overview" }[role] ?? clinicalHome;
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Dashboard queueEnabled={pages.includes("consultation") || pages.includes("triage")} role={role} staffType={access?.staffType} user={user} links={links} />}>
          <Route path="/profile" element={<PersonalInformation user={user} onProfileSaved={setUser} />} />
          <Route path="/my-health/profile" element={<Navigate to="/profile" replace />} />
          <Route path="/patient/profile" element={<Navigate to="/profile" replace />} />
          {role === "patient" && <>
            <Route path="/appointments/*" element={<PatientAppointments />} />
            <Route path="/my-health" element={<PatientPage />} />
            <Route path="/my-health/visits/:visitId" element={<PatientVisitPage />} />
            <Route path="/patient/care" element={<Navigate to="/my-health" replace />} />
          </>}
          {canSchedule && <>
            <Route path="/staff/appointments" element={<StaffAppointments canCheckIn={access?.appointmentCheckIn} />} />
            <Route path="/staff/appointments/check-in" element={<Navigate to="/staff/appointments" replace />} />
          </>}
          {pages.includes("triage") && <Route path="/nurse-triage" element={<NurseTriagePage />} />}
          {pages.includes("consultation") && <>
            <Route path="/doctor-queue" element={<DoctorQueuePage />} />
            <Route path="/doctor-consultation" element={<ConsultationPage />} />
            <Route path="/doctor-consultation/:visitId" element={<Navigate to="/doctor-consultation" replace />} />
          </>}
          {pages.includes("history") && <>
            <Route path="/patient-care-history" element={<PatientHistoryPage />} />
            <Route path="/patient-care-history/:patientId" element={<PatientHistoryPage />} />
          </>}
          {pages.includes("patients") && <Route path="/patients" element={<PatientRegistryPage />} />}
          {pages.includes("registration") && <Route path="/opd-registration" element={<RegistrationPage />} />}
          {pages.includes("pharmacy") && <>
            <Route path="/pharmacy/dispense" element={<PharmacyPage />} />
            <Route path="/pharmacy/history" element={<PharmacyHistoryPage />} />
            <Route path="/pharmacy/inventory" element={<MedicationInventoryPage />} />
          </>}
          {(role === "admin" || pages.includes("settings")) && <Route path="/admin/settings" element={<SettingsPage canManageAccounts={role === "admin"} />} />}
          {role === "admin" && <>
            <Route path="/admin/overview" element={<AdminPage currentUserId={user.id} />} />
            <Route path="/admin/users" element={<Navigate to="/admin/overview#users-heading" replace />} />
            <Route path="/admin/audit" element={<AuditPage />} />
          </>}
          <Route path="*" element={<Navigate to={destination ?? "/profile"} replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default AppRoutes;
