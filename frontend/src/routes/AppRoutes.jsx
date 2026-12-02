import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import keycloak from "../services/keycloak";
import AdminUsers from "../pages/AdminUsers";
import { Dashboard, PersonalInformation, PatientPage, DoctorPage, AdminPage, AuditPage } from "../pages/Dashboards";

function AppRoutes() {
  const [user, setUser] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    keycloak.getUser().then((currentUser) => {
      if (!active) return;
      if (currentUser) setUser(currentUser);
      else keycloak.login();
    }).catch((err) => {
      if (active) setError(err.message);
    });
    return () => { active = false; };
  }, []);

  if (error) return <p className="session-message" role="alert">{error}</p>;
  if (!user) return <p className="session-message" role="status">Loading your account…</p>;

  const role = user.dashboardRole;
  if (!role) {
    return (
      <main className="session-message">
        <h1>No portal role assigned</h1>
        <p>Ask your administrator for access to the hospital portal.</p>
        <button onClick={keycloak.logout}>Sign out</button>
      </main>
    );
  }

  const landing = { patient: "profile", doctor: "patients", admin: "overview" };
  const destination = `/${role}/${landing[role]}`;
  return (
    <BrowserRouter>
      <Routes>
        <Route path={`/${role}`} element={<Dashboard role={role} user={user} />}>
          <Route index element={<Navigate to={landing[role]} replace />} />
          {role === "patient" && <>
            <Route path="profile" element={<PersonalInformation user={user} onProfileSaved={setUser} />} />
            <Route path="care" element={<PatientPage />} />
          </>}
          {role === "doctor" && <Route path="patients" element={<DoctorPage />} />}
          {role === "admin" && <>
            <Route path="overview" element={<AdminPage />} />
            <Route path="users" element={<AdminUsers currentUserId={user.id} />} />
            <Route path="audit" element={<AuditPage />} />
          </>}
        </Route>
        <Route path="*" element={<Navigate to={destination} replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default AppRoutes;
