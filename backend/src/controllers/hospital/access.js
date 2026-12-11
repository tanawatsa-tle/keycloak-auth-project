import { hospitalController } from "./controller.js";
import { opdTriageDepartmentId, staffPages } from "../../constants/hospital-access.js";

export function accessController({ staffFor }, requireAuth) {
  const routes = hospitalController("Hospital access", requireAuth);

  routes.get("/access", async (req, res) => {
    const user = req.session.user;
    const staff = await staffFor(user);
    const pages = Object.keys(staffPages).filter((page) =>
      staffPages[page].includes(staff?.staff_type) && (page !== "triage" || staff.dept_id === opdTriageDepartmentId));
    if (staffPages.consultation.includes(staff?.staff_type)) pages.push("history");
    if (user.isAdmin && !pages.includes("settings")) pages.push("settings");
    if (user.realmRoles?.includes("patient")) pages.push("health");
    res.json({ pages, staffType: staff?.staff_type ?? null, department: staff?.dept_name ?? null });
  });

  return routes;
}
