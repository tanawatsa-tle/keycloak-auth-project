import { noteFields } from "./consultation-note-fields";

export function NoteFields({ disabled }) {
  return <fieldset className="dashboard-section" disabled={disabled}>
    <legend>Consultation note (SOAP)</legend>
    <div className="clinical-fields">
      {noteFields.map(([name, label, hint]) => <label key={name}>
        {label}
        <span className="note-hint" id={`note-hint-${name}`}>{hint}</span>
        <textarea name={name} maxLength={5000} rows={5} aria-describedby={`note-hint-${name}`} />
      </label>)}
    </div>
  </fieldset>;
}

export function SavedNote({ note }) {
  return <section className="dashboard-section">
    <h2>Your latest saved note</h2>
    {note.recordedAt && <time dateTime={note.recordedAt}>{new Date(note.recordedAt).toLocaleString()}</time>}
    <dl className="clinical-fields saved-note">
      {noteFields.filter(([name]) => note[name]).map(([name, label]) => <div key={name}>
        <dt>{label}</dt>
        <dd>{note[name]}</dd>
      </div>)}
    </dl>
  </section>;
}
