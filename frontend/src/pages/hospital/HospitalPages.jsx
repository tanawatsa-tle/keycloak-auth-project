import { Fragment, useId, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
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
  Divisions: ["Division ID", "Division"],
  Departments: ["Department ID", "Department", "Division"],
  Wards: ["Ward", "Type", "Department"],
  Rooms: ["Ward", "Room", "Type", "Beds", "Daily rate"],
  Diagnoses: ["Visit (VN)", "Code", "Diagnosis", "Recorded"],
};
const dateColumns = new Set(["Visit time", "Appointment time", "Ordered", "Scheduled", "Given", "Recorded", "Dispensed"]);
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

function DataTable({ title, rows, columns = sectionColumns[title], empty = "No records to display.", rowAction, filterStatus }) {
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
          {rowAction && <th scope="col">Action</th>}
        </tr></thead>
        <tbody>{page.map((row, index) => <Fragment key={index}>
          <tr>
            {columns.map((column) => <td key={column}><Cell column={column} value={row[column]} /></td>)}
            {rowAction && <td>{rowAction(row, page[index - 1])}</td>}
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

function RecordSections({ sections, label, initialSection }) {
  const names = Object.keys(sections);
  const [selected, setSelected] = useState(() => names.includes(initialSection) ? initialSection : names[0]);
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
      {({ rows, canAdvance, canInsertAppointment, activeVisitId }) => <>
        {!registration && <NextQueue canAdvance={canAdvance} canInsertAppointment={canInsertAppointment} activeVisitId={activeVisitId} />}
        <DataTable title="Department queue" rows={rows} columns={registration ? visitColumns : [...visitColumns, "Appointment time"]} filterStatus
          empty={search ? "No matching visits in this queue." : "No active OPD visits in this queue."} />
      </>}
    </HospitalResult>
  </>;
}

function NextQueue({ canAdvance, canInsertAppointment, activeVisitId }) {
  const navigate = useNavigate();
  const [advancing, setAdvancing] = useState(false);
  const [error, setError] = useState("");
  async function advance(priority = false) {
    if (advancing || !(priority ? canInsertAppointment : canAdvance)) return;
    setAdvancing(true);
    setError("");
    try {
      await hospital.getHospitalData("opd/consultation/queue/next", undefined, JSON.stringify({ priority }));
      navigate("/doctor-consultation");
    } catch (error) {
      setError(error.message);
      setAdvancing(false);
      window.dispatchEvent(new Event("opd-refresh"));
    }
  }

  return <section className="dashboard-section section-heading">
    {activeVisitId ? <p>You are seeing visit {activeVisitId}. <Link to="/doctor-consultation">Resume consultation</Link></p> :
      error ? <p className="dashboard-error" role="alert">{error}</p> :
      <p>{canAdvance ? "Call the next waiting patient." : "No waiting visits."}</p>}
    <button type="button" className="primary-button next-queue-button" disabled={advancing || !canAdvance} onClick={() => advance()}>
      {advancing ? "Opening next visit…" : "Next queue"}
    </button>
    {canInsertAppointment && <button type="button" className="primary-button next-queue-button"
      disabled={advancing} onClick={() => advance(true)}>แทรกคิวนัดที่ถึงเวลา</button>}
  </section>;
}

export function DoctorQueuePage() {
  return <>
    <Heading title="Queue">Waiting patients are listed in calling order.</Heading>
    <OpdQueue page="consultation" />
  </>;
}

export function ConsultationPage() {
  return <HospitalResult path="opd/consultation/queue/current">{({ visitId }) => {
    const path = visitId && `opd/consultation/${encodeURIComponent(visitId)}`;
    return <>
      <Heading title="Consult">{visitId ? `Outpatient visit ${visitId}` : "You have no active consultation."}</Heading>
      <div><Link className="record-link-button" to="/doctor-queue">{visitId ? "Back to queue" : "Open queue"}</Link></div>
      {path && <HospitalResult key={visitId} path={path}>{data => <ConsultationForm path={path} {...data} />}</HospitalResult>}
    </>;
  }}</HospitalResult>;
}

const draftPageSize = 4;

const labTests = ["Complete blood count (CBC)", "Fasting blood glucose", "HbA1c", "Creatinine", "Lipid panel", "Urinalysis"];
const orderLabels = { LAB: "Lab test", PROCEDURE: "Procedure", MED: "Medication" };
const injectionNames = ["Ceftriaxone injection", "Dexamethasone injection", "Lidocaine injection", "Ondansetron injection"];

function Icd10Field({ selected, onChange }) {
  const [search, setSearch] = useState("");
  const { data, loading, error } = useHospitalData(`icd10?search=${encodeURIComponent(search.trim())}`);
  const matches = data?.codes ?? [];
  const options = selected && !matches.some(({ code }) => code === selected.code) ? [selected, ...matches] : matches;

  return <>
    <label>Search ICD-10
      <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
        placeholder="Code or diagnosis name" maxLength={100} />
    </label>
    <label>ICD-10 code
      <select value={selected?.code ?? ""} onChange={(event) => {
        onChange(options.find(({ code }) => code === event.target.value) ?? null);
      }}>
        <option value="">No ICD-10 code</option>
        {options.map(({ code, descriptionTh, descriptionEn }) =>
          <option value={code} key={code}>{code} · {descriptionTh || descriptionEn}</option>)}
      </select>
    </label>
    {loading && <p role="status">Loading ICD-10 codes…</p>}
    {error && <p className="dashboard-error" role="alert">{error}</p>}
    {data && matches.length === 0 && <p role="status">No matching ICD-10 codes.</p>}
  </>;
}

function ConsultationForm({ path, patient, canRecord, canPrescribe, latestNote, latestVitals, diagnoses = [] }) {
  const [savedNote, setSavedNote] = useState(latestNote);
  const [savedVitals, setSavedVitals] = useState(latestVitals);
  const [savedDiagnoses, setSavedDiagnoses] = useState(diagnoses);
  const [selectedIcd10, setSelectedIcd10] = useState(null);
  const [editingVitals, setEditingVitals] = useState(false);
  const [orders, setOrders] = useState([]);
  const [itemType, setItemType] = useState("MED");
  const isLab = itemType === "LAB";
  const isMed = itemType === "MED";
  const itemLabel = orderLabels[itemType];
  const medicationListId = useId();
  const { data: catalog, loading: catalogLoading, error: catalogError } = useHospitalData(
    canPrescribe && orders.some(item => item.medType === "TAKE_HOME") ? "pharmacy/medications" : null,
  );
  const medications = catalog?.medications ?? [];
  const [draftPage, setDraftPage] = useState(1);
  const draftPageCount = Math.ceil(orders.length / draftPageSize);
  const firstDraft = (draftPage - 1) * draftPageSize;

  function addOrderItem() {
    setOrders([...orders, { key: crypto.randomUUID(), name: "", medType: "", quantity: "", instructions: "", frequency: "", tubeColor: "", dosePerTime: "", route: "" }]);
    setDraftPage(Math.floor(orders.length / draftPageSize) + 1);
  }

  function updateOrderItem(key, field, value, details) {
    setOrders((current) => current.map((order) => order.key === key
      ? { ...order, ...(field === "medType" && { name: "", route: "", medicationId: null }), [field]: value, ...details }
      : order));
  }

  function removeOrderItem(key) {
    const remaining = orders.filter((order) => order.key !== key);
    setOrders(remaining);
    setDraftPage(Math.min(draftPage, Math.max(1, Math.ceil(remaining.length / draftPageSize))));
  }
  const [status, setStatus] = useState(patient.status);
  const [admissionId, setAdmissionId] = useState(patient.admissionId);
  const [admissionStatus, setAdmissionStatus] = useState(patient.admissionStatus);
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
    const invalidIndex = orders.findIndex(({ name, medType, quantity, instructions }) =>
      !name.trim() || (isMed && (!medType || !/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(quantity) ||
        Number(quantity) <= 0 || !instructions.trim())));
    if (invalidIndex !== -1) {
      setDraftPage(Math.floor(invalidIndex / draftPageSize) + 1);
      setMessage({ error: true, text: `Check the name, quantity, and details for order item ${invalidIndex + 1}.` });
      return;
    }
    const items = orders.map(({ name, medicationId, medType, quantity, instructions, frequency, tubeColor, dosePerTime, route }) => ({
      name, ...(isMed && { medicationId, medType, quantity, instructions, frequency, dosePerTime, route }), ...(isLab && { tubeColor }),
    }));
    setSaving(true);
    setMessage(null);
    try {
      const action = event.nativeEvent.submitter?.value;
      const result = await hospital.getHospitalData(path, undefined, JSON.stringify({
        note, vitals, diagnosis: input.get("diagnosis"), icd10Code: selectedIcd10?.code, itemType, orderItems: items,
        finish: action === "finish", admit: action === "admit",
      }));
      setStatus(result.status);
      if (result.admissionId) {
        setAdmissionId(result.admissionId);
        setAdmissionStatus(result.admissionStatus);
      }
      if (result.savedNote) setSavedNote(result.savedNote);
      if (result.savedVitals) setSavedVitals(result.savedVitals);
      if (result.savedDiagnosis) setSavedDiagnoses((current) => [result.savedDiagnosis, ...current]);
      setEditingVitals(false);
      setMessage({ text: result.admissionId ? "Admission request saved." : {
        PHARMACY: "Medication order sent to the pharmacy queue.",
        COMPLETED: "Consultation completed.",
        IN_CONSULTATION: items.length ? `${itemLabel} order saved.` : "Consultation records saved.",
      }[result.status] });
      form.reset();
      setSelectedIcd10(null);
      setOrders([]);
      setDraftPage(1);
    } catch (error) {
      setMessage({ text: error.message, error: true });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <section className="dashboard-section patient-card consult-patient">
      <header className="section-heading">
        <h2>Patient information</h2>
        <Status value={status} />
      </header>
      <div className="consult-identity">
        <div>
          <h3>{patient.name}</h3>
          <p>{[
            patient.gender,
            patient.age == null ? null : `${patient.age} years`,
            patient.dateOfBirth?.split("-").reverse().join("/"),
          ].filter(Boolean).join(" · ") || "Demographics not recorded"}</p>
          <p>Blood group <strong>{patient.bloodType ? patient.bloodType + (patient.rhFactor ?? "") : "Not recorded"}</strong></p>
        </div>
        <dl className="consult-identifiers">
          <div><dt>HN</dt><dd>{patient.hn}</dd></div>
          <div><dt>VN</dt><dd>{patient.visitId ?? "—"}</dd></div>
        </dl>
      </div>
      <dl className="consult-contact">
        <div><dt>National ID</dt><dd>{patient.nationalId ?? "—"}</dd></div>
        <div><dt>Phone</dt><dd>{patient.phone ?? "—"}</dd></div>
      </dl>
      <div className="consult-alerts">
        <div className="consult-allergies" data-recorded={Boolean(patient.allergies?.trim())}>
          <h3>Allergies</h3>
          <p>{patient.allergies?.trim() || "No allergy information recorded"}</p>
        </div>
        <div className="consult-allergies">
          <h3>Chronic disease</h3>
          <p>Chronic disease history is unavailable in this record.</p>
        </div>
      </div>
      <dl className="info-list">
        <div><dt>Chief complaint</dt><dd>{patient.chiefComplaint || "Not recorded"}</dd></div>
        {admissionId && <div><dt>Admission (AN)</dt><dd>{admissionId} · {admissionStatus === "REQUESTED" ? "Requested" : admissionStatus}</dd></div>}
      </dl>
    </section>
    {message && <p className={`dashboard-section ${message.error ? "dashboard-error" : ""}`}
      role={message.error ? "alert" : "status"}>{message.text}</p>}
    {editable ? <form className="consultation-form" onSubmit={save}>
      <NoteFields disabled={saving} />
      <fieldset className="dashboard-section" disabled={saving}>
        <legend>Diagnosis</legend>
        <div className="clinical-fields">
          <label>Diagnosis details<textarea name="diagnosis" rows={3} maxLength={2000} /></label>
          <Icd10Field selected={selectedIcd10} onChange={setSelectedIcd10} />
        </div>
      </fieldset>
      {!canPrescribe && <VitalFields disabled={saving} />}
      {savedVitals && <SavedVitals vitals={savedVitals} editing={editingVitals} disabled={saving}
        onEdit={canPrescribe ? () => setEditingVitals(!editingVitals) : undefined} />}
      {editingVitals && <VitalFields disabled={saving} initialValues={savedVitals} />}
      {canPrescribe && <fieldset className="dashboard-section" disabled={saving}>
        <legend>Clinical order</legend>
        {isMed && <datalist id={medicationListId}>
          {injectionNames.map((name) => <option key={name} value={name} />)}
        </datalist>}
        <div className="clinical-fields">
          <label>Order category<select value={itemType} disabled={orders.length > 0} onChange={(event) => setItemType(event.target.value)}>
            <option value="LAB">Lab</option>
            <option value="PROCEDURE">Procedure</option>
            <option value="MED">Med</option>
          </select></label>
        </div>
        {orders.slice(firstDraft, firstDraft + draftPageSize).map((item, index) => <div className="ward-group" key={item.key}>
          <div className="section-heading"><h2>{itemLabel} {firstDraft + index + 1}</h2>
            <button type="button" onClick={() => removeOrderItem(item.key)}>Remove</button></div>
          <div className="clinical-fields">
            {isMed && <label>Medication type<select value={item.medType}
              onChange={(event) => updateOrderItem(item.key, "medType", event.target.value)} required>
              <option value="" disabled>Select medication type</option>
              <option value="INJECTION">Injection</option>
              <option value="TAKE_HOME">Take home (oral)</option>
            </select></label>}
            {isLab && <>
              <label>Lab test<select value={item.name} onChange={(event) => updateOrderItem(item.key, "name", event.target.value)} required>
                <option value="" disabled>Select a test</option>
                {labTests.map((test) => <option key={test} value={test}>{test}</option>)}
              </select></label>
              <label>Tube color<input value={item.tubeColor} onChange={(event) => updateOrderItem(item.key, "tubeColor", event.target.value)}
                maxLength={30} /></label>
            </>}
            {isMed && item.medType === "TAKE_HOME" && <label>Medication
              <select required value={item.medicationId ?? ""} onChange={(event) => {
                const selected = medications.find(({ id }) => id === Number(event.target.value));
                updateOrderItem(item.key, "name", selected?.name ?? "", { medicationId: selected?.id ?? null });
              }}>
                <option value="">{catalogLoading ? "Loading medications…" : "Select a medication"}</option>
                {medications.map(({ id, name, unit }) => <option key={id} value={id}>{name} · {unit}</option>)}
              </select>
              {catalogError && <span role="alert">{catalogError}</span>}
              {catalog && !medications.length && <span>Ask the pharmacy to add the medication to the catalog.</span>}
            </label>}
            {(!isLab && (!isMed || item.medType === "INJECTION")) && <label>{itemLabel} name<input value={item.name}
              list={isMed ? medicationListId : undefined}
              placeholder={isMed ? "Select or type a medication name" : undefined}
              autoComplete={isMed ? "off" : undefined}
              onChange={(event) => updateOrderItem(item.key, "name", event.target.value)} maxLength={200} required /></label>}
            {isMed && item.medType && <>
              <label>Quantity<input value={item.quantity} onChange={(event) => updateOrderItem(item.key, "quantity", event.target.value)}
                inputMode="decimal" type="number" min="0.01" max="99999999.99" step="0.01" required /></label>
              <label>Dose per time<input value={item.dosePerTime} onChange={(event) => updateOrderItem(item.key, "dosePerTime", event.target.value)}
                maxLength={100} /></label>
              <label>Frequency<input value={item.frequency} onChange={(event) => updateOrderItem(item.key, "frequency", event.target.value)}
                maxLength={30} /></label>
              {item.medType === "INJECTION" && <label>Injection route<select value={item.route}
                onChange={(event) => updateOrderItem(item.key, "route", event.target.value)}>
                <option value="">Select route</option><option value="IV">IV</option><option value="IM">IM</option><option value="SC">SC</option>
              </select></label>}
              <label>Dosage instructions<textarea value={item.instructions}
                onChange={(event) => updateOrderItem(item.key, "instructions", event.target.value)} rows={2} maxLength={2000} required /></label>
            </>}
          </div>
        </div>)}
        <Pagination page={draftPage} pageCount={draftPageCount} onChange={setDraftPage} label="Order draft pages" />
        <button type="button" className="clinical-add" disabled={orders.length >= 20}
          onClick={addOrderItem}>Add {itemLabel.toLowerCase()}</button>
      </fieldset>}
      <div className="clinical-actions">
        <button type="submit" className="primary-button" disabled={saving}>
          {saving ? "Saving…" : orders.length ? "Save order" : "Save consultation"}
        </button>
        {canPrescribe && !orders.length && <button type="submit" value="finish" disabled={saving}>Complete visit</button>}
        {canPrescribe && !orders.length && <button type="submit" value="admit" disabled={saving}>Request admission</button>}
      </div>
    </form> : !message && <p className="dashboard-section">
      {status === "WAITING" ? "This visit is waiting. Use Next queue from the consultation queue to start the next visit." :
        status === "PHARMACY" ? "This visit is in the pharmacy queue." :
        status === "COMPLETED" ? "This consultation is complete." : "This visit is assigned to another doctor."}
    </p>}
    {savedDiagnoses.length > 0 && <section className="dashboard-section">
      <h2>Saved diagnoses</h2>
      <ul>{savedDiagnoses.map(({ id, code, text, recordedAt }) => <li key={id}>
        {[code, text].filter(Boolean).join(" · ")}
        {recordedAt && <> · <Cell column="Recorded" value={recordedAt} /></>}
      </li>)}</ul>
    </section>}
    {savedNote && <SavedNote note={savedNote} />}
    {!editable && savedVitals && <SavedVitals vitals={savedVitals} />}
  </>;
}

function PatientHistorySection({ title, rows }) {
  const columns = title === "Treatment notes"
    ? [...sectionColumns[title], ...treatmentNoteFields]
    : sectionColumns[title];

  return <section className="dashboard-section">
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {rows.length > 0 && <p>{rows.length} {rows.length === 1 ? "record" : "records"}</p>}
      </div>
    </div>
    {rows.length ? <PagedList rows={rows} label={`${title} pages`}>{(page) =>
      <ul className="patient-history-records">{page.map((row, index) => <li className="ward-group" key={index}>
        <dl className="clinical-fields saved-note">
          {columns.map((column) => <div key={column}>
            <dt>{title === "Diagnoses" && column === "Code" ? "ICD-Code" : column}</dt>
            <dd><Cell column={column} value={row[column]} /></dd>
          </div>)}
        </dl>
      </li>)}</ul>
    }</PagedList> : <p className="hospital-empty">No records to display.</p>}
  </section>;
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
        {Object.entries(sections).map(([title, rows]) => <PatientHistorySection key={title} title={title} rows={rows} />)}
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

const prescriptionColumns = ["Order", "Patient (HN)", "Medication", "Quantity", "Instructions"];

function PrescriptionQueue({ rows }) {
  const [completedOrders, setCompletedOrders] = useState([]);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const pending = rows.filter((row) => !completedOrders.includes(row.Order));
  const selectedItems = pending.filter((row) => row.Order === selectedOrder);

  async function dispense() {
    setSaving(true);
    setMessage(null);
    try {
      const result = await hospital.getHospitalData(
        `pharmacy/${encodeURIComponent(selectedOrder)}/dispense`, undefined, "{}",
      );
      setCompletedOrders((current) => [...current, result.orderId]);
      setSelectedOrder(null);
      setMessage({ text: result.alreadyDispensed
        ? `Order ${result.orderId} was already dispensed.`
        : `Order ${result.orderId} dispensed.` });
    } catch (error) {
      setMessage({ error: true, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  return <>
    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "dashboard-error" : undefined}>
      {message.text}
    </p>}
    {selectedItems.length > 0 && <section className="dashboard-section">
      <h2>Confirm dispensing for order {selectedOrder}</h2>
      <p>Patient HN {selectedItems[0]["Patient (HN)"]}</p>
      <p>Allergies: {selectedItems[0].Allergies || "Not recorded"}</p>
      <ul>{selectedItems.map((item, index) => <li key={index}>
        {item.Medication} · Quantity {item.Quantity}{item.Unit && ` ${item.Unit}`}{item.Instructions && ` · ${item.Instructions}`}
      </li>)}</ul>
      <div className="clinical-actions">
        <button type="button" className="primary-button" onClick={dispense} disabled={saving}>
          {saving ? "Confirming…" : "Confirm dispensing"}
        </button>
        <button type="button" onClick={() => setSelectedOrder(null)} disabled={saving}>Cancel</button>
      </div>
    </section>}
    <DataTable title="Prescription queue" rows={pending} filterStatus
      columns={[...prescriptionColumns, "Unit", "Allergies", "Status", "Ordered"]}
      empty="No prescriptions are waiting to be dispensed."
      rowAction={(row, previous) => previous?.Order !== row.Order && (
        <button type="button" disabled={saving} onClick={() => { setSelectedOrder(row.Order); setMessage(null); }}
          aria-label={`Dispense order ${row.Order}`}>Dispense</button>
      )} />
  </>;
}

export function PharmacyPage() {
  return <>
    <Heading title="Pharmacy dispensing">Review and confirm take-home prescriptions.</Heading>
    <div><Link className="record-link-button" to="/pharmacy/history">Dispensing history</Link></div>
    <HospitalResult path="pharmacy">{({ rows }) => <PrescriptionQueue rows={rows} />}</HospitalResult>
  </>;
}

function MedicationInventory({ medications }) {
  const [rows, setRows] = useState(medications);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  async function save(event) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    setSaving(true);
    setMessage(null);
    try {
      const medication = await hospital.saveMedication(editing.id, {
        name: input.get("name"), unit: input.get("unit"), stock: input.get("stock"), version: editing.version,
      });
      setRows(current => [...current.filter(row => row.id !== medication.id), medication]
        .sort((a, b) => a.name.localeCompare(b.name)));
      setEditing(null);
      setMessage({ text: `${medication.name} saved.` });
    } catch (error) {
      setMessage({ error: true, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    setMessage(null);
    try {
      const { id } = await hospital.deleteMedication(deleting.id, deleting.version);
      setRows(current => current.filter(row => row.id !== id));
      setMessage({ text: `${deleting.name} deleted.` });
      setDeleting(null);
    } catch (error) {
      setMessage({ error: true, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  async function refresh() {
    setSaving(true);
    setMessage(null);
    try {
      const result = await hospital.getHospitalData("pharmacy/medications");
      setRows(result.medications);
      setDeleting(null);
      setEditing(null);
    } catch (error) {
      setMessage({ error: true, text: error.message });
    } finally {
      setSaving(false);
    }
  }

  return <>
    <div className="clinical-actions">
      <button className="primary-button" type="button" disabled={saving} onClick={() => { setEditing({}); setDeleting(null); setMessage(null); }}>Add medication</button>
      <button type="button" disabled={saving} onClick={refresh}>Refresh stock</button>
    </div>
    {message && <p role={message.error ? "alert" : "status"} className={message.error ? "dashboard-error" : undefined}>{message.text}</p>}
    {deleting && <section className="dashboard-section">
      <h2>Delete {deleting.name}?</h2>
      <p>This will remove the medication and its stock balance from the inventory.</p>
      <div className="clinical-actions">
        <button type="button" disabled={saving} onClick={remove}>{saving ? "Deleting…" : "Confirm delete"}</button>
        <button type="button" disabled={saving} onClick={() => setDeleting(null)}>Cancel</button>
      </div>
    </section>}
    {editing && <form key={editing.id ?? "new"} className="dashboard-section" onSubmit={save}>
      <fieldset disabled={saving}>
        <legend>{editing.id ? "Edit medication" : "Add medication"}</legend>
        <div className="clinical-fields">
          <label>Medication name<input name="name" defaultValue={editing.name} maxLength={200} required /></label>
          <label>Stock unit<input name="unit" defaultValue={editing.unit} maxLength={40} readOnly={Boolean(editing.id)} required /></label>
          <label>Stock on hand<input name="stock" type="number" min="0" max="99999999.99" step="0.01"
            defaultValue={editing.stock} required /></label>
        </div>
        <div className="clinical-actions">
          <button className="primary-button" type="submit">{saving ? "Saving…" : "Save medication"}</button>
          <button type="button" onClick={() => setEditing(null)}>Cancel</button>
        </div>
      </fieldset>
    </form>}
    <div className="inventory-table">
      <DataTable title="Stock on hand" rows={rows.map(row => ({ ...row, Medication: row.name, Unit: row.unit, Stock: row.stock }))}
        columns={["Medication", "Unit", "Stock"]} empty="The medication catalog is empty."
        rowAction={row => <div className="inventory-row-actions">
          <button type="button" disabled={saving} aria-label={`Edit ${row.name}`}
            onClick={() => { setEditing(row); setDeleting(null); setMessage(null); }}>Edit</button>
          <button type="button" disabled={saving} aria-label={`Delete ${row.name}`}
            onClick={() => { setDeleting(row); setEditing(null); setMessage(null); }}>Delete</button>
        </div>} />
    </div>
  </>;
}

export function MedicationInventoryPage() {
  return <>
    <Heading title="Medication inventory" />
    <HospitalResult path="pharmacy/medications">
      {({ medications }) => <MedicationInventory medications={medications} />}
    </HospitalResult>
  </>;
}

export function PharmacyHistoryPage() {
  return <>
    <Heading title="Dispensing history" />
    <div><Link className="record-link-button" to="/pharmacy/dispense">Back to prescription queue</Link></div>
    <HospitalResult path="pharmacy/history">
      {({ rows }) => <DataTable title="Dispensed prescriptions" rows={rows}
        columns={[...prescriptionColumns, "Dispensed by", "Dispensed"]} empty="No dispensing records found." />}
    </HospitalResult>
  </>;
}

export function SettingsPage({ canManageAccounts }) {
  const [searchParams] = useSearchParams();
  const section = searchParams.get("section");
  return <>
    <div className="page-heading section-heading">
      <div><h1>Hospital settings</h1><p>Staff, divisions, departments, wards and rooms.</p></div>
      {canManageAccounts && <Link className="record-link-button" to="/admin/overview#users-heading">View users</Link>}
    </div>
    <HospitalResult path="settings">
      {({ sections }) => <RecordSections key={section} sections={sections} initialSection={section}
        label="Hospital settings categories" />}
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
