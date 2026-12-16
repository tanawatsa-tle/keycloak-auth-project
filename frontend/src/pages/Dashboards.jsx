import QueueUpdates from "../components/QueueUpdates";
import { useCallback, useEffect, useState } from "react";
import keycloak from "../services/keycloak";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { HealthRecords } from "./hospital/HospitalPages";
import AdminUsers from "./AdminUsers";
import Pagination from "../components/Pagination";
import "../styles/App.css";

const titles = { patient: "Patient portal", doctor: "Clinical workspace", nurse: "Clinical workspace", staff: "Staff workspace", admin: "Administration" };
const sections = {
  patient: [
    ["/appointments", "หน้าหลักนัดหมาย"],
    ["/appointments/verify", "จองนัดหมายใหม่"],
    ["/appointments/history", "ประวัตินัดหมาย / ใบนัด"],
    ["/my-health", "ประวัติการรักษา"],
  ],
  admin: [["/admin/overview", "Overview"], ["/admin/audit", "Audit log"]],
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

export function Dashboard({ role, staffType, user, links, queueEnabled }) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const title = titles[role] ?? "Account";

  async function refresh() {
    setRefreshing(true);
    setRefreshError("");
    try {
      await keycloak.refreshSession();
      window.location.reload();
    } catch (error) {
      setRefreshError(error.message);
      setRefreshing(false);
    }
  }

  return (
    <div className={role === "patient" ? "dashboard dashboard--patient" : "dashboard"}>
      <aside className="sidebar">
        <div className="brand"><span aria-hidden="true">+</span> Everwell</div>
        <nav aria-label={title}>
          {[...(sections[role] ?? []), ...links].map(([path, label]) => <NavLink end to={path} key={path}>{label}</NavLink>)}
          <NavLink end to="/profile">{role === "patient" ? "ข้อมูลส่วนตัว" : "Profile"}</NavLink>
        </nav>
      </aside>
      <div className="dashboard-body">
        <header className="topbar">
          <span>{title}</span>
          <div className="account">
            {queueEnabled && <QueueUpdates doctor={staffType === "DOCTOR"} />}
            <strong>{user.name || user.username}</strong>
            {role && <span className="account-role">{role === "staff" ? staffType?.toLowerCase().replaceAll("_", " ") : role}</span>}
            <button disabled={refreshing} onClick={refresh}>{refreshing ? "Refreshing…" : "Refresh session"}</button>
            <button onClick={keycloak.logout}>Sign out</button>
          </div>
        </header>
        <main className="dashboard-content">
          {refreshError && <p className="dashboard-error" role="alert">{refreshError}</p>}
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function PersonalInformation({ user, onProfileSaved }) {
  const details = useRequest(keycloak.getProfile);
  const role = details.data?.staff?.role || user.dashboardRole || "Account";
  const initials = [user.firstName, user.lastName].map(name => name?.[0]).join("") || user.username?.[0];
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function save(event) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    setError("");
    try {
      onProfileSaved(await keycloak.saveProfile(fields));
      setEditing(false);
      setSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div id="profile">
      <header className="profile-banner">
        <span className="profile-avatar" aria-hidden="true">{initials}</span>
        <div><p>{role.toLowerCase().replaceAll("_", " ")} · Profile</p><h1>{user.name || user.username}</h1></div>
      </header>
      <div className="profile-columns">
      <section className="dashboard-section">
      <div className="section-heading">
        <h2>Account details</h2>
        {!editing && <button onClick={() => { setSaved(false); setEditing(true); }}>Edit profile</button>}
      </div>
      {saved && <p role="status">Profile saved.</p>}
      {editing ? (
        <form className="profile-form" onSubmit={save}>
          {error && <p className="dashboard-error" role="alert">{error}</p>}
          <label>Username<input name="username" autoComplete="username" defaultValue={user.username} maxLength={255} required /></label>
          <label>First name<input name="firstName" autoComplete="given-name" defaultValue={user.firstName} maxLength={100} required /></label>
          <label>Last name<input name="lastName" autoComplete="family-name" defaultValue={user.lastName} maxLength={100} required /></label>
          <div className="profile-actions">
            <button className="primary-button" disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>
            <button type="button" disabled={saving} onClick={() => { setError(""); setEditing(false); }}>Cancel</button>
          </div>
        </form>
      ) : <Details rows={[
        ["First name", user.firstName], ["Last name", user.lastName], ["Username", user.username],
        ["Email", user.email], ["Email verification", user.emailVerified ? "Verified" : "Not verified"],
      ]} />}
      {!editing && <div className="profile-actions">
        <button type="button" onClick={keycloak.changePassword}>Change password</button>
      </div>}
      </section>
      <div className="profile-records">
        <RequestContent result={details}>{({ contact, patient, staff }) => <>
          {contact && <section className="dashboard-section">
            <h2>Registration details</h2>
            <Details rows={[["Mobile", contact.phone], ["Date of birth", contact.dob]]} />
          </section>}
          {staff && <section className="dashboard-section">
            <h2>Staff record</h2>
            <Details rows={[
              ["Staff ID", staff.id], ["Registered name", staff.name], ["Position", staff.role.replaceAll("_", " ")],
              ["Division", staff.division], ["Department", staff.department], ["Phone", staff.phone],
              ...(staff.license ? [["License number", staff.license]] : []),
            ]} />
          </section>}
          {patient && <section className="dashboard-section">
            <h2>Patient record</h2>
            <Details rows={[
              ["Hospital number (HN)", patient.hn], ["Registered name", patient.name],
              ["Date of birth", patient.dob], ["Gender", patient.gender], ["Blood group", patient.bloodGroup],
              ["National ID", patient.nationalId], ["Phone", patient.phone],
            ]} />
          </section>}
          {!patient && !staff && <section className="dashboard-section">
            <h2>Hospital records</h2><p>No hospital record is linked to this account.</p>
          </section>}
          <p className="profile-help">To correct hospital details, contact {staff ? "HR" : "the registration desk"}. Editing your account does not change hospital records.</p>
        </>}</RequestContent>
      </div>
      </div>
    </div>
  );
}

export function PatientPage() {
  return <HealthRecords />;
}

const hospitalStaffTypes = ["ADMIN", "DOCTOR", "NURSE", "PHARMACIST", "REGISTRAR", "RECEPTIONIST", "CASHIER", "HR"];

export function AdminPage({ currentUserId }) {
  const summary = useRequest(keycloak.getSummary);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#users-heading" && !summary.loading) {
      document.getElementById("users-heading")?.scrollIntoView();
    }
  }, [hash, summary.loading]);
  return (
    <>
      <div className="page-heading section-heading" id="overview">
        <div><h1>System overview</h1><p>Hospital accounts and wards.</p></div>
        <Link className="record-link-button" to="/admin/settings?section=Divisions">View divisions</Link>
      </div>
      <RequestContent result={summary}>{(counts) => {
        const staffCounts = new Map(hospitalStaffTypes.map((type) => [type, 0]));
        for (const { type, total } of counts.staffByType ?? []) staffCounts.set(type, total);
        const cards = [["Linked accounts", counts.total], ["Patients", counts.patients], ["Wards", counts.wards], ...staffCounts];
        return <dl className="stats-grid">
          {cards.map(([label, total]) => (
            <div className="dashboard-section" key={label}><dt>{label}</dt><dd>{total}</dd></div>
          ))}
        </dl>;
      }}</RequestContent>
      <AdminUsers currentUserId={currentUserId} />
    </>
  );
}

