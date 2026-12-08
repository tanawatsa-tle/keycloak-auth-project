export const WARD_SCOPE = `
  SELECT r.ward_id, a.admission_id, t.bed_id
  FROM emr.bed_transfers t
  JOIN emr.admissions a USING (admission_id)
  JOIN facility.beds b USING (bed_id)
  JOIN facility.rooms r USING (room_id)
  WHERE t.check_out_time IS NULL AND a.status = 'ADMITTED'
`;
