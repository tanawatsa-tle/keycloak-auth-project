import { randomUUID } from "node:crypto";
import KafkaJS from "kafkajs";

const { Kafka, Partitioners } = KafkaJS;
const topic = "app.demo.v1";
const [command, ...args] = process.argv.slice(2);

async function createTopic(kafka) {
  const admin = kafka.admin();
  try {
    await admin.connect();
    const created = await admin.createTopics({
      topics: [{ topic, numPartitions: 1, replicationFactor: 1 }],
    });
    console.log(created ? `Created ${topic}` : `Topic already exists: ${topic}`);
  } finally {
    await admin.disconnect();
  }
}

async function publish(kafka, text) {
  const producer = kafka.producer({
    allowAutoTopicCreation: false,
    createPartitioner: Partitioners.DefaultPartitioner,
  });
  const event = { id: randomUUID(), type: "demo.message", text };
  try {
    await producer.connect();
    const [result] = await producer.send({
      topic,
      messages: [{ key: event.id, value: JSON.stringify(event) }],
    });
    console.log("Published", { topic, partition: result.partition, offset: result.baseOffset });
  } finally {
    await producer.disconnect();
  }
}

async function consume(kafka, groupId) {
  const consumer = kafka.consumer({ groupId, allowAutoTopicCreation: false });
  const abort = new AbortController();
  const stop = () => abort.abort();
  const stopped = new Promise((resolve) => {
    abort.signal.addEventListener("abort", resolve, { once: true });
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stop);
  consumer.on(consumer.events.CRASH, ({ payload }) => {
    if (payload.restart) return;
    console.error(payload.error.message);
    process.exitCode = 1;
    stop();
  });

  try {
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    await consumer.run({
      eachMessage: async ({ topic, partition, message }) => {
        console.log(JSON.stringify({
          topic,
          partition,
          offset: message.offset,
          value: message.value?.toString(),
        }));
      },
    });
    await stopped;
  } finally {
    try {
      await consumer.disconnect();
    } finally {
      for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, stop);
    }
  }
}

async function main() {
  const kafka = new Kafka({
    clientId: "keycloak-auth-demo",
    brokers: (process.env.KAFKA_BROKERS ?? "127.0.0.1:9092").split(",").map((broker) => broker.trim()),
  });

  if (command === "setup") return createTopic(kafka);
  if (command === "produce") return publish(kafka, args.join(" ").trim() || "Hello Kafka");
  if (command === "consume") return consume(kafka, args[0] || "app-demo");

  throw new Error("Usage: npm run kafka:demo -- <setup|produce [text]|consume [group-id]>");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
