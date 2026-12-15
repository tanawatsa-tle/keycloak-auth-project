import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { accessController } from "./src/controllers/hospital/access.js";
import { createHandler, staffChannel } from "./src/opd-events.js";

test("OPD stream filters by department and role, suppresses duplicates and closes cleanly", async t => {
  const { controller } = accessController({ staffFor: async user => user }, (_, __, next) => next());
  const route = new controller().get_opd_events;
  const streams = [];
  t.after(() => streams.forEach(res => res.emit("close")));
  async function open(staff_type, dept_id) {
    const res = Object.assign(new EventEmitter(), {
      frames: [], set() {}, write(frame) { this.frames.push(frame); },
      status(code) { this.code = code; return this; }, json() {},
    });
    streams.push(res);
    await route({ session: { user: { staff_type, dept_id, division_id: 2 }, accessTokenExpiresAt: Date.now()+60000 } }, res);
    res.frames.length = 0;
    return res;
  }
  assert.equal((await open("PHARMACIST", 102)).code, 403);
  assert.equal(staffChannel({ staff_type: "NURSE", dept_id: 102, division_id: 3 }), null);
  const doctor = await open("DOCTOR", 102);
  const other = await open("DOCTOR", 103);
  const nurse = await open("NURSE", 102);
  const screening = await open("NURSE", 101);
  const handlers = ["queue", "notification"].map(kind => createHandler(kind));
  async function emit(type, departmentId = 102, eventId = type) {
    for (const handle of handlers) await handle({ message: { value: JSON.stringify({ type, departmentId, eventId }) } });
  }
  await emit("opd.doctor_queue.ready");
  await emit("opd.doctor_queue.ready");
  await emit("opd.doctor.changed");
  await emit("opd.triage.completed");
  await emit("opd.screening.ready", 101);
  doctor.emit("close");
  await emit("opd.doctor_queue.ready", 102, "after-close");
  const arrival = ["data: queue\n\n", "data: notification\n\n"];
  assert.deepEqual(doctor.frames, [...arrival, arrival[0]]);
  assert.deepEqual(other.frames, []);
  assert.deepEqual(nurse.frames, arrival);
  assert.deepEqual(screening.frames, arrival);
});

test("notification consumer waits for storage and retries a failed write before deduplicating", async () => {
  let attempts = 0;
  const handle = createHandler("notification", async (event, role) => {
    assert.equal(role, "doctor");
    assert.equal(event.departmentId, 102);
    if (++attempts === 1) throw new Error("storage unavailable");
    return true;
  });
  const record = { message: { value: JSON.stringify({
    type: "opd.doctor_queue.ready", departmentId: 102,
    eventId: crypto.randomUUID(), occurredAt: new Date().toISOString(),
  }) } };
  await assert.rejects(handle(record), /storage unavailable/);
  await handle(record);
  await handle(record);
  assert.equal(attempts, 2);
});
