import { appointmentStaff, canCheckInAppointment } from "../appointments.js";
import { notificationRoutes } from "../../repositories/notifications.js";
import { staffChannel, subscribe } from "../../opd-events.js";
import { hospitalController } from "./controller.js";
import { opdDivisionId, opdTriageDepartmentId, staffPages } from "../../constants/hospital-access.js";

export function accessController(store, requireAuth) {
  const { staffFor } = store;
  const routes = hospitalController("Hospital access", requireAuth);

  routes.get("/access", async (req, res) => {
    const user = req.session.user;
    const staff = await staffFor(user);
    const pages = Object.keys(staffPages).filter((page) =>
      staffPages[page].includes(staff?.staff_type) && (page !== "triage" || staff.division_id === opdDivisionId));
    if (user.isAdmin || appointmentStaff.includes(staff?.staff_type)) pages.push("appointments");
    if (user.isAdmin && !pages.includes("settings")) pages.push("settings");
    if (user.realmRoles?.includes("patient")) pages.push("health");
    res.json({ pages, appointmentCheckIn: canCheckInAppointment(staff), staffType: staff?.staff_type ?? null,
      nurseQueue: pages.includes("triage") ? (staff.dept_id === opdTriageDepartmentId ? "screening" : "vitals") : null,
      department: staff?.dept_name ?? null });
  });

  routes.get("/opd/events", async (req, res) => {
    const channel = staffChannel(await staffFor(req.session.user));
    if (!channel) return res.status(403).json({ message: "OPD staff only." });
    if (res.destroyed) return;
    res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    res.write("retry: 1500\n\n");
    const unsubscribe = subscribe(channel, kind => res.write("data: " + kind + "\n\n"));
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
    // Recheck staff assignment and session on each reconnect.
    const expiry = setTimeout(() => res.end(), Math.min(60000, req.session.accessTokenExpiresAt - Date.now()));
    res.once("close", () => {
      unsubscribe();
      clearInterval(heartbeat);
      clearTimeout(expiry);
    });
  });

  notificationRoutes(routes, store, staffChannel);
  return routes;
}
