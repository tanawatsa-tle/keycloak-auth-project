const profiles = { development: [12, 2], test: [4, 1], demo: [24, 3] };

export function seedConfig(env) {
  const profile = env.SEED_ENV;
  if (!Object.hasOwn(profiles, profile) || env.NODE_ENV !== profile || env.SEED_CONFIRM !== "synthetic-only")
    throw new Error("Set matching NODE_ENV and SEED_ENV (development, test or demo) and SEED_CONFIRM=synthetic-only.");
  const database = "hospital_seed_" + profile;
  let url;
  try { url = new URL(env.SEED_DATABASE_URL); } catch { throw new Error("Set a valid SEED_DATABASE_URL."); }
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.pathname !== "/" + database || url.search || url.hash || !url.username)
    throw new Error("SEED_DATABASE_URL must point to the dedicated local " + database + " database without query parameters.");
  function count(name, fallback, max) {
    const value = env[name] ?? String(fallback);
    if (!/^[1-9]\d*$/.test(value) || Number(value) > max) throw new Error(name + " must be between 1 and " + max);
    return Number(value);
  }
  const [patients, teams] = profiles[profile];
  return { database, profile, connectionString: url.href,
    patients: count("SEED_PATIENTS", patients, 500), teams: count("SEED_TEAMS", teams, 20) };
}
