const batchSize = 100;
export const auditPageSize = 20;
export const auditFilters = new Set(["all", "user", "login", "view", "admin"]);
const loginTypes = ["LOGIN", "LOGIN_ERROR"];

async function* eventStream(load, matches) {
  for (let first = 0; ; first += batchSize) {
    const batch = await load(first, batchSize);
    for (const event of batch) {
      if (matches(event)) yield event;
    }
    if (batch.length < batchSize) return;
  }
}

export async function auditPage({ first, filter, search, loadKeycloak, loadViews, clientId }) {
  const needle = search.toLowerCase();
  const matches = (event) => !needle || [
    event.category, event.action, event.subject, event.client, event.error ? "Failed" : "Success",
  ].some((value) => value?.toLowerCase().includes(needle));
  const sources = [];

  if (["all", "user", "login"].includes(filter)) {
    sources.push(eventStream(async (first, max) => {
      const query = new URLSearchParams({ first, max, direction: "desc" });
      if (filter === "login") for (const type of loginTypes) query.append("type", type);
      return (await loadKeycloak("/events", query)).map(({ time, type, userId, clientId, details, error }) => ({
        time, category: "User", action: type, subject: details?.username || userId, client: clientId, error: Boolean(error),
      }));
    }, (event) => (filter !== "login" || loginTypes.includes(event.action)) && matches(event)));
  }
  if (["all", "user", "view"].includes(filter)) {
    sources.push(eventStream((first, limit) => loadViews(limit, first).map(({ time, type, account, target }) => ({
      time, category: "User", action: type, subject: `${account} → ${target}`, client: clientId, error: false,
    })), matches));
  }
  if (["all", "admin"].includes(filter)) {
    sources.push(eventStream(async (first, max) => (await loadKeycloak("/admin-events", { first, max, direction: "desc" }))
      .map(({ time, operationType, resourceType, resourcePath, authDetails, error }) => ({
        time, category: "Admin", action: operationType, subject: resourcePath || resourceType,
        client: authDetails?.clientId, error: Boolean(error),
      })), matches));
  }

  const heads = await Promise.all(sources.map((source) => source.next()));
  const events = [];
  // Keep enough lookahead to display up to five page numbers without counting all retained events.
  const end = first + auditPageSize * 5;
  let seen = 0;
  while (seen <= end) {
    let newest = -1;
    for (let index = 0; index < heads.length; index++) {
      if (!heads[index].done && (newest === -1 || heads[index].value.time > heads[newest].value.time)) newest = index;
    }
    if (newest === -1) break;
    if (seen >= first && events.length < auditPageSize) events.push(heads[newest].value);
    seen++;
    if (seen > end) break;
    heads[newest] = await sources[newest].next();
  }
  return { events, pageCount: Math.ceil(seen / auditPageSize) };
}
