import { useEffect, useState } from "react";
import { hospital } from "../services/hospital";

export default function useHospitalData(path, body) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    hospital.getHospitalData(path, controller.signal, body).then((data) => {
      if (!controller.signal.aborted) setResult({ path, body, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ path, body, error: error.message });
    });
    return () => controller.abort();
  }, [path, body]);

  return result?.path === path && result.body === body ? result : { loading: true };
}
