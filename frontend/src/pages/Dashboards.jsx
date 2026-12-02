import { useEffect, useRef, useState } from "react";
import keycloak from "../services/keycloak";
import { NavLink, Outlet } from "react-router-dom";
import "../App.css";

const titles = { patient: "Patient portal", doctor: "Doctor portal", admin: "Administration" };
const sections = {
  patient: [["profile", "Personal information"], ["care", "Treatment information"]],
  doctor: [["patients", "Assigned patients"]],
  admin: [["overview", "Overview"], ["users", "User management"], ["audit", "Audit log"]],
};

function useRequest(load) {
  const [result, setResult] = useState({ loading: true });
  useEffect(() => {
    let active = true;
    load().then((data) => {
      if (active) setResult({ data });
    }).catch((err) => {
      if (active) setResult({ error: err.message });
    });
    return () => { active = false; };
  }, [load]);
  return result;
}

function RequestContent({ result, children }) {
  if (result.loading) return <p role="status">Loading…</p>;
  if (result.error) return <p className="dashboard-error" role="alert">{result.error}</p>;
  return children(result.data);
}        

function Details({ rows }) {
  return (
    <dl className="info-list">
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "—"}</dd></div>)}
    </dl>
  );
}

export function Dashboard({ role, user }) {
  return (
    <div className="dashboard">
      <aside className="sidebar">
        <div className="brand"><span aria-hidden="true">+</span> Everwell</div>
        <nav aria-label={titles[role]}>
          {sections[role].map(([id, label]) => <NavLink to={id} key={id}>{label}</NavLink>)}
        </nav>
      </aside>
      <div className="dashboard-body">
        <header className="topbar">
          <span>{titles[role]}</span>
          <div className="account">
            <strong>{user.name || user.username}</strong>
            <button onClick={keycloak.logout}>Sign out</button>
          </div>
        </header>
        <main className="dashboard-content"><Outlet /></main>
      </div>
    </div>
  );
}

export function PersonalInformation({ user, onProfileSaved }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    setError("");
    try {
      onProfileSaved(await keycloak.saveProfile(fields));
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="dashboard-section" id="profile">
      <div className="section-heading">
        <h1>Personal information</h1>
        {!editing && <button onClick={() => setEditing(true)}>Edit profile</button>}
      </div>
      {editing ? (
        <form className="profile-form" onSubmit={save}>
          {error && <p className="dashboard-error" role="alert">{error}</p>}
          <label>Username<input name="username" defaultValue={user.username} maxLength={255} required /></label>
          <label>First name<input name="firstName" defaultValue={user.firstName} maxLength={100} /></label>
          <label>Last name<input name="lastName" defaultValue={user.lastName} maxLength={100} /></label>
          <div className="profile-actions">
            <button className="primary-button" disabled={saving}>Save profile</button>
            <button type="button" disabled={saving} onClick={() => { setError(""); setEditing(false); }}>Cancel</button>
          </div>
        </form>
      ) : <Details rows={[
        ["First name", user.firstName], ["Last name", user.lastName], ["Username", user.username],
        ["Email", user.email], ["Department", user.department],
      ]} />}
    </section>
  );
}

export function PatientPage() {
  const care = useRequest(keycloak.getCare);
  return (
    <>
      <div className="page-heading"><h1>Treatment information</h1></div>
      <div id="care">
        <RequestContent result={care}>{({ doctors, wards }) => (
          <div className="care-grid">
            <section className="dashboard-section">
              <h2>Assigned doctors</h2>
              {doctors.length ? <ul>{doctors.map((doctor) => (
                <li key={doctor.id}>{doctor.name || "—"} · {doctor.wards.join(", ")}</li>
              ))}</ul> : <p>No doctor matches your assignment group.</p>}
            </section>
            <section className="dashboard-section">
              <h2>Ward</h2>
              {wards.length ? <Details rows={[["Ward", wards.join(", ")]]} /> : <p>No ward assigned.</p>}
            </section>
          </div>
        )}</RequestContent>
      </div>
    </>
  );
}

