export async function seedRecords(db, hn, { dept, doctor, nurse }, number) {
  const visit = "V-" + hn;
  const { rowCount } = await db.query(`
    INSERT INTO emr.visits(visit_id,patient_id,visit_type,dept_id,doctor_staff_id,visit_datetime,chief_complaint,status)
    VALUES ($1,$2,'OPD',$3,$4,TIMESTAMP '2025-01-01' + $5::int * INTERVAL '1 minute','ข้อมูลจำลอง','COMPLETED')
    ON CONFLICT (visit_id) DO NOTHING
  `, [visit, hn, dept, doctor, number]);
  // Only create child records for visits inserted by this transaction.
  if (!rowCount) {
    const { rowCount: owned } = await db.query(
      "SELECT 1 FROM emr.visits WHERE visit_id=$1 AND patient_id=$2 AND doctor_staff_id=$3", [visit, hn, doctor]);
    if (!owned) throw new Error("Seed visit conflict");
    return;
  }
  await db.query(`INSERT INTO emr.clinical_notes(visit_id,recorded_by_staff_id,note_type,subjective,assessment,recorded_datetime)
    SELECT visit_id,$2,'OPD_NOTE','ข้อมูลสมมติ','สำหรับทดสอบเท่านั้น',visit_datetime FROM emr.visits WHERE visit_id=$1`, [visit, doctor]);
  await db.query(`INSERT INTO emr.vital_signs(visit_id,recorded_by_staff_id,pulse_rate,recorded_datetime)
    SELECT visit_id,$2,75,visit_datetime FROM emr.visits WHERE visit_id=$1`, [visit, nurse]);
  const { rows: [order] } = await db.query(`
    INSERT INTO orders.clinical_orders(visit_id,ordered_by_staff_id,order_datetime,status)
    SELECT visit_id,$2,visit_datetime,'COMPLETED' FROM emr.visits WHERE visit_id=$1 RETURNING order_id`, [visit, doctor]);
  const { rows: [item] } = await db.query(`
    INSERT INTO orders.clinical_order_items(order_id,item_name,item_type,quantity,item_status)
    VALUES ($1,'SYN-MED (test only)','MED',1,'COMPLETED') RETURNING id`, [order.order_id]);
  await db.query("INSERT INTO orders.order_med_details(order_item_id,type,dosage_instruction) VALUES ($1,'TAKE_HOME','TEST ONLY')", [item.id]);

  // A separate open visit, without producing any live queue events.
  const state = ["TRIAGE_WAITING", "VITALS_WAITING", "WAITING"][(number - 1) % 3];
  const queueId = "Q-" + hn;
  await db.query(`INSERT INTO emr.visits(visit_id,patient_id,visit_type,dept_id,status,opd_queue_entered_at)
    VALUES ($1,$2,'OPD',$3,$4,now()+$5::int * interval '1 millisecond')`,
    [queueId,hn,state === "TRIAGE_WAITING" ? 101 : dept, state === "WAITING" ? "VITALS_WAITING" : state,number]);
  // Database trigger reroutes direct WAITING inserts to screening.
  if (state === "WAITING") {
    await db.query("INSERT INTO emr.vital_signs(visit_id,recorded_by_staff_id,pulse_rate) VALUES ($1,$2,75)", [queueId, nurse]);
    await db.query("UPDATE emr.visits SET status='WAITING' WHERE visit_id=$1", [queueId]);
  }
}
