
const BACKEND_URL = "http://localhost:3001";

async function request(path, options) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    ...options,
    credentials: "include",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "The request failed.");
  return data;
}

const keycloak = {
  // Redirect user to Keycloak login through backend
  login() {
    window.location.href = `${BACKEND_URL}/auth/login`;
  },

  // Redirect user to backend logout
  logout() {
    window.location.href = `${BACKEND_URL}/auth/logout`;
  },

  refreshSession() {
    return request("/auth/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  },

  // Get currently logged-in user
  async getUser() {
    const response = await fetch(`${BACKEND_URL}/api/me`, {
      method: "GET",
      credentials: "include",
    });

    if (response.status === 401) {
      return null;
    }

    if (!response.ok) {
      throw new Error("Failed to get user information");
    }

    const data = await response.json();

    return data.user ?? data;
  },

  async saveProfile(profile) {
    const response = await fetch(`${BACKEND_URL}/api/me/profile`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile),
    });

    if (response.status === 401) {
      this.login();
      throw new Error("Your session expired. Please sign in again.");
    }

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.message || "Could not save your profile.");
    }
    return data.user;
  },

  getAccessToken() {
    return request("/api/me/access-token", { cache: "no-store" });
  },

  getCare() {
    return request("/api/care");
  },

  getHospitalAccess() {
    return request("/api/hospital/access");
  },

  getHospitalData(path, signal, body) {
    return request(`/api/hospital/${path}`, body === undefined ? { signal } : {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
  },

  viewPatient(id) {
    return request(`/api/care/patients/${encodeURIComponent(id)}/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  },

  getSummary() {
    return request("/api/admin/summary");
  },

  getAudit({ first, filter, search }) {
    const query = new URLSearchParams({ first, filter, search });
    return request(`/api/admin/audit?${query}`);
  },

  listUsers(first) {
    return request(`/api/admin/users?first=${first}`);
  },

  createUser(user) {
    return request("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(user),
    });
  },

  assignRole(id, role) {
    return request(`/api/admin/users/${encodeURIComponent(id)}/roles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role }),
    });
  },

  deleteUser(id) {
    return request(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  setUserStatus(id, enabled) {
    return request(`/api/admin/users/${encodeURIComponent(id)}/status`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
  },

  resetPassword(id, password) {
    return request(`/api/admin/users/${encodeURIComponent(id)}/password`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
  },

  // Check whether user is logged in
  async isAuthenticated() {
    const user = await this.getUser();
    return user !== null;
  },
};

export default keycloak;
