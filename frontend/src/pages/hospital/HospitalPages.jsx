import { Fragment, useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { hospital } from "../../services/hospital";
import useHospitalData from "../../hooks/useHospitalData";
import { NoteFields, SavedNote } from "../../components/ConsultationNote";
import { SavedVitals, VitalFields } from "../../components/ConsultationVitals";
import { readVitalFields } from "../../components/vital-fields";
import { noteFields } from "../../components/consultation-note-fields";
import Pagination, { PagedList } from "../../components/Pagination";

function HospitalResult({ path, body, children }) {
  const result = useHospitalData(path, body);
  if (result.loading) return <p className="dashboard-section" role="status">Loading hospital data…</p>;
  if (result.error) return <p className="dashboard-section dashboard-error" role="alert">{result.error}</p>;
  return children(result.data);
}

const statusLabels = {
  TRIAGE_WAITING: "Waiting for screening",
  IN_TRIAGE: "In screening",
  VITALS_WAITING: "Waiting for vital signs",
  IN_VITALS: "Taking vital signs",
  WAITING: "Waiting for doctor",
  IN_CONSULTATION: "In consultation",
  PHARMACY: "At pharmacy",
  AVAILABLE: "Available",
  OCCUPIED: "Occupied",
  CLEANING: "Cleaning",
  MAINTENANCE: "Maintenance",
  SCHEDULED: "Scheduled",
  GIVEN: "Given",
  HELD: "Held",
  REFUSED: "Refused",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  PENDING: "Pending",
  ACKNOWLEDGED: "Acknowledged",
  VERIFIED: "Verified",
};

function Status({ value }) {
  return <span className={`hospital-status status-${value?.toLowerCase() ?? "unknown"}`}>
    {statusLabels[value] ?? value ?? "Unknown"}
  </span>;
}

const visitColumns = ["Visit (VN)", "Patient (HN)", "Patient", "Department", "Status", "Visit time"];
const treatmentNoteFields = ["Subjective", "Objective", "Assessment", "Plan"];
const sectionColumns = {
  "Lab results": ["Visit (VN)", "Test", "Result", "Ordered"],
  "Doctor visits": ["Visit (VN)", "Visit time", "Type", "Department", "Doctor", "Chief complaint", "Status"],
  "Treatment notes": ["Visit (VN)", "Recorded", "Type", "Recorded by"],
  "Vital signs": ["Visit (VN)", "Recorded", "Temperature (°C)", "Systolic (mmHg)", "Diastolic (mmHg)",
    "Pulse (bpm)", "Respiratory rate (/min)", "SpO₂ (%)", "Weight (kg)", "Height (cm)", "Pain score"],
  "Dispensed medications": ["Visit (VN)", "Medication", "Quantity", "Instructions", "Frequency", "Dispensed"],
  Staff: ["Staff", "Role", "Department", "Active"],
  Departments: ["Department ID", "Department"],
  Wards: ["Ward", "Type", "Department"],
  Rooms: ["Ward", "Room", "Type", "Beds", "Daily rate"],
  Catalog: ["Code", "Item", "Type", "Price"],
  Diagnoses: ["Visit (VN)", "Code", "Diagnosis", "Recorded"],
};
const dateColumns = new Set(["Visit time", "Ordered", "Scheduled", "Given", "Recorded", "Dispensed"]);
const dateFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Bangkok",
});
const currencyFormat = new Intl.NumberFormat("en-TH", { style: "currency", currency: "THB" });

function Cell({ column, value }) {
  if (column === "Status") return <Status value={value} />;
  if (value == null || value === "") return "—";
  if (column === "Active") return value ? "Active" : "Inactive";
  if (dateColumns.has(column)) {
    const date = new Date(value);
    if (!Number.isNaN(date.valueOf())) return <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>;
  }
  if (column === "Price" || column === "Daily rate") return currencyFormat.format(value);
  return String(value);
}

