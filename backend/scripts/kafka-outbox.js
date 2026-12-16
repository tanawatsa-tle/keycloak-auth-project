import "dotenv/config";
import { setTimeout } from "node:timers/promises";
import KafkaJS from "kafkajs";
import pg from "pg";

const { Kafka, Partitioners } = KafkaJS;
const outboxes = [
  {
    table: "orders.pharmacy_event_outbox",
    topics: ["hospital.pharmacy.order.created", "hospital.pharmacy.dispensed"],
    topic: event => "hospital.pharmacy." + event.event_type,
    message: (event) => ({
      key: String(event.order_id),
      value: JSON.stringify({
        eventId: event.event_id,
        eventType: event.event_type === "dispensed" ? "PHARMACY_DISPENSED" : "PHARMACY_ORDER_CREATED",
        version: 1,
        timestamp: event.occurred_at,
        source: "pharmacy-service",
        data: { orderId: event.order_id },
      }),
    }),
  },
  {
    table: "emr.appointment_event_outbox",
    topics: ["created", "updated", "cancelled"].map(type => "hospital.appointment." + type),
    topic: event => "hospital.appointment." + event.event_type,
    message: (event) => ({
      key: event.appointment_id,
      value: JSON.stringify({
        eventId: event.event_id,
        eventType: "APPOINTMENT_" + event.event_type.toUpperCase(),
        version: 1,
        timestamp: event.occurred_at,
        source: "appointment-service",
        data: { appointmentId: event.appointment_id },
      }),
    }),
  },
  {
    table: "emr.opd_event_outbox",
    topic: "hospital.opd.events.v1",
    message: (event) => ({
      key: String(event.department_id),
      value: JSON.stringify({
        eventId: event.event_id,
        type: event.event_type,
        departmentId: event.department_id,
        occurredAt: event.occurred_at,
      }),
    }),
  },
  {
    table: "emr.patient_event_outbox",
    topic: "hospital.patient.created",
    message: (event) => ({
      key: event.patient_id,
      value: JSON.stringify({
        eventId: event.event_id,
        eventType: "PATIENT_CREATED",
        version: 1,
        timestamp: event.occurred_at,
        source: "patient-service",
        data: { patientId: event.patient_id },
      }),
    }),
  },
];
const connectionString = process.env.HOSPITAL_DATABASE_URL;
if (!connectionString) throw new Error("Missing HOSPITAL_DATABASE_URL");

const database = new URL(connectionString);
if (process.env.OUTBOX_DB_HOST && ["localhost", "127.0.0.1", "[::1]"].includes(database.hostname)) {
  database.hostname = process.env.OUTBOX_DB_HOST;
  database.port = process.env.OUTBOX_DB_PORT || "5432";
}
const pool = new pg.Pool({ connectionString: database.href, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
pool.on("error", (error) => console.error("Outbox database connection:", error.message));
const kafka = new Kafka({
  clientId: "hospital-outbox",
  brokers: (process.env.KAFKA_BROKERS ?? "127.0.0.1:9092").split(",").map((broker) => broker.trim()),
  requestTimeout: 5000,
  retry: { retries: 2 },
});
const producer = kafka.producer({
  allowAutoTopicCreation: false,
  createPartitioner: Partitioners.DefaultPartitioner,
});
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => shutdown.abort());
}

async function setupTopics() {
  const admin = kafka.admin();
  try {
    await admin.connect();
    const existing = await admin.listTopics();
    const topics = outboxes.flatMap(({ topic, topics }) => topics ?? [topic]).filter(topic => !existing.includes(topic))
      .map(topic => ({ topic, numPartitions: 1, replicationFactor: 1 }));
    if (topics.length) await admin.createTopics({ topics });
  } finally {
    await admin.disconnect();
  }
}

async function publishNext({ table, topic, message }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ WRITE");
    const { rows: [event] } = await client.query(`
      SELECT *
      FROM ${table}
      ORDER BY sequence
      LIMIT 1 FOR UPDATE SKIP LOCKED
    `);
    if (event) {
      await producer.send({ topic: typeof topic === "function" ? topic(event) : topic, messages: [message(event)] });
      await client.query(`DELETE FROM ${table} WHERE sequence = $1`, [event.sequence]);
    }
    await client.query("COMMIT");
    return Boolean(event);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function wait(ms) {
  try {
    await setTimeout(ms, undefined, { signal: shutdown.signal });
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  }
}

try {
  let ready = false;
  while (!shutdown.signal.aborted) {
    try {
      if (!ready) {
        await setupTopics();
        await producer.connect();
        ready = true;
        console.log("Publishing hospital outbox events");
      }
      const results = await Promise.allSettled(outboxes.map(publishNext));
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          console.error(`Outbox retry for ${outboxes[index].topic}:`, result.reason.message);
        }
      }
      if (!results.some((result) => result.status === "fulfilled" && result.value)) {
        await wait(results.some((result) => result.status === "rejected") ? 5000 : 1000);
      }
    } catch (error) {
      console.error("Outbox connection retry:", error.message);
      await wait(5000);
    }
  }
} finally {
  await Promise.all([producer.disconnect(), pool.end()]);
}
