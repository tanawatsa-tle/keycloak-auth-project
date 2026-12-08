export const vitalFields = [
  { name: "temperature", label: "Temperature (°C)", step: 0.1, max: 999.9 },
  { name: "systolic", label: "Systolic blood pressure (mmHg)" },
  { name: "diastolic", label: "Diastolic blood pressure (mmHg)" },
  { name: "pulse", label: "Pulse (bpm)" },
  { name: "respiratoryRate", label: "Respiratory rate (breaths/min)" },
  { name: "spo2", label: "SpO₂ (%)", max: 100 },
  { name: "weight", label: "Weight (kg)", step: 0.01, max: 999.99 },
  { name: "height", label: "Height (cm)", step: 0.01, max: 999.99 },
  { name: "painScore", label: "Pain score (0–10)", max: 10 },
];

export function readVitalFields(formData) {
  return Object.fromEntries(vitalFields.flatMap(({ name }) => {
    const value = formData.get(name);
    return value ? [[name, Number(value)]] : [];
  }));
}
