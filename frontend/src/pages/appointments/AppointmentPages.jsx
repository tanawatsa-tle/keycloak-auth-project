import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { BACKEND_URL, request } from "../../services/api-client";
import "./appointments.css";

const root = "/appointments";
const statusNames = { booked: "จองแล้ว", vitals_waiting: "รอวัดสัญญาณชีพ", in_vitals: "กำลังวัดสัญญาณชีพ", pharmacy: "รอรับยา", waiting: "รอตรวจ", in_progress: "กำลังตรวจ", completed: "เสร็จสิ้น", cancelled: "ยกเลิกแล้ว" };
const coverageNames = { cash: "เงินสด", insurance: "ประกัน", social_security: "ประกันสังคม" };
const bangkok = "Asia/Bangkok";
const dateKey = value => new Intl.DateTimeFormat("sv-SE", { timeZone: bangkok }).format(new Date(value));
const today = () => dateKey(Date.now());
const dateText = value => new Intl.DateTimeFormat("th-TH", { dateStyle: "long", timeZone: bangkok }).format(new Date(value));
const clock = value => new Intl.DateTimeFormat("th-TH", { timeStyle: "short", hourCycle: "h23", timeZone: bangkok }).format(new Date(value));
const timeText = value => dateText(value) + " · " + clock(value) + " น.";
const params = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value));
const send = (path, method, data) => request("/api/appointments" + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

function useData(path) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const load = () => request(path, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setResult({ path, revision, data }); },
      error => { if (!controller.signal.aborted) setResult({ path, revision, error: error.message }); },
    );
    void load();
    return () => controller.abort();
  }, [path, revision]);
  const current = result?.path === path ? result : {};
  const reload = useCallback(() => setRevision(value => value + 1), []);
  return { ...current, loading: Boolean(path) && !current.data && !current.error, reload };
}

const loadPath = path => "/api/appointments" + path;

function Feedback({ result }) {
  if (result.error) return <p className="appt-error" role="alert">{result.error}</p>;
  if (result.loading) return <p role="status">กำลังโหลดข้อมูล…</p>;
  return null;
}

function Shell({ title, action, children, step }) {
  return <section className="appt" lang="th">
    <header className="appt-heading">
      <div>
        {step && <nav className="appt-steps" aria-label="ขั้นตอนจองนัด">
          {["ยืนยันตัวตน", "เลือกบริการ", "เลือกเวลา", "ตรวจสอบ"].map((label, index) =>
            <span key={label} aria-current={step === index + 1 ? "step" : undefined}>{label}</span>)}
        </nav>}
        <h1>{title}</h1>
      </div>
      {action}
    </header>
    {children}
  </section>;
}

