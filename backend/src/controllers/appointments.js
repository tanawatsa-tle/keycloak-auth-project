import { randomBytes, randomUUID } from "node:crypto";
import { defineController } from "../http/controller.js";
import { checkedPrivacy } from "../services/patient-privacy.js";

import { recordOpdEvent } from "../opd-events.js";
import { opdDivisionId, opdTriageDepartmentId } from "../constants/hospital-access.js";

export const appointmentStaff = ["ADMIN", "REGISTRAR", "RECEPTIONIST", "NURSE", "DOCTOR"];

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const integer = value => /^\d{1,9}$/.test(String(value)) && Number(value) > 0;
const validDate = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900") return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
};
const coverageOptions = ["cash", "insurance", "social_security"];
export function canCheckInAppointment(staff) {
  return staff?.staff_type === "NURSE" && staff.division_id === opdDivisionId
    && Boolean(staff.dept_id) && staff.dept_id !== opdTriageDepartmentId;
}

const slots = `
  SELECT (day::date + slot::time) AT TIME ZONE 'Asia/Bangkok' AS "startsAt"
  FROM generate_series(
    (now() AT TIME ZONE 'Asia/Bangkok')::date::timestamp,
    (now() AT TIME ZONE 'Asia/Bangkok')::date + interval '29 days', interval '1 day'
  ) AS dates(day)
  CROSS JOIN unnest(ARRAY['09:00','09:30','10:00','10:30','13:00','13:30','14:00','14:30']) AS times(slot)
  WHERE extract(isodow FROM day) <= 5
`;

const bookingDetails = `
  SELECT a.id, a.ticket, a.starts_at AS "startsAt", a.coverage, a.symptoms, a.version,
         CASE v.status WHEN 'VITALS_WAITING' THEN 'vitals_waiting'
                       WHEN 'IN_VITALS' THEN 'in_vitals'
                       WHEN 'WAITING' THEN 'waiting'
                       WHEN 'IN_CONSULTATION' THEN 'in_progress'
                       WHEN 'PHARMACY' THEN 'pharmacy'
                       WHEN 'COMPLETED' THEN 'completed'
                       WHEN 'CANCELLED' THEN 'cancelled'
                       ELSE a.status END AS status,
         (a.visit_id IS NULL AND a.status IN ('booked', 'waiting')
           AND (a.starts_at AT TIME ZONE 'Asia/Bangkok')::date = (now() AT TIME ZONE 'Asia/Bangkok')::date) AS "checkInOpen",
         a.dept_id AS "departmentId", a.doctor_id AS "doctorId", d.dept_name AS department,
         concat_ws(' ', s.first_name_th, s.last_name_th) AS doctor,
         concat_ws(' ', p.first_name_th, p.last_name_th) AS patient, p.patient_id AS hn
  FROM emr.appointments a JOIN hr.departments d USING (dept_id)
  JOIN hr.staff s ON s.staff_id = a.doctor_id JOIN emr.patients p USING (patient_id)
  LEFT JOIN emr.visits v ON v.visit_id = a.visit_id
`;

