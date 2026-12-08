import { request } from "./api-client";

export const hospital = {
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
};
