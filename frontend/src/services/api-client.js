export const BACKEND_URL = "http://localhost:3001";

export async function request(path, options) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    ...options,
    credentials: "include",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || "The request failed.");
  return data;
}
