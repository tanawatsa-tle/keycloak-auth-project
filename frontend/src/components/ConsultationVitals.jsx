import { vitalFields } from "./vital-fields";

export function VitalFields({ disabled }) {
  return <fieldset className="dashboard-section" disabled={disabled}>
    <legend>Patient vital signs</legend>
    <div className="clinical-fields">
      {vitalFields.map(({ name, label, step = 1, max = 2147483647 }) => <label key={name}>
        {label}
        <input name={name} type="number" inputMode={step === 1 ? "numeric" : "decimal"} min={0} max={max} step={step} />
      </label>)}
    </div>
  </fieldset>;
}

export function SavedVitals({ vitals }) {
  return <section className="dashboard-section">
    <h2>Latest recorded vital signs</h2>
    {vitals.recordedAt && <time dateTime={vitals.recordedAt}>{new Date(vitals.recordedAt).toLocaleString()}</time>}
    <dl className="clinical-fields saved-note">
      {vitalFields.filter(({ name }) => vitals[name] != null).map(({ name, label }) => <div key={name}>
        <dt>{label}</dt>
        <dd>{vitals[name]}</dd>
      </div>)}
    </dl>
  </section>;
}
