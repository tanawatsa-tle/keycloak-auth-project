import { useEffect, useState } from "react";
import { hospital } from "../services/hospital";

export default function useHospitalData(path, body) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (path !== "opd/consultation" && path !== "opd/consultation/queue/current") return;
    const refresh = () => setRevision(n => n + 1);
    window.addEventListener("opd-refresh", refresh);
    const timer = path === "opd/consultation" ? window.setInterval(refresh, 15000) : null;
    return () => {
      window.removeEventListener("opd-refresh", refresh);
      window.clearInterval(timer);
    };
  }, [path]);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    hospital.getHospitalData(path, controller.signal, body).then((data) => {
      if (!controller.signal.aborted) setResult({ path, body, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ path, body, error: error.message });
    });
    return () => controller.abort();
  }, [path, body, revision]);

  return result?.path === path && result.body === body ? result : { loading: true };
}