function sortByDate(rows, field, order) {
  const direction = order === "oldest" ? 1 : -1;
  return rows.toSorted((left, right) => {
    const time = (row) => row[field] ? Date.parse(row[field]) : NaN;
    const a = time(left);
    const b = time(right);
    if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : 1;
    if (Number.isNaN(b)) return -1;
    return (a - b) * direction;
  });
}

function HistoryOrder({ order, onChange }) {
  return <label className="hospital-filter">
    Sort by date
    <select value={order} onChange={(event) => onChange(event.target.value)}>
      <option value="latest">Latest first</option>
      <option value="oldest">Oldest first</option>
    </select>
  </label>;
}

function DataTable({ title, rows, columns = sectionColumns[title], empty = "No records to display.", visitLink, filterStatus }) {
  const [status, setStatus] = useState("");
  const statuses = filterStatus ? [...new Set(rows.map((row) => row.Status).filter(Boolean))] : [];
  const currentStatus = statuses.includes(status) ? status : "";
  const visible = currentStatus ? rows.filter((row) => row.Status === currentStatus) : rows;

  return <section className="dashboard-section hospital-table">
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {rows.length > 0 && <p role="status">{visible.length} {visible.length === 1 ? "record" : "records"}</p>}
      </div>
      {statuses.length > 1 && <label className="hospital-filter">
        Status
        <select value={currentStatus} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>
          {statuses.map((value) => <option key={value} value={value}>{statusLabels[value] ?? value}</option>)}
        </select>
      </label>}
    </div>
    {visible.length ? <PagedList key={currentStatus} rows={visible} label={`${title} pages`}>{(page) =>
    <div className="table-scroll">
      <table aria-label={title}>
        <thead><tr>
          {columns.map((column) => <th scope="col" key={column}>{title === "Diagnoses" && column === "Code" ? "ICD-Code" : column}</th>)}
          {visitLink && <th scope="col">Details</th>}
        </tr></thead>
        <tbody>{page.map((row, index) => <Fragment key={index}>
          <tr>
            {columns.map((column) => <td key={column}><Cell column={column} value={row[column]} /></td>)}
            {visitLink && <td>
              <Link className="record-link-button" to={visitLink(row["Visit (VN)"])}
                aria-label={`More details for visit ${row["Visit (VN)"]}`}>More details</Link>
            </td>}
          </tr>
          {title === "Treatment notes" && <tr>
            <td colSpan={columns.length}>
              <dl className="treatment-note">
                {treatmentNoteFields.map((field) => <div key={field}>
                  <dt>{field}</dt>
                  <dd><Cell column={field} value={row[field]} /></dd>
                </div>)}
              </dl>
            </td>
          </tr>}
        </Fragment>)}</tbody>
      </table>
    </div>}</PagedList> : <p className="hospital-empty">{empty}</p>}
  </section>;
}

function RecordSections({ sections, label }) {
  const names = Object.keys(sections);
  const [selected, setSelected] = useState(names[0]);
  return <>
    <div className="dashboard-section ward-picker" role="group" aria-label={label}>
      {names.map((name) => <button type="button" key={name} aria-pressed={selected === name}
        onClick={() => setSelected(name)}>{name}</button>)}
    </div>
    <DataTable key={selected} title={selected} rows={sections[selected]} />
  </>;
}

function Heading({ title, children }) {
  return <div className="page-heading"><h1>{title}</h1><p>{children}</p></div>;
}