export function AuditPage() {
  const [filter, setFilter] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  function submitSearch(event) {
    event.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  }

  return (
    <section className="dashboard-section">
      <h1>Audit log</h1>
      <form className="care-filters" onSubmit={submitSearch}>
        <label>Search logs
          <input type="search" value={searchInput} maxLength={200}
            placeholder="User, action, resource or client"
            onChange={(event) => setSearchInput(event.target.value)} />
        </label>
        <label>Event type
          <select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1); }}>
            <option value="all">All events</option>
            <option value="login">Login</option>
            <option value="view">User view</option>
            <option value="user">All user events</option>
            <option value="admin">Admin events</option>
          </select>
        </label>
        <div className="profile-actions">
          <button className="primary-button" type="submit">Search</button>
          <button type="button" onClick={() => {
            setSearchInput("");
            setSearch("");
            setPage(1);
          }}>Clear search</button>
        </div>
      </form>
      <AuditResults key={JSON.stringify([page, filter, search])}
        page={page} filter={filter} search={search} onPageChange={setPage} />
    </section>
  );
}

function AuditResults({ page, filter, search, onPageChange }) {
  const load = useCallback(() => keycloak.getAudit({
    first: (page - 1) * 20, filter, search,
  }), [page, filter, search]);
  const result = useRequest(load);

  return <RequestContent result={result}>{({ events, pageCount }) => <>
    {events.length ? <div className="table-scroll">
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
    </div> : <p>No events match these filters.</p>}
    {page > pageCount && page > 1
      ? <button type="button" onClick={() => onPageChange(Math.max(1, pageCount))}>Back to available results</button>
      : <Pagination page={page} pageCount={pageCount}
          onChange={onPageChange} label="Audit log pages" />}
  </>}</RequestContent>;
}
