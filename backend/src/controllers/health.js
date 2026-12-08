import { defineController } from "../http/controller.js";

export function healthController() {
  const health = defineController("Health");

  health.get("/health", (req, res) => {
    res.json({
      status: "OK",
      message: "Backend server is running",
    });
  });

  return health;
}