function OpdQueue({ page }) {
  const [search, setSearch] = useState("");
  const registration = page === "registration";
  return <>
    {registration && <section className="dashboard-section">
      <form className="care-filters" onSubmit={(event) => {
        event.preventDefault();
        setSearch(new FormData(event.currentTarget).get("search").trim());
      }}>
        <label>Find a patient in the queue<input name="search" type="search" placeholder="HN, national ID, or name" maxLength={200} /></label>
        <button type="submit" className="primary-button">Search</button>
      </form>
    </section>}
    <HospitalResult path={`opd/${page}`} body={JSON.stringify({ search })}>
      {({ rows, canAdvance }) => <>
        {canAdvance && <NextQueue rows={rows} />}
        <DataTable title="Department queue" rows={rows} columns={visitColumns} filterStatus visitLink={registration ? undefined : (id) => `/doctor-consultation/${encodeURIComponent(id)}`}
          empty={search ? "No matching visits in this queue." : "No active OPD visits in this queue."} />
      </>}
    </HospitalResult>
  </>;
}

function NextQueue({ rows }) {
  const navigate = useNavigate();
  const [advancing, setAdvancing] = useState(false);
  const [error, setError] = useState("");
  const active = rows.some(({ Status }) => Status === "IN_CONSULTATION");
  const waiting = rows.some(({ Status }) => Status === "WAITING");

  async function advance() {
    setAdvancing(true);
    setError("");
    try {
      const { visitId } = await hospital.getHospitalData("opd/consultation/queue/next", undefined, "{}");
      navigate(`/doctor-consultation/${encodeURIComponent(visitId)}`);
    } catch (error) {
      setError(error.message);
      setAdvancing(false);
    }
  }

  return <section className="dashboard-section section-heading">
    {error ? <p className="dashboard-error" role="alert">{error}</p> :
      active ? <p>A visit is already in consultation.</p> : !waiting && <p>No waiting visits.</p>}
    <button type="button" className="primary-button next-queue-button" disabled={advancing || active || !waiting} onClick={advance}>
      {advancing ? "Opening next visit…" : "Next queue"}
    </button>
  </section>;
}

export function ConsultationPage() {
  const { visitId } = useParams();
  const path = visitId && `opd/consultation/${encodeURIComponent(visitId)}`;
  return <>
    <Heading title="Consult">{visitId ? `Outpatient visit ${visitId}` : "Open a visit from your department’s outpatient queue."}</Heading>
    {path ? <>
      <Link className="record-link-button" to="/doctor-consultation">Back to consultation queue</Link>
      <HospitalResult path={path}>{(data) => <ConsultationForm key={visitId} path={path} {...data} />}</HospitalResult>
    </> : <OpdQueue page="consultation" />}
  </>;
}

const draftPageSize = 4;

