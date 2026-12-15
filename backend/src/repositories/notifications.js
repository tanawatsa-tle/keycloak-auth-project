import { opdDivisionId } from "../constants/hospital-access.js";

export function notificationWriter({ accountTransaction }) {
  return (event, role) => accountTransaction(async db => {
    const { rowCount } = await db.query(`
      INSERT INTO emr.opd_notifications (staff_id,event_id,department_id,event_type,occurred_at)
      SELECT s.staff_id,$1,s.dept_id,$2,$3
      FROM hr.staff s JOIN hr.departments d USING (dept_id)
      WHERE s.is_active AND s.keycloak_user_id IS NOT NULL AND s.dept_id=$4
        AND s.staff_type=$5 AND ($5='DOCTOR' OR d.parent_id=$6)
      ON CONFLICT (staff_id,event_id) DO NOTHING
    `, [event.eventId, event.type, event.occurredAt, event.departmentId, role.toUpperCase(), opdDivisionId]);
    return rowCount > 0;
  });
}

export function notificationRoutes(routes, { staffFor, query, accountTransaction }, staffChannel) {
  async function recipient(req, res, next) {
    const staff = await staffFor(req.session.user);
    if (!staffChannel(staff)) return res.status(403).json({ message: "OPD staff only." });
    req.recipient = [staff.staff_id, staff.dept_id, staff.staff_type === "DOCTOR"];
    next();
  }
  const scope = "staff_id=$1 AND department_id=$2 AND (event_type='opd.doctor_queue.ready')=$3";
  routes.get("/notifications", recipient, async (req, res) => {
    const limit = Math.min(500, Math.max(20, Number.parseInt(req.query.limit, 10) || 20));
    const rows = await query(`
      SELECT event_id AS id, event_type AS type, occurred_at AS "occurredAt", read_at AS "readAt",
        (count(*) FILTER (WHERE read_at IS NULL) OVER ())::int AS unread
      FROM emr.opd_notifications WHERE ${scope}
      ORDER BY occurred_at DESC, event_id DESC LIMIT $4
    `, [...req.recipient, limit + 1]);
    res.json({ unread: rows[0]?.unread ?? 0, more: rows.length > limit && limit < 500,
      items: rows.slice(0, limit).map(({ id, type, occurredAt, readAt }) => ({ id, type, occurredAt, readAt })) });
  });
  routes.post("/notifications/read", recipient, async (req, res) => {
    const id = req.body?.id;
    if (id !== "all" && (typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)))
      return res.status(400).json({ message: "Invalid notification." });
    await accountTransaction(db => db.query(`
      UPDATE emr.opd_notifications SET read_at=now()
      WHERE ${scope} AND read_at IS NULL AND ($4::uuid IS NULL OR event_id=$4)
    `, [...req.recipient, id === "all" ? null : id]));
    res.json({ ok: true });
  });
}
