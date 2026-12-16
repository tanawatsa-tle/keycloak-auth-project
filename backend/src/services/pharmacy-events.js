import { randomUUID } from "node:crypto";

export async function recordPharmacyEvent(db, orderId, eventType) {
  await db.query(`
    INSERT INTO orders.pharmacy_event_outbox (event_id, order_id, event_type)
    VALUES ($1, $2, $3)
  `, [randomUUID(), orderId, eventType]);
}
