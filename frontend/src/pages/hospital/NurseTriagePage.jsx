import { useEffect, useState } from "react";
import useHospitalData from "../../hooks/useHospitalData";
import { hospital } from "../../services/hospital";
import { VitalFields } from "../../components/ConsultationVitals";
import { readVitalFields } from "../../components/vital-fields";

export default function NurseTriagePage() {
  const result = useHospitalData("triage");
  return <>
    <div className="page-heading">
      <h1>{result.data?.stage === "vitals" ? "Department nurse queue" : "Nurse triage"}</h1>
      {result.data?.department && <p>{result.data.department}</p>}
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
  const { active, waiting, departments, stage } = queue;
  const screening = stage === "screening";

  useEffect(() => {
    if (busy) return;
    let request;
    function refresh() {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      hospital.getHospitalData("triage", signal).then(data => {
        if (!signal.aborted) setQueue(data);
      }).catch(error => {
        if (!signal.aborted) setError(error.message);
      });
    }
    window.addEventListener("opd-refresh", refresh);
    return () => {
      request?.abort();
      window.removeEventListener("opd-refresh", refresh);
    };
  }, [busy]);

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
    const path = `triage/${encodeURIComponent(active.visitId)}`;
    if (screening) {
      return updateQueue(`${path}/send`, { departmentId: Number(input.get("departmentId")), subject: input.get("subject") },
        "Patient sent to the department nurse queue.");
    }
    return updateQueue(`${path}/vitals`, { vitals: readVitalFields(input) }, "Vital signs saved. Patient sent to the doctor queue.");
  }

  return <>
    <section className="dashboard-section section-heading">
      <p>{waiting} waiting for {screening ? "OPD triage" : "vital signs"}</p>
      <button type="button" disabled={busy} onClick={() => updateQueue()}>Refresh queue</button>
      <button type="button" className="primary-button next-queue-button" disabled={busy || Boolean(active) || waiting === 0}
        onClick={() => updateQueue("triage/next", {})}>Next queue</button>
    </section>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="dashboard-error" role="alert">{error}</p>}
    {active && <section className="dashboard-section">
      <div className="section-heading"><h2>{active.name}</h2><p>HN {active.hn} · VN {active.visitId}</p></div>
      <form key={active.visitId} className="consultation-form" onSubmit={send}>
        {screening ? <div className="clinical-fields screening-fields">
          <label>
            <span>Subject / chief complaint</span>
            <textarea name="subject" rows={4} defaultValue={active.chiefComplaint ?? ""} maxLength={2000} required disabled={busy} />
          </label>
          <label>
            <span>Department</span>
            <select name="departmentId" required defaultValue="" disabled={busy}>
              <option value="" disabled>Select a department</option>
              {departments.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <button type="submit" className="primary-button" disabled={busy}>Send to department nurse</button>
        </div> : <>
          {active.chiefComplaint && <dl className="treatment-note">
            <dt>Subject / chief complaint</dt><dd>{active.chiefComplaint}</dd>
          </dl>}
          <VitalFields disabled={busy} />
          <button type="submit" className="primary-button" disabled={busy}>Save vitals and send to doctor</button>
        </>}
      </form>
    </section>}
  </>;
}
