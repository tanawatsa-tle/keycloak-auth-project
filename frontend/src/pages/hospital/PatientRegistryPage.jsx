import { useEffect, useRef, useState } from "react";
import { hospital } from "../../services/hospital";

const fields = [
  { name: "firstName", label: "First name (Thai)", maxLength: 100, required: true },
  { name: "lastName", label: "Last name (Thai)", maxLength: 100, required: true },
  { name: "dateOfBirth", label: "Date of birth", type: "date", required: true },
  { name: "gender", label: "Gender", maxLength: 10, required: true },
  { name: "phone", label: "Phone", type: "tel", maxLength: 20 },
  { name: "nationalId", label: "National ID", inputMode: "numeric", maxLength: 13, pattern: "[0-9]{13}" },
];

export default function PatientRegistryPage() {
  const [patients, setPatients] = useState(null);
  const [editor, setEditor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const editorHeading = useRef(null);

  useEffect(() => {
    if (editor) editorHeading.current?.focus();
  }, [editor]);

  async function run(work) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await work();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function search(event) {
    event.preventDefault();
    const query = new FormData(event.currentTarget).get("search");
    setPatients(null);
    return run(async () => {
      const result = await hospital.getHospitalData("patients/search", undefined, JSON.stringify({ search: query }));
      setPatients(result.patients);
    });
  }

  function open(id) {
    return run(async () => {
      const { patient } = await hospital.getHospitalData(`patients/${encodeURIComponent(id)}`);
      setEditor(patient);
    });
  }

  function save(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    return run(async () => {
      const { patient, visitId } = await hospital.savePatient(editor.id, values);
      setEditor(patient);
      setPatients((results) => results?.map((result) => result.id === patient.id ? {
        id: patient.id, firstName: patient.firstName, lastName: patient.lastName,
      } : result) ?? null);
      setStatus(editor.id ? `Saved HN ${patient.id}.` : `Registered HN ${patient.id} and queued for OPD triage (VN ${visitId}).`);
    });
  }

  function queue() {
    return run(async () => {
      const { visitId, alreadyQueued } = await hospital.getHospitalData(
        `patients/${encodeURIComponent(editor.id)}/triage`, undefined, "{}",
      );
      setStatus(alreadyQueued ? `An OPD visit is already active (VN ${visitId}).` :
        `Sent to OPD triage (VN ${visitId}).`);
    });
  }

  return <>
    <header className="page-heading"><h1>Patient registry</h1></header>
    <section className="dashboard-section">
      <div className="section-heading">
        <h2>Find a patient</h2>
        <button type="button" className="record-link-button" disabled={busy} onClick={() => {
          setError("");
          setStatus("");
          setEditor({});
        }}>Register patient</button>
      </div>
      <form className="profile-form" onSubmit={search}>
        <label>HN, national ID, or name <input name="search" type="search" autoComplete="off" maxLength={200} required /></label>
        <button className="record-link-button" disabled={busy}>Search</button>
      </form>
      {patients && (patients.length ? <ul className="patient-list" aria-label="Patient search results">
        {patients.map(({ id, firstName, lastName }) => <li key={id}>
          <div><strong>{firstName} {lastName}</strong><p>HN {id}</p></div>
          <button type="button" className="record-link-button" disabled={busy}
            aria-label={`View details for ${firstName} ${lastName}, HN ${id}`}
            onClick={() => open(id)}>
            View details
          </button>
        </li>)}
      </ul> : <p>No patients found.</p>)}
    </section>
    {editor && <section className="dashboard-section">
      <h2 ref={editorHeading} tabIndex={-1}>{editor.id ? `Patient details · HN ${editor.id}` : "Register patient"}</h2>
      <form key={editor.id ?? "new"} className="profile-form" onSubmit={save}>
        {fields.map(({ label, ...field }) => <label key={field.name}>
          {label}
          <input {...field} autoComplete="off" defaultValue={editor[field.name] ?? ""} readOnly={busy} />
        </label>)}
        <div className="section-heading">
          <button className="record-link-button" disabled={busy}>{editor.id ? "Save changes" : "Register and queue for triage"}</button>
          {editor.id && <button type="button" className="record-link-button" disabled={busy} onClick={queue}>Send to OPD triage</button>}
          <button type="button" className="record-link-button" disabled={busy} onClick={() => {
            setEditor(null);
            setError("");
            setStatus("");
          }}>Close</button>
        </div>
      </form>
    </section>}
    {busy && <p role="status">Working…</p>}
    {status && <p role="status">{status}</p>}
    {error && <p className="dashboard-error" role="alert">{error}</p>}
  </>;
}
