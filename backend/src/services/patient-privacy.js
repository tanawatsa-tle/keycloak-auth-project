import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { maskCitizenId, maskPhone } from "./masking.js";

export const localKeyPath = new URL("../../.local-private/patient-keys.json", import.meta.url);

export function createPrivacy(keys) {
  const [aes, mac] = [keys.aes, keys.hmac].map(key => Buffer.from(key, "base64"));
  if (aes.length !== 32 || mac.length !== 32 || aes.equals(mac)) throw new Error("Invalid privacy keys");
  const digest = value => createHmac("sha256", mac).update(value).digest("hex");
  const fingerprint = createHmac("sha256", aes).update(mac).digest("hex");
  function seal(id, field, value) {
    if (value == null) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", aes, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(["v1", id, field])));
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return "v1." + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }
  function open(id, field, value) {
    if (value == null) return null;
    if (!value.startsWith("v1.")) throw new Error("Unknown encrypted format");
    const data = Buffer.from(value.slice(3), "base64");
    if (data.length < 28) throw new Error("Invalid encrypted data");
    const decipher = createDecipheriv("aes-256-gcm", aes, data.subarray(0,12));
    decipher.setAAD(Buffer.from(JSON.stringify(["v1", id, field])));
    decipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
  }
  return { seal, open, fingerprint,
    index: value => value == null ? null : digest("national-id:" + value),
    present({ national_id_cipher, phone_cipher, ...row }, reveal = false) {
      const nationalId = open(row.id, "nationalId", national_id_cipher);
      const phone = open(row.id, "phone", phone_cipher);
      return { ...row, nationalId: reveal ? nationalId : maskCitizenId(nationalId),
        phone: reveal ? phone : maskPhone(phone) ?? (phone ? "••••" : null) };
    },
  };
}

let cached;
export function privacy() {
  if (!cached) {
    const path = process.env.PATIENT_KEY_FILE || (process.env.NODE_ENV !== "production" && localKeyPath);
    if (!path) throw new Error("PATIENT_KEY_FILE required");
    cached = createPrivacy(JSON.parse(readFileSync(path, "utf8")));
  }
  return cached;
}

export async function checkedPrivacy(query) {
  const keys = privacy();
  const [row] = await query("SELECT fingerprint FROM emr.privacy_key WHERE singleton");
  if (row?.fingerprint !== keys.fingerprint) throw new Error("Patient privacy key mismatch");
  return keys;
}

export async function searchTerms(query, search) {
  const hn = search.match(/^HN(?:\s*:\s*|\s+)(\S{1,20})$/i)?.[1] ?? search;
  const digits = search.replace(/[ -]/g, "");
  if (!/^\d{13}$/.test(digits)) return [search, hn, null];
  const keys = await checkedPrivacy(query);
  return [null, null, keys.index(digits)];
}