export function DoctorPage() {
  const care = useRequest(keycloak.getCare);
  const [selected, setSelected] = useState(null);
  const [openingId, setOpeningId] = useState(null);
  const [error, setError] = useState("");

  const detailsHeading = useRef(null);

  useEffect(() => {
    if (selected) detailsHeading.current?.focus();
  }, [selected]);

  async function openPatient(id) {
    setOpeningId(id);
    setSelected(null);
    setError("");
    try {
      setSelected(await keycloak.viewPatient(id));
    } catch (err) {
      setError(err.message);
    } finally {
      setOpeningId(null);
    }
  }

  return (
    <>
      <div className="page-heading"><h1>Patient care</h1><p>Patients in your assignment groups.</p></div>
      <section className="dashboard-section" id="patients">
        <h2>Assigned patients</h2>
        {error && <p className="dashboard-error" role="alert">{error}</p>}
        <RequestContent result={care}>{({ patients }) => patients.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th scope="col">Patient</th><th scope="col">Ward</th><th scope="col">Details</th></tr></thead>
              <tbody>{patients.map((patient) => (
                <tr key={patient.id}>
                  <td>{patient.name || "—"}</td><td>{patient.wards.join(", ")}</td>
                  <td><button type="button" disabled={openingId !== null} onClick={() => openPatient(patient.id)}>
                    {openingId === patient.id ? "Opening…" : "View details"}
                  </button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p>No patients are in your assignment groups.</p>}</RequestContent>
      </section>
      {selected && (
        <section className="dashboard-section" aria-labelledby="patient-details-heading" aria-live="polite">
          <div className="section-heading">
            <h2 id="patient-details-heading" ref={detailsHeading} tabIndex={-1}>Patient details</h2>
            <button type="button" onClick={() => setSelected(null)}>Close</button>
          </div>
          <Details rows={[
            ["Patient ID", selected.accountId], ["First name", selected.firstName],
            ["Last name", selected.lastName], ["Email", selected.email], ["Ward", selected.wards.join(", ")],
          ]} />
        </section>
      )}
    </>
  );
}

export function AdminPage() {
  const summary = useRequest(keycloak.getSummary);
  return (
    <>
      <div className="page-heading" id="overview"><h1>System overview</h1><p>Hospital accounts and wards.</p></div>
      <RequestContent result={summary}>{(counts) => (
        <dl className="stats-grid">
          {[["Total users", "total"], ["Doctors", "doctors"], ["Patients", "patients"], ["Wards", "wards"]].map(([label, key]) => (
            <div className="dashboard-section" key={key}><dt>{label}</dt><dd>{counts[key]}</dd></div>
          ))}
        </dl>
      )}</RequestContent>
    </>
  );
}

export function AuditPage() {
  const [filter, setFilter] = useState("all");
  const admin = useRequest(keycloak.getAudit);
  const user = useRequest(keycloak.getUserLog);
  const events = [
    ...(filter !== "user" ? (admin.data ?? []).map((event) => ({
      ...event, category: "Admin", action: event.operationType,
      subject: event.resourcePath || event.resourceType, client: event.actor,
    })) : []),
    ...(filter !== "admin" ? (user.data ?? []).map((event) => ({
      ...event, category: "User", action: event.type, subject: event.target ? `${event.account} → ${event.target}` : event.account, client: event.clientId,
    })) : []),
  ].sort((first, second) => second.time - first.time);
  const visible = [
    ...(filter !== "user" ? [["Admin log", admin]] : []),
    ...(filter !== "admin" ? [["User log", user]] : []),
  ];
  const loading = visible.some(([, result]) => result.loading);
  const errors = visible.filter(([, result]) => result.error);

  return (
    <section className="dashboard-section">
      <div className="section-heading">
        <h1>Audit log</h1>
        <label className="log-filter">Event type
          <select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">All events</option>
            <option value="admin">Admin events</option>
            <option value="user">User events</option>
          </select>
        </label>
      </div>
      {loading && <p role="status">Loading events…</p>}
      {errors.map(([label, result]) => <p className="dashboard-error" role="alert" key={label}>{label} · {result.error}</p>)}
      {events.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead><tr><th scope="col">Time</th><th scope="col">Type</th><th scope="col">Action</th><th scope="col">User / Resource</th><th scope="col">Client</th><th scope="col">Result</th></tr></thead>
            <tbody>{events.map((event, index) => (
              <tr key={index}>
                <td>{new Date(event.time).toLocaleString()}</td><td>{event.category}</td><td>{event.action}</td>
                <td>{event.subject || "—"}</td><td>{event.client || "—"}</td>
                <td>{event.error ? "Failed" : "Success"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!loading && !errors.length && !events.length && <p>No events recorded.</p>}
    </section>
  );
}
