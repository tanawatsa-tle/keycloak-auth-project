import { vitalFields } from "./vital-fields";

export function VitalFields({ disabled, initialValues }) {
  return <fieldset className="dashboard-section" disabled={disabled}>
    <legend>{initialValues ? "Edit vital signs" : "Patient vital signs"}</legend>
    <div className="clinical-fields">
      {vitalFields.map(({ name, label, step = 1, max = 2147483647 }) => <label key={name}>
        {label}
        <input name={name} type="number" inputMode={step === 1 ? "numeric" : "decimal"}
          min={0} max={max} step={step} defaultValue={initialValues?.[name] ?? ""} />
      </label>)}
    </div>
  </fieldset>;
}

export function SavedVitals({ vitals, onEdit, editing, disabled }) {
  return <section className="dashboard-section">
    <div className="section-heading">
      <h2>Latest recorded vital signs</h2>
      {onEdit && <button type="button" disabled={disabled} onClick={onEdit}>{editing ? "Cancel edit" : "Edit"}</button>}
    </div>
    {vitals.recordedAt && <time dateTime={vitals.recordedAt}>{new Date(vitals.recordedAt).toLocaleString()}</time>}
    <dl className="clinical-fields saved-note">
      {vitalFields.filter(({ name }) => vitals[name] != null).map(({ name, label }) => <div key={name}>
        <dt>{label}</dt>
        <dd>{vitals[name]}</dd>
      </div>)}
    </dl>
  </section>;
}
