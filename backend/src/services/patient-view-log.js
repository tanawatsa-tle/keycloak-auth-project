import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

let database;

function getDatabase() {
  if (database) return database;
  const path = process.env.PATIENT_VIEW_LOG_PATH ?? fileURLToPath(new URL("../../patient-view-log.sqlite", import.meta.url));
  closeSync(openSync(path, "a", 0o600));
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS patient_views (
      id INTEGER PRIMARY KEY,
      time INTEGER NOT NULL,
      doctor_id TEXT NOT NULL,
      doctor_login TEXT,
      patient_id TEXT NOT NULL,
      patient_account_id TEXT
    );
    CREATE INDEX IF NOT EXISTS patient_views_time ON patient_views (time DESC, id DESC);
  `);
  database = db;
  return database;
}

export function recordPatientView(staff, patient) {
  getDatabase().prepare(`
    INSERT INTO patient_views (time, doctor_id, doctor_login, patient_id, patient_account_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(Date.now(), staff.id, staff.username ?? null, patient.id, patient.accountId ?? null);
}

export function recentPatientViews(limit, first = 0) {
  return getDatabase().prepare(`
    SELECT time, 'VIEW_PATIENT_DETAILS' AS type, COALESCE(doctor_login, doctor_id) AS account,
           COALESCE(patient_account_id, patient_id) AS target
    FROM patient_views ORDER BY time DESC, id DESC LIMIT ? OFFSET ?
  `).all(limit, first);
}
