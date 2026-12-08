const measurements = [
  ["temperature", "temperature", 999.9, 1],
  ["systolic", "blood_pressure_sys", 2147483647, 0],
  ["diastolic", "blood_pressure_dia", 2147483647, 0],
  ["pulse", "pulse_rate", 2147483647, 0],
  ["respiratoryRate", "respiratory_rate", 2147483647, 0],
  ["spo2", "spo2", 100, 0],
  ["weight", "weight", 999.99, 2],
  ["height", "height", 999.99, 2],
  ["painScore", "pain_score", 10, 0],
];

const columns = measurements.map(([, column]) => column).join(", ");
const resultColumns = [
  ...measurements.map(([field, column]) => `${column} AS "${field}"`),
  'recorded_datetime AS "recordedAt"',
].join(", ");

export function parseVitals(vitals) {
  if (!vitals || typeof vitals !== "object" || Array.isArray(vitals)) return null;
  const values = measurements.map(([field]) => vitals[field] ?? null);
  const valid = values.every((value, index) => {
    const [, , max, decimals] = measurements[index];
    return value === null || (typeof value === "number" && Number.isFinite(value) &&
      value >= 0 && value <= max && Number(value.toFixed(decimals)) === value);
  });
  return valid ? values : null;
}

export async function latestVisitVitals(query, visitId) {
  const [vitals] = await query(`
    SELECT ${resultColumns}
    FROM emr.vital_signs
    WHERE visit_id = $1
    ORDER BY recorded_datetime DESC NULLS LAST, vital_id DESC
    LIMIT 1
  `, [visitId]);
  return vitals ?? null;
}

export async function insertVisitVitals(client, visitId, staffId, values) {
  const placeholders = values.map((_, index) => `$${index + 3}`).join(", ");
  const { rows: [vitals] } = await client.query(`
    INSERT INTO emr.vital_signs (visit_id, recorded_by_staff_id, ${columns})
    VALUES ($1, $2, ${placeholders})
    RETURNING ${resultColumns}
  `, [visitId, staffId, ...values]);
  return vitals;
}
