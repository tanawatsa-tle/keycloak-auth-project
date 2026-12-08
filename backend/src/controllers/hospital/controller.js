import { defineController } from "../../http/controller.js";

export function hospitalController(tag, requireAuth) {
  const routes = defineController(tag, {
    prefix: "/api/hospital",
    security: "session",
    middleware: [requireAuth, (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    }],
    onError(error, res) {
      console.error("Hospital database request failed:", error.code ?? error.name);
      res.status(503).json({ message: "Hospital data is temporarily unavailable." });
    },
  });
  return routes;
}
