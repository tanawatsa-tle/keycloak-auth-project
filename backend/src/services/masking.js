// Invalid input must never fall back to the original value.
export function maskCitizenId(value) {
  const digits = typeof value === "string" ? value.replaceAll("-", "") : "";
  if (!/^\d{13}$/.test(digits)) return null;
  return digits.replace(/^(\d)(\d{4})\d{5}(\d{2})(\d)$/, "$1-$2-XXXXX-$3-$4");
}

export function maskPhone(value) {
  const digits = typeof value === "string" ? value.replace(/[ -]/g, "") : "";
  return /^\d{10}$/.test(digits) ? digits.slice(0, 3) + "-XXX-X" + digits.slice(-3) : null;
}

export function maskEmail(value) {
  if (typeof value !== "string" || !/^[^@\s]+@[^@\s]+$/.test(value)) return null;
  const [name, domain] = value.split("@");
  const visible = name.slice(0, Math.min(2, name.length - 1));
  return visible + "*".repeat(name.length - visible.length) + "@" + domain;
}