function ConsultationForm({ path, patient, medications, canRecord, canPrescribe, latestNote, latestVitals }) {
  const [savedNote, setSavedNote] = useState(latestNote);
  const [savedVitals, setSavedVitals] = useState(latestVitals);
  const [editingVitals, setEditingVitals] = useState(false);
  const [orders, setOrders] = useState([]);
  const [draftPage, setDraftPage] = useState(1);
  const draftPageCount = Math.ceil(orders.length / draftPageSize);
  const firstDraft = (draftPage - 1) * draftPageSize;

  function addMedication() {
    setOrders([...orders, { key: crypto.randomUUID(), id: "", quantity: "", instructions: "", frequency: "" }]);
    setDraftPage(Math.floor(orders.length / draftPageSize) + 1);
  }

  function updateMedication(key, field, value) {
    setOrders((current) => current.map((order) => order.key === key ? { ...order, [field]: value } : order));
  }

  function removeMedication(key) {
    const remaining = orders.filter((order) => order.key !== key);
    setOrders(remaining);
    setDraftPage(Math.min(draftPage, Math.max(1, Math.ceil(remaining.length / draftPageSize))));
  }
  const [status, setStatus] = useState(patient.status);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const editable = canRecord && status === "IN_CONSULTATION";

  async function save(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    const note = Object.fromEntries(noteFields.map(([name]) => [name, input.get(name)]));
    const vitals = readVitalFields(input);
    if (editingVitals && !Object.keys(vitals).length) {
      setMessage({ error: true, text: "Enter at least one vital sign or cancel the edit." });
      return;
    }
    const invalidIndex = orders.findIndex(({ id, quantity, instructions }) =>
      !id || !/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(quantity) || Number(quantity) <= 0 || !instructions.trim());
    if (invalidIndex !== -1) {
      setDraftPage(Math.floor(invalidIndex / draftPageSize) + 1);
      setMessage({ error: true, text: `Check the medication, quantity, and instructions for medication ${invalidIndex + 1}.` });
      return;
    }
    const items = orders.map(({ id, quantity, instructions, frequency }) => ({ id, quantity, instructions, frequency }));
    setSaving(true);
    setMessage(null);
    try {
      const result = await hospital.getHospitalData(path, undefined, JSON.stringify({
        note, vitals, medications: items, finish: event.nativeEvent.submitter?.value === "finish",
      }));
      setStatus(result.status);
      if (result.savedNote) setSavedNote(result.savedNote);
      if (result.savedVitals) setSavedVitals(result.savedVitals);
      setEditingVitals(false);
      setMessage({ text: {
        PHARMACY: "Medication order sent to the pharmacy queue.",
        COMPLETED: "Consultation completed.",
        IN_CONSULTATION: "Consultation records saved.",
      }[result.status] });
      form.reset();
      setOrders([]);
      setDraftPage(1);
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <section className="dashboard-section patient-card">
      <div className="section-heading"><h2>{patient.name} · HN {patient.hn}</h2><Status value={status} /></div>
      <dl className="info-list">
        <div><dt>Chief complaint</dt><dd>{patient.chiefComplaint || "Not recorded"}</dd></div>
        <div><dt>Allergies</dt><dd>{patient.allergies || "Not recorded"}</dd></div>
      </dl>
    </section>
    {message && <p className={`dashboard-section ${message.error ? "dashboard-error" : ""}`}
      role={message.error ? "alert" : "status"}>{message.text}</p>}
    {editable ? <form className="consultation-form" onSubmit={save}>
      <NoteFields disabled={saving} />
      {!canPrescribe && <VitalFields disabled={saving} />}
      {savedVitals && <SavedVitals vitals={savedVitals} editing={editingVitals} disabled={saving}
        onEdit={canPrescribe ? () => setEditingVitals(!editingVitals) : undefined} />}
      {editingVitals && <VitalFields disabled={saving} initialValues={savedVitals} />}
      {canPrescribe && <fieldset className="dashboard-section" disabled={saving}>
        <legend>Medication order</legend>
        {!medications.length && <p>No medications are configured in the catalog.</p>}
        {orders.slice(firstDraft, firstDraft + draftPageSize).map(({ key, id, quantity, instructions, frequency }, index) => <div className="ward-group" key={key}>
          <div className="section-heading"><h2>Medication {firstDraft + index + 1}</h2>
            <button type="button" onClick={() => removeMedication(key)}>Remove</button></div>
          <div className="clinical-fields">
            <label>Medication<select value={id} onChange={(event) => updateMedication(key, "id", event.target.value)} required>
              <option value="" disabled>Select a medication</option>
              {medications.map(({ id, name }) => <option key={id} value={id}>{name} ({id})</option>)}
            </select></label>
            <label>Quantity<input value={quantity} onChange={(event) => updateMedication(key, "quantity", event.target.value)}
              inputMode="decimal" type="number" min="0.01" max="99999999.99" step="0.01" required /></label>
            <label>Dosage instructions<textarea value={instructions} onChange={(event) => updateMedication(key, "instructions", event.target.value)}
              rows={2} maxLength={2000} required /></label>
            <label>Frequency<input value={frequency} onChange={(event) => updateMedication(key, "frequency", event.target.value)} maxLength={30} /></label>
          </div>
        </div>)}
        <Pagination page={draftPage} pageCount={draftPageCount} onChange={setDraftPage} label="Medication draft pages" />
        {medications.length > 0 && <button type="button" className="clinical-add" disabled={orders.length >= 20}
          onClick={addMedication}>Add medication</button>}
      </fieldset>}
      <div className="clinical-actions">
        <button type="submit" className="primary-button" disabled={saving}>
          {saving ? "Saving…" : orders.length ? "Save and send to pharmacy" : "Save consultation"}
        </button>
        {canPrescribe && !orders.length && <button type="submit" value="finish" disabled={saving}>Complete visit</button>}
      </div>
    </form> : !message && <p className="dashboard-section">
      {status === "WAITING" ? "This visit is waiting. Use Next queue from the consultation queue to start the next visit." :
        status === "PHARMACY" ? "This visit is in the pharmacy queue." :
        status === "COMPLETED" ? "This consultation is complete." : "This visit is assigned to another doctor."}
    </p>}
    {savedNote && <SavedNote note={savedNote} />}
    {!editable && savedVitals && <SavedVitals vitals={savedVitals} />}
  </>;
}

export function PatientHistoryPage() {
  const { patientId } = useParams();
  return <>
    <Heading title="Patient care history">{patientId ? "Review completed visits within your care scope." : "Select a patient to review their completed visits."}</Heading>
    {patientId && <Link className="record-link-button" to="/patient-care-history">Back to patients</Link>}
    <HospitalResult path={patientId ? `history/${encodeURIComponent(patientId)}` : "history"}>
      {({ patient, sections, patients }) => patient ? <>
        <section className="dashboard-section patient-card">
          <h2>{patient.name}</h2><p>HN {patient.hn}</p>
        </section>
        <RecordSections sections={sections} label="Patient history categories" />
      </> : <HistoryPatients patients={patients} />}
    </HospitalResult>
  </>;
}

function HistoryPatients({ patients }) {
  const [search, setSearch] = useState("");
  const [order, setOrder] = useState("latest");
  const query = search.trim().toLocaleLowerCase();
  const matches = sortByDate(patients.filter(({ name, hn }) =>
    name.toLocaleLowerCase().includes(query) || hn.toLocaleLowerCase().includes(query)), "lastVisitAt", order);
  return <section className="dashboard-section">
    <div className="section-heading">
      <div><h2>Patients</h2><p role="status">{matches.length} patients</p></div>
      <HistoryOrder order={order} onChange={setOrder} />
    </div>
    <label className="clinical-search">Search by name or HN
      <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
    </label>
    {matches.length ? <PagedList key={`${query}-${order}`} rows={matches} label="Patient history pages">{(page) =>
      <ul className="patient-list">{page.map(({ name, hn, lastVisitAt }) => <li key={hn}>
        <div><strong>{name}</strong><p>HN {hn}</p>
          {lastVisitAt && <p>Last visit <Cell column="Visit time" value={lastVisitAt} /></p>}
        </div>
        <Link className="record-link-button" to={`/patient-care-history/${encodeURIComponent(hn)}`}
          aria-label={`View history for ${name}, HN ${hn}`}>View history</Link>
      </li>)}</ul>
    }</PagedList> : <p className="hospital-empty">{query ? "No matching patients." : "No patients with completed visits in your care history."}</p>}
  </section>;
}

export function RegistrationPage() {
  return <>
    <Heading title="OPD registration">Find patients and review active outpatient visits.</Heading>
    <OpdQueue page="registration" />
  </>;
}

export function WardPage({ page }) {
  const { wardId } = useParams();
  const dashboard = page === "dashboard";
  const title = dashboard ? "Ward dashboard" : "Medication administration";
  return <>
    <Heading title={title}>{dashboard ? "Bed status and current admissions by room." : "Scheduled medication and administration status by ward."}</Heading>
    <HospitalResult path={`wards/${page}${wardId ? `/${encodeURIComponent(wardId)}` : ""}`}>
      {({ wards, rows }) => <>
        <nav className="dashboard-section ward-picker" aria-label="Select a ward">
          {wards.length ? <PagedList rows={wards} label="Ward selection pages">{(wardPage) => wardPage.map(({ id, name }) => <Link
            className="record-link-button" to={`/wards/${id}/${page}`}
            aria-current={String(id) === wardId ? "page" : undefined} key={id}
          >{name}</Link>)}</PagedList> : <p>No wards are available for your account.</p>}
        </nav>
        {!wardId && wards.length > 0 && <p>Select a ward to see its {dashboard ? "beds" : "medication records"}.</p>}
        {rows && (dashboard ? <BedMap rows={rows} /> : <DataTable title="Medication administration record" rows={rows} filterStatus
          columns={["Bed", "Patient (HN)", "Medication", "Scheduled", "Given", "Status"]} />)}
      </>}
    </HospitalResult>
  </>;
}

function groupBedsByRoom(beds) {
  const rooms = new Map();
  for (const bed of beds) {
    if (!rooms.has(bed.room)) rooms.set(bed.room, []);
    rooms.get(bed.room).push(bed);
  }
  return [...rooms];
}

function BedMap({ rows }) {
  const totals = new Map();
  for (const bed of rows) {
    totals.set(bed.status, (totals.get(bed.status) ?? 0) + 1);
  }

  return <section className="dashboard-section">
    <div className="section-heading"><h2>Bed map</h2><p>{rows.length} {rows.length === 1 ? "bed" : "beds"}</p></div>
    {rows.length ? <>
      <dl className="bed-summary">
        {[...totals].map(([status, count]) => <div key={status ?? "unknown"}>
          <dt><Status value={status} /></dt><dd>{count}</dd>
        </div>)}
      </dl>
      <PagedList rows={rows} label="Bed map pages">{(page) => groupBedsByRoom(page).map(([room, beds]) => <section className="ward-group" key={room}>
        <h3>Room {room}</h3>
        <ul className="bed-grid">
          {beds.map(({ id, bed, status, hn, patient }) => <li key={id}>
            <div className="section-heading"><strong>Bed {bed}</strong><Status value={status} /></div>
            {hn && <p>{patient}<br />HN {hn}</p>}
          </li>)}
        </ul>
      </section>)}</PagedList>
    </> : <p className="hospital-empty">No beds configured in this ward.</p>}
  </section>;
}

export function PharmacyPage() {
  return <>
    <Heading title="Pharmacy dispensing">Review pending outpatient and inpatient prescriptions.</Heading>
    <HospitalResult path="pharmacy">
      {({ rows }) => <DataTable title="Prescription queue" rows={rows} filterStatus
        columns={["Order", "Patient (HN)", "Medication", "Quantity", "Instructions", "Allergies", "Status", "Ordered"]} empty="No prescriptions are waiting to be dispensed." />}
    </HospitalResult>
  </>;
}

export function SettingsPage({ canManageAccounts }) {
  return <>
    <div className="page-heading section-heading">
      <div><h1>Hospital settings</h1><p>Staff, wards, rooms and service catalog.</p></div>
      {canManageAccounts && <Link className="record-link-button" to="/admin/overview#users-heading">View users</Link>}
    </div>
    <HospitalResult path="settings">
      {({ sections }) => <RecordSections sections={sections} label="Hospital settings categories" />}
    </HospitalResult>
  </>;
}

const visitTypes = {
  OPD: "Outpatient visit",
  ER: "Emergency visit",
  TELEMED: "Telemedicine visit",
  REFILL: "Medication refill",
};

function VisitDetailList({ title, entries, empty }) {
  if (!entries.length) return empty;
  return <PagedList rows={entries} label={`${title} pages`} pageSize={10}>{(page) =>
    page.map(({ name }) => name).join(", ")
  }</PagedList>;
}

function PatientVisitDetails({ patient, visit, doctors, wards, diagnoses, medications, notes, vitals, labs }) {
  return <div className="patient-visit-details">
    <section className="dashboard-section">
      <div className="section-heading"><h2>Visit summary</h2><Status value={visit.status} /></div>
      <dl className="info-list">
        <div><dt>Patient (HN)</dt><dd>{patient.name} · {patient.hn}</dd></div>
        <div><dt>Visit number (VN)</dt><dd>{visit.id}</dd></div>
        <div><dt>Visit date and time</dt><dd><Cell column="Visit time" value={visit.visitTime} /></dd></div>
        <div><dt>Visit type</dt><dd>{visitTypes[visit.type] ?? visit.type}</dd></div>
        <div><dt>Department</dt><dd>{visit.department || "Not recorded"}</dd></div>
        <div><dt>Chief complaint</dt><dd>{visit.chiefComplaint || "Not recorded"}</dd></div>
        <div><dt>Treating doctors</dt><dd><VisitDetailList title="Treating doctors" entries={doctors} empty="No doctor recorded" /></dd></div>
        <div><dt>Treating wards</dt><dd><VisitDetailList title="Treating wards" entries={wards} empty="No ward recorded" /></dd></div>
      </dl>
    </section>
    <DataTable title="Diagnoses" rows={diagnoses}
      columns={["Code", "Diagnosis", "Type", "Recorded"]} empty="No diagnoses recorded for this visit." />
    <DataTable title="Dispensed medications" rows={medications}
      columns={["Medication", "Quantity", "Instructions", "Frequency", "Prescribed by", "Dispensed by", "Dispensed"]}
      empty="No medications dispensed for this visit." />
    <DataTable title="Treatment notes" rows={notes} columns={sectionColumns["Treatment notes"].slice(1)}
      empty="No treatment notes recorded for this visit." />
    <DataTable title="Vital signs" rows={vitals} columns={sectionColumns["Vital signs"].slice(1)}
      empty="No vital signs recorded for this visit." />
    <DataTable title="Lab results" rows={labs} columns={sectionColumns["Lab results"].slice(1)}
      empty="No lab results recorded for this visit." />
  </div>;
}

export function PatientVisitPage() {
  const { visitId } = useParams();
  return <>
    <div><Link className="record-link-button" to="/my-health">Back to treatment history</Link></div>
    <Heading title="Visit details">VN {visitId}</Heading>
    <HospitalResult path={`my-health/${encodeURIComponent(visitId)}`}>
      {(details) => <PatientVisitDetails {...details} />}
    </HospitalResult>
  </>;
}

function PatientVisitCard({ patient, visit }) {
  const headingId = useId();
  return <article className="dashboard-section patient-card" aria-labelledby={headingId}>
    <div className="section-heading">
      <div>
        <h2 id={headingId}>VN {visit.id}</h2>
        <p>{visitTypes[visit.type] ?? visit.type} · <Cell column="Visit time" value={visit.visitTime} /></p>
        <p>{patient.name} · HN {patient.hn}</p>
      </div>
      <Status value={visit.status} />
    </div>
    <Link className="record-link-button" to={`/my-health/visits/${encodeURIComponent(visit.id)}`}
      aria-label={`More details for visit ${visit.id}`}>More details</Link>
  </article>;
}

export function HealthRecords() {
  return <>
    <Heading title="Treatment history">Review your visits, diagnoses, and dispensed medications.</Heading>
    <HospitalResult path="my-health">
      {({ patient, visits }) => {
        if (!patient) return <section className="dashboard-section">
          <h2>Patient record</h2><p>Contact registration to link your hospital record to this account.</p>
        </section>;
        if (!visits.length) return <p className="dashboard-section">No visits are recorded for your account.</p>;
        return <div className="patient-visit-list">
          <PagedList rows={visits} label="Treatment history pages">{(page) =>
            page.map((visit) => <PatientVisitCard key={visit.id} patient={patient} visit={visit} />)
          }</PagedList>
        </div>;
      }}
    </HospitalResult>
  </>;
}
