import { useState } from "react";
import useHospitalData from "../../hooks/useHospitalData";
import { hospital } from "../../services/hospital";
import { VitalFields } from "../../components/ConsultationVitals";
import { readVitalFields } from "../../components/vital-fields";

export default function NurseTriagePage() {
  const result = useHospitalData("triage");
  return <>
    <div className="page-heading">
      <h1>Nurse triage</h1>
      <p>Screen patients registered for OPD and send them to a department.</p>
    </div>
    {result.loading ? <p role="status">Loading triage queue…</p> :
      result.error ? <p className="dashboard-error" role="alert">{result.error}</p> :
        <TriageQueue initialQueue={result.data} />}
  </>;
}

function TriageQueue({ initialQueue }) {
  const [queue, setQueue] = useState(initialQueue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { active, waiting, departments } = queue;

  async function updateQueue(path, body, success) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (path) await hospital.getHospitalData(path, undefined, JSON.stringify(body));
      if (success) setNotice(success);
    } catch (error) {
      setError(error.message);
    }
    try {
      setQueue(await hospital.getHospitalData("triage"));
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  function send(event) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const departmentId = Number(input.get("departmentId"));
    const vitals = readVitalFields(input);
    updateQueue(`triage/${encodeURIComponent(active.visitId)}/send`, { departmentId, subject: input.get("subject"), vitals },
      "Patient sent to the department queue.");
  }

  return <>
    <section className="dashboard-section section-heading">
      <p>{waiting} waiting for OPD triage</p>
      <button type="button" disabled={busy} onClick={() => updateQueue()}>Refresh queue</button>
      <button type="button" className="primary-button next-queue-button" disabled={busy || Boolean(active) || waiting === 0}
        onClick={() => updateQueue("triage/next", {})}>Next queue</button>
    </section>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="dashboard-error" role="alert">{error}</p>}
    {active && <section className="dashboard-section">
      <div className="section-heading"><h2>{active.name}</h2><p>HN {active.hn} · VN {active.visitId}</p></div>
      <form key={active.visitId} className="consultation-form" onSubmit={send}>
        <label>Subject / chief complaint
          <textarea name="subject" defaultValue={active.chiefComplaint ?? ""} maxLength={2000} required disabled={busy} />
        </label>
        <VitalFields disabled={busy} />
        <div className="care-filters">
          <label>Send to department
            <select name="departmentId" required defaultValue="" disabled={busy}>
              <option value="" disabled>Select a department</option>
              {departments.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <button type="submit" className="primary-button" disabled={busy}>Send to department</button>
        </div>
      </form>
    </section>}
  </>;
}
