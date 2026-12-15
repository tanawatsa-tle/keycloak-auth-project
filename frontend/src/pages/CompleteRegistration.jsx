import { useEffect, useState } from "react";
import { request } from "../services/api-client";
import keycloak from "../services/keycloak";

export default function CompleteRegistration() {
  const [today] = useState(() => new Date(Date.now()+7*3600000).toISOString().slice(0,10));
  const [account, setAccount] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request("/auth/registration", { signal: controller.signal })
      .then(setAccount).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, []);

  async function finish(event) {
    event.preventDefault();
    const body = JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)));
    setSaving(true);
    setError("");
    try {
      await request("/auth/registration", { method: "POST", headers: { "Content-Type": "application/json" }, body });
      keycloak.logout();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return <main className="registration-wrap">
    <section className="dashboard-section">
      <div className="brand"><span aria-hidden="true">+</span> Everwell</div>
      <p className="profile-caption">Step 2 of 2 · Personal details</p>
      <h1>Complete registration</h1>
      {error && <p className="dashboard-error" role="alert">{error}</p>}
      {account ? <>
        <p>Finish setting up {account.username}. Both fields are required. These details do not link a medical record.</p>
        <form className="profile-form" onSubmit={finish}>
          <label>Thai mobile number
            <input type="tel" name="phone" autoComplete="tel" maxLength={20} placeholder="08X XXX XXXX" required />
          </label>
          <label>Date of birth
            <input type="date" name="dob" autoComplete="bday" min="1900-01-01"
              max={today} required />
          </label>
          <p>After registration, sign in again to access your profile.</p>
          <div className="profile-actions">
            <button className="primary-button" disabled={saving}>{saving ? "Saving…" : "Complete registration"}</button>
            <button type="button" onClick={keycloak.logout} disabled={saving}>Sign out</button>
          </div>
        </form>
      </> : error ? <button onClick={keycloak.login}>Sign in</button> : <p role="status">Loading account…</p>}
    </section>
  </main>;
}