export function appointmentsController({ query, patientFor, staffFor, accountTransaction }, requireAuth) {
  const routes = defineController("Appointments", {
    prefix: "/api/appointments", security: "session",
    middleware: [requireAuth, (req, res, next) => {
      res.set("Cache-Control", "no-store");
      if (req.method !== "GET" && !req.is("application/json")) return res.sendStatus(415);
      next();
    }],
  });

  async function patient(req) {
    const user = req.session.user;
    const linked = user.realmRoles?.includes("patient") && await patientFor(user);
    if (!linked) fail(403, "กรุณาเชื่อมบัญชีกับทะเบียนผู้ป่วยก่อน");
    return linked;
  }

  async function staffScope(req) {
    const user = req.session.user;
    if (user.isAdmin) return null;
    const staff = await staffFor(user);
    if (!appointmentStaff.includes(staff?.staff_type)) fail(403, "บัญชีนี้ไม่มีสิทธิ์จัดการนัดหมาย");
    if (["ADMIN", "RECEPTIONIST", "REGISTRAR"].includes(staff.staff_type)) return null;
    if (!staff.dept_id) fail(403, "บัญชีนี้ยังไม่ได้สังกัดแผนก");
    return staff.dept_id;
  }

  routes.post("/verify", async (req, res) => {
    const linked = await patient(req);
    const { kind, identifier } = req.body ?? {};
    const value = typeof identifier === "string" ? identifier.trim() : "";
    const digits = value.replace(/[ -]/g, "");
    let matches = kind === "hn" && linked.hn.toUpperCase() === value.toUpperCase();
    if ((kind === "nationalId" && /^\d{13}$/.test(digits)) || (kind === "phone" && /^\+?\d{8,15}$/.test(digits))) {
      const [record] = await query(
        "SELECT national_id, national_id_hmac, phone_number, phone_cipher FROM emr.patients WHERE patient_id = $1",
        [linked.hn],
      );
      if (kind === "nationalId") {
        matches = record?.national_id_hmac
          ? (await checkedPrivacy(query)).index(digits) === record.national_id_hmac
          : record?.national_id === digits;
      } else {
        const phone = record?.phone_cipher
          ? (await checkedPrivacy(query)).open(linked.hn, "phone", record.phone_cipher)
          : record?.phone_number;
        matches = phone?.replace(/[ -]/g, "") === digits;
      }
    }
    if (!matches) fail(400, "ข้อมูลไม่ตรงกับทะเบียนผู้ป่วยของบัญชีนี้");
    req.session.appointmentPatient = linked.hn;
    res.json(linked);
  });

  routes.get("/mine", async (req, res) => {
    const linked = await patient(req);
    const appointments = await query(`${bookingDetails} WHERE a.patient_id = $1
      ORDER BY a.starts_at DESC`, [linked.hn]);
    res.json({ patient: linked, verified: req.session.appointmentPatient === linked.hn, appointments });
  });

  routes.get("/catalog", async (req, res) => {
    const scope = req.query.staff === "1" ? await staffScope(req) : (await patient(req), null);
    res.json(await query(`
      SELECT d.dept_id AS "departmentId", d.dept_name AS department, s.staff_id AS "doctorId",
             concat_ws(' ', s.first_name_th, s.last_name_th) AS doctor
      FROM hr.staff s JOIN hr.departments d USING (dept_id)
      WHERE s.staff_type = 'DOCTOR' AND s.is_active IS TRUE AND ($1::int IS NULL OR d.dept_id = $1)
        AND d.parent_id = ${opdDivisionId} AND d.dept_id <> ${opdTriageDepartmentId}
      ORDER BY department, doctor, s.staff_id
    `, [scope]));
  });

  routes.get("/slots", async (req, res) => {
    const staff = req.query.staff === "1";
    const scope = staff ? await staffScope(req) : null;
    const linked = staff ? null : await patient(req);
    if (!integer(req.query.doctor)) fail(400, "กรุณาเลือกแพทย์");
    if (!staff && req.query.ticket) fail(400, "พารามิเตอร์ไม่ถูกต้อง");
    const ticket = req.query.ticket;
    if (ticket && (typeof ticket !== "string" || !/^[A-F0-9]{16}$/.test(ticket))) fail(400, "รหัสใบนัดไม่ถูกต้อง");
    const rows = await query(`
      SELECT available."startsAt"
      FROM (${slots}) available JOIN hr.staff s ON s.staff_id = $1 JOIN hr.departments d USING (dept_id)
      WHERE s.staff_type = 'DOCTOR' AND s.is_active IS TRUE
        AND d.parent_id = ${opdDivisionId} AND d.dept_id <> ${opdTriageDepartmentId}
        AND ($2::int IS NULL OR s.dept_id = $2) AND available."startsAt" > now()
        AND NOT EXISTS (
          SELECT 1 FROM emr.appointments a WHERE a.starts_at = available."startsAt"
            AND a.status <> 'cancelled' AND (a.doctor_id = s.staff_id OR a.patient_id = coalesce($3,
              (SELECT patient_id FROM emr.appointments WHERE ticket = $4 AND ($2::int IS NULL OR dept_id = $2))))
        )
      ORDER BY available."startsAt"
    `, [req.query.doctor, scope, linked?.hn ?? null, ticket ?? null]);
    res.json(rows.map(row => row.startsAt));
  });

  routes.get("/staff", async (req, res) => {
    const scope = await staffScope(req);
    const { date, search = "" } = req.query;
    if (!validDate(date) || typeof search !== "string" || search.length > 200) fail(400, "ตัวกรองไม่ถูกต้อง");
    res.json(await query(`${bookingDetails}
      WHERE ($2::int IS NULL OR a.dept_id = $2)
        AND ($3 = '' OR upper(a.patient_id) = upper($3)
          OR strpos(lower(concat_ws(' ', p.first_name_th, p.middle_name_th, p.last_name_th)), lower($3)) > 0)
        AND a.starts_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Bangkok')
        AND a.starts_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')
      ORDER BY a.starts_at, department, doctor, a.id
    `, [date, scope, search.trim()]));
  });

  async function write(work) {
    try {
      return await accountTransaction(async client => work(async (sql, params) => (await client.query(sql, params)).rows));
    } catch (error) {
      if (error.code === "23505" && ["appointment_doctor_slot", "appointment_patient_slot"].includes(error.constraint)) {
        fail(409, "ช่วงเวลานี้ถูกจองแล้ว กรุณาเลือกเวลาใหม่");
      }
      throw error;
    }
  }

  async function bookSlot(run, doctor, startsAt, department) {
    if (!integer(doctor) || !integer(department) || typeof startsAt !== "string"
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(startsAt)
      || !validDate(startsAt.slice(0, 10)) || !Number.isFinite(Date.parse(startsAt))) fail(400, "วันเวลาหรือแพทย์ไม่ถูกต้อง");
    const [slot] = await run(`
      SELECT s.dept_id FROM hr.staff s JOIN hr.departments d USING (dept_id)
      JOIN (${slots}) available ON available."startsAt" = $2
      WHERE s.staff_id = $1 AND s.dept_id = $3 AND s.is_active IS TRUE
        AND d.parent_id = ${opdDivisionId} AND d.dept_id <> ${opdTriageDepartmentId}
        AND s.staff_type = 'DOCTOR' AND available."startsAt" > now()
      FOR SHARE OF s
    `, [doctor, startsAt, department]);
    if (!slot) fail(409, "ช่วงเวลานี้ไม่เปิดรับนัด");
    return slot.dept_id;
  }

  async function event(run, id, type) {
    await run("INSERT INTO emr.appointment_event_outbox(event_id, appointment_id, event_type) VALUES ($1, $2, $3)",
      [randomUUID(), id, type]);
  }

  routes.post("/mine", async (req, res) => {
    const linked = await patient(req);
    if (req.session.appointmentPatient !== linked.hn) fail(403, "กรุณายืนยันข้อมูลผู้ป่วยก่อนจอง");
    const { doctorId, departmentId, startsAt, symptoms, coverage } = req.body ?? {};
    if (typeof symptoms !== "string" || !symptoms.trim() || symptoms.length > 500
      || !coverageOptions.includes(coverage)) fail(400, "กรุณากรอกอาการและเลือกสิทธิการรักษา");
    const id = randomUUID();
    const booking = await write(async run => {
      await bookSlot(run, doctorId, startsAt, departmentId);
      await run(`
        INSERT INTO emr.appointments(id, ticket, patient_id, dept_id, doctor_id, starts_at, symptoms, coverage)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [id, randomBytes(8).toString("hex").toUpperCase(), linked.hn, departmentId, doctorId, startsAt, symptoms.trim(), coverage]);
      await event(run, id, "created");
      const [row] = await run(`${bookingDetails} WHERE a.id = $1`, [id]);
      return row;
    });
    res.status(201).json(booking);
  });

  async function update(req, res, staff) {
    const scope = staff ? await staffScope(req) : null;
    const linked = staff ? null : await patient(req);
    const { id } = req.params;
    const { action, version, startsAt } = req.body ?? {};
    if (!uuid.test(id) || !integer(version)) fail(400, "ข้อมูลนัดหมายไม่ถูกต้อง");
    const booking = await write(async run => {
      const [current] = await run(`
        SELECT *, starts_at > now() AS future
        FROM emr.appointments WHERE id = $1 AND ($2::text IS NULL OR patient_id = $2)
          AND ($3::int IS NULL OR dept_id = $3) FOR UPDATE
      `, [id, linked?.hn ?? null, scope]);
      if (!current) fail(404, "ไม่พบใบนัด");
      if (current.version !== Number(version)) fail(409, "รายการนี้ถูกอัปเดตแล้ว กรุณาโหลดข้อมูลใหม่");
      if (current.visit_id) fail(409, "ผู้ป่วยเข้าคิวรับบริการแล้ว");
      let status = current.status;
      let time = current.starts_at;
      if (action === "reschedule" && status === "booked" && (staff || current.future)) {
        await bookSlot(run, current.doctor_id, startsAt, current.dept_id);
        time = startsAt;
      } else if (action === "cancel" && status === "booked" && (staff || current.future)) {
        status = "cancelled";
      } else {
        fail(409, "ไม่สามารถดำเนินการกับนัดนี้ได้ในสถานะปัจจุบัน");
      }
      await run("UPDATE emr.appointments SET starts_at = $2, status = $3, version = version + 1 WHERE id = $1", [id, time, status]);
      await event(run, id, status === "cancelled" ? "cancelled" : "updated");
      const [row] = await run(`${bookingDetails} WHERE a.id = $1`, [id]);
      return row;
    });
    res.json(booking);
  }

  routes.post("/staff/:id/check-in", async (req, res) => {
    const nurse = await staffFor(req.session.user);
    if (!canCheckInAppointment(nurse)) fail(403, "ให้พยาบาลประจำแผนกเป็นผู้ยืนยันการมาถึง");
    const { id } = req.params;
    if (!uuid.test(id)) fail(400, "ข้อมูลนัดหมายไม่ถูกต้อง");
    const result = await accountTransaction(async client => {
      const { rows: [booking] } = await client.query(`
        SELECT a.*, (a.starts_at AT TIME ZONE 'Asia/Bangkok')::date
          = (now() AT TIME ZONE 'Asia/Bangkok')::date AS today
        FROM emr.appointments a WHERE a.id = $1 AND a.dept_id = $2 FOR UPDATE
      `, [id, nurse.dept_id]);
      if (!booking) fail(404, "ไม่พบใบนัดในแผนกของคุณ");
      if (booking.visit_id) return { visitId: booking.visit_id };
      if (!booking.today || !["booked", "waiting"].includes(booking.status)) fail(409, "ยืนยันได้เฉพาะนัดวันนี้ที่ยังรอผู้ป่วยมาถึง");
      const { rowCount: doctorAvailable } = await client.query(`
        SELECT 1 FROM hr.staff WHERE staff_id = $1 AND dept_id = $2 AND staff_type = 'DOCTOR'
          AND is_active IS TRUE FOR SHARE
      `, [booking.doctor_id, booking.dept_id]);
      if (!doctorAvailable) fail(409, "แพทย์เจ้าของนัดไม่พร้อมรับคิวในแผนกนี้");
      const { rowCount: patientActive } = await client.query(
        "SELECT 1 FROM emr.patients WHERE patient_id = $1 AND is_active IS TRUE FOR UPDATE", [booking.patient_id],
      );
      if (!patientActive) fail(409, "บัญชีผู้ป่วยรายนี้ไม่ได้เปิดใช้งาน");
      const { rowCount: alreadyQueued } = await client.query(`
        SELECT 1 FROM emr.visits WHERE patient_id = $1 AND visit_type = 'OPD'
          AND status IN ('TRIAGE_WAITING', 'IN_TRIAGE', 'VITALS_WAITING', 'IN_VITALS', 'WAITING', 'IN_CONSULTATION', 'PHARMACY')
        LIMIT 1
      `, [booking.patient_id]);
      if (alreadyQueued) fail(409, "ผู้ป่วยมีคิว OPD ที่ยังไม่เสร็จ กรุณาตรวจสอบคิวเดิม");
      const visitId = "V" + randomUUID().replaceAll("-", "").slice(0, 19).toUpperCase();
      await client.query(`
        INSERT INTO emr.visits (visit_id, patient_id, visit_type, dept_id, status, chief_complaint, opd_queue_entered_at)
        VALUES ($1, $2, 'OPD', $3, 'VITALS_WAITING', $4, now())
      `, [visitId, booking.patient_id, booking.dept_id, booking.symptoms]);
      await client.query("UPDATE emr.appointments SET visit_id = $2, status = 'waiting', version = version + 1 WHERE id = $1",
        [id, visitId]);
      await recordOpdEvent(client, booking.dept_id, "opd.triage.completed");
      await event(async (sql, args) => (await client.query(sql, args)).rows, id, "updated");
      return { visitId };
    });
    res.json(result);
  });

  routes.put("/mine/:id", (req, res) => update(req, res, false));
  routes.put("/staff/:id", (req, res) => update(req, res, true));
  return routes;
}
