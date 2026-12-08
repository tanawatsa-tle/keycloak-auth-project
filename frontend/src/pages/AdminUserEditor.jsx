import { useEffect, useRef, useState } from "react";
import keycloak from "../services/keycloak";

const portalRoles = ["patient", "doctor", "nurse", "admin"];

export default function AdminUserEditor({ user, departments, onClose, onUpdated }) {
  const dialog = useRef(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const availableRoles = portalRoles.filter((role) => !user.roles.includes(role));

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event, action, success) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const changes = await action(fields);
      if (changes === false) return;
      if (changes) onUpdated(changes);
      form.reset();
      setNotice(success);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function assignRole({ role }) {
    if (role === "admin" && !window.confirm(`Grant admin access to ${user.username}?`)) return false;
    await keycloak.assignRole(user.id, role);
    return { roles: [...user.roles, role] };
  }

  return <dialog ref={dialog} className="admin-user-editor" aria-labelledby="edit-user-heading" onCancel={(event) => {
    event.preventDefault();
    if (!saving) onClose();
  }}>
    <div className="section-heading">
      <h2 id="edit-user-heading">Edit {user.username}</h2>
      <button type="button" onClick={onClose} disabled={saving}>Close</button>
    </div>
    {error && <p className="dashboard-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <form className="profile-form" onSubmit={(event) => submit(event,
      (fields) => keycloak.updateUserProfile(user.id, fields), "Profile saved.")}>
      <fieldset disabled={saving} key={JSON.stringify([user.username, user.firstName, user.lastName, user.email])}>
        <legend>Account profile</legend>
        <label>Username<input name="username" defaultValue={user.username} maxLength={255} required /></label>
        <label>First name<input name="firstName" defaultValue={user.firstName ?? ""} maxLength={100} /></label>
        <label>Last name<input name="lastName" defaultValue={user.lastName ?? ""} maxLength={100} /></label>
        <label>Email<input name="email" type="email" defaultValue={user.email ?? ""} maxLength={254} /></label>
        <button className="primary-button" type="submit">Save profile</button>
      </fieldset>
    </form>
    <form className="profile-form" onSubmit={(event) => submit(event, assignRole, "Role assigned.")}>
      <fieldset disabled={saving || !availableRoles.length}>
        <legend>Roles</legend>
        <p>{user.roles.join(", ") || "No portal roles assigned"}</p>
        {availableRoles.length > 0 && <>
          <label>Role to assign
            <select name="role" defaultValue="" required>
              <option value="" disabled>Select a role</option>
              {availableRoles.map((role) => <option key={role}>{role}</option>)}
            </select>
          </label>
          <button type="submit">Assign role</button>
        </>}
      </fieldset>
    </form>
    {user.staff && <form className="profile-form" onSubmit={(event) => submit(event,
      ({ departmentId }) => keycloak.setUserDepartment(user.id, Number(departmentId)), "Department saved.")}>
      <fieldset key={user.departmentId} disabled={saving || !departments.length}>
        <legend>Staff department</legend>
        <label>Department
          <select name="departmentId" defaultValue={user.departmentId ?? ""} required>
            <option value="" disabled>Select a department</option>
            {departments.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <button type="submit">Save department</button>
      </fieldset>
    </form>}
    <form className="profile-form" onSubmit={(event) => submit(event, async ({ password }) => {
      await keycloak.resetPassword(user.id, password);
    }, "Temporary password updated.")}>
      <fieldset disabled={saving}>
        <legend>Reset password</legend>
        <label>Temporary password
          <input name="password" type="password" autoComplete="new-password" maxLength={256} required />
        </label>
        <button type="submit">Reset password</button>
      </fieldset>
    </form>
  </dialog>;
}
