import { hospitalController } from "./controller.js";

export function settingsController({ query, staffFor }, requireAuth) {
  const routes = hospitalController("Admin and HR", requireAuth);

  routes.get("/settings", async (req, res) => {
    const user = req.session.user;
    if (!user.isAdmin && (await staffFor(user))?.staff_type !== "HR") {
      return res.status(403).json({ message: "Administrator or HR access is required." });
    }
    const [staff, departments, wards, rooms, catalog] = await Promise.all([
      query(`SELECT concat_ws(' ', s.first_name_th, s.last_name_th) AS "Staff", s.staff_type AS "Role",
                    d.dept_name AS "Department", s.is_active AS "Active"
             FROM hr.staff s LEFT JOIN hr.departments d USING (dept_id) ORDER BY s.staff_id`),
      query(`SELECT dept_id AS "Department ID", dept_name AS "Department" FROM hr.departments ORDER BY dept_id`),
      query(`SELECT w.ward_name AS "Ward", w.ward_type AS "Type", d.dept_name AS "Department"
             FROM facility.wards w LEFT JOIN hr.departments d USING (dept_id) ORDER BY w.ward_name`),
      query(`SELECT w.ward_name AS "Ward", r.room_number AS "Room", r.room_type AS "Type",
                    r.daily_rate AS "Daily rate", count(b.bed_id) AS "Beds"
             FROM facility.rooms r JOIN facility.wards w USING (ward_id)
             LEFT JOIN facility.beds b USING (room_id) GROUP BY w.ward_name, r.room_id ORDER BY w.ward_name, r.room_number`),
      query(`SELECT item_id AS "Code", item_name AS "Item", item_type AS "Type", unit_price AS "Price"
             FROM master.catalog ORDER BY item_type, item_name, item_id`),
    ]);
    res.json({ sections: { Staff: staff, Departments: departments, Wards: wards, Rooms: rooms, Catalog: catalog } });
  });

  return routes;
}
