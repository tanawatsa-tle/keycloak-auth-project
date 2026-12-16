import { request } from "./api-client";

export const hospital = {
  savePatient(id, patient) {
    return request(id ? `/api/hospital/patients/${encodeURIComponent(id)}` : "/api/hospital/patients", {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patient),
    });
  },

  saveMedication(id, medication) {
    return request(id ? `/api/hospital/pharmacy/medications/${encodeURIComponent(id)}` : "/api/hospital/pharmacy/medications", {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(medication),
    });
  },

  deleteMedication(id, version) {
    return request(`/api/hospital/pharmacy/medications/${encodeURIComponent(id)}?version=${encodeURIComponent(version)}`, {
      method: "DELETE",
    });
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
};
