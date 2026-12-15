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
  const [formVersion, setFormVersion] = useState(0);
  const [editor, setEditor] = useState(null);
  const [revealed, setRevealed] = useState(null);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(null), 30000);
    return () => clearTimeout(timer);
  }, [revealed]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const editorHeading = useRef(null);

  useEffect(() => {
    if (editor) editorHeading.current?.focus();
  }, [editor]);

  async function run(work) {
    setRevealed(null);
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
      const { patient, canReveal } = await hospital.getHospitalData(`patients/${encodeURIComponent(id)}`);
      setEditor({ ...patient, canReveal });
    });
  }

  function save(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (editor.id) {
      for (const name of ["nationalId", "phone"]) {
        if (values["clear-" + name]) values[name] = "";
        else if (!values[name].trim()) delete values[name];
        delete values["clear-" + name];
      }
    }
    return run(async () => {
      const { patient, visitId, canReveal } = await hospital.savePatient(editor.id, values);
      setFormVersion(version => version + 1);
      setEditor({ ...patient, canReveal });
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
          setRevealed(null);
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
      {editor.canReveal && <div>
        <button type="button" disabled={busy} onClick={() => revealed ? setRevealed(null) : run(async () => {
          setRevealed(await hospital.getHospitalData(`patients/${encodeURIComponent(editor.id)}/reveal`, undefined, "{}"));
        })}>{revealed ? "Hide identifiers" : "Show identifiers for 30 seconds"}</button>
        {revealed && <p>National ID: {revealed.nationalId || "—"} · Phone: {revealed.phone || "—"}</p>}
      </div>}
      {editor.id && <p>Leave phone and national ID blank to keep the saved values.</p>}
      <form key={`${editor.id ?? "new"}-${formVersion}`} className="profile-form" onSubmit={save}>
        {fields.map(({ label, ...field }) => <label key={field.name}>
          {label}
          {editor.id && ["phone", "nationalId"].includes(field.name) ?
            <input {...field} autoComplete="off" placeholder={editor[field.name] || "Not recorded"} readOnly={busy} /> :
            <input {...field} autoComplete="off" defaultValue={editor[field.name] ?? ""} readOnly={busy} />}
        </label>)}
        {editor.id && ["phone", "nationalId"].map(name => editor[name] && <label key={name}>
          <input type="checkbox" name={"clear-" + name} disabled={busy} /> Remove saved {name === "phone" ? "phone" : "national ID"}
        </label>)}
        <div className="section-heading">
          <button className="record-link-button" disabled={busy}>{editor.id ? "Save changes" : "Register and queue for triage"}</button>
          {editor.id && <button type="button" className="record-link-button" disabled={busy} onClick={queue}>Send to OPD triage</button>}
          <button type="button" className="record-link-button" disabled={busy} onClick={() => {
            setRevealed(null);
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