function Summary({ booking }) {
  return <dl className="appt-summary">
    {[
      ["ผู้ป่วย", booking.patient], ["HN", booking.hn], ["แผนก", booking.department],
      ["แพทย์", booking.doctor], ["วันและเวลา", timeText(booking.startsAt)],
      ["สิทธิการรักษา", coverageNames[booking.coverage]], ["อาการเบื้องต้น", booking.symptoms],
    ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

function AppointmentList({ rows }) {
  return <ul className="appt-list">{rows.map(row => <li key={row.id}>
    <div><strong>{row.department}</strong><p>{timeText(row.startsAt)} · {row.doctor}</p></div>
    <span className="appt-status">{statusNames[row.status]}</span>
    <Link to={root + "/ticket/" + row.id}>เปิดใบนัด</Link>
  </li>)}</ul>;
}

function AppointmentHistory({ mine }) {
  return <Shell title="ประวัตินัดหมายและใบนัด">
    <section className="appt-panel">
      <Feedback result={mine} />
      {mine.data && (mine.data.appointments.length
        ? <AppointmentList rows={mine.data.appointments} />
        : <p>ยังไม่มีรายการนัดหมาย</p>)}
    </section>
  </Shell>;
}

function PatientHome({ mine }) {
  const visits = useData("/api/hospital/my-health");
  const [now] = useState(Date.now);
  const appointments = mine.data?.appointments ?? [];
  const upcoming = appointments.filter(row =>
    (row.status === "booked" && Date.parse(row.startsAt) > now)
    || ["vitals_waiting", "in_vitals", "waiting", "in_progress", "pharmacy"].includes(row.status)).reverse();
  return <Shell title="นัดหมายของฉัน" action={<Link className="appt-primary" to={root + "/verify"}>จองนัดหมายใหม่</Link>}>
    <section className="appt-panel"><h2>นัดหมายที่กำลังจะมาถึง</h2>
      <Feedback result={mine} />
      {mine.data && (upcoming.length ? <AppointmentList rows={upcoming} /> : <p>ยังไม่มีนัดหมายที่กำลังจะมาถึง</p>)}
    </section>
    <section className="appt-panel"><h2>การรักษาล่าสุด</h2>
      <Feedback result={visits} />
      {visits.data && (visits.data.visits?.length ? <ul className="appt-list">
        {visits.data.visits.slice(0, 3).map(visit => <li key={visit.id}>
          <div><strong>{visit.department || visit.type}</strong><p>{visit.visitTime ? timeText(visit.visitTime) : "—"}</p></div>
          <Link to={"/my-health/visits/" + encodeURIComponent(visit.id)}>ดูรายละเอียด</Link>
        </li>)}
      </ul> : <p>ยังไม่มีประวัติการรักษา</p>)}
      <Link to="/my-health">ประวัติการรักษาทั้งหมด</Link>
    </section>

  </Shell>;
}

function Verify({ onVerified }) {
  const [kind, setKind] = useState("hn");
  const [identifier, setIdentifier] = useState("");
  const [result, setResult] = useState({});
  async function verify(event) {
    event.preventDefault();
    setResult({ loading: true });
    try { onVerified(await send("/verify", "POST", { kind, identifier })); }
    catch (error) { setResult({ error: error.message }); }
  }
  return <Shell title="ยืนยันข้อมูลผู้ป่วย" step={1}>
    <form className="appt-panel appt-form" onSubmit={verify}>
      <p>กรอกข้อมูลที่ตรงกับทะเบียนผู้ป่วยของบัญชีที่เข้าสู่ระบบ</p>
      <label>ประเภทข้อมูล<select value={kind} onChange={event => { setKind(event.target.value); setIdentifier(""); }}>
        <option value="hn">เลขประจำตัวผู้ป่วย (HN)</option>
        <option value="nationalId">เลขบัตรประชาชน</option>
        <option value="phone">เบอร์โทรศัพท์</option>
      </select></label>
      <label>{({ hn: "HN", nationalId: "เลขบัตรประชาชน", phone: "เบอร์โทรศัพท์" })[kind]}
        <input required value={identifier} maxLength={30} inputMode={kind === "hn" ? "text" : "tel"}
          onChange={event => setIdentifier(event.target.value)} autoComplete="off" />
      </label>
      <Feedback result={result} />
      <button className="appt-primary" disabled={result.loading}>ยืนยันและเลือกบริการ</button>
      <a href={BACKEND_URL + "/auth/register"}>ลงทะเบียนผู้ป่วยใหม่</a>
    </form>
  </Shell>;
}

function Service({ draft, change }) {
  const catalog = useData(loadPath("/catalog"));
  const doctors = catalog.data ?? [];
  const departments = [...new Map(doctors.map(row => [row.departmentId, row.department])).entries()];
  const navigate = useNavigate();
  return <Shell title="เลือกบริการและแพทย์" step={2}>
    <form className="appt-panel appt-form" onSubmit={event => { event.preventDefault(); navigate(root + "/time"); }}>
      <Feedback result={catalog} />
      {catalog.data && !doctors.length && <p>ยังไม่มีแพทย์ที่เปิดรับนัดหมาย</p>}
      <label>แผนก / คลินิก<select required value={draft.departmentId ?? ""} onChange={event =>
        change({ departmentId: Number(event.target.value), doctorId: undefined, startsAt: undefined })}>
        <option value="">เลือกแผนก</option>
        {departments.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>แพทย์<select required value={draft.doctorId ?? ""} disabled={!draft.departmentId} onChange={event => {
        const doctor = doctors.find(row => row.doctorId === Number(event.target.value));
        change({ ...doctor, doctorId: doctor?.doctorId, startsAt: undefined });
      }}>
        <option value="">เลือกแพทย์</option>
        {doctors.filter(row => row.departmentId === draft.departmentId).map(row =>
          <option value={row.doctorId} key={row.doctorId}>{row.doctor}</option>)}
      </select></label>
      <label>อาการเบื้องต้น<textarea required maxLength={500} rows={3} value={draft.symptoms ?? ""}
        onChange={event => change({ symptoms: event.target.value })} /></label>
      <div className="appt-actions"><Link to={root + "/verify"}>ย้อนกลับ</Link>
        <button className="appt-primary" disabled={!draft.doctorId || !draft.symptoms?.trim()}>เลือกวันและเวลา</button></div>
    </form>
  </Shell>;
}

function SlotPicker({ doctorId, value, change }) {
  const result = useData(loadPath("/slots?" + params({ doctor: doctorId })));
  const [selectedDay, setSelectedDay] = useState(value ? dateKey(value) : "");
  const [monthOffset, setMonthOffset] = useState(0);
  const days = new Map();
  for (const time of result.data ?? []) {
    const key = dateKey(time);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(time);
  }
  const [year, month, day] = today().split("-").map(Number);
  const boundary = new Date(Date.UTC(year, month - 1, day + 29));
  const lastMonth = (boundary.getUTCFullYear() - year) * 12 + boundary.getUTCMonth() - month + 1;
  const first = new Date(Date.UTC(year, month - 1 + monthOffset, 1));
  const lastDay = new Date(Date.UTC(year, month + monthOffset, 0)).getUTCDate();
  const monthLabel = new Intl.DateTimeFormat("th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(first);
  const times = days.get(selectedDay) ?? [];
  return <div className="appt-picker">
    <Feedback result={result} />
    {result.data?.length === 0 && <p>ไม่มีช่วงเวลาว่างใน 30 วันข้างหน้า</p>}
    <div className="appt-month">
      <button type="button" disabled={!monthOffset} onClick={() => setMonthOffset(monthOffset - 1)} aria-label="เดือนก่อนหน้า">‹</button>
      <strong>{monthLabel}</strong>
      <button type="button" disabled={monthOffset >= lastMonth} onClick={() => setMonthOffset(monthOffset + 1)} aria-label="เดือนถัดไป">›</button>
    </div>
    <div className="appt-calendar">
      {["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."].map(day => <span key={day}>{day}</span>)}
      {Array.from({ length: first.getUTCDay() }, (_, index) => <span key={"gap" + index} />)}
      {Array.from({ length: lastDay }, (_, index) => {
        const date = new Date(Date.UTC(year, month - 1 + monthOffset, index + 1)).toISOString().slice(0, 10);
        return <button type="button" key={date} disabled={!days.has(date)} aria-pressed={date === selectedDay}
          aria-label={dateText(date)} onClick={() => { setSelectedDay(date); change(""); }}>{index + 1}</button>;
      })}
    </div>
    {times.length > 0 && <div className="appt-slot-groups">
      {[["ช่วงเช้า", times.filter(time => clock(time) < "12:00")], ["ช่วงบ่าย", times.filter(time => clock(time) >= "12:00")]]
        .map(([label, group]) => <div key={label}><strong>{label}</strong>
          <div className="appt-slots">{group.length ? group.map(time => <button type="button" key={time}
            aria-pressed={time === value} onClick={() => change(time)}>{clock(time)} น.</button>) : <span>เต็ม</span>}</div>
        </div>)}
    </div>}
  </div>;
}

function Review({ draft, patient, change, reload }) {
  const [result, setResult] = useState({});
  const navigate = useNavigate();
  async function submit(event) {
    event.preventDefault();
    setResult({ loading: true });
    try {
      const row = await send("/mine", "POST", { ...draft, coverage: draft.coverage ?? "cash" });
      reload();
      navigate(root + "/ticket/" + row.id);
    } catch (error) { setResult({ error: error.message }); }
  }
  return <Shell title="ตรวจสอบข้อมูลนัดหมาย" step={4}>
    <form className="appt-panel appt-form" onSubmit={submit}>
      <label>สิทธิการรักษา<select value={draft.coverage ?? "cash"} onChange={event => change({ coverage: event.target.value })}>
        {Object.entries(coverageNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
      <Summary booking={{ ...draft, patient: patient.name, hn: patient.hn, coverage: draft.coverage ?? "cash" }} />
      <Feedback result={result} />
      <div className="appt-actions"><Link to={root + "/time"}>เปลี่ยนเวลานัด</Link>
        <button className="appt-primary" disabled={result.loading}>ยืนยันการจอง</button></div>
    </form>
  </Shell>;
}

// Code 39 uses nine alternating bars/spaces per character, with three wide elements.
const code39 = { "0": 0x034, "1": 0x121, "2": 0x061, "3": 0x160, "4": 0x031, "5": 0x130, "6": 0x070,
  "7": 0x025, "8": 0x124, "9": 0x064, A: 0x109, B: 0x049, C: 0x148, D: 0x019, E: 0x118, F: 0x058, "*": 0x094 };

function Barcode({ ticket }) {
  const bars = [];
  let x = 12;
  for (const char of "*" + ticket + "*") {
    for (let index = 0; index < 9; index += 1) {
      const width = code39[char] & (1 << (8 - index)) ? 3 : 1;
      if (index % 2 === 0) bars.push(<rect key={x} x={x} y="0" width={width} height="48" />);
      x += width;
    }
    x += 1;
  }
  return <div className="appt-barcode">
    <svg viewBox={"0 0 " + (x + 12) + " 48"} role="img" aria-label={"บาร์โค้ดใบนัด " + ticket} shapeRendering="crispEdges">{bars}</svg>
    <code>{ticket}</code>
  </div>;
}

function BookingActions({ row, saved }) {
  const [mode, setMode] = useState("");
  const [startsAt, setTime] = useState("");
  const [result, setResult] = useState({});
  const [now] = useState(Date.now);
  const editable = row.status === "booked" && Date.parse(row.startsAt) > now;

  async function update(action) {
    setResult({ loading: true });
    try {
      await send("/mine/" + row.id, "PUT", { action, startsAt, version: row.version });
      setMode("");
      setTime("");
      setResult({});
      saved();
    } catch (error) { setResult({ error: error.message }); }
  }

  return <div className="appt-booking-actions">
    <div className="appt-actions">
      {editable && !mode && <>
        <button disabled={result.loading} onClick={() => setMode("reschedule")}>เลื่อนนัด</button>
        <button disabled={result.loading} onClick={() => setMode("cancel")}>ยกเลิกนัด</button>
      </>}
    </div>
    {mode === "reschedule" && <SlotPicker doctorId={row.doctorId} value={startsAt} change={setTime} />}
    {mode === "cancel" && <p>ยืนยันยกเลิกนัดวันที่ {timeText(row.startsAt)}?</p>}
    {mode && <div className="appt-actions">
      <button disabled={result.loading} onClick={() => { setMode(""); setResult({}); setTime(""); }}>กลับ</button>
      <button className="appt-primary" disabled={result.loading || (mode === "reschedule" && !startsAt)}
        onClick={() => update(mode)}>{mode === "cancel" ? "ยืนยันยกเลิก" : "บันทึกวันนัดใหม่"}</button>
    </div>}
    <Feedback result={result} />
  </div>;
}

function Ticket({ mine }) {
  const { id } = useParams();
  const row = mine.data?.appointments.find(booking => booking.id === id);
  return <Shell title="ใบนัดดิจิทัล" action={<Link to={root}>กลับไปนัดหมายของฉัน</Link>}>
    <Feedback result={mine} />
    {mine.data && !row && <p role="alert">ไม่พบใบนัดนี้</p>}
    {row && <section className="appt-panel appt-ticket">
      <span className="appt-status">{statusNames[row.status]}</span>
      {row.status === "booked" && <Barcode ticket={row.ticket} />}
      <Summary booking={row} />
      <BookingActions key={row.version} row={row} saved={mine.reload} />
    </section>}
  </Shell>;
}

export function PatientAppointments() {
  const mine = useData(loadPath("/mine"));
  const [patient, setPatient] = useState(null);
  const [draft, setDraft] = useState({ coverage: "cash" });
  const navigate = useNavigate();
  const change = patch => setDraft(current => ({ ...current, ...patch }));
  return <Routes>
    <Route index element={<PatientHome mine={mine} />} />
    <Route path="history" element={<AppointmentHistory mine={mine} />} />
    <Route path="verify" element={<Verify onVerified={linked => {
      setPatient(linked);
      setDraft({ coverage: "cash" });
      navigate(root + "/service");
    }} />} />
    <Route path="service" element={patient ? <Service draft={draft} change={change} /> : <Navigate replace to={root + "/verify"} />} />
    <Route path="time" element={patient && draft.doctorId ? <Shell title="เลือกวันและเวลา" step={3}>
      <section className="appt-panel appt-form">
        <SlotPicker key={draft.doctorId} doctorId={draft.doctorId} value={draft.startsAt} change={startsAt => change({ startsAt })} />
        <div className="appt-actions"><Link to={root + "/service"}>ย้อนกลับ</Link>
          <button className="appt-primary" disabled={!draft.startsAt} onClick={() => navigate(root + "/review")}>ตรวจสอบข้อมูล</button></div>
      </section>
    </Shell> : <Navigate replace to={root + "/service"} />} />
    <Route path="review" element={patient && draft.startsAt
      ? <Review draft={draft} patient={patient} change={change} reload={mine.reload} />
      : <Navigate replace to={root + "/time"} />} />
    <Route path="ticket/:id" element={<Ticket mine={mine} />} />
    <Route path="*" element={<Navigate replace to={root} />} />
  </Routes>;
}

export function AppointmentSignIn({ login }) {
  return <main className="appt appt-signin" lang="th">
    <section className="appt-panel appt-form">
      <h1>เข้าสู่ระบบ</h1>
      <p>เข้าสู่ระบบด้วยบัญชีโรงพยาบาล จากนั้นยืนยันข้อมูลผู้ป่วยด้วย HN เลขบัตรประชาชน หรือเบอร์โทรศัพท์</p>
      <div className="appt-actions">
        <button className="appt-primary" onClick={login}>เข้าสู่ระบบ</button>
        <a href={BACKEND_URL + "/auth/register"}>ลงทะเบียนผู้ป่วยใหม่</a>
      </div>
    </section>
  </main>;
}

function CheckInButton({ row, onSaved }) {
  const [result, setResult] = useState({});
  async function checkIn() {
    setResult({ loading: true });
    try {
      await send("/staff/" + row.id + "/check-in", "POST", {});
      onSaved();
    } catch (error) {
      setResult({ error: error.message });
    }
  }
  return <div className="appt-arrival">
    <button type="button" className="appt-primary" disabled={result.loading} onClick={checkIn}>
      {result.loading ? "กำลังส่งเข้าคิว…" : "ยืนยันผู้ป่วยมาถึง"}
    </button>
    {result.error && <Feedback result={result} />}
  </div>;
}

export function StaffAppointments({ canCheckIn = false }) {
  const [date, setDate] = useState(today);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const result = useData(loadPath("/staff?" + params({ date, search })));
  const { reload } = result;
  useEffect(() => {
    window.addEventListener("opd-refresh", reload);
    window.addEventListener("focus", reload);
    const timer = window.setInterval(reload, 30000);
    return () => {
      window.removeEventListener("opd-refresh", reload);
      window.removeEventListener("focus", reload);
      window.clearInterval(timer);
    };
  }, [reload]);
  return <div className="appt-staff">
    <Shell title="ตารางนัดหมาย">
      <section className="appt-panel">
        <form className="appt-staff-search" onSubmit={event => {
          event.preventDefault();
          setSearch(searchInput.trim());
          result.reload();
        }}>
          <label>วันที่<input type="date" value={date} onChange={event => setDate(event.target.value || today())} /></label>
          <label>ชื่อ / เลข HN<input type="search" value={searchInput} maxLength={200}
            onChange={event => setSearchInput(event.target.value)} /></label>
          <button type="submit" className="appt-primary">ค้นหา</button>
        </form>
      </section>
      <Feedback result={result} />
      {result.data && <section className="appt-panel appt-staff-results">
        <h2>วันที่ {dateText(date)}</h2>
        {result.data.length === 0 ? <p>ไม่พบรายการนัดหมาย</p> :
          <ul className="appt-schedule">
            {result.data.map(row => <li key={row.id}>
              <div>
                <strong>{row.patient}</strong>
                <p>HN {row.hn} · {row.department} · {row.doctor}</p>
              </div>
              <time dateTime={row.startsAt}>{clock(row.startsAt)} น.</time>
              <span className="appt-status">{statusNames[row.status]}</span>
              {canCheckIn && row.checkInOpen && <CheckInButton row={row} onSaved={result.reload} />}
            </li>)}
          </ul>}
      </section>}
    </Shell>
  </div>;
}
