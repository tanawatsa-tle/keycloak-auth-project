import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import KafkaJS from "kafkajs";
import { opdDivisionId, opdTriageDepartmentId } from "./constants/hospital-access.js";

export function recordOpdEvent(client, departmentId, type) {
  return client.query(
    "INSERT INTO emr.opd_event_outbox (event_id, department_id, event_type) VALUES ($1, $2, $3)",
    [randomUUID(), departmentId, type],
  );
}

export function staffChannel(staff) {
  if (!staff?.dept_id) return null;
  if (staff.staff_type === "DOCTOR") return "doctor:" + staff.dept_id;
  if (staff.staff_type === "NURSE" && staff.division_id === opdDivisionId)
    return "nurse:" + staff.dept_id;
  return null;
}

const clients = new Map();
export function subscribe(channel, send) {
  const listeners = clients.get(channel) ?? new Set();
  clients.set(channel, listeners);
  listeners.add(send);
  return () => {
    listeners.delete(send);
    if (!listeners.size) clients.delete(channel);
  };
}

const arrivals = new Map([
  ["opd.screening.ready", "nurse"],
  ["opd.triage.completed", "nurse"],
  ["opd.doctor_queue.ready", "doctor"],
]);
export function createHandler(kind, persist) {
  const seen = new Set();
  return async ({ message }) => {
    let event;
    try { event = JSON.parse(message.value?.toString()); } catch { return; }
    const { eventId, departmentId, type } = event ?? {};
    if (!Number.isSafeInteger(departmentId) || departmentId <= 0 ||
        typeof eventId !== "string" || !eventId || seen.has(eventId)) return;
    let role = arrivals.get(type);
    if (kind === "queue" && type === "opd.nurse.changed") role = "nurse";
    if (kind === "queue" && type === "opd.doctor.changed") role = "doctor";
    if (!role || (type === "opd.screening.ready" && departmentId !== opdTriageDepartmentId)) return;
    if (kind === "notification" && persist) {
      if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(eventId) ||
          !Number.isFinite(Date.parse(event.occurredAt))) return;
      if (!await persist(event, role)) return;
    }
    seen.add(eventId);
    if (seen.size > 10000) seen.delete(seen.values().next().value);
    for (const send of clients.get(role + ":" + departmentId) ?? []) send(kind);
  };
}

export async function consumeOpd(kind, persist) {
  const kafka = new KafkaJS.Kafka({
    clientId: "hospital-" + kind,
    brokers: (process.env.KAFKA_BROKERS || "127.0.0.1:9092").split(",").map(value => value.trim()),
  });
  const eachMessage = createHandler(kind, persist);
  for (;;) {
    const consumer = kafka.consumer({ groupId: "hospital-opd-" + kind + "-v1", allowAutoTopicCreation: false });
    const stopped = new Promise(resolve => consumer.on(consumer.events.CRASH, ({ payload }) => {
      if (!payload.restart) resolve();
    }));
    try {
      await consumer.connect();
      await consumer.subscribe({ topic: "hospital.opd.events.v1", fromBeginning: false });
      await consumer.run({ eachMessage });
      await stopped;
    } catch (error) {
      console.error("OPD consumer retry", kind, error.message);
    } finally {
      await consumer.disconnect().catch(() => {});
    }
    await wait(5000);
  }
}
