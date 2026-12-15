export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || (import.meta.env.DEV ? "http://localhost:3001" : window.location.origin);

let refreshing;
function refreshSession() {
  refreshing ??= fetch(`${BACKEND_URL}/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).then((response) => response.ok, () => false).finally(() => { refreshing = undefined; });
  return refreshing;
}

export async function sessionFetch(path, options) {
  const send = () => fetch(`${BACKEND_URL}${path}`, { ...options, credentials: "include" });
  const response = await send();
  if (response.status === 401 && path.startsWith("/api/") && await refreshSession()) {
    return send();
  }
  return response;
}

export async function request(path, options) {
  const response = await sessionFetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "The request failed.");
  return data;
}
